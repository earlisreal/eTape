package scan

import (
	"context"
	"fmt"
	"math"
	"reflect"
	"sort"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/config"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/feed/opend"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/ssr"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"

	qotcommon "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotcommon"
	snappb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetsecuritysnapshot"
	shortpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetshortinterest"
	staticpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetstaticinfo"
	tmrpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgettopmoversrank"
	ahpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetusafterhoursrank"
	onpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetusovernightrank"
	rankpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetuspremarketrank"
	filterpb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotstockfilter"
)

func TestRankRowsThresholds(t *testing.T) {
	cfg := config.Scan{MinChangePct: 5, MaxFloatShares: 50_000_000, MinVolume: 100_000}
	floats := map[string]floatEntry{"US.LOWF": {shares: 20_000_000}, "US.BIGF": {shares: 500_000_000}}
	items := []rankItem{
		{Symbol: "US.LOWF", ChangePct: 12.5, Last: 4.2, Volume: 300_000}, // passes
		{Symbol: "US.BIGF", ChangePct: 20.0, Last: 8.0, Volume: 900_000}, // fails float cap
		{Symbol: "US.THIN", ChangePct: 30.0, Last: 1.0, Volume: 5_000},   // fails volume floor
		{Symbol: "US.FLAT", ChangePct: 1.0, Last: 2.0, Volume: 500_000},  // fails change threshold
	}
	rows := rankRows(items, floats, cfg)
	if len(rows) != 1 || rows[0].Symbol != "US.LOWF" {
		t.Fatalf("only US.LOWF should pass all thresholds, got %+v", rows)
	}
	if rows[0].FloatShares == nil || *rows[0].FloatShares != 20_000_000 {
		t.Fatalf("float should be actual shares from cache: %+v", rows[0])
	}
	if rows[0].ChangePct == nil || *rows[0].ChangePct != 12.5 {
		t.Fatalf("changePct wrong: %+v", rows[0])
	}
}

func TestRankRowsUsesSnapshotDailyMetrics(t *testing.T) {
	dailyVolume := int64(80)
	dailyTurnover := 5.0
	item := rankItem{Symbol: "US.DAILY", Volume: 9_999, Turnover: func() *float64 { v := 9_000.0; return &v }(), dailyRequired: true, dailyVolume: &dailyVolume, dailyTurnover: &dailyTurnover}
	rows := rankRowsFiltered([]rankItem{item}, nil, Defaults(config.Scan{}))
	if len(rows) != 1 || rows[0].Volume == nil || *rows[0].Volume != dailyVolume || rows[0].Turnover == nil || *rows[0].Turnover != dailyTurnover {
		t.Fatalf("snapshot metrics not projected: %+v", rows)
	}
	f := Defaults(config.Scan{})
	f.MinVolume = 81
	if got := rankRowsFiltered([]rankItem{item}, nil, f); len(got) != 0 {
		t.Fatalf("daily volume threshold used rank volume: %+v", got)
	}
	item.dailyVolume = nil
	if got := rankRowsFiltered([]rankItem{item}, nil, Defaults(config.Scan{})); len(got) != 1 || got[0].Volume != nil {
		t.Fatalf("unavailable daily volume should remain visible as null: %+v", got)
	}
}

func TestRankRowsTurnoverFilter(t *testing.T) {
	zero, low, exact := 0.0, 999_999.0, 1_000_000.0
	items := []rankItem{
		{Symbol: "US.ZERO", Turnover: &zero},
		{Symbol: "US.LOW", Turnover: &low},
		{Symbol: "US.EXACT", Turnover: &exact},
		{Symbol: "US.NONE"},
	}
	f := Defaults(config.Scan{})
	f.MinTurnover = 1_000_000
	got := rankRowsFiltered(items, nil, f)
	if len(got) != 1 || got[0].Symbol != "US.EXACT" || got[0].Turnover == nil || *got[0].Turnover != exact {
		t.Fatalf("turnover threshold got %+v", got)
	}
	f.MinTurnover = 0
	got = rankRowsFiltered(items, nil, f)
	if len(got) != len(items) || got[0].Turnover == nil || *got[0].Turnover != 0 {
		t.Fatalf("zero/off turnover got %+v", got)
	}
	for _, value := range []float64{-1, math.NaN(), math.Inf(1)} {
		v := value
		f.MinTurnover = 1
		if got := rankRowsFiltered([]rankItem{{Symbol: "US.BAD", Turnover: &v}}, nil, f); len(got) != 0 {
			t.Fatalf("invalid turnover %v admitted: %+v", value, got)
		}
	}
}

func TestRankRowsSessionVolumeFilter(t *testing.T) {
	zero, low, exact := int64(0), int64(99), int64(100)
	items := []rankItem{
		{Symbol: "US.ZERO", sessionVolume: &zero},
		{Symbol: "US.LOW", sessionVolume: &low},
		{Symbol: "US.EXACT", sessionVolume: &exact},
		{Symbol: "US.NONE"},
	}
	f := Defaults(config.Scan{})
	f.MinSessionVolume = 100
	got := rankRowsFiltered(items, nil, f)
	if len(got) != 1 || got[0].Symbol != "US.EXACT" || got[0].SessionVolume == nil || *got[0].SessionVolume != exact {
		t.Fatalf("session volume threshold got %+v", got)
	}
	f.MinSessionVolume = 0
	got = rankRowsFiltered(items, nil, f)
	if len(got) != len(items) || got[0].SessionVolume == nil || *got[0].SessionVolume != zero {
		t.Fatalf("zero/off session volume got %+v", got)
	}
	for _, value := range []float64{-1, math.NaN(), math.Inf(1)} {
		f.MinSessionVolume = value
		if err := ValidateFilters(f); err == nil {
			t.Fatalf("invalid minimum session volume %v was accepted", value)
		}
	}
}

func TestMostActiveIgnoresChangeThreshold(t *testing.T) {
	f := Defaults(config.Scan{})
	f.Mode, f.MinChangePct, f.MinVolume = "most_active", 50, 100
	rows := rankRowsFiltered([]rankItem{{Symbol: "US.A", ChangePct: 1, Volume: 101}, {Symbol: "US.B", ChangePct: 99, Volume: 99}}, nil, f)
	if len(rows) != 1 || rows[0].Symbol != "US.A" {
		t.Fatalf("got %+v", rows)
	}
}

func TestRelativeVolumeFilter(t *testing.T) {
	ratio := func(v float64) *float64 { return &v }
	items := []rankItem{
		{Symbol: "US.EQ", RelativeVolume: ratio(2)},
		{Symbol: "US.LOW", RelativeVolume: ratio(1.99)},
		{Symbol: "US.UNKNOWN"},
	}
	f := Defaults(config.Scan{})
	f.MinRelativeVolume = 2
	rows := rankRowsFiltered(items, nil, f)
	if len(rows) != 1 || rows[0].Symbol != "US.EQ" {
		t.Fatalf("equality-boundary filter got %+v", rows)
	}
	f.MinRelativeVolume = 0
	if got := rankRowsFiltered(items, nil, f); len(got) != len(items) {
		t.Fatalf("ratio filter off dropped rows: %+v", got)
	}
	for _, value := range []float64{-1, math.NaN(), math.Inf(1)} {
		f.MinRelativeVolume = value
		if err := ValidateFilters(f); err == nil {
			t.Fatalf("invalid minimum ratio %v was accepted", value)
		}
		f.MinTurnover = value
		if err := ValidateFilters(f); err == nil {
			t.Fatalf("invalid turnover floor %v was accepted", value)
		}
	}
}

func TestPriceFilter(t *testing.T) {
	items := []rankItem{
		{Symbol: "US.BELOW", Last: 0.99},
		{Symbol: "US.MIN", Last: 1},
		{Symbol: "US.MID", Last: 5.25},
		{Symbol: "US.MAX", Last: 10},
		{Symbol: "US.ABOVE", Last: 10.01},
		{Symbol: "US.ZERO", Last: 0},
		{Symbol: "US.NAN", Last: math.NaN()},
		{Symbol: "US.INF", Last: math.Inf(1)},
	}
	f := Defaults(config.Scan{})
	f.MinPrice, f.MaxPrice = 1, 10
	got := rankRowsFiltered(items, nil, f)
	if symbols := scannerSymbols(got); !reflect.DeepEqual(symbols, []string{"US.MIN", "US.MID", "US.MAX"}) {
		t.Fatalf("price range got %v", symbols)
	}
	f.MinPrice, f.MaxPrice = 0, 0
	if got := rankRowsFiltered(items, nil, f); len(got) != len(items) {
		t.Fatalf("off price bounds changed eligibility: got %d rows", len(got))
	}
	f.MinPrice, f.MaxPrice = 5, 0
	if symbols := scannerSymbols(rankRowsFiltered(items, nil, f)); !reflect.DeepEqual(symbols, []string{"US.MID", "US.MAX", "US.ABOVE"}) {
		t.Fatalf("minimum-only price filter got %v", symbols)
	}
	f.MinPrice, f.MaxPrice = 0, 5.25
	if symbols := scannerSymbols(rankRowsFiltered(items, nil, f)); !reflect.DeepEqual(symbols, []string{"US.BELOW", "US.MIN", "US.MID"}) {
		t.Fatalf("maximum-only price filter got %v", symbols)
	}
}

func TestValidatePriceFilters(t *testing.T) {
	base := Defaults(config.Scan{})
	for name, mutate := range map[string]func(*wsmsg.ScannerFilters){
		"negative minimum":            func(f *wsmsg.ScannerFilters) { f.MinPrice = -1 },
		"negative maximum":            func(f *wsmsg.ScannerFilters) { f.MaxPrice = -1 },
		"nan minimum":                 func(f *wsmsg.ScannerFilters) { f.MinPrice = math.NaN() },
		"infinite maximum":            func(f *wsmsg.ScannerFilters) { f.MaxPrice = math.Inf(1) },
		"invalid session volume unit": func(f *wsmsg.ScannerFilters) { f.SessionVolumeUnit = "" },
		"reversed range":              func(f *wsmsg.ScannerFilters) { f.MinPrice, f.MaxPrice = 10, 5 },
	} {
		t.Run(name, func(t *testing.T) {
			f := base
			mutate(&f)
			if err := ValidateFilters(f); err == nil {
				t.Fatalf("ValidateFilters accepted %+v", f)
			}
		})
	}
	for _, f := range []wsmsg.ScannerFilters{
		base,
		func() wsmsg.ScannerFilters { f := base; f.MinPrice = 1; return f }(),
		func() wsmsg.ScannerFilters { f := base; f.MaxPrice = 10; return f }(),
		func() wsmsg.ScannerFilters { f := base; f.MinPrice, f.MaxPrice = 1, 10; return f }(),
	} {
		if err := ValidateFilters(f); err != nil {
			t.Fatalf("ValidateFilters rejected valid bounds %+v: %v", f, err)
		}
	}
}

func TestSameFiltersIncludesPriceBounds(t *testing.T) {
	a := Defaults(config.Scan{})
	b := a
	if !sameFilters(a, b) {
		t.Fatal("identical filters differ")
	}
	b.MinPrice = 1
	if sameFilters(a, b) {
		t.Fatal("minimum price change was ignored")
	}
	b = a
	b.MaxPrice = 10
	if sameFilters(a, b) {
		t.Fatal("maximum price change was ignored")
	}
}

func TestSameFiltersIncludesSessionVolume(t *testing.T) {
	a := Defaults(config.Scan{})
	b := a
	if !sameFilters(a, b) {
		t.Fatal("identical filters differ")
	}
	b.MinSessionVolume = 1
	if sameFilters(a, b) {
		t.Fatal("session volume change was ignored")
	}
	b = a
	b.SessionVolumeUnit = "M"
	if sameFilters(a, b) {
		t.Fatal("session volume unit change was ignored")
	}
}

func scannerSymbols(rows []wsmsg.ScannerRow) []string {
	got := make([]string, 0, len(rows))
	for _, row := range rows {
		got = append(got, row.Symbol)
	}
	return got
}

type requesterFunc func(context.Context, uint32, proto.Message) (opend.Frame, error)

func (f requesterFunc) Request(ctx context.Context, id uint32, req proto.Message) (opend.Frame, error) {
	return f(ctx, id, req)
}

