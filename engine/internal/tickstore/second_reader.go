package tickstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/md"
)

type secondReport struct {
	feed.Tick
	run string
}

type secondSource struct {
	run                 string
	connection, ingress uint64
	index               int32
}

type recordedSecond struct {
	at       int64
	boundary md.SecondBoundary
	run      string
}

// ReadStockSeconds uses accepted reports and any retained anchor and
// continuity evidence for this exchange-time page.
func (r *ProfileReader) ReadStockSeconds(ctx context.Context, symbol string, from, to int64) ([]md.Bar, error) {
	data, err := r.read(ctx, symbol, from, to, true)
	if err != nil {
		return nil, err
	}
	slices.SortStableFunc(data.secondReports, func(a, b secondReport) int {
		if order := strings.Compare(a.run, b.run); order != 0 {
			return order
		}
		switch {
		case a.ProcessingOrdinal < b.ProcessingOrdinal:
			return -1
		case a.ProcessingOrdinal > b.ProcessingOrdinal:
			return 1
		}
		return 0
	})
	seen := make(map[int64]feed.Tick)
	conflicts := make(map[int64]bool)
	unsequenced := make(map[int64]bool)
	ticks := make([]feed.Tick, 0, len(data.secondReports))
	seenRun := make(map[string]bool)
	watermarks := make(map[string]int64)
	for _, report := range data.secondReports {
		t := report.Tick
		source := t.Source
		if direction, ok := data.secondDirections[secondSource{source.Run, source.Connection, source.Ingress, source.Index}]; ok {
			t.Dir = direction
		}
		bucket := t.TsMs / 1000 * 1000
		if t.Seq <= 0 {
			if t.VolumeEligible && t.Volume != 0 {
				unsequenced[bucket] = true
			}
			continue
		}
		if bucket < watermarks[report.run] {
			continue
		}
		watermarks[report.run] = bucket
		seenRun[report.run] = true
		if prior, ok := seen[t.Seq]; ok {
			if prior.TsMs != t.TsMs || prior.Price != t.Price || prior.Volume != t.Volume {
				conflicts[prior.TsMs/1000*1000] = true
				conflicts[t.TsMs/1000*1000] = true
			}
			continue
		}
		seen[t.Seq] = t
		ticks = append(ticks, t)
	}
	canonical := make(map[int64]recordedSecond, len(data.secondBars))
	boundaries := make(map[int64]md.SecondBoundary)
	for _, evidence := range data.secondBars {
		if prior, ok := canonical[evidence.at]; ok && prior.run != evidence.run {
			delete(boundaries, evidence.at)
			canonical[evidence.at] = recordedSecond{}
			continue
		}
		canonical[evidence.at] = evidence
		boundaries[evidence.at] = evidence.boundary
	}
	// Processing order settles lateness inside each run. At a restart,
	// join the surviving unique reports in a second by provider sequence.
	if len(seenRun) > 1 {
		slices.SortStableFunc(ticks, func(a, b feed.Tick) int {
			if a.TsMs/1000 != b.TsMs/1000 {
				return int(a.TsMs/1000 - b.TsMs/1000)
			}
			if a.Seq < b.Seq {
				return -1
			}
			return 1
		})
	}
	bars := md.RecoverSecondBars(symbol, ticks, boundaries)
	bars = slices.DeleteFunc(bars, func(bar md.Bar) bool { return conflicts[bar.BucketMs] })
	// A finalized observation carries the original feed discontinuity
	// decision. A legacy reconstruction, page seam, run change or
	// capture loss supplies no equivalent proof.
	for i := range bars {
		b := &bars[i]
		b.SecondLive = false
		if boundaries[b.BucketMs].TurnoverKnown == nil && (len(data.Reasons) != 1 || unsequenced[b.BucketMs]) {
			b.Turnover, b.TurnoverKnown = 0, false
		}
		previous := recordedSecond{}
		if i > 0 {
			previous = canonical[bars[i-1].BucketMs]
		}
		b.Gap = b.Gap || previous.run == "" || canonical[b.BucketMs].run != previous.run || len(data.Reasons) != 1
	}
	return bars, nil
}

func readSecondChunk(ctx context.Context, db *sql.DB, maxID int64, symbol string, from, to int64, cursor *profileCursor, out *ProfileRead, kind string) (int, error) {
	timeframe := ""
	if kind == "second_boundary" {
		timeframe = "1s"
	}
	rows, err := db.QueryContext(ctx, `SELECT id,time_ms,run_id,connection,ingress,list_index,sequence,price,volume,direction,processing_ordinal,data
	    FROM observations INDEXED BY observation_exchange WHERE kind=? AND symbol=? AND timeframe=? AND time_ms>=? AND time_ms<? AND id<=?
	    AND (time_ms>? OR (time_ms=? AND id>?))
	    ORDER BY time_ms,id LIMIT 1024`, kind, symbol, timeframe, max(from, cursor.Time), to, maxID, cursor.Time, cursor.Time, cursor.ID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var raw string
		var direction int
		tick := feed.Tick{Symbol: symbol}
		source := new(feed.SourceRef)
		if err := rows.Scan(&cursor.ID, &cursor.Time, &source.Run, &source.Connection, &source.Ingress, &source.Index, &tick.Seq, &tick.Price, &tick.Volume, &direction, &tick.ProcessingOrdinal, &raw); err != nil {
			return count, err
		}
		count++
		if kind == "second_boundary" {
			var boundary md.SecondBoundary
			if json.Unmarshal([]byte(raw), &boundary) == nil && boundary.Open > 0 {
				out.secondBars = append(out.secondBars, recordedSecond{cursor.Time, boundary, source.Run})
			}
			continue
		}
		if kind == "print" {
			if len(out.secondDirections) >= md.VolumeProfileMaxPrints {
				return count, md.ErrVolumeProfileTooLarge
			}
			if source.Ingress != 0 {
				out.secondDirections[secondSource{source.Run, source.Connection, source.Ingress, source.Index}] = feed.Direction(direction)
			}
			continue
		}
		var p struct {
			Accepted, EligibilityStamped, RangeEligible, LastEligible, VolumeEligible, SecondLate bool
		}
		if json.Unmarshal([]byte(raw), &p) != nil || !p.Accepted || !p.EligibilityStamped || p.SecondLate {
			continue
		}
		if len(out.secondReports) >= md.VolumeProfileMaxPrints {
			return count, md.ErrVolumeProfileTooLarge
		}
		tick.Source, tick.TsMs, tick.Dir = source, cursor.Time, feed.Direction(direction)
		tick.RangeEligible, tick.LastEligible, tick.VolumeEligible = p.RangeEligible, p.LastEligible, p.VolumeEligible
		out.secondReports = append(out.secondReports, secondReport{Tick: tick, run: source.Run})
	}
	return count, rows.Err()
}
