package scan

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/config"
	"github.com/earlisreal/eTape/engine/internal/feed/opend"
	snappb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetsecuritysnapshot"
	screen "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotstockscreen"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/store"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

func TestRefreshScannerRechecksStickyRowsAndArmsAnEmptyBoard(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	price, change := 12., 20.
	f := &fakeReq{
		rankResp: rankResp(rankItem{Symbol: "US.ABC", Last: 12, ChangePct: 20}),
		snap: func([]string) (*snappb.Response, error) {
			return snapResp(extendedSnap("ABC", session.PreMarket, price, change, 100)), nil
		},
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, f, pub, clk, nil, nil, nil)
	boardPath := filepath.ToSlash(filepath.Join(t.TempDir(), "scanner.db"))
	db, err := store.Open(store.Options{Path: boardPath})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p.loadScannerBoards(ctx, db)
	registerMoverScanner(t, p, 1, "main", "gainers")
	registerMoverScanner(t, p, 2, "other", "gainers")
	p.pollOnce(ctx, clk.Now())
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.ABC", 20)

	price, change = 10.60, 6
	if err := p.RefreshScanner(1, wsmsg.RefreshScannerArgs{WorkspaceID: "main", PanelID: "scanner-a", RequestID: "r1"}); err != nil {
		t.Fatal(err)
	}
	p.pollOnce(ctx, clk.Now())
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.ABC", 20)
	clk.Advance(3 * time.Second)
	p.pollOnce(ctx, clk.Now())
	result := latestScannerRank(t, pub, "main/scanner-a")
	if len(result.Rows) != 0 || result.RefreshResult == nil || result.RefreshResult.RequestID != "r1" || result.RefreshResult.Error != "" {
		t.Fatalf("expected successful empty refresh, got %+v", result)
	}
	requireScannerChange(t, latestScannerRank(t, pub, "other/scanner-a"), "US.ABC", 6)
	if len(pub.hits) != 0 {
		t.Fatalf("refresh alerted: %+v", pub.hits)
	}
	p.pollOnce(ctx, clk.Now())
	if rank := latestScannerRank(t, pub, "main/scanner-a"); len(rank.Rows) != 0 || len(pub.hits) != 0 {
		t.Fatalf("cached rank resurrected the removed row: rows %+v, hits %+v", rank.Rows, pub.hits)
	}
	db.Flush()
	reopened := New(config.Scan{Enabled: true}, f, pub, clk, nil, nil, nil)
	reopened.loadScannerBoards(ctx, db)
	registerMoverScanner(t, reopened, 1, "main", "gainers")
	reopened.pollOnce(ctx, clk.Now())
	if rank := latestScannerRank(t, pub, "main/scanner-a"); len(rank.Rows) != 0 {
		t.Fatalf("restart restored a removed row: %+v", rank.Rows)
	}

	price, change = 11.2, 12
	f.rankResp = rankResp(rankItem{Symbol: "US.ABC", Last: price, ChangePct: change})
	clk.Advance(3 * time.Second)
	p.pollOnce(ctx, clk.Now())
	if len(pub.hits) != 1 || pub.hits[0].ScannerID != "main/scanner-a" || pub.hits[0].Symbol != "US.ABC" {
		t.Fatalf("expected one hit after empty refresh, got %+v", pub.hits)
	}
}

