package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/earlisreal/eTape/engine/internal/broker/alpaca"
	"github.com/earlisreal/eTape/engine/internal/broker/moomoo"
	"github.com/earlisreal/eTape/engine/internal/broker/sim"
	"github.com/earlisreal/eTape/engine/internal/broker/tradezero"
	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/config"
	"github.com/earlisreal/eTape/engine/internal/creds"
	"github.com/earlisreal/eTape/engine/internal/eligibility"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/feed/opend"
	getglobalstate "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/getglobalstate"
	"github.com/earlisreal/eTape/engine/internal/locates"
	"github.com/earlisreal/eTape/engine/internal/stockinfo"
	"github.com/earlisreal/eTape/engine/internal/uihub"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
	"google.golang.org/protobuf/proto"
)

func buildGateConfig(g config.Gate) exec.GateConfig {
	vc := map[exec.VenueID]exec.VenueLimits{}
	for id, v := range g.Venue {
		vc[exec.VenueID(id)] = exec.VenueLimits{
			MaxOrderValue: v.MaxOrderValue, MaxPositionValue: v.MaxPositionValue,
			MaxPositionShares: v.MaxPositionShares, MaxOpenOrders: v.MaxOpenOrders,
		}
	}
	return exec.GateConfig{
		Global: exec.GlobalLimits{
			MaxDayLoss: g.Global.MaxDayLoss, MaxSymbolPositionValue: g.Global.MaxSymbolPositionValue,
			MaxSymbolPositionShares: g.Global.MaxSymbolPositionShares,
		},
		Venue: vc,
	}
}

func venueMetas(cfg config.Config) []uihub.VenueMeta {
	return venueMetasWithHeldStopLimitAck(cfg, nil, nil, nil)
}

func venueMetasWithHeldStopLimitAck(cfg config.Config, identities, acknowledged, litAcknowledged map[exec.VenueID]string) []uihub.VenueMeta {
	out := make([]uihub.VenueMeta, 0, len(cfg.Venues))
	for _, v := range cfg.Venues {
		gv := cfg.Gate.Venue[v.ID]
		note := ""
		out = append(out, uihub.VenueMeta{
			ID: v.ID, Broker: v.Broker, Env: v.Env, Note: note,
			HeldStopLimitIdentity: identities[exec.VenueID(v.ID)],
			HeldStopLimitAcknowledged: identities[exec.VenueID(v.ID)] != "" &&
				acknowledged[exec.VenueID(v.ID)] == identities[exec.VenueID(v.ID)],
			HeldLimitIfTouchedAcknowledged: identities[exec.VenueID(v.ID)] != "" &&
				litAcknowledged[exec.VenueID(v.ID)] == identities[exec.VenueID(v.ID)],
			Gate: uihub.GateLimits{
				MaxOrderValue: gv.MaxOrderValue, MaxPositionValue: gv.MaxPositionValue,
				MaxPositionShares: gv.MaxPositionShares, MaxOpenOrders: gv.MaxOpenOrders,
			},
		})
	}
	return out
}

// heldStopLimitIdentities fingerprints the actual configured venue account,
// environment, credential material, and primary trigger-source endpoint without
// storing or exposing the credentials themselves.
func heldStopLimitIdentities(cfg config.Config, credentialFile creds.File) map[exec.VenueID]string {
	identities := make(map[exec.VenueID]string)
	for _, venue := range cfg.Venues {
		if !strings.EqualFold(venue.Env, "live") {
			continue
		}
		fields := []string{venue.ID, venue.Broker, venue.Env, venue.AccountID, cfg.OpenD.Addr(), venue.Credentials}
		if venue.Broker == "bingx-live" {
			fields = append(fields, "whole-position chart risk entry")
		}
		if pair, err := credentialFile.Get(venue.Credentials); err == nil {
			fields = append(fields, pair.KeyID, pair.SecretKey)
		}
		digest := sha256.Sum256([]byte(strings.Join(fields, "\x00")))
		identities[exec.VenueID(venue.ID)] = hex.EncodeToString(digest[:])
	}
	return identities
}

// startingBalances maps venue id -> the resolved starting balance for every
// sim venue (config.Venue.EffectiveStartingBalance, defaulting when unset).
// Non-sim venues are omitted; ResetBalance is structurally unsupported there.
func startingBalances(cfg config.Config) map[exec.VenueID]float64 {
	out := map[exec.VenueID]float64{}
	for _, v := range cfg.Venues {
		if v.Broker == "sim" {
			out[exec.VenueID(v.ID)] = v.EffectiveStartingBalance()
		}
	}
	return out
}

