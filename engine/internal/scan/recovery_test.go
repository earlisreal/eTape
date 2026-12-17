package scan

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/config"
	"github.com/earlisreal/eTape/engine/internal/feed/opend"
	qotcommon "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotcommon"
	snappb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetsecuritysnapshot"
	ahpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetusafterhoursrank"
	onpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetusovernightrank"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/store"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

func registerMoverScanner(t *testing.T, p *Poller, connID uint64, workspace, mode string) {
	t.Helper()
	filters := p.Filters()
	filters.Mode, filters.MinChangePct = mode, 10
	if err := p.SetScannerWorkspace(connID, wsmsg.SetScannerWorkspaceArgs{
		WorkspaceID: workspace, Panels: []wsmsg.ScannerPanelSettings{{PanelID: "scanner-a", Filters: filters}},
	}); err != nil {
		t.Fatal(err)
	}
}

func latestScannerRank(t *testing.T, pub *capturePub, scannerID string) wsmsg.ScannerRankPayload {
	t.Helper()
	for i := len(pub.ranks) - 1; i >= 0; i-- {
		if pub.ranks[i].ScannerID == scannerID {
			return pub.ranks[i]
		}
	}
	t.Fatalf("no rows published for %s", scannerID)
	return wsmsg.ScannerRankPayload{}
}

func requireScannerChange(t *testing.T, rank wsmsg.ScannerRankPayload, symbol string, want float64) {
	t.Helper()
	for _, row := range rank.Rows {
		if row.Symbol == symbol && row.ChangePct != nil && math.Abs(*row.ChangePct-want) < 0.0001 {
			return
		}
	}
	t.Fatalf("%s: expected %s at %g%%, got %+v", rank.ScannerID, symbol, want, rank.Rows)
}

func TestManagedScannerHandoffKeepsPriorMoveAndWaitsForNewAdmissions(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 9, 29))
	prior := clk.Now()
	early := rankItem{Symbol: "US.MOVER", Last: 13, ChangePct: 30}
	price, observed := 10., prior
	fr := &fakeReq{
		rankResp: rankResp(early), topMoversRsp: topResp(early),
		overnightRsp: &onpb.Response{RetType: proto.Int32(0)},
		afterHrsRsp:  &ahpb.Response{RetType: proto.Int32(0)},
		snap: func([]string) (*snappb.Response, error) {
			s := marketSnap("MOVER", 1_000_000, price, 10, 1000)
			s.Basic.UpdateTimestamp = proto.Float64(float64(observed.Unix()))
			return snapResp(s), nil
		},
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	registerMoverScanner(t, p, 1, "main", "gainers")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p.pollOnce(ctx, clk.Now())
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.MOVER", 30)

	clk.Advance(time.Minute)
	registerMoverScanner(t, p, 2, "other", "gainers")
	// The current rank displays +30%, but the last verified regular price is
	// from before today's open. A second panel must not inherit the old move.
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	if fr.preCalls != 2 {
		t.Fatalf("partially observed premarket must still recover at the open, calls = %d", fr.preCalls)
	}
	rth := latestScannerRank(t, pub, "main/scanner-a")
	requireScannerChange(t, rth, "US.MOVER", 30)
	if rth.Session != "rth" || rth.SessionAt == "" || len(latestScannerRank(t, pub, "other/scanner-a").Rows) != 0 {
		t.Fatalf("stale opening price changed the selected session or seeded a new board: %+v", rth)
	}

	clk.Advance(3 * time.Second)
	price, observed = 10.20, clk.Now()
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.MOVER", 2)
	if rank := latestScannerRank(t, pub, "other/scanner-a"); len(rank.Rows) != 0 {
		t.Fatalf("a new board admitted a mover below the live filter: %+v", rank.Rows)
	}
}