func TestMostActiveExtendedMergesDeduplicatesAndSorts(t *testing.T) {
	call := 0
	r := requesterFunc(func(_ context.Context, id uint32, req proto.Message) (opend.Frame, error) {
		if id != opend.ProtoQotGetUSPreMarketRank {
			t.Fatalf("proto=%d", id)
		}
		call++
		if call == 2 {
			return frameOf(&rankpb.Response{RetType: proto.Int32(0), S2C: &rankpb.S2C{DataList: []*rankpb.PreMarketRankItem{
				{Security: usSec("A"), PreMarketVolume: proto.Int64(300)}, {Security: usSec("C"), PreMarketVolume: proto.Int64(200)},
			}}}), nil
		}
		return frameOf(&rankpb.Response{RetType: proto.Int32(0), S2C: &rankpb.S2C{DataList: []*rankpb.PreMarketRankItem{
			{Security: usSec("A"), PreMarketVolume: proto.Int64(100)}, {Security: usSec("B"), PreMarketVolume: proto.Int64(400)},
		}}}), nil
	})
	p := New(config.Scan{}, r, nil, clock.System{}, nil, nil, nil)
	got, err := p.fetchRank(context.Background(), session.PreMarket, "most_active")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[0].Symbol != "US.B" || got[1].Symbol != "US.A" || got[1].Volume != 300 || got[2].Symbol != "US.C" {
		t.Fatalf("got %+v", got)
	}
}

func TestMostActiveExtendedRejectsHalfBoard(t *testing.T) {
	call := 0
	r := requesterFunc(func(_ context.Context, _ uint32, _ proto.Message) (opend.Frame, error) {
		call++
		if call == 2 {
			return opend.Frame{}, fmt.Errorf("losers failed")
		}
		return frameOf(&rankpb.Response{RetType: proto.Int32(0), S2C: &rankpb.S2C{}}), nil
	})
	p := New(config.Scan{}, r, nil, clock.System{}, nil, nil, nil)
	if _, err := p.fetchRank(context.Background(), session.PreMarket, "most_active"); err == nil {
		t.Fatal("expected error")
	}
}

