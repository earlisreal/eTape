package tickstore

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"time"

	"github.com/earlisreal/eTape/engine/internal/session"
)

var segmentName = regexp.MustCompile(`^tick-[0-9]{8}-[0-9a-f]{32}-[0-9]{6}\.sqlite$`)

func segmentSize(path string) (int64, error) {
	var total int64
	for _, suffix := range []string{"", "-wal", "-shm"} {
		info, err := os.Lstat(path + suffix)
		if errors.Is(err, os.ErrNotExist) && suffix != "" {
			continue
		}
		if err != nil {
			return 0, err
		}
		if !info.Mode().IsRegular() {
			return 0, errors.New("tickstore: segment or sidecar is not a regular file")
		}
		total += info.Size()
	}
	return total, nil
}

func (s *Store) usage(entries []os.DirEntry) (int64, error) {
	var total int64
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			return 0, err
		}
		if info.Mode().IsRegular() {
			total += info.Size()
		}
	}
	return total, nil
}

func (s *Store) physicalBytes() (int64, error) {
	entries, err := os.ReadDir(s.opt.Directory)
	if err != nil {
		return 0, err
	}
	return s.usage(entries)
}

func (s *Store) recoverSegments() error {
	entries, err := os.ReadDir(s.opt.Directory)
	if err != nil {
		return err
	}
	total, err := s.usage(entries)
	if err != nil {
		return err
	}
	var unresolved []string
	for _, entry := range entries {
		if !segmentName.MatchString(entry.Name()) || !entry.Type().IsRegular() {
			continue
		}
		path := filepath.Join(s.opt.Directory, entry.Name())
		if sealed, ok := readSealed(context.Background(), path); ok {
			s.profileBounds[path] = sealed.boundary
			s.sealed[path] = sealed
		} else {
			unresolved = append(unresolved, path)
		}
	}
	// Reserve room for the largest unresolved checkpoint before touching any
	// of those files. Only already sealed, sidecar-free files may make room.
	var largest int64
	for _, path := range unresolved {
		if _, err := segmentSize(path); err != nil {
			continue
		}
		reserve, err := walReserve(path)
		if err != nil {
			return err
		}
		largest = max(largest, reserve)
	}
	if largest > 0 {
		if err := s.prune(total, largest, false); err != nil {
			return fmt.Errorf("tickstore: recovery reserve unavailable; previous evidence retained: %w", err)
		}
	}
	for _, path := range unresolved {
		if _, err := segmentSize(path); err != nil {
			continue
		}
		reader, err := recoveryReader(path)
		if err != nil {
			return err
		}
		var owner, run string
		var clean, version, count int
		err = reader.QueryRow(`SELECT owner,run_id,clean,schema_version,
		    (SELECT COUNT(*) FROM tickstore_meta) FROM tickstore_meta`).
			Scan(&owner, &run, &clean, &version, &count)
		_ = reader.Close()
		if err != nil || count != 1 || owner != "etape.tickstore" || version != 1 || !validSegmentRun(path, run) {
			// Unknown files count against the budget and remain untouched.
			continue
		}
		reserve, err := walReserve(path)
		if err != nil {
			return err
		}
		if err := s.ensureBudgetFor(reserve, false); err != nil {
			return err
		}
		db, err := openDB(path)
		if err != nil {
			return err
		}
		err = checkpoint(db)
		if err == nil && clean == 0 {
			s.incomplete = true
			if !slices.Contains(s.recovered, run) {
				s.recovered = append(s.recovered, run)
			}
			_, err = db.Exec("UPDATE tickstore_meta SET attribution_incomplete=1")
			if err == nil {
				err = checkpoint(db)
			}
		}
		if err == nil {
			var boundary profileBoundary
			boundary, boundary.incomplete, err = readProfileMetadata(context.Background(), db, path, false)
			if err == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
				boundary.bounds, _ = readExchangeBounds(ctx, db)
				cancel()
				s.profileBounds[path] = boundary
			}
		}
		if err := errors.Join(err, db.Close()); err != nil {
			return err
		}
		if sealed, ok := readSealed(context.Background(), path); ok {
			s.sealed[path] = sealed
		}
	}
	return nil
}

func (s *Store) ensureBudget(growth int64) error { return s.ensureBudgetFor(growth, true) }

func (s *Store) ensureBudgetFor(growth int64, expire bool) error {
	total, err := s.physicalBytes()
	if err != nil {
		return err
	}
	return s.prune(total, growth, expire)
}

func (s *Store) prune(total, growth int64, expire bool) error {
	if growth < 0 || growth > s.opt.MaxBytes {
		return errors.New("tickstore: operation exceeds physical archive budget")
	}
	free, err := s.opt.FreeSpace(s.opt.Directory)
	if err != nil {
		return fmt.Errorf("tickstore: free disk lookup: %w", err)
	}
	shortfall := func() (capBytes int64, diskBytes uint64) {
		capBytes = max(0, total-(s.opt.MaxBytes-growth))
		required := uint64(growth) + s.opt.MinFreeBytes
		if free < required {
			diskBytes = required - free
		}
		return
	}
	now := s.opt.Now().In(session.Loc())
	cutoff := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, session.Loc()).
		AddDate(0, 0, 1-s.opt.RetentionDays).UnixMilli()
	var candidates []string
	var reclaimable uint64
	capBytes, diskBytes := shortfall()
	for path, sealed := range s.sealed {
		if path == s.path || slices.Contains(s.recovered, sealed.run) {
			continue
		}
		if capBytes == 0 && diskBytes == 0 && (!expire || sealed.created >= cutoff) {
			continue
		}
		candidates = append(candidates, path)
		reclaimable += uint64(sealed.info.Size())
	}
	if reclaimable >= max(uint64(capBytes), diskBytes) {
		sort.Slice(candidates, func(i, j int) bool {
			a, b := s.sealed[candidates[i]].created, s.sealed[candidates[j]].created
			if a != b {
				return a < b
			}
			return candidates[i] < candidates[j]
		})
		for _, path := range candidates {
			sealed := s.sealed[path]
			capBytes, diskBytes = shortfall()
			if capBytes == 0 && diskBytes == 0 && (!expire || sealed.created >= cutoff) {
				break
			}
			if !removeSealed(s.opt.Directory, path, sealed) {
				continue
			}
			delete(s.sealed, path)
			delete(s.profileBounds, path)
			s.sealedSnapshot = nil
			s.incomplete = true
			if s.profileSnapshot.Load() != nil {
				s.publishProfileSnapshot()
			}
			total -= sealed.info.Size()
			free, err = s.opt.FreeSpace(s.opt.Directory)
			if err != nil {
				return fmt.Errorf("tickstore: free disk lookup: %w", err)
			}
		}
	}
	capBytes, diskBytes = shortfall()
	if capBytes != 0 || diskBytes != 0 {
		return fmt.Errorf("tickstore: archive cap or free disk reserve reached (need %d more bytes under the cap and %d more bytes free on disk)", capBytes, diskBytes)
	}
	return nil
}
