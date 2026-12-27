package tickstore

import (
	"context"
	"database/sql"
	"fmt"
)

// Exchange bounds describe committed observations needed by the archive readers.
// Zero From means no matching data when Known is true.
type exchangeBounds struct {
	From, Through int64
	Gap, Known    bool
}

func (b exchangeBounds) covers(from, to int64) bool {
	return !b.Known || (b.From != 0 && b.Through >= from && b.From < to)
}

func (b *exchangeBounds) observe(kind string, ms int64) {
	switch kind {
	case "print", "processing", "second_boundary":
		if ms <= 0 {
			return
		}
		if b.From == 0 {
			b.From = ms
		}
		b.From = min(b.From, ms)
		b.Through = max(b.Through, ms)
	case "capture_gap", "decode_gap", "request_gap", "transport_gap", "restart_gap":
		b.Gap = true
	}
}

const summarySchema = `
CREATE TABLE archive_summary (
 from_ms INTEGER NOT NULL, through_ms INTEGER NOT NULL, gap INTEGER NOT NULL, last_id INTEGER NOT NULL);
INSERT INTO archive_summary VALUES (0,0,0,0);
`

func readExchangeBounds(ctx context.Context, db *sql.DB) (exchangeBounds, error) {
	var b exchangeBounds
	var present bool
	err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='archive_summary')").Scan(&present)
	if err != nil {
		return b, err
	}
	if present {
		var lastID, actualID int64
		err = db.QueryRowContext(ctx, "SELECT from_ms,through_ms,gap,last_id,(SELECT COALESCE(MAX(id),0) FROM observations) FROM archive_summary").
			Scan(&b.From, &b.Through, &b.Gap, &lastID, &actualID)
		if err != nil {
			return exchangeBounds{}, err
		}
		if lastID != actualID || b.From < 0 || b.Through < b.From || (b.From == 0 && b.Through != 0) {
			return exchangeBounds{}, fmt.Errorf("invalid exchange bounds")
		}
	} else {
		// Older files have no summary. Use the covering index for the three
		// relevant kinds and keep gaps independent of exchange time.
		err = db.QueryRowContext(ctx, `SELECT COALESCE(MIN(time_ms),0),COALESCE(MAX(time_ms),0)
			FROM observations WHERE kind IN ('print','processing','second_boundary') AND time_ms>0`).
			Scan(&b.From, &b.Through)
		if err != nil {
			return exchangeBounds{}, err
		}
		err = db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM observations
			WHERE kind IN ('capture_gap','decode_gap','request_gap','transport_gap','restart_gap'))`).Scan(&b.Gap)
		if err != nil {
			return exchangeBounds{}, err
		}
	}
	b.Known = true
	return b, nil
}