func TestManagedSnapshotBatchPrioritizesLiveRanksWithinExistingBudget(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	var batches [][]string
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		batches = append(batches, codes)
		return snapResp(), nil
	}}
	p := New(config.Scan{}, fr, &capturePub{}, clk, nil, nil, nil)
	candidates := map[string]rankItem{"US.LIVE": {Symbol: "US.LIVE"}}
	for i := range 450 {
		symbol := fmt.Sprintf("US.EARLIER%03d", i)
		candidates[symbol] = rankItem{Symbol: symbol}
	}
	priority := map[string]bool{"US.LIVE": true}
	refresh := func() {
		p.refreshPanelSnapshots(context.Background(), session.RTH, candidates, priority, 0, nil)
	}
	refresh()
	refresh()
	if len(batches) != 1 || len(batches[0]) != 400 || !slices.Contains(batches[0], "LIVE") {
		t.Fatalf("live candidate missed its first bounded batch: %v snapshot calls", len(batches))
	}
	clk.Advance(scannerRankCadence)
	refresh()
	if len(batches) != 2 || len(batches[1]) != 400 ||
		!slices.Contains(batches[1], "LIVE") || !slices.Contains(batches[1], "EARLIER449") {
		t.Fatalf("second snapshot must keep the live name and rotate earlier candidates: %d snapshot calls", len(batches))
	}
}

func TestEarlierRankRecoverySharesPagesAndUsesLiveFilter(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	early := func(code string, price float64) rankItem {
		return rankItem{Symbol: "US." + code, Last: price, ChangePct: 30}
	}
	fr := &fakeReq{
		rankResp:     rankResp(early("PRE", 13), early("FADED", 13), early("STALE", 26)),
		topMoversRsp: topResp(rankItem{Symbol: "US.REGULAR", Last: 12, ChangePct: 20}),
		overnightRsp: &onpb.Response{RetType: proto.Int32(0), S2C: &onpb.S2C{DataList: []*onpb.OvernightRankItem{
			{Security: usSec("NIGHT"), OvernightPrice: proto.Float64(13), OvernightChangeRatio: proto.Float64(30)},
		}}},
		afterHrsRsp: &ahpb.Response{RetType: proto.Int32(0), S2C: &ahpb.S2C{DataList: []*ahpb.AfterHoursRankItem{
			{Security: usSec("POST"), AfterHoursPrice: proto.Float64(13), AfterHoursChangeRatio: proto.Float64(30)},
		}}},
		snap: func(codes []string) (*snappb.Response, error) {
			if len(codes) > snapshotChunkSize {
				t.Errorf("snapshot overflow: %d codes", len(codes))
			}
			var snaps []*snappb.Snapshot
			for _, code := range codes {
				price := 15.
				switch code {
				case "FADED":
					price = 10.20
				case "REGULAR":
					price = 12
				}
				extended := &qotcommon.PreAfterMarketData{Price: proto.Float64(13)}
				s := marketSnap(code, 1_000_000, price, 10, 1000)
				s.Basic.UpdateTimestamp = proto.Float64(float64(clk.Now().Unix()))
				s.Basic.PreMarket, s.Basic.AfterMarket, s.Basic.Overnight = extended, extended, extended
				snaps = append(snaps, s)
			}
			return snapResp(snaps...), nil
		},
	}
	calls := make(map[uint32]int)
	request := requesterFunc(func(ctx context.Context, id uint32, req proto.Message) (opend.Frame, error) {
		calls[id]++
		return fr.Request(ctx, id, req)
	})
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, request, pub, clk, nil, nil, nil)
	registerMoverScanner(t, p, 1, "main", "gainers")
	registerMoverScanner(t, p, 2, "other", "gainers")
	registerMoverScanner(t, p, 3, "loss", "losers")
	var history []store.ScannerHistoryHit
	p.recordHistory = func(hits []store.ScannerHistoryHit) { history = append(history, hits...) }
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	poll := func() {
		p.pollOnce(ctx, clk.Now())
		p.earlierRankWG.Wait()
		clk.Advance(3 * time.Second)
	}
	poll()
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.REGULAR", 20)
	for range 8 {
		poll()
	}
	for _, workspace := range []string{"main", "other"} {
		rank := latestScannerRank(t, pub, workspace+"/scanner-a")
		for _, symbol := range []string{"US.PRE", "US.NIGHT", "US.POST"} {
			requireScannerChange(t, rank, symbol, 50)
			if !slices.Contains(rank.QuietSymbols, symbol) {
				t.Fatalf("%s lost its quiet admission on refresh", symbol)
			}
		}
		if len(rank.Rows) != 4 {
			t.Fatalf("faded or stale candidate reached the board: %+v", rank.Rows)
		}
	}
	if len(history) != 0 {
		t.Fatalf("early seeds generated History hits: %+v", history)
	}

	filters := p.Filters()
	for _, minimum := range []float64{40, 20, 40} {
		filters.MinChangePct = minimum
		if err := p.SetPanelFilters("main", "scanner-a", filters); err != nil {
			t.Fatal(err)
		}
		poll()
	}
	if rank := latestScannerRank(t, pub, "main/scanner-a"); len(rank.Rows) != 3 {
		t.Fatalf("filter rebuild must use live percentages: %+v", rank.Rows)
	}
	for _, id := range []uint32{opend.ProtoQotGetUSPreMarketRank, opend.ProtoQotGetUSAfterHoursRank, opend.ProtoQotGetUSOvernightRank} {
		if calls[id] != 2 {
			t.Fatalf("rank %d calls = %d, want once for each direction despite additional panels and resets", id, calls[id])
		}
	}
}

