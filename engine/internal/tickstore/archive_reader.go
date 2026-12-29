package tickstore

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/singleinstance"
)

const maxSecondArchiveReports = 96000

var ErrArchiveBusy = errors.New("tick archive reader busy")
var errSecondArchiveTooLarge = errors.New("one-second archive read exceeds report limit")

type archiveBoundary struct {
	ID         int64
	bounds     exchangeBounds
	incomplete bool
}
type archiveCursor struct{ Time, ID int64 }
type archiveSnapshot struct {
	segments   map[string]archiveBoundary
	activePath string
	active     archiveBoundary
	incomplete bool
}

func (s *Store) publishArchiveSnapshot() {
	if s.sealedSnapshot == nil {
		s.sealedSnapshot = maps.Clone(s.archiveBounds)
		delete(s.sealedSnapshot, s.path)
	}
	s.archiveSnapshot.Store(&archiveSnapshot{
		segments: s.sealedSnapshot, activePath: s.path,
		active: s.archiveBounds[s.path], incomplete: s.incomplete,
	})
}

type secondArchiveRead struct {
	Reasons          []string
	secondReports    []secondReport
	secondBars       []recordedSecond
	secondDirections map[secondSource]feed.Direction
}

// ArchiveReader owns no persistent SQLite handles or writer connection. Each
// indexed chunk releases its read lock and handles before maintenance proceeds.
type ArchiveReader struct {
	directory string
	owner     *Store
	reads     chan struct{}
	// The archive owner lock serializes access to this cache when recording
	// is off. Each use still checks the file identity and WAL state.
	sealedCache map[string]sealedSegment
}

func NewArchiveReader(directory string, owner *Store) *ArchiveReader {
	return &ArchiveReader{directory: directory, owner: owner, reads: make(chan struct{}, 2)}
}

func (r *ArchiveReader) read(ctx context.Context, symbol string, from, to int64) (secondArchiveRead, error) {
	out := secondArchiveRead{Reasons: []string{"coverage_unproven"}, secondDirections: make(map[secondSource]feed.Direction)}
	if from <= 0 || to <= from || to > 253402300799999 || symbol == "" {
		return out, errors.New("invalid archive range")
	}
	select {
	case r.reads <- struct{}{}:
		defer func() { <-r.reads }()
	default:
		return out, ErrArchiveBusy
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return out, err
	}
	var snapshot *archiveSnapshot
	if r.owner != nil {
		if r.owner.closing.Load() {
			return out, ErrArchiveBusy
		}
		snapshot = r.owner.archiveSnapshot.Load()
	} else {
		root, err := filepath.Abs(r.directory)
		if err != nil {
			return out, err
		}
		root, err = filepath.EvalSymlinks(root)
		if errors.Is(err, os.ErrNotExist) {
			out.Reasons = append(out.Reasons, "missing_capture")
			return out, nil
		}
		if err != nil {
			return out, err
		}
		release, err := singleinstance.Acquire(filepath.Join(root, "recorder.lock"))
		if err != nil {
			return out, ErrArchiveBusy
		}
		defer func() { _ = release() }()
		entries, err := os.ReadDir(root)
		if err != nil {
			return out, err
		}
		snapshot = &archiveSnapshot{segments: make(map[string]archiveBoundary)}
		nextCache := make(map[string]sealedSegment)
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return out, err
			}
			if !segmentName.MatchString(entry.Name()) || !entry.Type().IsRegular() {
				continue
			}
			path := filepath.Join(root, entry.Name())
			sealed, ok := r.sealedCache[path]
			if !ok || !sameSealedFile(path, sealed) {
				sealed, ok = readSealed(ctx, path)
			}
			if !ok {
				out.addReason("uncoordinated_segment")
				continue
			}
			snapshot.segments[path] = sealed.boundary
			nextCache[path] = sealed
		}
		r.sealedCache = nextCache
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	if snapshot == nil || (len(snapshot.segments) == 0 && snapshot.activePath == "") {
		out.addReason("missing_capture")
		return out, nil
	}
	if snapshot.incomplete {
		out.addReason("archive_incomplete")
	}
	paths := slices.Sorted(maps.Keys(snapshot.segments))
	if snapshot.activePath != "" {
		paths = append(paths, snapshot.activePath)
		slices.Sort(paths)
	}
	kinds := []string{"processing", "print", "second_boundary"}
	for _, path := range paths {
		boundary := snapshot.segments[path]
		if path == snapshot.activePath {
			boundary = snapshot.active
		}
		if boundary.incomplete {
			out.addReason("archive_incomplete")
		}
		if boundary.bounds.Gap {
			out.addReason("capture_gap_in_retained_segment")
		}
		if !boundary.bounds.covers(from, to) {
			continue
		}
		for _, kind := range kinds {
			cursor := archiveCursor{Time: from}
			for {
				if err := ctx.Err(); err != nil {
					return out, err
				}
				count, err := r.readChunk(ctx, path, boundary.ID, symbol, from, to, &cursor, &out, kind)
				if err != nil {
					if ctxErr := ctx.Err(); ctxErr != nil {
						return out, ctxErr
					}
					if errors.Is(err, errSecondArchiveTooLarge) || errors.Is(err, ErrArchiveBusy) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
						return out, err
					}
					out.addReason("unreadable_segment")
					break
				}
				if count == 0 {
					break
				}
				if count < 1024 {
					break
				}
			}
		}
	}
	slices.Sort(out.Reasons)
	return out, ctx.Err()
}