func TestRefreshScannerKeepsTheBoardOnFailureThenAddsLateMatchesQuietly(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	a := rankItem{Symbol: "US.AAA", Last: 12, ChangePct: 20}
	b := rankItem{Symbol: "US.BBB", Last: 13, ChangePct: 30}
	late := false
	f := &fakeReq{
		rankResp: rankResp(a),
		snap: func([]string) (*snappb.Response, error) {
			original := extendedSnap("AAA", session.PreMarket, 12, 20, 100)
			if late {
				return snapResp(original, extendedSnap("BBB", session.PreMarket, 13, 30, 100)), nil
			}
			return snapResp(original), nil
		},
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, f, pub, clk, nil, nil, nil)
	var history []store.ScannerHistoryHit
	p.recordHistory = func(hits []store.ScannerHistoryHit) { history = append(history, hits...) }
	registerMoverScanner(t, p, 1, "main", "gainers")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p.pollOnce(ctx, clk.Now())
	args := wsmsg.RefreshScannerArgs{WorkspaceID: "main", PanelID: "scanner-a", RequestID: "failed"}
	if err := p.RefreshScanner(1, args); err != nil {
		t.Fatal(err)
	}
	if err := p.RefreshScanner(1, args); err == nil {
		t.Fatal("accepted an overlapping refresh")
	}
	f.rankErr = errors.New("provider offline")
	clk.Advance(5 * time.Second)
	p.pollOnce(ctx, clk.Now())
	waiting := latestScannerRank(t, pub, "main/scanner-a")
	if len(waiting.Rows) != 1 || waiting.RefreshResult != nil {
		t.Fatalf("failed discovery cleared the board or ended the retry interval: %+v", waiting)
	}
	clk.Advance(scannerRefreshTimeout)
	p.pollOnce(ctx, clk.Now())
	failed := latestScannerRank(t, pub, "main/scanner-a")
	if len(failed.Rows) != 1 || failed.RefreshResult == nil || failed.RefreshResult.Error == "" {
		t.Fatalf("expected a retryable error and the original board, got %+v", failed)
	}

	f.rankErr = nil
	f.rankResp = rankResp(a, b)
	args.RequestID = "retry"
	if err := p.RefreshScanner(1, args); err != nil {
		t.Fatal(err)
	}
	clk.Advance(3 * time.Second)
	p.pollOnce(ctx, clk.Now())
	partial := latestScannerRank(t, pub, "main/scanner-a")
	if len(partial.Rows) != 1 || partial.Rows[0].Symbol != a.Symbol || partial.RefreshResult == nil ||
		partial.RefreshResult.RequestID != "retry" || partial.RefreshResult.Error != "" {
		t.Fatalf("expected the confirmed match to replace the board, got %+v", partial)
	}
	late = true
	clk.Advance(3 * time.Second)
	p.pollOnce(ctx, clk.Now())
	requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), b.Symbol, 30)
	if len(pub.hits) != 0 || len(history) != 0 {
		t.Fatalf("quiet rebuild emitted hits %+v or history %+v", pub.hits, history)
	}
}

