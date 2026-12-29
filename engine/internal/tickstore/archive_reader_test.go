package tickstore_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/tickstore"
)

func TestArchiveReaderConcurrentRotationAndPruningDoNotLoseRecording(t *testing.T) {
	dir := t.TempDir()
	const ts int64 = 1791540000000
	var now atomic.Int64
	now.Store(ts)
	s, err := tickstore.Open(tickstore.Options{Directory: dir, RetentionDays: 2, MinFreeBytes: 1, FlushInterval: time.Millisecond, Now: func() time.Time { return time.UnixMilli(now.Load()) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeArchive(t, s) })
	reader := tickstore.NewArchiveReader(dir, s)
	ctx, cancel := context.WithCancel(context.Background())
	var workers sync.WaitGroup
	for range 2 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for ctx.Err() == nil {
				_, err := reader.ReadStockSeconds(ctx, "US.TEST", ts, ts+1000)
				if err != nil && !errors.Is(err, tickstore.ErrArchiveBusy) && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
					t.Errorf("concurrent read: %v", err)
					return
				}
			}
		}()
	}
	t.Cleanup(func() { cancel(); workers.Wait() })
	for i := range 8 {
		now.Add(24 * 60 * 60 * 1000)
		row := feed.Recording{Kind: "processing", Symbol: "US.TEST", TimeMs: ts + int64(i), Sequence: int64(i + 1),
			Price: 10, Volume: 10, ProcessingOrdinal: uint64(i + 1),
			Data: map[string]bool{"Accepted": true, "EligibilityStamped": true, "RangeEligible": true, "LastEligible": true, "VolumeEligible": true}}
		if !s.Record(row) {
			t.Fatal("record rejected during reads")
		}
		waitArchive(t, func() bool { return s.Stats().Committed >= uint64(i+1) })
	}
	cancel()
	workers.Wait()
	if stats := s.Stats(); stats.Paused || stats.Lost != [feed.RecordingLaneCount]uint64{} {
		t.Fatalf("maintenance recording: %+v", stats)
	}
	waitArchive(t, func() bool {
		bars, err := reader.ReadStockSeconds(context.Background(), "US.TEST", ts, ts+1000)
		if errors.Is(err, tickstore.ErrArchiveBusy) || errors.Is(err, context.DeadlineExceeded) {
			return false
		}
		if err != nil || len(bars) != 1 || bars[0].V <= 0 || bars[0].V > 20 {
			t.Fatalf("retained one-second candles after pruning: %+v %v", bars, err)
		}
		return true
	})
}
