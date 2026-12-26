package tickstore_test

import (
	"context"
	"testing"

	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/md"
	"github.com/earlisreal/eTape/engine/internal/tickstore"
)

func TestStockSecondHistoryRecoversAcceptedReportsAfterRestart(t *testing.T) {
	dir := t.TempDir()
	store, err := tickstore.Open(tickstore.Options{Directory: dir, MinFreeBytes: 1})
	if err != nil {
		t.Fatal(err)
	}
	const at = int64(1791540000000)
	symbol := "US.TEST"
	accepted := map[string]bool{"Accepted": true, "EligibilityStamped": true, "RangeEligible": true, "LastEligible": true, "VolumeEligible": true}
	for _, row := range []feed.Recording{
		{Kind: "processing", Symbol: symbol, TimeMs: at + 100, Sequence: 9007199254740993, Price: 10, Volume: 100, ProcessingOrdinal: 1, Data: accepted},
		{Kind: "processing", Symbol: symbol, TimeMs: at + 900, Sequence: 9007199254740994, Price: 11, Volume: 200, ProcessingOrdinal: 2, Data: accepted},
		{Kind: "processing", Symbol: symbol, TimeMs: at + 300, Sequence: 9007199254740995, Price: 99, Volume: 99, ProcessingOrdinal: 4, Data: map[string]bool{"Accepted": true, "EligibilityStamped": true, "LastEligible": true, "VolumeEligible": true, "SecondLate": true}},
		{Kind: "processing", Symbol: symbol, TimeMs: at + 2100, Sequence: 9007199254740996, Price: 12, Volume: 17, ProcessingOrdinal: 5, Data: map[string]bool{"Accepted": true, "EligibilityStamped": true, "VolumeEligible": true}},
		{Kind: "second_boundary", Symbol: symbol, Timeframe: "1s", TimeMs: at + 2000, Data: md.SecondBoundary{Open: 11}},
	} {
		if !store.Record(row) {
			t.Fatal("recording rejected")
		}
	}
	closeArchive(t, store)
	bars, err := tickstore.NewProfileReader(dir, nil).ReadStockSeconds(context.Background(), symbol, at, at+3000)
	if err != nil {
		t.Fatal(err)
	}
	if len(bars) != 2 || bars[0].O != 10 || bars[0].C != 11 || bars[0].V != 300 || !bars[0].Gap ||
		bars[1].BucketMs != at+2000 || !bars[1].VolumeOnly || bars[1].C != 11 || bars[1].V != 17 {
		t.Fatalf("unexpected recovered candles: %+v", bars)
	}
}