func TestRefreshScannerRechecksOffRankRowsInVolumeModes(t *testing.T) {
	for _, mode := range []string{"most_active", "session_volume"} {
		t.Run(mode, func(t *testing.T) {
			clk := clock.NewFake(et(2026, 7, 8, 8, 0))
			inRank := true
			volume := int64(1000)
			f := &fakeReq{
				rankResp: rankResp(rankItem{Symbol: "US.OLD", Last: 12, ChangePct: 20, Volume: volume}),
				snap: func([]string) (*snappb.Response, error) {
					return snapResp(extendedSnap("OLD", session.PreMarket, 12, 20, volume)), nil
				},
			}
			request := requesterFunc(func(ctx context.Context, id uint32, req proto.Message) (opend.Frame, error) {
				if id != opend.ProtoQotGetStockScreen {
					return f.Request(ctx, id, req)
				}
				response := &screen.Response{RetType: proto.Int32(0), S2C: &screen.S2C{}}
				if inRank {
					field := req.(*screen.Request).GetC2S().GetSort().GetSimpleProperty().GetName()
					response.S2C.DataList = []*screen.StockScreenItem{{Results: []*screen.RspItemResult{
						{BasicPropertyResult: &screen.ResultPropertyBasic{Property: &screen.PropertyBasic{Name: proto.Int32(1101)}, Sval: proto.String("OLD")}},
						{SimplePropertyResult: &screen.ResultPropertySimple{Property: &screen.PropertySimple{Name: proto.Int32(field)}, Ival: proto.Int64(volume)}},
					}}}
				}
				return frameOf(response), nil
			})
			pub := &capturePub{}
			p := New(config.Scan{Enabled: true}, request, pub, clk, nil, nil, nil)
			filters := p.Filters()
			filters.Mode, filters.MinSessionVolume = mode, 500
			if err := p.SetScannerWorkspace(1, wsmsg.SetScannerWorkspaceArgs{
				WorkspaceID: "main", Panels: []wsmsg.ScannerPanelSettings{{PanelID: "scanner-a", Filters: filters}},
			}); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			p.pollOnce(ctx, clk.Now())
			requireScannerChange(t, latestScannerRank(t, pub, "main/scanner-a"), "US.OLD", 20)

			inRank = false
			f.rankResp = rankResp()
			refresh := func(id string) wsmsg.ScannerRankPayload {
				t.Helper()
				if err := p.RefreshScanner(1, wsmsg.RefreshScannerArgs{WorkspaceID: "main", PanelID: "scanner-a", RequestID: id}); err != nil {
					t.Fatal(err)
				}
				clk.Advance(6 * time.Second)
				p.pollOnce(ctx, clk.Now())
				rank := latestScannerRank(t, pub, "main/scanner-a")
				if rank.RefreshResult == nil || rank.RefreshResult.RequestID != id || rank.RefreshResult.Error != "" {
					t.Fatalf("expected successful refresh %s, got %+v", id, rank)
				}
				return rank
			}
			requireScannerChange(t, refresh("keep"), "US.OLD", 20)
			volume = 300
			if rank := refresh("drop"); len(rank.Rows) != 0 {
				t.Fatalf("refresh retained an off-rank row below the volume floor: %+v", rank.Rows)
			}
		})
	}
}

func TestRefreshScannerWaitsForARegularQuoteAfterTheOpen(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 9, 29))
	price, observedAt := 12., clk.Now()
	row := rankItem{Symbol: "US.ABC", Last: price, ChangePct: 20}
	f := &fakeReq{
		rankResp: rankResp(row), topMoversRsp: topResp(row),
		snap: func([]string) (*snappb.Response, error) {
			snapshot := extendedSnap("ABC", session.PreMarket, 12, 20, 100)
			snapshot.Basic.CurPrice = proto.Float64(price)
			snapshot.Basic.LastClosePrice = proto.Float64(10)
			snapshot.Basic.UpdateTimestamp = proto.Float64(float64(observedAt.Unix()))
			return snapResp(snapshot), nil
		},
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, f, pub, clk, nil, nil, nil)
	registerMoverScanner(t, p, 1, "main", "gainers")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p.pollOnce(ctx, clk.Now())
	clk.Advance(time.Minute)
	if err := p.RefreshScanner(1, wsmsg.RefreshScannerArgs{WorkspaceID: "main", PanelID: "scanner-a", RequestID: "at-open"}); err != nil {
		t.Fatal(err)
	}
	clk.Advance(3 * time.Second)
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	waiting := latestScannerRank(t, pub, "main/scanner-a")
	if waiting.RefreshResult != nil {
		t.Fatalf("pre-open quote completed a regular-hours refresh: %+v", waiting)
	}
	requireScannerChange(t, waiting, row.Symbol, 20)

	clk.Advance(3 * time.Second)
	price, observedAt = 10.60, clk.Now()
	p.pollOnce(ctx, clk.Now())
	p.earlierRankWG.Wait()
	result := latestScannerRank(t, pub, "main/scanner-a")
	if result.RefreshResult == nil || result.RefreshResult.Error != "" || len(result.Rows) != 0 || len(pub.hits) != 0 {
		t.Fatalf("expected a quiet empty result from the regular quote, got %+v", result)
	}
}