func (p *secondArchiveRead) addReason(reason string) {
	if !slices.Contains(p.Reasons, reason) {
		p.Reasons = append(p.Reasons, reason)
	}
}

func (r *ArchiveReader) openReadDB(path string) (*sql.DB, error) {
	if _, err := segmentSize(path); err != nil {
		return nil, err
	}
	name := filepath.ToSlash(path)
	if !strings.HasPrefix(name, "/") {
		name = "/" + name
	}
	u := url.URL{Scheme: "file", Path: name}
	q := url.Values{"mode": {"ro"}, "_pragma": {"query_only(1)", "cache_size(-1024)", "busy_timeout(0)"}}
	if r.owner == nil {
		q.Set("immutable", "1")
	}
	u.RawQuery = q.Encode()
	db, err := sql.Open("sqlite", u.String())
	if err == nil {
		db.SetMaxOpenConns(1)
	}
	return db, err
}

func readArchiveMetadata(ctx context.Context, db *sql.DB, path string, sealed bool) (archiveBoundary, bool, error) {
	var owner, run string
	var version, clean, incomplete int
	var b archiveBoundary
	err := db.QueryRowContext(ctx, "SELECT owner,run_id,schema_version,clean,attribution_incomplete FROM tickstore_meta").Scan(&owner, &run, &version, &clean, &incomplete)
	if err != nil {
		return b, false, err
	}
	if owner != "etape.tickstore" || version != 1 || !validSegmentRun(path, run) ||
		(sealed && clean != 1 && !hasRecoveryAck(ctx, db, run)) {
		return b, false, errors.New("unowned or unsealed archive segment")
	}
	err = db.QueryRowContext(ctx, "SELECT COALESCE(MAX(id),0) FROM observations").Scan(&b.ID)
	return b, incomplete != 0, err
}

func (r *ArchiveReader) readChunk(ctx context.Context, path string, maxID int64, symbol string, from, to int64, cursor *archiveCursor, out *secondArchiveRead, secondKind string) (count int, err error) {
	if r.owner != nil {
		// Avoid permanent timer-phase collisions without opening a handle or
		// delaying the writer while maintenance owns the gate.
		deadline := time.Now().Add(250 * time.Millisecond)
		for !r.owner.archiveGate.TryRLock() {
			if time.Now().After(deadline) {
				return 0, ErrArchiveBusy
			}
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(5 * time.Millisecond):
			}
		}
		defer r.owner.archiveGate.RUnlock()
	}
	ctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	// SQLite may return its own error when cancellation interrupts a query.
	// Preserve the deadline/cancellation so callers never publish a prefix.
	defer func() {
		if ctxErr := ctx.Err(); ctxErr != nil {
			err = ctxErr
		}
	}()
	db, err := r.openReadDB(path)
	if err != nil {
		return 0, err
	}
	defer db.Close()
	_, incomplete, err := readArchiveMetadata(ctx, db, path, r.owner == nil)
	if err != nil {
		return 0, err
	}
	if incomplete {
		out.addReason("archive_incomplete")
	}
	if cursor.ID == 0 && secondKind == "second_boundary" {
		var gap bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM observations WHERE kind IN ('capture_gap','decode_gap','request_gap','transport_gap','restart_gap') AND id<=?)`, maxID).Scan(&gap); err != nil {
			return 0, err
		}
		if gap {
			out.addReason("capture_gap_in_retained_segment")
		}
	}
	return readSecondChunk(ctx, db, maxID, symbol, from, to, cursor, out, secondKind)
}
