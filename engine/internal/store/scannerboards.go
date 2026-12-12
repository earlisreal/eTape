package store

import "context"

type scannerBoardOp pendingWrite

func (o scannerBoardOp) render() []pendingWrite { return []pendingWrite{pendingWrite(o)} }

// ScannerBoards reads the saved board of each Scanner in the given cycle.
func (s *Store) ScannerBoards(ctx context.Context, cycleMs int64) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT scanner_id, payload FROM scanner_boards WHERE cycle_ms = ?", cycleMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	boards := make(map[string]string)
	for rows.Next() {
		var id, payload string
		if err := rows.Scan(&id, &payload); err != nil {
			return nil, err
		}
		boards[id] = payload
	}
	return boards, rows.Err()
}

// QueueScannerBoard can defer a write to the next poll when the writer is full.
func (s *Store) QueueScannerBoard(id string, cycleMs int64, payload string) bool {
	op := scannerBoardOp{query: "INSERT INTO scanner_boards(scanner_id, cycle_ms, payload) VALUES (?, ?, ?) " +
		"ON CONFLICT(scanner_id) DO UPDATE SET cycle_ms=excluded.cycle_ms, payload=excluded.payload " +
		"WHERE scanner_boards.cycle_ms <= excluded.cycle_ms", args: []any{id, cycleMs, payload}}
	select {
	case s.writes <- op:
		return true
	default:
		return false
	}
}

func (s *Store) DeleteScannerBoard(id string) {
	s.writes <- scannerBoardOp{query: "DELETE FROM scanner_boards WHERE scanner_id = ?", args: []any{id}}
}

func (s *Store) PruneScannerBoards(cycleMs int64) {
	s.writes <- scannerBoardOp{query: "DELETE FROM scanner_boards WHERE cycle_ms < ?", args: []any{cycleMs}}
}