func TestEarlierRankFailureBacksOffWithoutStoppingLivePoll(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	fr := &fakeReq{
		topMoversRsp: topResp(rankItem{Symbol: "US.REGULAR", Last: 12, ChangePct: 20}),
		overnightRsp: &onpb.Response{RetType: proto.Int32(0)},
		snap: func([]string) (*snappb.Response, error) {
			item := marketSnap("REGULAR", 1_000_000, 12, 10, 1000)
			item.Basic.UpdateTimestamp = proto.Float64(float64(clk.Now().Unix()))
			return snapResp(item), nil
		},
	}
	requests := make(chan struct{}, 4)
	unblock := make(chan struct{})
	request := requesterFunc(func(ctx context.Context, id uint32, req proto.Message) (opend.Frame, error) {
		if id == opend.ProtoQotGetUSPreMarketRank {
			requests <- struct{}{}
			select {
			case <-unblock:
				return opend.Frame{}, errors.New("frequency limit")
			case <-ctx.Done():
				return opend.Frame{}, ctx.Err()
			}
		}
		return fr.Request(ctx, id, req)
	})
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, request, pub, clk, nil, nil, nil)
	registerMoverScanner(t, p, 1, "main", "gainers")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		p.pollOnce(ctx, clk.Now())
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("inactive rank blocked live Scanner publication")
	}
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.REGULAR", 20)
	close(unblock)
	p.earlierRankWG.Wait()
	clk.Advance(30 * time.Second)
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	if len(requests) != 1 || fr.topCalls < 2 {
		t.Fatalf("recovery retried before cooldown or stalled RTH: recovery=%d RTH=%d", len(requests), fr.topCalls)
	}
	clk.Advance(2 * time.Second)
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	clk.Advance(time.Minute)
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	if len(requests) != 2 {
		t.Fatalf("failed source used %d attempts, want exactly two", len(requests))
	}
}

func TestScannerRestoresSameCycleBoardAcrossRestartAndClose(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 9, 29))
	path := filepath.ToSlash(filepath.Join(t.TempDir(), "scanner.db"))
	db, err := store.Open(store.Options{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	fr := &fakeReq{
		rankResp:     rankResp(rankItem{Symbol: "US.MOVER", Last: 13, ChangePct: 30}),
		topMoversRsp: topResp(), afterHrsRsp: &ahpb.Response{RetType: proto.Int32(0)},
		overnightRsp: &onpb.Response{RetType: proto.Int32(0)},
		snap: func([]string) (*snappb.Response, error) {
			item := marketSnap("MOVER", 1_000_000, 10.20, 10, 1000)
			item.Basic.UpdateTimestamp = proto.Float64(float64(clk.Now().Unix()))
			return snapResp(item), nil
		},
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	registerMoverScanner(t, p, 1, "main", "gainers")
	p.loadScannerBoards(ctx, db)
	p.pollOnce(ctx, clk.Now())
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.MOVER", 30)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	clk.Advance(time.Minute)
	db, err = store.Open(store.Options{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	p = New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	registerMoverScanner(t, p, 1, "main", "gainers")
	p.loadScannerBoards(ctx, db)
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.MOVER", 2)

	p.ReleaseScannerConnection(1)
	calls := fr.snapCalls
	p.pollOnce(ctx, clk.Now())
	if fr.snapCalls != calls {
		t.Fatal("closed Scanner continued refreshing its saved board")
	}
	registerMoverScanner(t, p, 2, "main", "gainers")
	clk.Advance(3 * time.Second)
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.MOVER", 2)

	clk.Advance(6*time.Hour + 30*time.Minute)
	p.pollOnce(ctx, clk.Now())
	if rank := latestScannerRank(t, pub, "main/scanner-a"); len(rank.Rows) != 0 || rank.Session != "afterhours" {
		t.Fatalf("board leaked into the next trading cycle: %+v", rank)
	}
}