type venueBroker struct {
	ID     exec.VenueID
	Env    string
	Broker exec.Broker
	Run    func(ctx context.Context) // nil for sim; adapters' Run(ctx) returns no error (Plan 5)
}

// buildBrokers constructs one exec.Broker per configured venue and dispatches
// on Venue.Broker.
func buildBrokers(cfg config.Config, cr creds.File, clk clock.Clock, perpetual ...func(config.Venue) (exec.Broker, error)) ([]venueBroker, error) {
	out := make([]venueBroker, 0, len(cfg.Venues))
	topBarBudget := alpaca.NewTopBarBudget()
	for _, v := range cfg.Venues {
		id := exec.VenueID(v.ID)
		switch v.Broker {
		case "sim":
			out = append(out, venueBroker{ID: id, Env: v.Env, Broker: sim.New(id, clk, v.EffectiveStartingBalance(), sim.Options{SlippageBps: v.SlippageBps, FillLatencyMs: v.FillLatencyMs})})
		case "mexc-sim", "mexc", "bingx-vst", "bingx-live", "binance-demo":
			expected := "paper"
			if v.Broker == "mexc" || v.Broker == "bingx-live" {
				expected = "live"
			}
			if v.Env != expected || len(perpetual) == 0 {
				return nil, fmt.Errorf("venue %s: %s requires environment %s and its perpetual feed", v.ID, v.Broker, expected)
			}
			broker, err := perpetual[0](v)
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			registered := venueBroker{ID: id, Env: v.Env, Broker: broker}
			if runner, ok := broker.(interface{ Run(context.Context) }); ok {
				registered.Run = runner.Run
			}
			out = append(out, registered)
		case "tradezero":
			pair, err := cr.Get(v.Credentials)
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			a, err := tradezero.New(tradezero.Config{Venue: id, AccountID: v.AccountID, Creds: pair, Clock: clk})
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			out = append(out, venueBroker{ID: id, Env: v.Env, Broker: a, Run: a.Run})
		case "alpaca":
			pair, err := cr.Get(v.Credentials)
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			a, err := alpaca.New(alpaca.Config{Venue: id, Env: v.Env, Creds: pair, Clock: clk, TopBarBudget: topBarBudget})
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			out = append(out, venueBroker{ID: id, Env: v.Env, Broker: a, Run: a.Run})
		case "moomoo":
			accID, err := strconv.ParseUint(v.AccountID, 10, 64)
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			a, err := moomoo.New(moomoo.Config{Venue: id, AccountID: accID, Env: v.Env, Addr: cfg.OpenD.Addr(), Clock: clk})
			if err != nil {
				return nil, fmt.Errorf("venue %s: %w", v.ID, err)
			}
			out = append(out, venueBroker{ID: id, Env: v.Env, Broker: a, Run: a.Run})
		default:
			return nil, fmt.Errorf("venue %s: unknown broker %q", v.ID, v.Broker)
		}
	}
	return out, nil
}

// rttProber is health.New's unexported prober interface, restated here so
// this package can pass the moomoo/OpenD probe without importing health's
// internals.
type rttProber interface {
	ProbeRTT(ctx context.Context) (time.Duration, error)
}

type stockInfoAssetReader interface {
	AssetStatus(string) (stockinfo.AssetStatus, bool)
}

type alpacaStockInfoReader struct {
	adapter *alpaca.Adapter
}

func alpacaStockMarginReader(vbs []venueBroker) func(context.Context, wsmsg.QueryAlpacaStockMarginArgs) wsmsg.AlpacaStockMargin {
	var selected *alpaca.Adapter
	source := "paper"
	for _, venue := range vbs {
		adapter, ok := venue.Broker.(*alpaca.Adapter)
		if !ok {
			continue
		}
		if venue.Env == "live" {
			selected, source = adapter, "live"
			break
		}
		if selected == nil {
			selected = adapter
		}
	}
	if selected == nil {
		return nil
	}
	return func(ctx context.Context, args wsmsg.QueryAlpacaStockMarginArgs) wsmsg.AlpacaStockMargin {
		margin := selected.StockMargin(ctx, args.Symbol, args.Refresh)
		value := wsmsg.AlpacaStockMargin{Source: source, Long: margin.Long, Short: margin.Short, Stale: margin.Stale}
		if !margin.FetchedAt.IsZero() {
			value.FetchedAtMs = margin.FetchedAt.UnixMilli()
		}
		if !margin.NextCheck.IsZero() {
			value.NextCheckMs = margin.NextCheck.UnixMilli()
		}
		return value
	}
}