func TestExtendedRankRequestsAskFor100(t *testing.T) {
	tests := []struct {
		name     string
		phase    session.Phase
		protoID  uint32
		count    func(proto.Message) int32
		response proto.Message
	}{
		{"pre-market", session.PreMarket, opend.ProtoQotGetUSPreMarketRank,
			func(m proto.Message) int32 { return m.(*rankpb.Request).GetC2S().GetCount() },
			&rankpb.Response{RetType: proto.Int32(0), S2C: &rankpb.S2C{}},
		},
		{"after-hours", session.PostMarket, opend.ProtoQotGetUSAfterHoursRank,
			func(m proto.Message) int32 { return m.(*ahpb.Request).GetC2S().GetCount() },
			&ahpb.Response{RetType: proto.Int32(0), S2C: &ahpb.S2C{}},
		},
		{"overnight", session.Overnight, opend.ProtoQotGetUSOvernightRank,
			func(m proto.Message) int32 { return m.(*onpb.Request).GetC2S().GetCount() },
			&onpb.Response{RetType: proto.Int32(0), S2C: &onpb.S2C{}},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r := requesterFunc(func(_ context.Context, id uint32, req proto.Message) (opend.Frame, error) {
				if id != tc.protoID {
					t.Fatalf("proto=%d, want %d", id, tc.protoID)
				}
				if got := tc.count(req); got != 100 {
					t.Fatalf("count=%d, want 100", got)
				}
				return frameOf(tc.response), nil
			})
			p := New(config.Scan{}, r, nil, clock.System{}, nil, nil, nil)
			if _, err := p.fetchRank(context.Background(), tc.phase); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestMostActiveRTHUsesVolumeSortedStockFilter(t *testing.T) {
	r := requesterFunc(func(_ context.Context, id uint32, msg proto.Message) (opend.Frame, error) {
		if id != opend.ProtoQotStockFilter {
			t.Fatalf("proto=%d", id)
		}
		c := msg.(*filterpb.Request).GetC2S()
		if c.GetBegin() != 0 || c.GetNum() != 200 || len(c.GetAccumulateFilterList()) != 2 {
			t.Fatalf("request=%+v", c)
		}
		if v := c.GetAccumulateFilterList()[0]; v.GetFieldName() != int32(filterpb.AccumulateField_AccumulateField_Volume) || v.GetDays() != 1 || v.GetSortDir() != int32(filterpb.SortDir_SortDir_Descend) {
			t.Fatalf("volume filter=%+v", v)
		}
		return frameOf(&filterpb.Response{RetType: proto.Int32(0), S2C: &filterpb.S2C{LastPage: proto.Bool(true), AllCount: proto.Int32(1), DataList: []*filterpb.StockData{{
			Security: usSec("A"), Name: proto.String("A"), BaseDataList: []*filterpb.BaseData{{FieldName: proto.Int32(int32(filterpb.StockField_StockField_CurPrice)), Value: proto.Float64(12.5)}},
			AccumulateDataList: []*filterpb.AccumulateData{{FieldName: proto.Int32(int32(filterpb.AccumulateField_AccumulateField_Volume)), Value: proto.Float64(1234), Days: proto.Int32(1)}, {FieldName: proto.Int32(int32(filterpb.AccumulateField_AccumulateField_ChangeRate)), Value: proto.Float64(4.5), Days: proto.Int32(1)}},
		}}}}), nil
	})
	p := New(config.Scan{}, r, nil, clock.System{}, nil, nil, nil)
	got, err := p.fetchRank(context.Background(), session.RTH, "most_active")
	if err != nil || len(got) != 1 || got[0].Symbol != "US.A" || got[0].Last != 12.5 || got[0].ChangePct != 4.5 || got[0].Volume != 1234 || got[0].sessionVolume == nil || *got[0].sessionVolume != 1234 || got[0].sessionVolumePhase != session.RTH || !got[0].dailyRequired {
		t.Fatalf("got=%+v err=%v", got, err)
	}
}

func TestFetchRankCarriesSessionTurnover(t *testing.T) {
	pre := 11.0
	after := 22.0
	overnight := 33.0
	fr := &fakeReq{
		rankResp:     rankResp(rankItem{Symbol: "US.PRE", ChangePct: 1, Last: 1, Volume: 1, Turnover: &pre}),
		topMoversRsp: topResp(rankItem{Symbol: "US.RTH", ChangePct: 2, Last: 2, Volume: 2, Turnover: &pre}),
		afterHrsRsp:  &ahpb.Response{RetType: proto.Int32(0), S2C: &ahpb.S2C{DataList: []*ahpb.AfterHoursRankItem{{Security: usSec("AH"), AfterHoursChangeRatio: proto.Float64(3), AfterHoursPrice: proto.Float64(3), AfterHoursVolume: proto.Int64(3), AfterHoursTurnover: &after}}}},
		overnightRsp: &onpb.Response{RetType: proto.Int32(0), S2C: &onpb.S2C{DataList: []*onpb.OvernightRankItem{{Security: usSec("ON"), OvernightChangeRatio: proto.Float64(4), OvernightPrice: proto.Float64(4), OvernightVolume: proto.Int64(4), OvernightTurnover: &overnight}}}},
	}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	cases := []struct {
		phase  session.Phase
		symbol string
		want   float64
	}{
		{session.PreMarket, "US.PRE", pre}, {session.RTH, "US.RTH", pre},
		{session.PostMarket, "US.AH", after}, {session.Overnight, "US.ON", overnight},
	}
	for _, tc := range cases {
		items, err := p.fetchRank(context.Background(), tc.phase)
		if err != nil || len(items) != 1 || items[0].Symbol != tc.symbol || items[0].Turnover == nil || *items[0].Turnover != tc.want || items[0].turnoverPhase != tc.phase {
			t.Fatalf("phase %v got=%+v err=%v", tc.phase, items, err)
		}
	}
}

func TestRankRowsThreeStateFloat(t *testing.T) {
	floats := map[string]floatEntry{
		"US.UNDER": {shares: 20_000_000},
		"US.OVER":  {shares: 500_000_000},
		"US.BAD":   {bad: true},
		// US.ABSENT intentionally not in the cache.
	}
	items := []rankItem{
		{Symbol: "US.UNDER", ChangePct: 12, Last: 4, Volume: 300_000},
		{Symbol: "US.OVER", ChangePct: 20, Last: 8, Volume: 900_000},
		{Symbol: "US.BAD", ChangePct: 15, Last: 3, Volume: 400_000},
		{Symbol: "US.ABSENT", ChangePct: 11, Last: 2, Volume: 250_000},
	}

	// Cap ON: OVER (known over cap) and BAD dropped; UNDER shows float; ABSENT kept, blank.
	withCap := rankRows(items, floats, config.Scan{MinChangePct: 5, MaxFloatShares: 50_000_000})
	gotCap := map[string]*float64{}
	for _, r := range withCap {
		gotCap[r.Symbol] = r.FloatShares
	}
	if len(withCap) != 2 {
		t.Fatalf("cap on: want 2 rows (UNDER, ABSENT), got %d: %+v", len(withCap), withCap)
	}
	if f := gotCap["US.UNDER"]; f == nil || *f != 20_000_000 {
		t.Fatalf("UNDER float wrong: %+v", gotCap["US.UNDER"])
	}
	if f, ok := gotCap["US.ABSENT"]; !ok || f != nil {
		t.Fatalf("ABSENT must be present with nil float: ok=%v f=%v", ok, f)
	}

	// Cap OFF: nothing dropped for float; BAD shown blank, OVER shown with its float.
	noCap := rankRows(items, floats, config.Scan{MinChangePct: 5, MaxFloatShares: 0})
	got := map[string]*float64{}
	for _, r := range noCap {
		got[r.Symbol] = r.FloatShares
	}
	if len(noCap) != 4 {
		t.Fatalf("cap off: want all 4 rows, got %d: %+v", len(noCap), noCap)
	}
	if f := got["US.OVER"]; f == nil || *f != 500_000_000 {
		t.Fatalf("OVER float should show when cap off: %+v", got["US.OVER"])
	}
	if got["US.BAD"] != nil {
		t.Fatalf("BAD float must be blank (nil): %+v", got["US.BAD"])
	}
}

func TestDropOTC(t *testing.T) {
	otc := map[string]bool{"US.PINK": true, "US.LISTED": false}
	items := []rankItem{
		{Symbol: "US.PINK"},   // confirmed OTC: dropped
		{Symbol: "US.LISTED"}, // confirmed listed: kept
		{Symbol: "US.NEW"},    // unresolved (absent): kept, not assumed OTC
	}
	out := dropOTC(items, otc)
	var syms []string
	for _, it := range out {
		syms = append(syms, it.Symbol)
	}
	if !reflect.DeepEqual(syms, []string{"US.LISTED", "US.NEW"}) {
		t.Fatalf("dropOTC = %v, want [US.LISTED US.NEW] (only confirmed OTC dropped)", syms)
	}
}

func TestResetIfNewDayClearsFloatCacheAndSeen(t *testing.T) {
	p := &Poller{
		floats:  map[string]floatEntry{"US.A": {shares: 1}},
		otc:     map[string]bool{"US.A": false},
		seen:    map[string]map[string]bool{"premarket": {"US.A": true}},
		seenDay: session.DayMs(time.Date(2026, 7, 7, 12, 0, 0, 0, time.UTC).UnixMilli()),
	}
	p.resetIfNewDay(time.Date(2026, 7, 8, 12, 0, 0, 0, time.UTC)) // different ET day
	if len(p.floats) != 0 {
		t.Fatalf("float cache should clear on new day: %+v", p.floats)
	}
	if len(p.otc) != 0 {
		t.Fatalf("exchange-type cache should clear on new day: %+v", p.otc)
	}
	if len(p.seen) != 0 {
		t.Fatalf("seen-sets should clear on new day: %+v", p.seen)
	}
}

func TestResetIfNewDayKeepsRelativeVolumeForSameMetricDate(t *testing.T) {
	friday := et(2026, 7, 10, 19, 0)
	day, ok := relativeVolumeCacheDay(friday)
	if !ok {
		t.Fatal("after-hours should have a metric date")
	}
	p := &Poller{
		seenDay:           session.DayMs(friday.UnixMilli()),
		relativeVolumeDay: day,
		relativeVolumeCache: map[relativeVolumeCacheKey]relativeVolumeCacheEntry{
			{symbol: "US.A", day: day}: {complete: true},
		},
		relativeVolumePending: map[relativeVolumeCacheKey]bool{},
	}
	p.resetIfNewDay(et(2026, 7, 11, 0, 30))
	if len(p.relativeVolumeCache) != 1 {
		t.Fatalf("same represented date should retain REL VOL cache: %+v", p.relativeVolumeCache)
	}
}

func TestNewHitsSeenSet(t *testing.T) {
	p := &Poller{seen: map[string]map[string]bool{}}
	// First populated poll for a session is a silent baseline: no hits, seed only.
	first := p.newHits("premarket", []wsmsg.ScannerRow{{Symbol: "US.A"}, {Symbol: "US.B"}})
	if len(first) != 0 {
		t.Fatalf("first poll is a silent baseline, want 0 hits, got %v", first)
	}
	// Genuinely-new symbols after the baseline do fire.
	second := p.newHits("premarket", []wsmsg.ScannerRow{{Symbol: "US.A"}, {Symbol: "US.C"}})
	if len(second) != 1 || second[0] != "US.C" {
		t.Fatalf("second pass: only US.C is new, got %v", second)
	}
}

func TestFetchShortInterestUsesExactUSRequestAndRawValue(t *testing.T) {
	fr := &fakeReq{shortInfo: func(code string) (*shortpb.Response, error) {
		if code != "XOS" {
			t.Fatalf("short-interest code = %q, want XOS", code)
		}
		oldShares := uint64(100)
		shares := uint64(547_619)
		return shortResp(shortItem("2026-07-30", &oldShares), shortItem("2026-07-31", &shares)), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	shares, asOf, available, err := p.fetchShortInterest(context.Background(), "US.XOS")
	if err != nil {
		t.Fatal(err)
	}
	if !available || shares != 547_619 || asOf != "2026-07-31" {
		t.Fatalf("got shares=%v asOf=%q available=%v", shares, asOf, available)
	}
	if fr.shortCalls != 1 || !reflect.DeepEqual(fr.shortCodes, []string{"XOS"}) || !reflect.DeepEqual(fr.shortNums, []int32{1}) {
		t.Fatalf("requests codes=%v nums=%v calls=%d, want one US 3249 request with num=1", fr.shortCodes, fr.shortNums, fr.shortCalls)
	}
}

func TestFetchShortInterestValidatesReportedRecord(t *testing.T) {
	zero := uint64(0)
	tooLarge := maxSafeInteger + 1
	for _, tc := range []struct {
		name      string
		item      *shortpb.UsShortInterestItem
		wantValue float64
		wantDate  string
	}{
		{name: "explicit zero", item: shortItem("2026-07-31", &zero), wantValue: 0, wantDate: "2026-07-31"},
		{name: "raw value", item: shortItem("2026-07-31", func() *uint64 { v := uint64(4_613_535); return &v }()), wantValue: 4_613_535, wantDate: "2026-07-31"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newTestPoller(config.Scan{}, &fakeReq{shortInfo: func(string) (*shortpb.Response, error) { return shortResp(tc.item), nil }}, &capturePub{})
			value, date, available, err := p.fetchShortInterest(context.Background(), "US.SXTC")
			if err != nil || !available || value != tc.wantValue || date != tc.wantDate {
				t.Fatalf("got value=%v date=%q available=%v err=%v", value, date, available, err)
			}
		})
	}
	p := newTestPoller(config.Scan{}, &fakeReq{shortInfo: func(string) (*shortpb.Response, error) { return shortResp(), nil }}, &capturePub{})
	if _, _, available, err := p.fetchShortInterest(context.Background(), "US.NONE"); err != nil || available {
		t.Fatalf("empty response returned available=%v err=%v", available, err)
	}
	for _, tc := range []struct {
		name string
		item *shortpb.UsShortInterestItem
	}{
		{name: "missing share count", item: shortItem("2026-07-31", nil)},
		{name: "malformed date", item: shortItem("2026-02-30", func() *uint64 { v := uint64(10); return &v }())},
		{name: "unsafe integer", item: shortItem("2026-07-31", &tooLarge)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newTestPoller(config.Scan{}, &fakeReq{shortInfo: func(string) (*shortpb.Response, error) { return shortResp(tc.item), nil }}, &capturePub{})
			if _, _, available, err := p.fetchShortInterest(context.Background(), "US.SXTC"); err == nil || available {
				t.Fatalf("malformed record returned available=%v err=%v", available, err)
			}
		})
	}
}

func waitShortCall(t *testing.T, calls <-chan string, want string) {
	t.Helper()
	select {
	case got := <-calls:
		if got != want {
			t.Fatalf("short-interest call = %q, want %q", got, want)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for short-interest call %q", want)
	}
}

func advanceUntilShortCall(t *testing.T, clk *clock.Fake, calls <-chan string, want string) {
	t.Helper()
	for i := 0; i < 4; i++ {
		select {
		case got := <-calls:
			if got != want {
				t.Fatalf("short-interest call = %q, want %q", got, want)
			}
			return
		default:
		}
		clk.Advance(time.Second)
		time.Sleep(time.Millisecond)
	}
	waitShortCall(t, calls, want)
}

func waitShortCache(t *testing.T, p *Poller, symbol string) shortInterestEntry {
	t.Helper()
	deadline := time.NewTimer(time.Second)
	defer deadline.Stop()
	for {
		p.mu.RLock()
		entry, ok := p.shortInterest[symbol]
		p.mu.RUnlock()
		if ok {
			return entry
		}
		select {
		case <-deadline.C:
			t.Fatalf("timed out waiting for short-interest cache entry %s", symbol)
		default:
			time.Sleep(time.Millisecond)
		}
	}
}

func waitRank(t *testing.T, ranks <-chan wsmsg.ScannerRankPayload) wsmsg.ScannerRankPayload {
	t.Helper()
	select {
	case payload := <-ranks:
		return payload
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for scanner rank publication")
		return wsmsg.ScannerRankPayload{}
	}
}

func TestShortInterestWorkerDeduplicatesPacesAndRefreshesOnlyBoardSymbols(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	calls := make(chan string, 8)
	fr := &fakeReq{shortCallCh: calls, shortInfo: func(code string) (*shortpb.Response, error) {
		values := map[string]uint64{"A": 547_619, "B": 9_067}
		value, ok := values[code]
		if !ok {
			t.Fatalf("unexpected non-board short-interest symbol %q", code)
		}
		return shortResp(shortItem("2026-07-31", &value)), nil
	}}
	p := New(config.Scan{}, fr, &capturePub{}, clk, nil, nil, nil)
	board := []wsmsg.ScannerRow{{Symbol: "US.A"}, {Symbol: "US.B"}}
	p.overlayShortInterest(board, clk.Now())
	p.overlayShortInterest(board, clk.Now())
	p.mu.RLock()
	queued := append([]string(nil), p.shortInterestQueue...)
	p.mu.RUnlock()
	if !reflect.DeepEqual(queued, []string{"US.A", "US.B"}) {
		t.Fatalf("queued=%v, want only the board symbols once", queued)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.runShortInterestWorker(ctx)
	waitShortCall(t, calls, "A")
	select {
	case got := <-calls:
		t.Fatalf("second request %q ran before the one-second clock interval", got)
	default:
	}
	advanceUntilShortCall(t, clk, calls, "B")
	if fr.shortCalls != 2 {
		t.Fatalf("short-interest calls=%d, want 2", fr.shortCalls)
	}

	rows := []wsmsg.ScannerRow{{Symbol: "US.A"}, {Symbol: "US.B"}}
	p.overlayShortInterest(rows, clk.Now())
	if rows[0].ShortInterest == nil || *rows[0].ShortInterest != 547_619 || rows[0].ShortInterestAsOf == nil || *rows[0].ShortInterestAsOf != "2026-07-31" {
		t.Fatalf("A overlay=%+v", rows[0])
	}
	if rows[1].ShortInterest == nil || *rows[1].ShortInterest != 9_067 {
		t.Fatalf("B overlay=%+v", rows[1])
	}
	p.mu.RLock()
	queued = append([]string(nil), p.shortInterestQueue...)
	p.mu.RUnlock()
	if len(queued) != 0 {
		t.Fatalf("fresh entries were requeued: %v", queued)
	}

	clk.Advance(shortInterestFreshness)
	p.overlayShortInterest(rows, clk.Now())
	advanceUntilShortCall(t, clk, calls, "A")
	advanceUntilShortCall(t, clk, calls, "B")
	if fr.shortCalls != 4 {
		t.Fatalf("stale entries should be refreshed once each, calls=%d", fr.shortCalls)
	}
}

func TestShortInterestWorkerRetainsLastSuccessThroughFailure(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	calls := make(chan string, 4)
	fr := &fakeReq{shortCallCh: calls}
	fr.shortInfo = func(_ string) (*shortpb.Response, error) {
		if fr.shortCalls > 1 {
			return nil, fmt.Errorf("temporary provider failure")
		}
		value := uint64(547_619)
		return shortResp(shortItem("2026-07-31", &value)), nil
	}
	p := New(config.Scan{}, fr, &capturePub{}, clk, nil, nil, nil)
	p.enqueueShortInterest("US.XOS")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.runShortInterestWorker(ctx)
	waitShortCall(t, calls, "XOS")
	entry := waitShortCache(t, p, "US.XOS")
	if !entry.available || entry.shares != 547_619 {
		t.Fatalf("first result=%+v", entry)
	}

	clk.Advance(shortInterestFreshness)
	p.overlayShortInterest([]wsmsg.ScannerRow{{Symbol: "US.XOS"}}, clk.Now())
	advanceUntilShortCall(t, clk, calls, "XOS")
	rows := []wsmsg.ScannerRow{{Symbol: "US.XOS"}}
	p.overlayShortInterest(rows, clk.Now())
	if rows[0].ShortInterest == nil || *rows[0].ShortInterest != 547_619 || rows[0].ShortInterestAsOf == nil || *rows[0].ShortInterestAsOf != "2026-07-31" {
		t.Fatalf("failed refresh erased last success: %+v", rows[0])
	}
}

func TestRunRepublishesShortInterestAfterWorkerWithoutBlockingRank(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	calls := make(chan string, 2)
	fr := &fakeReq{
		rankResp:    rankResp(rankItem{Symbol: "US.XOS", ChangePct: 5, Last: 1, Volume: 100}),
		snap:        func([]string) (*snappb.Response, error) { return snapResp(marketSnap("XOS", 1, 1, 1, 100)), nil },
		shortCallCh: calls,
		shortInfo: func(string) (*shortpb.Response, error) {
			value := uint64(547_619)
			return shortResp(shortItem("2026-07-31", &value)), nil
		},
	}
	pub := &capturePub{ranksCh: make(chan wsmsg.ScannerRankPayload, 2)}
	p := New(config.Scan{Enabled: true, PremarketMs: 1, RTHMs: 1}, fr, pub, clk, nil, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = p.Run(ctx) }()
	p.poke <- struct{}{}
	initial := waitRank(t, pub.ranksCh)
	if initial.Rows[0].ShortInterest != nil {
		t.Fatalf("rank publication should not wait for enrichment: %+v", pub.ranks)
	}

	waitShortCall(t, calls, "XOS")
	waitShortCache(t, p, "US.XOS")
	enriched := waitRank(t, pub.ranksCh)
	row := enriched.Rows[0]
	if row.ShortInterest == nil || *row.ShortInterest != 547_619 || row.ShortInterestAsOf == nil || *row.ShortInterestAsOf != "2026-07-31" {
		t.Fatalf("full payload missing short-interest fields: %+v", row)
	}
}

// fakeReq implements the scan.requester interface with canned responses.
type fakeReq struct {
	rankResp     *rankpb.Response // 3410 pre-market
	topMoversRsp *tmrpb.Response  // 3413 RTH
	afterHrsRsp  *ahpb.Response   // 3411 post-market
	overnightRsp *onpb.Response   // 3412 overnight
	rankErr      error
	topErr       error
	preCalls     int
	topCalls     int
	snap         func(codes []string) (*snappb.Response, error)
	snapCalls    int
	// staticInfo answers 3202 (exchange type). nil => every code resolves as
	// listed (empty response), matching tests that don't care about OTC.
	staticInfo  func(codes []string) (*staticpb.Response, error)
	staticCalls int
	shortInfo   func(code string) (*shortpb.Response, error)
	shortCalls  int
	shortCodes  []string
	shortNums   []int32
	shortCallCh chan string
}

func (f *fakeReq) Request(_ context.Context, protoID uint32, req proto.Message) (opend.Frame, error) {
	switch protoID {
	case opend.ProtoQotGetUSPreMarketRank:
		f.preCalls++
		if f.rankErr != nil {
			return opend.Frame{}, f.rankErr
		}
		return frameOf(f.rankResp), nil
	case opend.ProtoQotGetTopMoversRank:
		f.topCalls++
		if f.topErr != nil {
			return opend.Frame{}, f.topErr
		}
		return frameOf(f.topMoversRsp), nil
	case opend.ProtoQotGetUSAfterHoursRank:
		return frameOf(f.afterHrsRsp), nil
	case opend.ProtoQotGetUSOvernightRank:
		return frameOf(f.overnightRsp), nil
	case opend.ProtoQotGetStaticInfo:
		f.staticCalls++
		if f.staticInfo == nil {
			return frameOf(&staticpb.Response{RetType: proto.Int32(0), S2C: &staticpb.S2C{}}), nil
		}
		var codes []string
		for _, s := range req.(*staticpb.Request).GetC2S().GetSecurityList() {
			codes = append(codes, s.GetCode())
		}
		resp, err := f.staticInfo(codes)
		if err != nil {
			return opend.Frame{}, err
		}
		return frameOf(resp), nil
	case opend.ProtoQotGetSecuritySnapshot:
		f.snapCalls++
		var codes []string
		for _, s := range req.(*snappb.Request).GetC2S().GetSecurityList() {
			codes = append(codes, s.GetCode())
		}
		resp, err := f.snap(codes)
		if err != nil {
			return opend.Frame{}, err
		}
		return frameOf(resp), nil
	case opend.ProtoQotGetShortInterest:
		r := req.(*shortpb.Request)
		f.shortCalls++
		f.shortCodes = append(f.shortCodes, r.GetC2S().GetSecurity().GetCode())
		f.shortNums = append(f.shortNums, r.GetC2S().GetNum())
		if f.shortCallCh != nil {
			f.shortCallCh <- r.GetC2S().GetSecurity().GetCode()
		}
		if f.shortInfo == nil {
			return frameOf(shortResp()), nil
		}
		resp, err := f.shortInfo(r.GetC2S().GetSecurity().GetCode())
		if err != nil {
			return opend.Frame{}, err
		}
		return frameOf(resp), nil
	default:
		return opend.Frame{}, fmt.Errorf("unexpected protoID %d", protoID)
	}
}

func frameOf(m proto.Message) opend.Frame {
	b, _ := proto.Marshal(m)
	return opend.Frame{Body: b}
}

// capturePub records published scanner payloads.
type capturePub struct {
	ranks   []wsmsg.ScannerRankPayload
	hits    []wsmsg.ScanHitPayload
	ranksCh chan wsmsg.ScannerRankPayload
}

func (c *capturePub) Publish(topic wsmsg.Topic, _ string, payload any) {
	switch topic {
	case wsmsg.TopicScannerRank:
		v := payload.(wsmsg.ScannerRankPayload)
		c.ranks = append(c.ranks, v)
		if c.ranksCh != nil {
			select {
			case c.ranksCh <- v:
			default:
			}
		}
	case wsmsg.TopicScannerHit:
		c.hits = append(c.hits, payload.(wsmsg.ScanHitPayload))
	}
}

func usSec(code string) *qotcommon.Security {
	return &qotcommon.Security{
		Market: proto.Int32(int32(qotcommon.QotMarket_QotMarket_US_Security)),
		Code:   proto.String(code),
	}
}

// snapshotBasic fills every required SnapshotBasicData field (dummy values).
func snapshotBasic(code string) *snappb.SnapshotBasicData {
	return &snappb.SnapshotBasicData{
		Security:       usSec(code),
		Type:           proto.Int32(3),
		IsSuspend:      proto.Bool(false),
		ListTime:       proto.String("2020-01-01"),
		LotSize:        proto.Int32(1),
		PriceSpread:    proto.Float64(0.01),
		UpdateTime:     proto.String("2026-07-08 04:00:00"),
		HighPrice:      proto.Float64(1),
		OpenPrice:      proto.Float64(1),
		LowPrice:       proto.Float64(1),
		LastClosePrice: proto.Float64(1),
		CurPrice:       proto.Float64(1),
		Volume:         proto.Int64(0),
		Turnover:       proto.Float64(0),
		TurnoverRate:   proto.Float64(0),
	}
}

// equityEx fills every required EquitySnapshotExData field; only
// OutstandingShares carries meaning.
func equityEx(outstanding int64) *snappb.EquitySnapshotExData {
	return &snappb.EquitySnapshotExData{
		IssuedShares:         proto.Int64(outstanding * 2),
		IssuedMarketVal:      proto.Float64(0),
		NetAsset:             proto.Float64(0),
		NetProfit:            proto.Float64(0),
		EarningsPershare:     proto.Float64(0),
		OutstandingShares:    proto.Int64(outstanding),
		OutstandingMarketVal: proto.Float64(0),
		NetAssetPershare:     proto.Float64(0),
		EyRate:               proto.Float64(0),
		PeRate:               proto.Float64(0),
		PbRate:               proto.Float64(0),
		PeTTMRate:            proto.Float64(0),
	}
}

// snap builds a Snapshot. equity=false => no EquityExData (ETF/preferred);
// outstanding<=0 with equity=true => zero-float. Both are "bad".
func snap(code string, outstanding int64, equity bool) *snappb.Snapshot {
	s := &snappb.Snapshot{Basic: snapshotBasic(code)}
	if equity {
		s.EquityExData = equityEx(outstanding)
	}
	return s
}

func marketSnap(code string, outstanding int64, last, close float64, volume int64) *snappb.Snapshot {
	s := snap(code, outstanding, true)
	s.Basic.CurPrice = proto.Float64(last)
	s.Basic.LastClosePrice = proto.Float64(close)
	s.Basic.Volume = proto.Int64(volume)
	return s
}

func extendedSnap(code string, phase session.Phase, price, change float64, volume int64) *snappb.Snapshot {
	s := marketSnap(code, 1, 90, 80, 999)
	s.Basic.PreMarket = &qotcommon.PreAfterMarketData{Volume: proto.Int64(7)}
	d := &qotcommon.PreAfterMarketData{Price: proto.Float64(price), ChangeRate: proto.Float64(change), Volume: proto.Int64(volume)}
	switch phase {
	case session.PostMarket:
		s.Basic.AfterMarket = d
	case session.Overnight:
		s.Basic.Overnight = d
	default:
		s.Basic.PreMarket = d
	}
	return s
}

func snapResp(snaps ...*snappb.Snapshot) *snappb.Response {
	return &snappb.Response{RetType: proto.Int32(0), S2C: &snappb.S2C{SnapshotList: snaps}}
}

func snapErrResp(msg string) *snappb.Response {
	return &snappb.Response{RetType: proto.Int32(1), RetMsg: proto.String(msg)}
}

func shortResp(items ...*shortpb.UsShortInterestItem) *shortpb.Response {
	return &shortpb.Response{RetType: proto.Int32(0), S2C: &shortpb.S2C{UsItemList: items}}
}

func shortItem(date string, shares *uint64) *shortpb.UsShortInterestItem {
	return &shortpb.UsShortInterestItem{TimestampStr: proto.String(date), SharesShort: shares}
}

// staticBasic fills every required SecurityStaticBasic field (dummy values);
// exchType is the field under test (ExchType_ExchType_US_Pink = OTC).
func staticBasic(code string, exchType int32) *qotcommon.SecurityStaticBasic {
	return &qotcommon.SecurityStaticBasic{
		Security: usSec(code),
		Id:       proto.Int64(1),
		LotSize:  proto.Int32(1),
		SecType:  proto.Int32(int32(qotcommon.SecurityType_SecurityType_Eqty)),
		Name:     proto.String(code),
		ListTime: proto.String("2020-01-01"),
		ExchType: proto.Int32(exchType),
	}
}

func staticInfoOf(code string, exchType int32) *qotcommon.SecurityStaticInfo {
	return &qotcommon.SecurityStaticInfo{Basic: staticBasic(code, exchType)}
}

func staticInfoResp(infos ...*qotcommon.SecurityStaticInfo) *staticpb.Response {
	return &staticpb.Response{RetType: proto.Int32(0), S2C: &staticpb.S2C{StaticInfoList: infos}}
}

func staticErrResp(msg string) *staticpb.Response {
	return &staticpb.Response{RetType: proto.Int32(1), RetMsg: proto.String(msg)}
}

func rankResp(items ...rankItem) *rankpb.Response {
	var data []*rankpb.PreMarketRankItem
	for _, it := range items {
		data = append(data, &rankpb.PreMarketRankItem{
			Security:             usSec(codeOf(it.Symbol)),
			PreMarketChangeRatio: proto.Float64(it.ChangePct),
			PreMarketPrice:       proto.Float64(it.Last),
			PreMarketVolume:      proto.Int64(it.Volume),
			PreMarketTurnover:    it.Turnover,
		})
	}
	return &rankpb.Response{RetType: proto.Int32(0), S2C: &rankpb.S2C{DataList: data}}
}

func topResp(items ...rankItem) *tmrpb.Response {
	data := make([]*tmrpb.TopMoversRankItem, 0, len(items))
	for _, it := range items {
		data = append(data, &tmrpb.TopMoversRankItem{Security: usSec(codeOf(it.Symbol)), ChangeRatio: proto.Float64(it.ChangePct), CurPrice: proto.Float64(it.Last), Volume: proto.Int64(it.Volume), Turnover: it.Turnover})
	}
	return &tmrpb.Response{RetType: proto.Int32(0), S2C: &tmrpb.S2C{DataList: data}}
}

func newTestPoller(cfg config.Scan, fr *fakeReq, pub *capturePub) *Poller {
	return New(cfg, fr, pub, clock.NewFake(time.Date(2026, 7, 8, 12, 0, 0, 0, time.UTC)), nil, nil, nil)
}

func TestResolveFloatsClassifiesKnownAndBad(t *testing.T) {
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		// KNOWN -> real float; NOEQ -> no equity data; ZERO -> zero float;
		// OMIT -> requested but absent from the response.
		return snapResp(
			snap("KNOWN", 15_000_000, true),
			snap("NOEQ", 0, false),
			snap("ZERO", 0, true),
		), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	items := []rankItem{{Symbol: "US.KNOWN"}, {Symbol: "US.NOEQ"}, {Symbol: "US.ZERO"}, {Symbol: "US.OMIT"}}
	p.resolveFloats(context.Background(), items)
	if e := p.floats["US.KNOWN"]; e.bad || e.shares != 15_000_000 {
		t.Fatalf("KNOWN should resolve to 15M: %+v", e)
	}
	for _, s := range []string{"US.NOEQ", "US.ZERO", "US.OMIT"} {
		if e, ok := p.floats[s]; !ok || !e.bad {
			t.Fatalf("%s should be marked bad: %+v ok=%v", s, e, ok)
		}
	}
}

func TestResolveFloatsTransportErrorLeavesAbsent(t *testing.T) {
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		return nil, fmt.Errorf("dial tcp: connection refused")
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	p.resolveFloats(context.Background(), []rankItem{{Symbol: "US.A"}})
	if _, ok := p.floats["US.A"]; ok {
		t.Fatalf("transport error must leave the symbol absent, not cached")
	}
}

func TestResolveFloatsSplitRetryIsolatesBadCode(t *testing.T) {
	// Any batch containing BAD errors as a whole until BAD is alone.
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		for _, c := range codes {
			if c == "BAD" {
				return snapErrResp("invalid security: US.BAD"), nil
			}
		}
		snaps := make([]*snappb.Snapshot, 0, len(codes))
		for _, c := range codes {
			snaps = append(snaps, snap(c, 10_000_000, true))
		}
		return snapResp(snaps...), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	items := []rankItem{{Symbol: "US.A"}, {Symbol: "US.B"}, {Symbol: "US.BAD"}, {Symbol: "US.C"}}
	p.resolveFloats(context.Background(), items)
	if e := p.floats["US.BAD"]; !e.bad {
		t.Fatalf("US.BAD should be isolated and marked bad: %+v", e)
	}
	for _, s := range []string{"US.A", "US.B", "US.C"} {
		if e := p.floats[s]; e.bad || e.shares != 10_000_000 {
			t.Fatalf("%s should resolve to 10M: %+v", s, e)
		}
	}
}

func TestResolveFloatsRequestCap(t *testing.T) {
	// Every batch fails as a whole -> pathological split explosion; must stop
	// at maxSnapshotReqs requests, leaving the rest absent.
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		return snapErrResp("invalid security batch"), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	var items []rankItem
	for i := 0; i < 35; i++ {
		items = append(items, rankItem{Symbol: fmt.Sprintf("US.S%d", i)})
	}
	p.resolveFloats(context.Background(), items)
	if fr.snapCalls != maxSnapshotReqs {
		t.Fatalf("snapshot requests = %d, want cap %d", fr.snapCalls, maxSnapshotReqs)
	}
}

func TestResolveFloatsChunksAtCap(t *testing.T) {
	var maxBatch int
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		if len(codes) > maxBatch {
			maxBatch = len(codes)
		}
		snaps := make([]*snappb.Snapshot, 0, len(codes))
		for _, c := range codes {
			snaps = append(snaps, snap(c, 1_000_000, true))
		}
		return snapResp(snaps...), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	var items []rankItem
	for i := 0; i < 900; i++ { // 3 chunks of 400/400/100, all succeed (<8 reqs)
		items = append(items, rankItem{Symbol: fmt.Sprintf("US.S%d", i)})
	}
	p.resolveFloats(context.Background(), items)
	if maxBatch > snapshotChunkSize {
		t.Fatalf("a batch of %d exceeds the chunk cap %d", maxBatch, snapshotChunkSize)
	}
}

func TestResolveFloatsSteadyStateNoRequests(t *testing.T) {
	fr := &fakeReq{snap: func(codes []string) (*snappb.Response, error) {
		snaps := make([]*snappb.Snapshot, 0, len(codes))
		for _, c := range codes {
			snaps = append(snaps, snap(c, 10_000_000, true))
		}
		return snapResp(snaps...), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	items := []rankItem{{Symbol: "US.A"}, {Symbol: "US.B"}}
	p.resolveFloats(context.Background(), items)
	first := fr.snapCalls
	if first == 0 {
		t.Fatalf("first resolve should have issued at least one request")
	}
	p.resolveFloats(context.Background(), items) // all cached now
	if fr.snapCalls != first {
		t.Fatalf("second resolve should issue no new requests: %d -> %d", first, fr.snapCalls)
	}
}

func TestResolveExchClassifiesListedAndOTC(t *testing.T) {
	fr := &fakeReq{staticInfo: func(codes []string) (*staticpb.Response, error) {
		return staticInfoResp(
			staticInfoOf("LISTED", int32(qotcommon.ExchType_ExchType_US_Nasdaq)),
			staticInfoOf("PINK", int32(qotcommon.ExchType_ExchType_US_Pink)),
		), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	items := []rankItem{{Symbol: "US.LISTED"}, {Symbol: "US.PINK"}, {Symbol: "US.OMIT"}}
	p.resolveExch(context.Background(), items)
	if p.otc["US.LISTED"] {
		t.Fatalf("US.LISTED should resolve as not-OTC: %+v", p.otc)
	}
	if !p.otc["US.PINK"] {
		t.Fatalf("US.PINK should resolve as OTC: %+v", p.otc)
	}
	if v, ok := p.otc["US.OMIT"]; !ok || v {
		t.Fatalf("US.OMIT was omitted from the response and must be cached not-OTC (never re-requested): ok=%v v=%v", ok, v)
	}
}

func TestResolveExchTransportErrorLeavesAbsent(t *testing.T) {
	fr := &fakeReq{staticInfo: func(codes []string) (*staticpb.Response, error) {
		return nil, fmt.Errorf("dial tcp: connection refused")
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	p.resolveExch(context.Background(), []rankItem{{Symbol: "US.A"}})
	if _, ok := p.otc["US.A"]; ok {
		t.Fatalf("transport error must leave the symbol unresolved, not cached")
	}
}

func TestResolveExchSplitRetryIsolatesBadCode(t *testing.T) {
	// Any batch containing BAD errors as a whole until BAD is alone; BAD's own
	// isolated error must cache it not-OTC (never assumed OTC), same
	// conservative default snapshotBatch uses for its bad-mark.
	fr := &fakeReq{staticInfo: func(codes []string) (*staticpb.Response, error) {
		for _, c := range codes {
			if c == "BAD" {
				return staticErrResp("invalid security: US.BAD"), nil
			}
		}
		var infos []*qotcommon.SecurityStaticInfo
		for _, c := range codes {
			infos = append(infos, staticInfoOf(c, int32(qotcommon.ExchType_ExchType_US_Nasdaq)))
		}
		return staticInfoResp(infos...), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	items := []rankItem{{Symbol: "US.A"}, {Symbol: "US.B"}, {Symbol: "US.BAD"}, {Symbol: "US.C"}}
	p.resolveExch(context.Background(), items)
	for _, s := range []string{"US.A", "US.B", "US.C", "US.BAD"} {
		if v, ok := p.otc[s]; !ok || v {
			t.Fatalf("%s should resolve as not-OTC (cached false): ok=%v v=%v", s, ok, v)
		}
	}
}

// TestResolveExchIsolatedFailureCachedNoRepeatedRequests guards the fix for
// staticInfoBatch's isolated-failure/omission caching: a code that keeps
// failing 3202 in isolation must be cached (steady state stays zero
// requests), not re-queried every poll — mirroring resolveFloats'
// established bad-mark convention.
func TestResolveExchIsolatedFailureCachedNoRepeatedRequests(t *testing.T) {
	fr := &fakeReq{staticInfo: func(codes []string) (*staticpb.Response, error) {
		for _, c := range codes {
			if c == "BAD" {
				return staticErrResp("no permission"), nil
			}
		}
		return staticInfoResp(staticInfoOf("A", int32(qotcommon.ExchType_ExchType_US_Nasdaq))), nil
	}}
	p := newTestPoller(config.Scan{}, fr, &capturePub{})
	items := []rankItem{{Symbol: "US.A"}, {Symbol: "US.BAD"}}
	p.resolveExch(context.Background(), items)
	first := fr.staticCalls
	if first == 0 {
		t.Fatalf("first resolve should have issued at least one request")
	}
	p.resolveExch(context.Background(), items) // both cached now, including BAD
	if fr.staticCalls != first {
		t.Fatalf("second resolve should issue no new requests: %d -> %d", first, fr.staticCalls)
	}
}

// TestPollOnceDropsOTCBeforeFloatResolveAndPool covers the end-to-end wiring:
// an OTC/Pink symbol on the rank board is resolved via 3202, dropped before
// it ever reaches the 3203 float call, rankRows, or the pool/subscription
// feed — it never appears in the published rows and never gets Ensure'd.
func TestPollOnceDropsOTCBeforeFloatResolveAndPool(t *testing.T) {
	fr := &fakeReq{
		rankResp: rankResp(
			rankItem{Symbol: "US.LOWF", ChangePct: 12, Last: 4, Volume: 300_000}, // listed, passes
			rankItem{Symbol: "US.OTC1", ChangePct: 20, Last: 1, Volume: 400_000}, // OTC, would otherwise pass
		),
		staticInfo: func(codes []string) (*staticpb.Response, error) {
			return staticInfoResp(
				staticInfoOf("LOWF", int32(qotcommon.ExchType_ExchType_US_Nasdaq)),
				staticInfoOf("OTC1", int32(qotcommon.ExchType_ExchType_US_Pink)),
			), nil
		},
		snap: func(codes []string) (*snappb.Response, error) {
			for _, c := range codes {
				if c == "OTC1" {
					t.Fatalf("OTC1 must be dropped before the 3203 float call, got codes=%v", codes)
				}
			}
			return snapResp(marketSnap("LOWF", 20_000_000, 4, 3.5, 300_000)), nil
		},
	}
	sf := &spyFeed{}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true, MinChangePct: 5, MaxFloatShares: 50_000_000, MinVolume: 100_000},
		fr, pub, clock.NewFake(time.Date(2026, 7, 8, 12, 0, 0, 0, time.UTC)), sf, nil, nil)

	p.pollOnce(context.Background(), p.clk.Now())

	rows := pub.ranks[0].Rows
	if len(rows) != 1 || rows[0].Symbol != "US.LOWF" {
		t.Fatalf("only US.LOWF should survive (OTC1 dropped): %+v", rows)
	}
	if len(sf.ensured) != 1 || sf.ensured[0].ID != "scan:US.LOWF" {
		t.Fatalf("only US.LOWF should be Ensure'd into the pool: %+v", sf.ensured)
	}
}

func TestPollOnceEndToEnd(t *testing.T) {
	fr := &fakeReq{
		rankResp: rankResp(
			rankItem{Symbol: "US.LOWF", ChangePct: 12, Last: 4, Volume: 300_000}, // passes
			rankItem{Symbol: "US.BIGF", ChangePct: 20, Last: 8, Volume: 900_000}, // over float cap
			rankItem{Symbol: "US.THIN", ChangePct: 30, Last: 1, Volume: 5_000},   // under volume floor
		),
		snap: func(codes []string) (*snappb.Response, error) {
			return snapResp(
				marketSnap("LOWF", 20_000_000, 4, 3.5, 300_000),
				marketSnap("BIGF", 500_000_000, 8, 6, 900_000),
				marketSnap("THIN", 1_000_000, 1, .75, 5_000),
			), nil
		},
	}
	pub := &capturePub{}
	p := newTestPoller(config.Scan{Enabled: true, MinChangePct: 5, MaxFloatShares: 50_000_000, MinVolume: 100_000}, fr, pub)

	p.pollOnce(context.Background(), p.clk.Now())

	if len(pub.ranks) != 1 {
		t.Fatalf("want exactly one rank publish, got %d", len(pub.ranks))
	}
	rows := pub.ranks[0].Rows
	if len(rows) != 1 || rows[0].Symbol != "US.LOWF" {
		t.Fatalf("only US.LOWF should survive (BIGF over cap, THIN under volume): %+v", rows)
	}
	if rows[0].FloatShares == nil || *rows[0].FloatShares != 20_000_000 {
		t.Fatalf("US.LOWF float should be resolved via 3203: %+v", rows[0])
	}
	if len(pub.hits) != 0 {
		t.Fatalf("first poll is a silent baseline -> no hits: %+v", pub.hits)
	}

	// Second poll, same board: still a rank publish, no hits (baseline already seeded).
	p.pollOnce(context.Background(), p.clk.Now())
	if len(pub.ranks) != 2 {
		t.Fatalf("want a second rank publish, got %d", len(pub.ranks))
	}
	if len(pub.hits) != 0 {
		t.Fatalf("baseline seeded, US.LOWF already seen -> no hits on second poll: %+v", pub.hits)
	}
	if fr.snapCalls != 2 {
		t.Fatalf("each poll should refresh accumulated rows: snapCalls=%d", fr.snapCalls)
	}
}

func TestPriceFilterAdmissionsRemainSticky(t *testing.T) {
	fr := &fakeReq{rankResp: rankResp(rankItem{Symbol: "US.A", ChangePct: 5, Last: 1, Volume: 1})}
	fr.snap = func([]string) (*snappb.Response, error) {
		price := 10.0
		if fr.snapCalls > 1 {
			price = 1
		}
		return snapResp(extendedSnap("A", session.PreMarket, price, 5, 1)), nil
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, fr, pub, clock.NewFake(et(2026, 7, 8, 8, 0)), nil, nil, nil)
	filters := p.Filters()
	filters.MinPrice = 5
	if err := p.SetFilters(filters); err != nil {
		t.Fatal(err)
	}
	p.pollOnce(context.Background(), p.clk.Now())
	if len(pub.ranks) != 1 || len(pub.ranks[0].Rows) != 1 || pub.ranks[0].Rows[0].Last == nil || *pub.ranks[0].Rows[0].Last != 10 {
		t.Fatalf("first price-qualified admission = %+v", pub.ranks)
	}
	p.pollOnce(context.Background(), p.clk.Now())
	if len(pub.ranks) != 2 || len(pub.ranks[1].Rows) != 1 || pub.ranks[1].Rows[0].Symbol != "US.A" || pub.ranks[1].Rows[0].Last == nil || *pub.ranks[1].Rows[0].Last != 1 {
		t.Fatalf("admitted row should remain sticky after price falls below bound: %+v", pub.ranks)
	}
}

func TestPollOnceTurnoverUsesSnapshotThenClearsAtRTH(t *testing.T) {
	rankTurnover := 10.0
	snapshotTurnover := 20.0
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	fr := &fakeReq{
		rankResp:     rankResp(rankItem{Symbol: "US.A", ChangePct: 5, Last: 1, Volume: 1, Turnover: &rankTurnover}),
		topMoversRsp: topResp(rankItem{Symbol: "US.A", ChangePct: 5, Last: 1, Volume: 1}),
		snap: func([]string) (*snappb.Response, error) {
			if session.PhaseAt(clk.Now()) == session.PreMarket {
				s := extendedSnap("A", session.PreMarket, 1, 5, 1)
				s.Basic.PreMarket.Volume = proto.Int64(20)
				s.Basic.Turnover = proto.Float64(snapshotTurnover)
				return snapResp(s), nil
			}
			s := marketSnap("A", 1, 1, 1, 1)
			s.Basic.Turnover = nil
			return snapResp(s), nil
		},
	}
	pub := &capturePub{}
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	p.pollOnce(context.Background(), clk.Now())
	if got := pub.ranks[0].Rows[0].Turnover; got == nil || *got != snapshotTurnover {
		t.Fatalf("premarket snapshot should win over rank turnover: %+v", pub.ranks[0].Rows)
	}
	if got := pub.ranks[0].Rows[0].SessionVolume; got == nil || *got != 20 {
		t.Fatalf("premarket snapshot should populate session volume: %+v", pub.ranks[0].Rows)
	}

	clk.Advance(2 * time.Hour)
	p.pollOnce(context.Background(), clk.Now())
	if got := pub.ranks[1].Rows[0].Turnover; got != nil {
		t.Fatalf("RTH should clear premarket turnover when snapshot block is missing: %+v", pub.ranks[1].Rows)
	}
}

func TestPollOnceClearsTurnoverBeforeFailedSessionRank(t *testing.T) {
	value := 12.0
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	fr := &fakeReq{
		rankResp: rankResp(rankItem{Symbol: "US.A", ChangePct: 5, Last: 1, Volume: 1, Turnover: &value}),
		snap: func([]string) (*snappb.Response, error) {
			s := extendedSnap("A", session.PreMarket, 1, 5, 1)
			s.Basic.PreMarket.Turnover = proto.Float64(value)
			return snapResp(s), nil
		},
	}
	p := New(config.Scan{Enabled: true}, fr, &capturePub{}, clk, nil, nil, nil)
	p.pollOnce(context.Background(), clk.Now())
	fr.topErr = fmt.Errorf("temporary rank failure")
	clk.Advance(2 * time.Hour)
	p.pollOnce(context.Background(), clk.Now())
	p.mu.RLock()
	got := p.board["US.A"].Turnover
	p.mu.RUnlock()
	if got != nil {
		t.Fatalf("failed RTH rank left premarket turnover cached: %v", *got)
	}
}

func TestRTHBootstrapIsStickyAndRunsOnce(t *testing.T) {
	fr := &fakeReq{
		rankResp:     rankResp(rankItem{Symbol: "US.PRE", ChangePct: 8, Last: 2, Volume: 10}),
		topMoversRsp: topResp(rankItem{Symbol: "US.RTH", ChangePct: 6, Last: 3, Volume: 20}),
		snap: func(codes []string) (*snappb.Response, error) {
			out := make([]*snappb.Snapshot, 0, len(codes))
			for _, code := range codes {
				out = append(out, marketSnap(code, 1_000_000, 2, 1, 100))
			}
			return snapResp(out...), nil
		},
	}
	pub := &capturePub{}
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	p.pollOnce(context.Background(), clk.Now())
	p.pollOnce(context.Background(), clk.Now())
	if fr.preCalls != 1 || fr.topCalls != 2 {
		t.Fatalf("calls pre=%d rth=%d", fr.preCalls, fr.topCalls)
	}
	if got := len(pub.ranks[1].Rows); got != 2 {
		t.Fatalf("sticky combined rows=%d: %+v", got, pub.ranks[1].Rows)
	}
}

func TestRTHBootstrapFailureRetriesWithoutBlocking(t *testing.T) {
	fr := &fakeReq{rankErr: fmt.Errorf("temporary"), rankResp: rankResp(rankItem{Symbol: "US.PRE", ChangePct: 8}), topMoversRsp: topResp(rankItem{Symbol: "US.RTH", ChangePct: 6}), snap: func(codes []string) (*snappb.Response, error) {
		out := make([]*snappb.Snapshot, 0, len(codes))
		for _, code := range codes {
			out = append(out, marketSnap(code, 1, 2, 1, 100))
		}
		return snapResp(out...), nil
	}}
	pub := &capturePub{}
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	p.pollOnce(context.Background(), clk.Now())
	if len(pub.ranks) != 1 || len(pub.ranks[0].Rows) != 1 {
		t.Fatalf("RTH must publish despite bootstrap failure: %+v", pub.ranks)
	}
	fr.rankErr = nil
	p.pollOnce(context.Background(), clk.Now())
	p.pollOnce(context.Background(), clk.Now())
	if fr.preCalls != 2 || len(pub.ranks[2].Rows) != 2 {
		t.Fatalf("bootstrap retry/stop failed: calls=%d rows=%+v", fr.preCalls, pub.ranks[2].Rows)
	}
}

func TestRTHFilterResetRepeatsBootstrap(t *testing.T) {
	fr := &fakeReq{rankResp: rankResp(rankItem{Symbol: "US.PRE", ChangePct: 8}), topMoversRsp: topResp(rankItem{Symbol: "US.RTH", ChangePct: 6}), snap: func(codes []string) (*snappb.Response, error) {
		out := make([]*snappb.Snapshot, 0, len(codes))
		for _, code := range codes {
			out = append(out, marketSnap(code, 1, 2, 1, 100))
		}
		return snapResp(out...), nil
	}}
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	p := New(config.Scan{Enabled: true}, fr, &capturePub{}, clk, nil, nil, nil)
	p.pollOnce(context.Background(), clk.Now())
	f := p.Filters()
	f.MinVolume = 1
	if err := p.SetFilters(f); err != nil {
		t.Fatal(err)
	}
	p.pollOnce(context.Background(), clk.Now())
	if fr.preCalls != 2 {
		t.Fatalf("filter reset premarket calls=%d", fr.preCalls)
	}
}

func TestAccumulatedRowsRefreshAndSurviveSnapshotFailure(t *testing.T) {
	fail := false
	fr := &fakeReq{rankResp: rankResp(rankItem{Symbol: "US.A", ChangePct: 5, Last: 1, Volume: 1}), snap: func(codes []string) (*snappb.Response, error) {
		if fail {
			return nil, fmt.Errorf("temporary")
		}
		return snapResp(extendedSnap("A", session.PreMarket, 12, 20, 321)), nil
	}}
	pub := &capturePub{}
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	p.pollOnce(context.Background(), clk.Now())
	fail = true
	p.pollOnce(context.Background(), clk.Now())
	for i := range pub.ranks {
		r := pub.ranks[i].Rows[0]
		if r.Last == nil || *r.Last != 12 || r.ChangePct == nil || *r.ChangePct != 20 || r.Volume == nil || *r.Volume != 999 {
			t.Fatalf("poll %d did not preserve refreshed values: %+v", i, r)
		}
	}
}

func TestSnapshotRefreshUsesActiveSessionData(t *testing.T) {
	for _, tc := range []struct {
		name              string
		phase             session.Phase
		want              rankItem
		wantTurnover      *float64
		makeSn            func() *snappb.Snapshot
		wantSessionVolume *int64
	}{
		{"premarket", session.PreMarket, rankItem{Last: 101, ChangePct: 1, Volume: 5}, proto.Float64(111), func() *snappb.Snapshot {
			s := extendedSnap("A", session.PreMarket, 101, 1, 11)
			s.Basic.PreMarket.Turnover = proto.Float64(111)
			return s
		}, proto.Int64(11)},
		{"after-hours", session.PostMarket, rankItem{Last: 102, ChangePct: 2, Volume: 5}, proto.Float64(222), func() *snappb.Snapshot {
			s := extendedSnap("A", session.PostMarket, 102, 2, 22)
			s.Basic.AfterMarket.Turnover = proto.Float64(222)
			return s
		}, proto.Int64(22)},
		{"overnight", session.Overnight, rankItem{Last: 103, ChangePct: 3, Volume: 5}, proto.Float64(333), func() *snappb.Snapshot {
			s := extendedSnap("A", session.Overnight, 103, 3, 33)
			s.Basic.Overnight.Turnover = proto.Float64(333)
			return s
		}, proto.Int64(33)},
		{"rth", session.RTH, rankItem{Last: 90, ChangePct: 12.5, Volume: 999}, proto.Float64(444), func() *snappb.Snapshot {
			s := marketSnap("A", 1, 90, 80, 999)
			s.Basic.PreMarket = &qotcommon.PreAfterMarketData{Volume: proto.Int64(11)}
			s.Basic.Turnover = proto.Float64(444)
			return s
		}, proto.Int64(999)},
		{"missing extended data", session.PreMarket, rankItem{Last: 7, ChangePct: 6, Volume: 5}, nil, func() *snappb.Snapshot { return marketSnap("A", 1, 90, 80, 999) }, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := et(2026, 7, 8, 8, 0)
			snapshot := tc.makeSn()
			if tc.phase == session.Overnight {
				now = et(2026, 7, 8, 21, 0)
				snapshot.Basic.UpdateTimestamp = proto.Float64(float64(et(2026, 7, 8, 16, 0).Unix()))
			}
			if tc.phase == session.RTH {
				now = et(2026, 7, 8, 10, 0)
				snapshot.Basic.UpdateTimestamp = proto.Float64(float64(now.Unix()))
			}
			fr := &fakeReq{snap: func([]string) (*snappb.Response, error) { return snapResp(snapshot), nil }}
			p := New(config.Scan{}, fr, &capturePub{}, clock.NewFake(now), nil, nil, nil)
			items := map[string]rankItem{"US.A": {Symbol: "US.A", Last: 7, ChangePct: 6, Volume: 5}}
			p.refreshSnapshots(context.Background(), tc.phase, items)
			got := items["US.A"]
			if got.snapshotAt.IsZero() || !got.snapshotAt.Equal(p.clk.Now()) {
				t.Fatalf("snapshot timestamp = %v, want %v", got.snapshotAt, p.clk.Now())
			}
			if got.Last != tc.want.Last || got.ChangePct != tc.want.ChangePct || got.Volume != tc.want.Volume || (got.Turnover == nil) != (tc.wantTurnover == nil) || got.Turnover != nil && *got.Turnover != *tc.wantTurnover || (got.sessionVolume == nil) != (tc.wantSessionVolume == nil) || got.sessionVolume != nil && *got.sessionVolume != *tc.wantSessionVolume {
				t.Fatalf("got %+v, want market values %+v", got, tc.want)
			}
		})
	}
}

func TestSnapshotOmissionRetainsSameDayDailyMetrics(t *testing.T) {
	fr := &fakeReq{snap: func([]string) (*snappb.Response, error) { return snapResp(), nil }}
	p := New(config.Scan{}, fr, &capturePub{}, clock.NewFake(et(2026, 7, 8, 10, 0)), nil, nil, nil)
	volume := int64(123)
	turnover := 456.0
	items := map[string]rankItem{"US.A": {Symbol: "US.A", dailyRequired: true, dailyVolume: &volume, dailyTurnover: &turnover, dailyDate: session.Schedule(et(2026, 7, 8, 10, 0)).Date.UnixMilli()}}
	p.refreshSnapshots(context.Background(), session.RTH, items)
	got := items["US.A"]
	if got.dailyVolume == nil || *got.dailyVolume != volume || got.dailyTurnover == nil || *got.dailyTurnover != turnover {
		t.Fatalf("partial snapshot erased valid same-day metrics: %+v", got)
	}
}

func TestSnapshotTurnoverRejectsInvalidValues(t *testing.T) {
	value := func(v float64) *float64 { return proto.Float64(v) }
	for _, tc := range []struct {
		name  string
		phase session.Phase
		make  func(*snappb.SnapshotBasicData)
		want  *float64
	}{
		{"rth zero", session.RTH, func(b *snappb.SnapshotBasicData) { b.Turnover = value(0) }, value(0)},
		{"rth valid", session.RTH, func(b *snappb.SnapshotBasicData) { b.Turnover = value(42.5) }, value(42.5)},
		{"premarket", session.PreMarket, func(b *snappb.SnapshotBasicData) { b.PreMarket = &qotcommon.PreAfterMarketData{Turnover: value(7)} }, value(7)},
		{"after-hours", session.PostMarket, func(b *snappb.SnapshotBasicData) { b.AfterMarket = &qotcommon.PreAfterMarketData{Turnover: value(8)} }, value(8)},
		{"overnight", session.Overnight, func(b *snappb.SnapshotBasicData) { b.Overnight = &qotcommon.PreAfterMarketData{Turnover: value(9)} }, value(9)},
		{"missing", session.RTH, func(*snappb.SnapshotBasicData) {}, nil},
		{"negative", session.RTH, func(b *snappb.SnapshotBasicData) { b.Turnover = value(-1) }, nil},
		{"nan", session.RTH, func(b *snappb.SnapshotBasicData) { b.Turnover = value(math.NaN()) }, nil},
		{"infinite", session.RTH, func(b *snappb.SnapshotBasicData) { b.Turnover = value(math.Inf(1)) }, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			basic := snapshotBasic("A")
			basic.Turnover = nil
			tc.make(basic)
			now := et(2026, 7, 8, 10, 0)
			if tc.phase == session.Overnight {
				now = et(2026, 7, 8, 21, 0)
				basic.UpdateTimestamp = proto.Float64(float64(et(2026, 7, 8, 16, 0).Unix()))
			}
			got := snapshotTurnover(basic, tc.phase, session.PoolDay(now), now)
			if (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestSnapshotTurnoverRejectsStaleTimestamp(t *testing.T) {
	now := et(2026, 7, 8, 10, 0)
	basic := snapshotBasic("A")
	basic.Turnover = proto.Float64(42)
	basic.UpdateTimestamp = proto.Float64(float64(et(2026, 7, 7, 10, 0).Unix()))
	if got := snapshotTurnover(basic, session.RTH, session.PoolDay(now), now); got != nil {
		t.Fatalf("stale snapshot timestamp accepted: %v", *got)
	}
	basic.UpdateTimestamp = nil
	basic.UpdateTime = nil
	if got := snapshotTurnover(basic, session.RTH, session.PoolDay(now), now); got == nil || *got != 42 {
		t.Fatalf("missing timestamp should remain usable, got %v", got)
	}
}

func TestSnapshotSessionVolumeRejectsStaleTimestamp(t *testing.T) {
	now := et(2026, 7, 8, 10, 0)
	basic := snapshotBasic("A")
	basic.Volume = proto.Int64(42)
	basic.UpdateTimestamp = proto.Float64(float64(et(2026, 7, 7, 10, 0).Unix()))
	if got := snapshotSessionVolume(basic, session.RTH, session.PoolDay(now), now); got != nil {
		t.Fatalf("stale session volume accepted: %v", *got)
	}
	basic.UpdateTimestamp = nil
	if got := snapshotSessionVolume(basic, session.RTH, session.PoolDay(now), now); got == nil || *got != 42 {
		t.Fatalf("missing timestamp should remain usable, got %v", got)
	}
	basic.Volume = proto.Int64(-1)
	if got := snapshotSessionVolume(basic, session.RTH, session.PoolDay(now), now); got != nil {
		t.Fatalf("negative session volume accepted: %v", *got)
	}
	basic.Volume = proto.Int64(0)
	if got := snapshotSessionVolume(basic, session.RTH, session.PoolDay(now), now); got == nil || *got != 0 {
		t.Fatalf("zero session volume should remain usable, got %v", got)
	}
}

func TestOvernightSnapshotUsesRegularCloseAndActiveReceiptCycle(t *testing.T) {
	basic := snapshotBasic("A")
	basic.UpdateTimestamp = proto.Float64(float64(et(2026, 7, 10, 16, 0).Unix()))
	basic.Overnight = &qotcommon.PreAfterMarketData{Volume: proto.Int64(42), Turnover: proto.Float64(84)}
	for _, now := range []time.Time{et(2026, 7, 12, 20, 0), et(2026, 7, 13, 1, 0)} {
		day := session.PoolDay(now)
		if vol := snapshotSessionVolume(basic, session.Overnight, day, now); vol == nil || *vol != 42 {
			t.Fatalf("missing overnight volume at %v: %v", now, vol)
		}
		if turnover := snapshotTurnover(basic, session.Overnight, day, now); turnover == nil || *turnover != 84 {
			t.Fatalf("missing overnight turnover at %v: %v", now, turnover)
		}
	}
	now := et(2026, 7, 13, 21, 0)
	if vol := snapshotSessionVolume(basic, session.Overnight, session.PoolDay(now), now); vol != nil {
		t.Fatalf("prior night's overnight volume was reused: %v", *vol)
	}
}

func TestCurrentSessionItemClearsSessionVolumeAcrossPhase(t *testing.T) {
	value := int64(42)
	item := rankItem{sessionVolume: &value, sessionVolumePhase: session.PreMarket, sessionVolumePoolDay: session.PoolDay(et(2026, 7, 8, 8, 0))}
	got := currentSessionItem(item, session.RTH, session.PoolDay(et(2026, 7, 8, 10, 0)))
	if got.sessionVolume != nil {
		t.Fatalf("pre-market volume survived RTH transition: %v", *got.sessionVolume)
	}
}

func TestSnapshotMetricDateRejectsMismatchedObservation(t *testing.T) {
	rth := et(2026, 7, 8, 10, 0)
	basic := snapshotBasic("A")
	basic.UpdateTimestamp = proto.Float64(float64(et(2026, 7, 7, 20, 0).Unix()))
	if got, ok := snapshotMetricDate(rth, basic); ok || !got.IsZero() {
		t.Fatalf("stale RTH observation accepted: %v/%v", got, ok)
	}
	premarket := et(2026, 7, 8, 8, 0)
	basic.UpdateTimestamp = proto.Float64(float64(premarket.Unix()))
	if got, ok := snapshotMetricDate(premarket, basic); !ok || !got.Equal(session.PreviousTradingDay(session.Schedule(premarket).Date)) {
		t.Fatalf("premarket observation should retain prior base date: %v/%v", got, ok)
	}
	basic.UpdateTimestamp = nil
	basic.UpdateTime = nil
	if got, ok := snapshotMetricDate(rth, basic); ok || !got.IsZero() {
		t.Fatalf("missing observation timestamp accepted=%v/%v", got, ok)
	}
}

func TestFinishRelativeVolumeIncompleteRetries(t *testing.T) {
	now := et(2026, 7, 8, 10, 0)
	day, ok := relativeVolumeCacheDay(now)
	if !ok {
		t.Fatal("RTH must have a metric date")
	}
	p := New(config.Scan{}, nil, nil, clock.NewFake(now), nil, nil, nil)
	key := relativeVolumeCacheKey{symbol: "US.A", day: day}
	p.mu.Lock()
	p.relativeVolumePending[key] = true
	p.mu.Unlock()
	p.finishRelativeVolume(relativeVolumeRequest{key: key, now: now}, nil, false, nil)
	p.mu.RLock()
	entry := p.relativeVolumeCache[key]
	p.mu.RUnlock()
	if entry.complete || entry.terminal || entry.nextAttempt.IsZero() {
		t.Fatalf("incomplete history must stay retryable: %+v", entry)
	}
}

func TestCurrentSessionTurnoverRequiresPhaseAndPoolDay(t *testing.T) {
	value := 12.0
	day := session.PoolDay(et(2026, 7, 8, 10, 0))
	item := rankItem{Turnover: &value, turnoverPhase: session.RTH, turnoverPoolDay: day}
	if got := currentSessionItem(item, session.RTH, day); got.Turnover == nil {
		t.Fatal("matching phase and pool day cleared turnover")
	}
	if got := currentSessionItem(item, session.PreMarket, day); got.Turnover != nil {
		t.Fatalf("phase transition retained stale turnover: %+v", got)
	}
	if got := currentSessionItem(item, session.RTH, day+1); got.Turnover != nil {
		t.Fatalf("new pool day retained stale turnover: %+v", got)
	}
}

func TestApplyRelativeVolumeUsesDailySnapshotDate(t *testing.T) {
	now := et(2026, 7, 8, 10, 0)
	p := New(config.Scan{}, nil, nil, clock.NewFake(now), nil, nil, nil)
	day := session.Schedule(now).Date.UnixMilli()
	p.mu.Lock()
	p.relativeVolumeCache[relativeVolumeCacheKey{symbol: "US.A", day: day}] = relativeVolumeCacheEntry{
		profile: &relativeVolumeProfile{day: day, complete: true, mean: 100, count: 1},
	}
	p.mu.Unlock()
	daily := int64(50)
	items := map[string]rankItem{"US.A": {Symbol: "US.A", dailyRequired: true, dailyVolume: &daily, dailyDate: day}}
	p.applyRelativeVolumes(now, items)
	if items["US.A"].RelativeVolume == nil || *items["US.A"].RelativeVolume != 0.5 {
		t.Fatalf("daily relative volume=%v, want 0.5", items["US.A"].RelativeVolume)
	}
	p.applyRelativeVolumes(et(2026, 7, 8, 8, 0), items)
	if items["US.A"].RelativeVolume != nil {
		t.Fatalf("previous day's daily snapshot survived represented-date rollover: %v", items["US.A"].RelativeVolume)
	}
}

func TestSnapshotRefreshEnrichesDerivedSSRWithoutChangingCanonicalSymbol(t *testing.T) {
	fr := &fakeReq{snap: func([]string) (*snappb.Response, error) {
		s := marketSnap("A", 1, 105, 100, 999)
		s.Basic.LowPrice = proto.Float64(89)
		s.Basic.UpdateTimestamp = proto.Float64(float64(time.Date(2026, 7, 8, 10, 0, 0, 0, session.Loc()).Unix()))
		return snapResp(s), nil
	}}
	clk := clock.NewFake(et(2026, 7, 8, 10, 0))
	p := New(config.Scan{}, fr, &capturePub{}, clk, nil, nil, nil, ssr.New(nil))
	items := map[string]rankItem{"US.A": {Symbol: "US.A"}}
	p.refreshSnapshots(context.Background(), session.RTH, items)

	got := items["US.A"]
	if got.Symbol != "US.A" {
		t.Fatalf("snapshot enrichment changed canonical symbol: %+v", got)
	}
	if got.Last != 105 || !got.ShortSellRestricted {
		t.Fatalf("SSR should use the crossed low while preserving recovered current price: %+v", got)
	}
	rows := rankRowsFiltered([]rankItem{got}, nil, wsmsg.ScannerFilters{Mode: "most_active"})
	if len(rows) != 1 || !rows[0].ShortSellRestricted || rows[0].Symbol != "US.A" {
		t.Fatalf("SSR did not reach ScannerRow: %+v", rows)
	}
	if fr.snapCalls != 1 {
		t.Fatalf("SSR enrichment added a snapshot request: %d", fr.snapCalls)
	}
}

func TestBoardSurvivesCycleUntilPostMarketTransition(t *testing.T) {
	fr := &fakeReq{
		overnightRsp: &onpb.Response{RetType: proto.Int32(0), S2C: &onpb.S2C{DataList: []*onpb.OvernightRankItem{{Security: usSec("ON"), OvernightChangeRatio: proto.Float64(5), OvernightPrice: proto.Float64(2), OvernightVolume: proto.Int64(10)}}}},
		rankResp:     rankResp(rankItem{Symbol: "US.PRE", ChangePct: 6}),
		topMoversRsp: topResp(rankItem{Symbol: "US.RTH", ChangePct: 7}),
		afterHrsRsp:  &ahpb.Response{RetType: proto.Int32(0), S2C: &ahpb.S2C{DataList: []*ahpb.AfterHoursRankItem{{Security: usSec("POST"), AfterHoursChangeRatio: proto.Float64(8), AfterHoursPrice: proto.Float64(2), AfterHoursVolume: proto.Int64(10)}}}},
		snap: func(codes []string) (*snappb.Response, error) {
			out := make([]*snappb.Snapshot, 0, len(codes))
			for _, code := range codes {
				out = append(out, marketSnap(code, 1, 2, 1, 100))
			}
			return snapResp(out...), nil
		},
	}
	pub := &capturePub{}
	clk := clock.NewFake(et(2026, 7, 8, 2, 0))
	p := New(config.Scan{Enabled: true}, fr, pub, clk, nil, nil, nil)
	p.pollOnce(context.Background(), et(2026, 7, 8, 2, 0))
	p.pollOnce(context.Background(), et(2026, 7, 8, 10, 0))
	if got := len(pub.ranks[1].Rows); got != 3 {
		t.Fatalf("overnight/pre/RTH board rows=%d: %+v", got, pub.ranks[1].Rows)
	}
	p.pollOnce(context.Background(), et(2026, 7, 8, 16, 0))
	if got := pub.ranks[2].Rows; len(got) != 1 || got[0].Symbol != "US.POST" {
		t.Fatalf("post-market reset rows=%+v", got)
	}
}

func TestFetchRankSelectsSessionAPI(t *testing.T) {
	fr := &fakeReq{
		topMoversRsp: &tmrpb.Response{RetType: proto.Int32(0), S2C: &tmrpb.S2C{DataList: []*tmrpb.TopMoversRankItem{
			{Security: usSec("RTHX"), ChangeRatio: proto.Float64(7.5), CurPrice: proto.Float64(3.3), Volume: proto.Int64(11)}}}},
		afterHrsRsp: &ahpb.Response{RetType: proto.Int32(0), S2C: &ahpb.S2C{DataList: []*ahpb.AfterHoursRankItem{
			{Security: usSec("AHX"), AfterHoursChangeRatio: proto.Float64(4.2), AfterHoursPrice: proto.Float64(2.2), AfterHoursVolume: proto.Int64(22)}}}},
		overnightRsp: &onpb.Response{RetType: proto.Int32(0), S2C: &onpb.S2C{DataList: []*onpb.OvernightRankItem{
			{Security: usSec("ONX"), OvernightChangeRatio: proto.Float64(9.1), OvernightPrice: proto.Float64(1.1), OvernightVolume: proto.Int64(33)}}}},
		rankResp: rankResp(rankItem{Symbol: "US.PMX", ChangePct: 5.5, Last: 4.4, Volume: 44}),
	}
	p := newTestPoller(config.Scan{Enabled: true}, fr, &capturePub{})

	cases := []struct {
		phase  session.Phase
		symbol string
		pct    float64
	}{
		{session.RTH, "US.RTHX", 7.5},
		{session.PostMarket, "US.AHX", 4.2},
		{session.Overnight, "US.ONX", 9.1},
		{session.PreMarket, "US.PMX", 5.5},
		{session.Closed, "US.PMX", 5.5}, // Closed falls back to the pre-market board
	}
	for _, c := range cases {
		items, err := p.fetchRank(context.Background(), c.phase)
		if err != nil {
			t.Fatalf("phase %v: %v", c.phase, err)
		}
		if len(items) != 1 || items[0].Symbol != c.symbol || items[0].ChangePct != c.pct {
			t.Fatalf("phase %v: got %+v", c.phase, items)
		}
	}
}

func TestSessionKey(t *testing.T) {
	for phase, want := range map[session.Phase]string{
		session.RTH: "rth", session.PostMarket: "afterhours",
		session.Overnight: "overnight", session.PreMarket: "premarket", session.Closed: "premarket",
	} {
		if got := sessionKey(phase); got != want {
			t.Errorf("sessionKey(%v)=%q want %q", phase, got, want)
		}
	}
}

// spyFeed records Ensure/Release calls for pool-delta assertions.
type spyFeed struct {
	ensured  []feed.Demand
	released []string
}

func (s *spyFeed) Ensure(d feed.Demand) { s.ensured = append(s.ensured, d) }
func (s *spyFeed) Release(id string)    { s.released = append(s.released, id) }

func rows(syms ...string) []wsmsg.ScannerRow {
	out := make([]wsmsg.ScannerRow, len(syms))
	for i, s := range syms {
		out[i] = wsmsg.ScannerRow{Symbol: s}
	}
	return out
}

func TestUpdatePoolEnsuresWatchDemandsAndBackfills(t *testing.T) {
	sf := &spyFeed{}
	backfillCh := make(chan string, 2)
	clk := clock.NewFake(et(2026, 7, 8, 14, 0)) // RTH, well inside a pool day
	p := New(config.Scan{}, &fakeReq{}, &capturePub{}, clk, sf, func(_ context.Context, s string) { backfillCh <- s }, nil)

	p.updatePool(clk.Now(), rows("US.A", "US.B"))

	backfilled := make([]string, 0, 2)
	for len(backfilled) < 2 {
		select {
		case symbol := <-backfillCh:
			backfilled = append(backfilled, symbol)
		case <-time.After(time.Second):
			t.Fatalf("timed out waiting for backfills; got %v", backfilled)
		}
	}

	if len(sf.ensured) != 2 {
		t.Fatalf("want 2 Ensure calls, got %+v", sf.ensured)
	}
	if sf.ensured[0].ID != "scan:US.A" || sf.ensured[0].Symbol != "US.A" {
		t.Fatalf("Ensure[0]=%+v, want id scan:US.A", sf.ensured[0])
	}
	if len(sf.ensured[0].Subs) != 1 || sf.ensured[0].Subs[0] != feed.SubTicker ||
		sf.ensured[0].Focused || !sf.ensured[0].WantsHistory {
		t.Fatalf("pool must use ticker-only archive-warm watch shape: %+v", sf.ensured[0])
	}
	if !sf.ensured[0].BackgroundSeed {
		t.Fatalf("scanner demand must use background seed lane: %+v", sf.ensured[0])
	}
	if !reflect.DeepEqual(backfilled, []string{"US.A", "US.B"}) {
		t.Fatalf("backfilled=%v, want [US.A US.B]", backfilled)
	}
	if !reflect.DeepEqual(p.PoolSymbols(), []string{"US.A", "US.B"}) {
		t.Fatalf("PoolSymbols()=%v, want [US.A US.B]", p.PoolSymbols())
	}
}

func TestClosingLastScannerCancelsQueuedHistoryWork(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 14, 0))
	backfillStarted := make(chan string, 2)
	backfillCanceled := make(chan string, 2)
	p := New(config.Scan{}, nil, nil, clk, &spyFeed{}, func(ctx context.Context, symbol string) {
		backfillStarted <- symbol
		go func() {
			<-ctx.Done()
			backfillCanceled <- symbol
		}()
	}, nil)
	p.updatePool(clk.Now(), rows("US.A", "US.B"))
	if got := <-backfillStarted; got != "US.A" {
		t.Fatalf("immediate backfill = %s, want US.A", got)
	}
	p.clearPool()
	select {
	case got := <-backfillCanceled:
		if got != "US.A" {
			t.Fatalf("canceled backfill = %s, want US.A", got)
		}
	case <-time.After(time.Second):
		t.Fatal("closing the scanner did not cancel active backfill")
	}
	select {
	case got := <-backfillStarted:
		t.Fatalf("delayed backfill %s started after the scanner closed", got)
	case <-time.After(350 * time.Millisecond):
	}

	started := make(chan struct{})
	fetchCanceled := make(chan struct{})
	workerCtx, cancelWorker := context.WithCancel(context.Background())
	defer cancelWorker()
	p.relativeVolumeFetcher = func(ctx context.Context, _ string, _, _ time.Time) ([]feed.Bar, error) {
		close(started)
		<-ctx.Done()
		close(fetchCanceled)
		return nil, ctx.Err()
	}
	go p.runRelativeVolumeWorker(workerCtx)
	p.enqueueRelativeVolumeAt("US.C", clk.Now(), clk.Now().UnixMilli())
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("REL VOL fetch did not start")
	}
	p.clearPool()
	select {
	case <-fetchCanceled:
	case <-time.After(time.Second):
		t.Fatal("closing the scanner did not cancel REL VOL history")
	}
}

func TestRelativeVolumeQueueUsesPoolOnly(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 14, 0))
	symbols := make([]string, poolTrackN+1)
	for i := range symbols {
		symbols[i] = fmt.Sprintf("US.%02d", i)
	}
	p := New(config.Scan{}, &fakeReq{}, &capturePub{}, clk, &spyFeed{}, nil,
		func(context.Context, string, time.Time, time.Time) ([]feed.Bar, error) { return nil, nil })

	p.updatePool(clk.Now(), rows(symbols...))
	p.enqueueRelativeVolumeForPool(clk.Now())

	p.mu.RLock()
	queued := append([]relativeVolumeRequest(nil), p.relativeVolumeQueue...)
	p.mu.RUnlock()
	if len(queued) != poolTrackN {
		t.Fatalf("queued %d REL VOL requests, want %d", len(queued), poolTrackN)
	}
	for _, request := range queued {
		if request.key.symbol == symbols[poolTrackN] {
			t.Fatalf("transient non-pool row was queued: %+v", request)
		}
	}
}

func TestUpdatePoolReleasesOnDayReset(t *testing.T) {
	sf := &spyFeed{}
	clk := clock.NewFake(et(2026, 7, 8, 19, 0))
	p := New(config.Scan{}, &fakeReq{}, &capturePub{}, clk, sf, nil, nil) // nil backfill tolerated

	p.updatePool(et(2026, 7, 8, 19, 0), rows("US.A", "US.B")) // pool day D
	p.updatePool(et(2026, 7, 8, 20, 0), rows("US.C"))         // crosses 20:00 ET -> day D+1

	sort.Strings(sf.released)
	if !reflect.DeepEqual(sf.released, []string{"scan:US.A", "scan:US.B"}) {
		t.Fatalf("released=%v, want [scan:US.A scan:US.B]", sf.released)
	}
}

func TestUpdatePoolNilFeedInert(t *testing.T) {
	clk := clock.NewFake(et(2026, 7, 8, 14, 0))
	p := New(config.Scan{}, &fakeReq{}, &capturePub{}, clk, nil, nil, nil)
	p.updatePool(clk.Now(), rows("US.A")) // must not panic
	if p.PoolSymbols() != nil {
		t.Fatalf("nil feed must disable the pool: PoolSymbols()=%v", p.PoolSymbols())
	}
}

func TestPollOnceDrivesPool(t *testing.T) {
	fr := &fakeReq{
		rankResp: rankResp(rankItem{Symbol: "US.LOWF", ChangePct: 12.5, Last: 4.2, Volume: 300_000}),
		snap: func(codes []string) (*snappb.Response, error) {
			return snapResp(marketSnap("LOWF", 20_000_000, 4.2, 3.5, 300_000)), nil
		},
	}
	sf := &spyFeed{}
	clk := clock.NewFake(et(2026, 7, 8, 8, 0)) // pre-market
	p := New(config.Scan{Enabled: true, MinChangePct: 5, MaxFloatShares: 50_000_000, MinVolume: 100_000},
		fr, &capturePub{}, clk, sf, nil, nil)

	p.pollOnce(context.Background(), clk.Now())

	if len(sf.ensured) != 1 || sf.ensured[0].ID != "scan:US.LOWF" {
		t.Fatalf("pollOnce should Ensure the filtered top row via the pool: %+v", sf.ensured)
	}
}

func TestPositiveRelativeVolumeFilterStillWarmsPool(t *testing.T) {
	fr := &fakeReq{
		rankResp: rankResp(rankItem{Symbol: "US.LOWF", ChangePct: 12.5, Last: 4.2, Volume: 300_000}),
		snap: func([]string) (*snappb.Response, error) {
			return snapResp(marketSnap("LOWF", 20_000_000, 4.2, 3.5, 300_000)), nil
		},
	}
	sf := &spyFeed{}
	pub := &capturePub{}
	clk := clock.NewFake(et(2026, 7, 8, 8, 0))
	p := New(config.Scan{Enabled: true}, fr, pub, clk, sf, nil, func(context.Context, string, time.Time, time.Time) ([]feed.Bar, error) {
		return nil, nil
	})
	filters := p.Filters()
	filters.MinRelativeVolume = 2
	if err := p.SetFilters(filters); err != nil {
		t.Fatal(err)
	}
	p.pollOnce(context.Background(), clk.Now())
	if len(sf.ensured) != 1 || sf.ensured[0].ID != "scan:US.LOWF" {
		t.Fatalf("positive REL VOL must not block pool warming: %+v", sf.ensured)
	}
	if len(pub.ranks) != 1 || len(pub.ranks[0].Rows) != 0 {
		t.Fatalf("unavailable REL VOL should block new board admission: %+v", pub.ranks)
	}
	p.mu.RLock()
	queued := len(p.relativeVolumeQueue)
	p.mu.RUnlock()
	if queued != 1 {
		t.Fatalf("pool symbol should queue one archive read, queued=%d", queued)
	}
}
