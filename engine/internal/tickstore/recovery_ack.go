package tickstore

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/earlisreal/eTape/engine/internal/feed"
)

// Commit the gap before making an interrupted segment eligible for retention.
// A crash between those steps can repeat the acknowledgement safely.
func (s *Store) commitRestartGaps() error {
	if len(s.recovered) == 0 {
		return nil
	}
	reported := make(map[string]bool)
	for path := range s.profileBounds {
		if path == s.path {
			continue
		}
		db, err := recoveryReader(path)
		if err != nil {
			continue
		}
		rows, err := db.Query("SELECT data FROM observations WHERE kind='restart_gap'")
		if err == nil {
			for rows.Next() {
				var raw []byte
				var gap struct{ PreviousRun string }
				if rows.Scan(&raw) == nil && json.Unmarshal(raw, &gap) == nil {
					reported[gap.PreviousRun] = true
				}
			}
			_ = rows.Close()
		}
		_ = db.Close()
	}
	var records []encoded
	for _, run := range s.recovered {
		if reported[run] {
			continue
		}
		raw, err := json.Marshal(struct{ PreviousRun, Reason string }{
			run, "previous run did not close cleanly; uncommitted tail unknown",
		})
		if err != nil {
			return err
		}
		records = append(records, encoded{record: feed.Recording{Kind: "restart_gap"}, data: string(raw)})
	}
	if len(records) > 0 {
		// The rows and their index entries are small. Reserve conservatively
		// for the batch plus a second copy during checkpoint.
		bytes := int64(len(records)) * (128 << 10)
		reserve, err := walReserve(s.path)
		if err != nil {
			return err
		}
		if err := s.ensureBudgetFor(2*bytes+reserve, false); err != nil {
			return err
		}
		if err := s.commit(records); err != nil {
			return err
		}
	}
	for path, run := range s.recoveredPaths {
		if err := s.acknowledgeRecovered(path, run); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) acknowledgeRecovered(path, run string) (result error) {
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
	defer func() { result = errors.Join(result, db.Close()) }()
	segment, ok := recoveryMetadata(db, path)
	if !ok || segment.run != run {
		return errors.New("tickstore: interrupted segment changed before acknowledgement")
	}
	_, err = db.Exec(`CREATE TABLE IF NOT EXISTS archive_recovery (run_id TEXT PRIMARY KEY)`)
	if err == nil {
		_, err = db.Exec("INSERT OR IGNORE INTO archive_recovery VALUES (?)", run)
	}
	if err != nil {
		return err
	}
	return checkpoint(db)
}

func (s *Store) releaseRecovered() {
	for path := range s.recoveredPaths {
		if sealed, ok := readSealed(context.Background(), path); ok {
			s.sealed[path] = sealed
			s.profileBounds[path] = sealed.boundary
		}
	}
	s.sealedSnapshot = nil
	s.publishProfileSnapshot()
	s.recovered = nil
	s.recoveredPaths = nil
}