func (r alpacaStockInfoReader) AssetStatus(symbol string) (stockinfo.AssetStatus, bool) {
	status, ok := r.adapter.AssetStatus(symbol)
	if !ok {
		return stockinfo.AssetStatus{}, false
	}
	return stockinfo.AssetStatus{
		BorrowStatus: status.BorrowStatus,
		Shortable:    status.Shortable,
		Marginable:   status.Marginable,
		Tradable:     status.Tradable,
	}, true
}

// firstAlpacaAdapter returns the first configured Alpaca adapter. Keeping the
// concrete assertion here prevents another broker from being selected merely
// because it happens to expose a compatible read-only method.
func firstAlpacaAdapter(vbs []venueBroker) *alpaca.Adapter {
	for _, vb := range vbs {
		if a, ok := vb.Broker.(*alpaca.Adapter); ok {
			return a
		}
	}
	return nil
}

// locateRegistry preserves the exact Alpaca venue/account selected by the UI.
// The concrete assertion is intentional: no other broker is allowed to become
// a locate provider merely because it happens to grow compatible methods.
func locateRegistry(vbs []venueBroker) *locates.Registry {
	registry := locates.NewRegistry()
	for _, vb := range vbs {
		if a, ok := vb.Broker.(*alpaca.Adapter); ok {
			registry.Register(vb.ID, a)
		}
	}
	return registry
}

func venueEligibilityRegistry(vbs []venueBroker) *eligibility.Registry {
	registry := eligibility.NewRegistry()
	for _, vb := range vbs {
		if provider, ok := vb.Broker.(eligibility.Provider); ok {
			registry.Register(vb.ID, provider)
		}
	}
	return registry
}

func firstAlpacaAssetReader(vbs []venueBroker) stockInfoAssetReader {
	if a := firstAlpacaAdapter(vbs); a != nil {
		return alpacaStockInfoReader{adapter: a}
	}
	return nil
}

// resolveActiveVenue is retained for older boot tests and persisted-state
// decoding. Production routing no longer reads the legacy global value.
type persistedOrderConfig struct {
	ActiveVenue string `json:"activeVenue"`
}

func resolveActiveVenue(raw string, vbs []venueBroker) exec.VenueID {
	var saved persistedOrderConfig
	if json.Unmarshal([]byte(raw), &saved) == nil && saved.ActiveVenue != "" {
		for _, vb := range vbs {
			if vb.ID == exec.VenueID(saved.ActiveVenue) {
				return vb.ID
			}
		}
	}
	if len(vbs) > 0 {
		return vbs[0].ID
	}
	return ""
}

// errAlpacaLiveCreds is returned by resolveBackfillAlpacaCreds when the
// explicit backfill.alpaca.creds_key names the live Alpaca key. Read-only
// historical backfill has no business touching a real-money credential, and
// this refusal never falls through to auto-resolving a different (paper)
// alpaca venue — an operator who explicitly names alpaca-live gets the
// refusal, not a silent substitution.
var errAlpacaLiveCreds = errors.New("refusing alpaca-live creds for read-only historical fallback")

// resolveBackfillAlpacaCreds resolves the Alpaca credential pair used by the
// deep-history backfill's optional 1m fallback (config.BackfillAlpaca). The
// credentials-store redesign hands out random key names on every Venues-UI
// edit (e.g. "key-a48b723d"), so a standalone creds_key literal in
// config.toml drifts out of sync with what's actually stored; this resolves
// against the configured Alpaca venues instead (mirroring the configured
// "scan venues for alpaca" pattern), which the UI keeps in sync by
// construction.
//
// Resolution order:
//  1. cfg.Backfill.Alpaca.CredsKey, if non-empty: errAlpacaLiveCreds if it
//     names "alpaca-live" (never used for read-only backfill; this refusal
//     does NOT fall through to step 2); otherwise resolved via cr.Get and
//     returned if that succeeds. An unresolvable non-live key falls through
//     to step 2 (self-heals a stale/renamed key).
//  2. The first cfg.Venues entry with Broker == "alpaca" and Env != "live"
//     whose Credentials resolve via cr.Get. A live Alpaca venue is never
//     selected here.
//  3. An error if nothing above resolved.
//
// The returned label names what was used (the creds key, or the venue id
// plus its creds key) for logging only — never the secret pair itself.
func resolveBackfillAlpacaCreds(cfg config.Config, cr creds.File) (creds.Pair, string, error) {
	key := cfg.Backfill.Alpaca.CredsKey
	if key != "" {
		if key == "alpaca-live" {
			return creds.Pair{}, "", fmt.Errorf("%w (key %q)", errAlpacaLiveCreds, key)
		}
		if p, err := cr.Get(key); err == nil {
			return p, key, nil
		}
	}
	for _, v := range cfg.Venues {
		if v.Broker != "alpaca" || v.Env == "live" {
			continue
		}
		if p, err := cr.Get(v.Credentials); err == nil {
			return p, fmt.Sprintf("venue %s (%s)", v.ID, v.Credentials), nil
		}
	}
	return creds.Pair{}, "", fmt.Errorf("no resolvable alpaca creds for backfill fallback (creds_key %q, no usable non-live alpaca venue)", key)
}

