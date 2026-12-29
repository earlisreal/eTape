package tickstore

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type sealedSegment struct {
	info     os.FileInfo
	created  int64
	run      string
	boundary archiveBoundary
}

func pendingSidecar(path string) bool {
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Lstat(path + suffix); !errors.Is(err, os.ErrNotExist) {
			return true
		}
	}
	return false
}

func checkpointed(path string) bool {
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		info, err := os.Lstat(path + suffix)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() || (suffix != "-shm" && info.Size() > 0) {
			return false
		}
	}
	return true
}

func readSealed(ctx context.Context, path string) (sealedSegment, bool) {
	var out sealedSegment
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || !checkpointed(path) {
		return out, false
	}
	db, err := (&ArchiveReader{}).openReadDB(path)
	if err != nil {
		return out, false
	}
	defer db.Close()
	var owner string
	var schema, clean, count int
	var closed int64
	err = db.QueryRowContext(ctx, `SELECT owner,run_id,schema_version,clean,created_ms,
		COALESCE(closed_ms,0),(SELECT COUNT(*) FROM tickstore_meta)
		FROM tickstore_meta`).Scan(&owner, &out.run, &schema, &clean, &out.created, &closed, &count)
	if err != nil || count != 1 || owner != "etape.tickstore" || schema != 1 ||
		!validSegmentRun(path, out.run) ||
		(clean != 1 && !hasRecoveryAck(ctx, db, out.run)) ||
		(clean == 1 && (closed < out.created || closed == 0)) {
		return sealedSegment{}, false
	}
	boundary, incomplete, err := readArchiveMetadata(ctx, db, path, true)
	if err != nil {
		return sealedSegment{}, false
	}
	out.info = info
	boundary.incomplete = incomplete
	// A legacy summary can be expensive. Bound this per file and keep a
	// conservative fallback when bounds could not be established.
	summaryCtx, cancel := context.WithTimeout(ctx, 25*time.Millisecond)
	boundary.bounds, _ = readExchangeBounds(summaryCtx, db)
	cancel()
	out.boundary = boundary
	return out, true
}

func hasRecoveryAck(ctx context.Context, db *sql.DB, run string) bool {
	var recovered string
	err := db.QueryRowContext(ctx, "SELECT run_id FROM archive_recovery").Scan(&recovered)
	return err == nil && recovered == run
}

func validSegmentRun(path, run string) bool {
	name := filepath.Base(path)
	return segmentName.MatchString(name) && runIDPattern.MatchString(run) && strings.Split(name, "-")[2] == run
}

func removeSealed(root, path string, prior sealedSegment) bool {
	if filepath.Dir(path) != root || !validSegmentRun(path, prior.run) || !sameSealedFile(path, prior) {
		return false
	}
	if pendingSidecar(path) {
		// Read-only SQLite handles can leave empty WAL files behind. Let SQLite
		// clear its own sidecars and refuse if any reader or live WAL remains.
		db, err := openDB(path)
		if err != nil {
			return false
		}
		err = checkpoint(db)
		if errors.Join(err, db.Close()) != nil || pendingSidecar(path) {
			return false
		}
	}
	fresh, err := os.Lstat(path)
	if err != nil || !os.SameFile(prior.info, fresh) {
		return false
	}
	// Removal is one operation on the verified DB. Never unlink sidecars.
	return os.Remove(path) == nil
}

func sameSealedFile(path string, prior sealedSegment) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && os.SameFile(info, prior.info) &&
		info.Size() == prior.info.Size() && info.ModTime().Equal(prior.info.ModTime()) &&
		checkpointed(path)
}

func walReserve(path string) (int64, error) {
	const overhead = 128 << 10
	if path == "" {
		return overhead, nil
	}
	info, err := os.Lstat(path + "-wal")
	if errors.Is(err, os.ErrNotExist) {
		return overhead, nil
	}
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, errors.New("tickstore: WAL is not a regular file")
	}
	return overhead + info.Size(), nil
}

// Use SQLite's read-only mode when a WAL might exist. A regular immutable
// open is reserved for verified sidecar-free files.
func recoveryReader(path string) (*sql.DB, error) {
	r := &ArchiveReader{}
	if pendingSidecar(path) {
		r.owner = &Store{}
	}
	return r.openReadDB(path)
}