// moomooProbe measures OpenD round-trip latency with a lightweight Qot_GetGlobalState.
type moomooProbe struct {
	c *opend.Client

	mu      sync.RWMutex
	offsets []int64
	sample  uihub.MarketClockSample
	have    bool
}

const (
	maxMarketClockProbeRTT = 2 * time.Second
	maxMarketClockOffset   = 24 * time.Hour
	marketClockWindow      = 5
)

func (p *moomooProbe) ProbeRTT(ctx context.Context) (time.Duration, error) {
	if p.c == nil {
		return 0, errors.New("no opend client")
	}
	start := time.Now()
	// UserID is a required (deprecated) proto2 field — a zero C2S{} fails to marshal.
	frame, err := p.c.Request(ctx, opend.ProtoGetGlobalState,
		&getglobalstate.Request{C2S: &getglobalstate.C2S{UserID: proto.Uint64(0)}})
	end := time.Now()
	rtt := end.Sub(start)
	if err != nil {
		return rtt, err
	}
	var response getglobalstate.Response
	if proto.Unmarshal(frame.Body, &response) != nil || response.GetRetType() != 0 {
		return rtt, nil
	}
	if offset, ok := marketClockOffset(response.GetS2C(), start.Add(rtt/2), rtt); ok {
		p.mu.Lock()
		p.offsets = append(p.offsets, offset)
		if len(p.offsets) > marketClockWindow {
			p.offsets = p.offsets[len(p.offsets)-marketClockWindow:]
		}
		p.sample = uihub.MarketClockSample{
			OffsetMs:  medianInt64(p.offsets),
			SampledAt: end,
			RTT:       rtt,
		}
		rollingOffset := p.sample.OffsetMs
		p.have = true
		p.mu.Unlock()
		s2c := response.GetS2C()
		slog.Debug("market clock sample", "serverTimeSec", s2c.GetTime(), "openDLocalTimeSec", s2c.GetLocalTime(),
			"engineMidpointMs", start.Add(rtt/2).UnixMilli(), "sampleOffsetMs", offset,
			"rollingOffsetMs", rollingOffset, "sampleRttMs", rtt.Milliseconds())
	}
	return rtt, nil
}

func (p *moomooProbe) LatestMarketClock(_ time.Time) (uihub.MarketClockSample, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.sample, p.have
}

// marketClockOffset reconstructs the upstream timestamp at the request
// midpoint. OpenD reports the server's whole-second `time` plus a fractional
// `localTime` captured at the same instant; reusing that fractional phase avoids
// the ±500ms error that adding a fixed half-second would introduce.
func marketClockOffset(s2c *getglobalstate.S2C, midpoint time.Time, rtt time.Duration) (int64, bool) {
	if s2c == nil || rtt <= 0 || rtt > maxMarketClockProbeRTT {
		return 0, false
	}
	serverMs, ok := reconstructedMarketTimeMs(s2c)
	if !ok {
		return 0, false
	}
	offset := serverMs - midpoint.UnixMilli()
	if offset < -maxMarketClockOffset.Milliseconds() || offset > maxMarketClockOffset.Milliseconds() {
		return 0, false
	}
	return offset, true
}

func reconstructedMarketTimeMs(s2c *getglobalstate.S2C) (int64, bool) {
	if s2c == nil || s2c.GetTime() <= 0 {
		return 0, false
	}
	local := s2c.GetLocalTime()
	if local <= 0 || math.IsNaN(local) || math.IsInf(local, 0) {
		return 0, false
	}
	frac := local - math.Floor(local)
	if frac < 0 || frac >= 1 {
		return 0, false
	}
	ms := float64(s2c.GetTime())*1000 + frac*1000
	if ms <= 0 || ms >= float64(math.MaxInt64) {
		return 0, false
	}
	return int64(math.Round(ms)), true
}

func medianInt64(values []int64) int64 {
	if len(values) == 0 {
		return 0
	}
	copyValues := append([]int64(nil), values...)
	sort.Slice(copyValues, func(i, j int) bool { return copyValues[i] < copyValues[j] })
	return copyValues[len(copyValues)/2]
}
