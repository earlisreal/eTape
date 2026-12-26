// commands.go dispatches inbound WS "command" frames (SubmitOrder, Arm,
// GetConfig, SubscribeIndicator, ...) onto the exec.Core / store.Store /
// md.Core surfaces this package depends on only through the narrow execDoer,
// configStore, and indicatorCtl interfaces, so it stays testable with spies.
package uihub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/earlisreal/eTape/engine/internal/config"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/instrument"
	"github.com/earlisreal/eTape/engine/internal/locates"
	"github.com/earlisreal/eTape/engine/internal/md"
	"github.com/earlisreal/eTape/engine/internal/pricealert"
	"github.com/earlisreal/eTape/engine/internal/scan"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
	"github.com/earlisreal/eTape/engine/internal/venueprobe"
	"github.com/earlisreal/eTape/engine/internal/watchlist"
)

type execDoer interface {
	Do(exec.Command) exec.CmdAck
}

type configStore interface {
	GetConfig(key string) (string, bool, error)
	SetConfig(key, value string)
	DeleteConfig(key string)
}

type indicatorCtl interface {
	EnsureIndicator(connID uint64, id string, spec md.IndicatorSpec)
	ReleaseIndicator(connID uint64, id string)
}

type accountDemandCtl interface {
	Set(connID uint64, panelID string, venue exec.VenueID)
	ReleaseConnection(connID uint64)
}

// demandCtl is the hub surface the on-demand-subscription commands drive
// (satisfied by *Hub). EnsureDemand/ReleaseDemand are Run-loop-side; the
// blocking existence probe is done here in the conn goroutine via the feed
// getter before recording, so it never stalls the hub loop.
type demandCtl interface {
	EnsureDemand(connID uint64, d feed.Demand)
	ReleaseDemand(connID uint64, demandID string)
}

// venueAdmin is the file-only settings seam (satisfied by *venueadmin.Admin).
// It never touches the running gate/arm state — edits apply at next boot.
type venueAdmin interface {
	GetVenueSetup() (file, running config.VenueConfig, credKeys []string, moomooAttempted bool, err error)
	SetVenueSetup(vc config.VenueConfig) error
	GetDataSettings() (file, running config.DataSettings, err error)
	SetDataSettings(expected, next config.DataSettings) error
	PutCredential(name, keyID, secretKey string) error
	DeleteCredential(name string) error
}

// venueTester is the read-only credential-probe seam (satisfied by
// *venueprobe.Prober). Every implementation must be side-effect-free
// against the broker (GET-only) — see the plan's Global Constraints.
type venueTester interface {
	TestConnection(ctx context.Context, broker, env, credName, keyID, secretKey, accountID string) venueprobe.Result
}

// watchlistCtl is the watchlist surface the add/remove commands drive
// (satisfied by a *watchlist.List + *watchlist.Poller adapter, wired in
// startPollers). Nil until SetWatchlist runs — guard in the handler.
type watchlistCtl interface {
	Move(symbol, target, position string) error
	Add(symbol string) (added bool, err error)
	Remove(symbol string) (removed bool)
	Poke()
}
type scannerCtl interface {
	Filters() wsmsg.ScannerFilters
	SetFilters(wsmsg.ScannerFilters) error
}

type scannerWorkspaceCtl interface {
	SetScannerWorkspace(uint64, wsmsg.SetScannerWorkspaceArgs) error
	SetPanelFilters(string, string, wsmsg.ScannerFilters) error
	ReleaseScannerConnection(uint64)
	RemoveScannerWorkspace(string)
}

var workspaceIdentityPart = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)

func validateScannerWorkspaceConfig(workspaceID string, raw json.RawMessage) error {
	if !workspaceIdentityPart.MatchString(workspaceID) {
		return errors.New("invalid workspace identity")
	}
	var doc struct {
		Name   string `json:"name"`
		Panels []struct {
			ID       string `json:"id"`
			PanelID  string `json:"panelId"`
			Settings struct {
				ScannerFilters *wsmsg.ScannerFilters `json:"scannerFilters"`
			} `json:"settings"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil || doc.Name != workspaceID {
		return errors.New("invalid workspace document")
	}
	for _, panel := range doc.Panels {
		if panel.PanelID != "scanner" {
			continue
		}
		if !workspaceIdentityPart.MatchString(panel.ID) {
			return errors.New("invalid scanner panel identity")
		}
		if panel.Settings.ScannerFilters != nil {
			if err := scan.ValidateFilters(*panel.Settings.ScannerFilters); err != nil {
				return fmt.Errorf("invalid scanner filters: %w", err)
			}
		}
	}
	return nil
}

// watchlistBox boxes watchlistCtl for atomic.Pointer storage — same reason
// feedBox boxes Feed (hub.go): an interface value can't be atomically stored
// directly, and boxing sidesteps nil-pointer-vs-nil-interface ambiguity on Load.
type watchlistBox struct{ wl watchlistCtl }
type scannerBox struct{ scanner scannerCtl }
type knownSymbolBox struct{ fn func(string) bool }
type historyFallbackBox struct {
	fn func(context.Context, string) bool
}

// commands.tester holds the venueTester dependency; it is named "tester"
// rather than "probe" because *commands already has an unrelated probe
// method (symbol-existence validation for EnsureSymbol/FocusGroup) — a
// field and a method can't share a name on the same type.
type commands struct {
	priceAlerts           atomic.Pointer[pricealert.Manager]
	ex                    execDoer
	cfg                   configStore
	ind                   indicatorCtl
	dem                   demandCtl
	va                    venueAdmin
	feed                  func() Feed
	knownSymbol           atomic.Pointer[knownSymbolBox]
	historyFallback       atomic.Pointer[historyFallbackBox]
	tester                venueTester
	locates               LocateRegistry
	heldStopLimitIdentity map[string]string
	accountDemands        accountDemandCtl
	windowState           *windowStateRegistry
	onConfigSet           func(key, value string)
	restart               func()
	startDemo             func() error
	focusMain             func() bool
	wl                    atomic.Pointer[watchlistBox]
	scanner               atomic.Pointer[scannerBox]
}

func (cd *commands) setAccountDemandRegistry(r accountDemandCtl) { cd.accountDemands = r }

func (cd *commands) setWindowStateRegistry(r *windowStateRegistry) { cd.windowState = r }

func (cd *commands) releaseAccountDemand(connID uint64) {
	if cd.accountDemands != nil {
		cd.accountDemands.ReleaseConnection(connID)
	}
}

func (cd *commands) releaseWindowState(connID uint64) {
	if cd.windowState != nil {
		cd.windowState.release(connID)
	}
}

func newCommands(ex execDoer, cfg configStore, ind indicatorCtl, dem demandCtl, va venueAdmin, feed func() Feed, tester venueTester, locateRegistries ...LocateRegistry) *commands {
	var locateRegistry LocateRegistry
	if len(locateRegistries) > 0 {
		locateRegistry = locateRegistries[0]
	}
	return &commands{ex: ex, cfg: cfg, ind: ind, dem: dem, va: va, feed: feed, tester: tester,
		locates: locateRegistry, heldStopLimitIdentity: make(map[string]string)}
}

func (cd *commands) setHeldStopLimitIdentities(vms []venueMeta) {
	for _, v := range vms {
		if strings.EqualFold(v.Env, "live") && v.HeldStopLimitIdentity != "" {
			cd.heldStopLimitIdentity[v.ID] = v.HeldStopLimitIdentity
		}
	}
}

// watchlist loads the late-bound watchlistCtl (nil-safe: unset until
// SetWatchlist runs, e.g. in every test that doesn't wire one).
func (cd *commands) watchlist() watchlistCtl {
	if b := cd.wl.Load(); b != nil {
		return b.wl
	}
	return nil
}

// restartAckFlushDelay defers the actual restart trigger past the moment
// this handler returns its "accepted" ack, so the ack has time to be
// written to the WS connection before boot's shutdown drain cancels the
// conn's context (which would otherwise make the write a no-op — see
// conn.go's write path).
const restartAckFlushDelay = 200 * time.Millisecond

func blocked(reason string) wsmsg.AckMsg { return wsmsg.AckMsg{Status: "blocked", Reason: reason} }

func heldStopLimitAckKey(venue string) string      { return "held_stop_limit_ack:" + venue }
func heldLimitIfTouchedAckKey(venue string) string { return "held_limit_if_touched_ack:" + venue }

func ackFromCmd(a exec.CmdAck) wsmsg.AckMsg {
	status := wsmsg.AckStatus("accepted")
	if !a.Accepted {
		status = "blocked"
	}
	return wsmsg.AckMsg{Status: status, Reason: a.Reason, OrderID: a.OrderID}
}

func (cd *commands) handle(ctx context.Context, name string, args json.RawMessage, connID uint64, reply func(wsmsg.AckMsg)) (wsmsg.AckMsg, bool) {
	if ack, handled := cd.handlePriceAlert(name, args, connID); handled {
		return ack, false
	}
	switch name {
	case "GetCryptoScanner":
		var query struct {
			Exchange string `json:"exchange"`
		}
		if json.Unmarshal(args, &query) != nil || query.Exchange == "" {
			return blocked("Select a crypto exchange."), false
		}
		if cd.feed == nil {
			return blocked("Crypto List is unavailable in this workspace mode."), false
		}
		source, ok := cd.feed().(interface {
			CryptoScanner(context.Context, string) (wsmsg.CryptoScannerSnapshot, error)
		})
		if !ok {
			return blocked("Crypto List is unavailable in this workspace mode."), false
		}
		go func() {
			request, cancel := context.WithTimeout(ctx, 8*time.Second)
			defer cancel()
			snapshot, err := source.CryptoScanner(request, query.Exchange)
			if err != nil {
				reply(blocked(err.Error()))
				return
			}
			reply(wsmsg.AckMsg{Status: wsmsg.AckAccepted, Value: snapshot})
		}()
		return wsmsg.AckMsg{}, true
	case "ListPerpetualMarkets":
		var query wsmsg.ListPerpetualMarketsArgs
		if len(args) > 0 && json.Unmarshal(args, &query) != nil {
			return blocked("Invalid crypto exchange."), false
		}
		if cd.feed == nil {
			return blocked("Crypto markets are unavailable in this workspace mode."), false
		}
		catalog, ok := cd.feed().(interface {
			PerpetualMarkets(context.Context, string) ([]instrument.PerpetualMarket, error)
		})
		if !ok {
			return blocked("Crypto markets are unavailable in this workspace mode."), false
		}
		go func() {
			request, cancel := context.WithTimeout(ctx, 8*time.Second)
			defer cancel()
			markets, err := catalog.PerpetualMarkets(request, query.Exchange)
			if err != nil {
				reply(blocked("Could not load USDT perpetuals."))
				return
			}
			rows := make([]wsmsg.PerpetualMarket, 0, len(markets))
			for _, m := range markets {
				rows = append(rows, wsmsg.PerpetualMarket{Symbol: m.ID.String(), Exchange: m.ID.Exchange,
					Base: m.Base, Settlement: m.Settlement, TradingEnabled: m.TradingEnabled})
			}
			reply(wsmsg.AckMsg{Status: wsmsg.AckAccepted, Value: rows})
		}()
		return wsmsg.AckMsg{}, true
	case "SubmitTrail":
		var a wsmsg.SubmitTrailArgs
		if json.Unmarshal(args, &a) != nil {
			return blocked("bad args"), false
		}
		if a.Side != wsmsg.SideSell && a.Side != wsmsg.SideCover {
			return blocked("trail requires SELL or COVER"), false
		}
		return ackFromCmd(cd.ex.Do(exec.SubmitTrail{Venue: exec.VenueID(a.Venue), Symbol: a.Symbol, Side: sideFromWire(a.Side), PositionPct: a.PositionPct, Config: trailConfigFromWire(a.Config)})), false
	case "EditTrail":
		var a wsmsg.ConfigureTrailArgs
		if json.Unmarshal(args, &a) != nil {
			return blocked("bad args"), false
		}
		return ackFromCmd(cd.ex.Do(exec.EditTrail{Venue: exec.VenueID(a.Venue), OrderID: a.OrderID, ExpectedHeldPhase: exec.HeldPhase(a.ExpectedHeldPhase), ExpectedStop: a.ExpectedStop, Config: trailConfigFromWire(a.Config)})), false
	case "SubmitRiskEntry", "SubmitImmediateRiskEntry":
		var a wsmsg.SubmitRiskEntryArgs
		var immediate wsmsg.SubmitImmediateRiskEntryArgs
		if name == "SubmitImmediateRiskEntry" {
			if json.Unmarshal(args, &immediate) != nil || immediate.Risk.Side == "" {
				return blocked("bad immediate entry args"), false
			}
			a = immediate.Risk
		} else if json.Unmarshal(args, &a) != nil {
			return blocked("bad args"), false
		}
		side := exec.SideBuy
		switch a.Side {
		case "", "BUY":
		case "SHORT":
			side = exec.SideShort
		default:
			return blocked("invalid risk entry side"), false
		}
		var expectedSession *exec.OrderSession
		if a.ExpectedSession != "" {
			s := sessionFromWire(a.ExpectedSession)
			expectedSession = &s
		}
		submit := exec.SubmitRiskEntry{
			MarketOnTriggerRTH:   a.MarketOnTriggerRTH,
			EntryStopDistancePct: a.EntryStopDistancePct, ProtectionStopDistancePct: a.ProtectionStopDistancePct,
			ExpectedSession: expectedSession,
			Side:            side, SharedEntryID: a.SharedEntryID,
			Protection: func() *exec.TrailConfig {
				if a.Protection == nil {
					return nil
				}
				c := trailConfigFromWire(*a.Protection)
				return &c
			}(),
			Venue: exec.VenueID(a.Venue), Symbol: a.Symbol, BuyStop: a.BuyStop, SellStop: a.SellStop,
			Mode: a.Mode, Value: a.Value, MaxQty: a.MaxQty,
			BuyCushion:  exec.LimitCushion(a.BuyCushion),
			SellCushion: exec.LimitCushion(a.SellCushion),
		}
		if name == "SubmitImmediateRiskEntry" {
			return ackFromCmd(cd.ex.Do(exec.SubmitImmediateRiskEntry{SubmitRiskEntry: submit,
				EntryLimit: immediate.EntryLimit, ReviewedDepth: immediate.ReviewedDepth, CancelAfterMs: immediate.CancelAfterMs})), false
		}
		return ackFromCmd(cd.ex.Do(submit)), false
	case "SubmitPerpetualRiskEntry":
		var a wsmsg.SubmitPerpetualRiskEntryArgs
		if json.Unmarshal(args, &a) != nil || a.Side != wsmsg.SideBuy && a.Side != wsmsg.SideShort {
			return blocked("invalid perpetual risk entry"), false
		}
		entry := exec.SubmitPerpetualRiskEntry{Venue: exec.VenueID(a.Venue), Symbol: a.Symbol,
			Side: sideFromWire(a.Side), Trigger: a.Trigger, Stop: a.Stop, Leverage: a.Leverage, AutoLeverage: a.AutoLeverage,
			Cushion: exec.LimitCushion{Value: a.Cushion.Value, Unit: a.Cushion.Unit}, Budget: a.Budget, MaxQty: a.MaxQty, CollateralPct: a.CollateralPct,
			SharedStopID: a.SharedStopID}
		if core, ok := cd.ex.(interface {
			DoContext(context.Context, exec.Command) exec.CmdAck
		}); ok {
			go func() { reply(ackFromCmd(core.DoContext(ctx, entry))) }()
			return wsmsg.AckMsg{}, true
		}
		return ackFromCmd(cd.ex.Do(entry)), false
	case "SubmitOrder":
		var a wsmsg.SubmitOrderArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		var perpetual *exec.PerpetualOrder
		if a.Perpetual != nil {
			switch a.Side {
			case wsmsg.SideBuy, wsmsg.SideShort, wsmsg.SideSell, wsmsg.SideCover:
			default:
				return blocked("invalid perpetual direction"), false
			}
			perpetual = &exec.PerpetualOrder{Leverage: a.Perpetual.Leverage, ProtectionPrice: a.Perpetual.ProtectionPrice}
		}
		return ackFromCmd(cd.ex.Do(exec.SubmitOrder{
			PaperPeriod: a.PaperPeriod,
			BookPrice:   bookPriceFromWire(a.BookPrice),
			BookSizing:  (*exec.BookSizing)(a.BookSizing),
			Venue:       exec.VenueID(a.Venue), Symbol: a.Symbol,
			Side: sideFromWire(a.Side), Type: orderTypeFromWire(a.Type), TIF: tifFromWire(a.TIF),
			Session: sessionFromWire(a.Session),
			Qty:     a.Qty, DeferredPositionPct: a.DeferredPositionPct, LimitPrice: a.LimitPrice, StopPrice: a.StopPrice,
			RouteExpected: exec.HeldRoute(a.RouteExpected), RouteDeadlineMs: a.RouteDeadlineMs,
			Perpetual: perpetual,
		})), false
	case "ResumeHeldOrder":
		var a wsmsg.CancelOrderArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		return ackFromCmd(cd.ex.Do(exec.ResumeHeldOrder{Venue: exec.VenueID(a.Venue), OrderID: a.OrderID})), false
	case "AcknowledgeHeldStopLimit":
		var a wsmsg.AcknowledgeHeldStopLimitArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		identity := cd.heldStopLimitIdentity[a.Venue]
		if identity == "" {
			return blocked("live engine-held stop-limit is unavailable for this venue"), false
		}
		cd.cfg.SetConfig(heldStopLimitAckKey(a.Venue), identity)
		if flush, ok := cd.cfg.(interface{ Flush() }); ok {
			flush.Flush()
		}
		return ackFromCmd(cd.ex.Do(exec.AcknowledgeHeldStopLimit{Venue: exec.VenueID(a.Venue), Identity: identity})), false
	case "AcknowledgeHeldLimitIfTouched":
		var a wsmsg.AcknowledgeHeldLimitIfTouchedArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		identity := cd.heldStopLimitIdentity[a.Venue]
		if identity == "" {
			return blocked("live engine-held limit-if-touched is unavailable for this venue"), false
		}
		cd.cfg.SetConfig(heldLimitIfTouchedAckKey(a.Venue), identity)
		if flush, ok := cd.cfg.(interface{ Flush() }); ok {
			flush.Flush()
		}
		return ackFromCmd(cd.ex.Do(exec.AcknowledgeHeldLimitIfTouched{Venue: exec.VenueID(a.Venue), Identity: identity})), false
	case "CancelOrder":
		var a wsmsg.CancelOrderArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		return ackFromCmd(cd.ex.Do(exec.CancelOrder{Venue: exec.VenueID(a.Venue), OrderID: a.OrderID})), false
	case "ReplaceOrder":
		var a wsmsg.ReplaceOrderArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		return ackFromCmd(cd.ex.Do(exec.ReplaceOrder{
			ExpectedRiskEntryPhase: a.ExpectedRiskEntryPhase,
			ExpectedHeldPhase:      exec.HeldPhase(a.ExpectedHeldPhase),
			ExpectedStopPrice:      a.ExpectedStopPrice, ExpectedProtectionPrice: a.ExpectedProtectionPrice,
			PendingProtection: a.PendingProtection,
			Venue:             exec.VenueID(a.Venue), OrderID: a.OrderID,
			Qty: a.Qty, LimitPrice: a.LimitPrice, StopPrice: a.StopPrice,
		})), false
	case "Flatten":
		var a wsmsg.FlattenArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		return ackFromCmd(cd.ex.Do(exec.Flatten{Venue: exec.VenueID(a.Venue)})), false
	case "ResetBalance":
		var a wsmsg.ResetBalanceArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		return ackFromCmd(cd.ex.Do(exec.ResetBalance{Venue: exec.VenueID(a.Venue), Period: a.Period})), false
	case "RequestLocate":
		var a wsmsg.RequestLocateArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		if cd.locates == nil {
			return blocked("locate unsupported for selected venue"), false
		}
		provider, ok := cd.locates.ProviderFor(exec.VenueID(a.Venue))
		if !ok || provider == nil {
			return blocked("locate unsupported for selected venue"), false
		}
		req := locates.Request{
			Symbol: a.Symbol, Qty: a.Qty, LimitPrice: a.LimitPrice,
			AllOrNone: a.AllOrNone, IdempotencyKey: a.IdempotencyKey,
		}
		if req.Qty <= 0 || req.Qty%100 != 0 {
			return blocked("locate quantity must be a positive multiple of 100"), false
		}
		if strings.TrimSpace(req.LimitPrice) == "" {
			return blocked("locate limit price is required"), false
		}
		if strings.TrimSpace(req.IdempotencyKey) == "" {
			return blocked("locate idempotency key is required"), false
		}
		if err := req.Validate(); err != nil {
			return blocked(err.Error()), false
		}
		go func() {
			record, err := provider.CreateLocate(ctx, req)
			if err != nil {
				reply(wsmsg.AckMsg{Status: wsmsg.AckBlocked, Reason: err.Error(), Ambiguous: locates.IsAmbiguous(err)})
				return
			}
			reply(wsmsg.AckMsg{Status: wsmsg.AckAccepted, Value: locateRecordToWire(record)})
		}()
		return wsmsg.AckMsg{}, true
	case "KillSwitch":
		var a wsmsg.KillSwitchArgs
		_ = json.Unmarshal(args, &a) // empty ok => all venues
		return ackFromCmd(cd.ex.Do(exec.KillSwitch{Venue: exec.VenueID(a.Venue)})), false
	case "Arm":
		return ackFromCmd(cd.ex.Do(exec.Arm{})), false
	case "Disarm":
		return ackFromCmd(cd.ex.Do(exec.Disarm{})), false
	case "GetConfig":
		var a wsmsg.GetConfigArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		if strings.HasPrefix(a.Key, "workspace.") || a.Key == "windows.v1" {
			// Workspace readers can run immediately after an acknowledged queued save.
			if store, ok := cd.cfg.(interface{ Flush() }); ok {
				store.Flush()
			}
		}
		v, ok, err := cd.cfg.GetConfig(a.Key)
		if err != nil {
			return blocked("config read error"), false
		}
		if !ok {
			return wsmsg.AckMsg{Status: "accepted"}, false // absent key => accepted with no value
		}
		return wsmsg.AckMsg{Status: "accepted", Value: json.RawMessage(v)}, false
	case "SetConfig":
		var a wsmsg.SetConfigArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		if strings.HasPrefix(a.Key, "workspace.") {
			if err := validateScannerWorkspaceConfig(strings.TrimPrefix(a.Key, "workspace."), a.Value); err != nil {
				return blocked(err.Error()), false
			}
		}
		cd.cfg.SetConfig(a.Key, string(a.Value))
		if a.Key == "workspace.monitoring" || a.Key == "globalChartRisk" || a.Key == "orderConfig" || a.Key == "showLockTradingButton" {
			// Other workspace windows may read the value as soon as this write is acknowledged.
			if store, ok := cd.cfg.(interface{ Flush() }); ok {
				store.Flush()
			}
		}
		if cd.onConfigSet != nil {
			cd.onConfigSet(a.Key, string(a.Value))
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "DeleteConfig":
		var a wsmsg.DeleteConfigArgs
		if err := json.Unmarshal(args, &a); err != nil || a.Key == "" {
			return blocked("bad args"), false
		}
		cd.cfg.DeleteConfig(a.Key)
		if strings.HasPrefix(a.Key, "workspace.") {
			if b := cd.scanner.Load(); b != nil {
				if ctl, ok := b.scanner.(scannerWorkspaceCtl); ok {
					ctl.RemoveScannerWorkspace(strings.TrimPrefix(a.Key, "workspace."))
				}
			}
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "SetWindowState":
		var a wsmsg.SetWindowStateArgs
		if err := json.Unmarshal(args, &a); err != nil || cd.windowState == nil {
			return blocked("bad args"), false
		}
		return cd.windowState.set(connID, a), false
	case "SetAccountDemand":
		var a wsmsg.SetAccountDemandArgs
		if err := json.Unmarshal(args, &a); err != nil || strings.TrimSpace(a.PanelID) == "" {
			return blocked("bad args"), false
		}
		if cd.accountDemands != nil {
			cd.accountDemands.Set(connID, a.PanelID, exec.VenueID(a.Venue))
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "GetScannerFilters":
		if b := cd.scanner.Load(); b != nil {
			return wsmsg.AckMsg{Status: "accepted", Value: b.scanner.Filters()}, false
		}
		return blocked("scanner unavailable"), false
	case "SetScannerFilters":
		var a wsmsg.SetScannerFiltersArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		b := cd.scanner.Load()
		if b == nil {
			return blocked("scanner unavailable"), false
		}
		if a.Filters.SessionVolumeUnit == "" {
			a.Filters.SessionVolumeUnit = "K"
		}
		if a.WorkspaceID != "" || a.PanelID != "" {
			if a.WorkspaceID == "" || a.PanelID == "" {
				return blocked("invalid scanner identity"), false
			}
			ctl, ok := b.scanner.(scannerWorkspaceCtl)
			if !ok {
				return blocked("scanner workspace unavailable"), false
			}
			if err := ctl.SetPanelFilters(a.WorkspaceID, a.PanelID, a.Filters); err != nil {
				return blocked(err.Error()), false
			}
			return wsmsg.AckMsg{Status: "accepted", Value: a.Filters}, false
		}
		if err := b.scanner.SetFilters(a.Filters); err != nil {
			return blocked(err.Error()), false
		}
		raw, _ := json.Marshal(a.Filters)
		cd.cfg.SetConfig("scanner.filters.v2", string(raw))
		return wsmsg.AckMsg{Status: "accepted", Value: a.Filters}, false
	case "RefreshScanner":
		var a wsmsg.RefreshScannerArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		b := cd.scanner.Load()
		if b == nil {
			return blocked("scanner unavailable"), false
		}
		ctl, ok := b.scanner.(interface {
			RefreshScanner(uint64, wsmsg.RefreshScannerArgs) error
		})
		if !ok {
			return blocked("scanner refresh unavailable"), false
		}
		if err := ctl.RefreshScanner(connID, a); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "SetScannerWorkspace":
		var a wsmsg.SetScannerWorkspaceArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		b := cd.scanner.Load()
		if b == nil {
			return blocked("scanner unavailable"), false
		}
		ctl, ok := b.scanner.(scannerWorkspaceCtl)
		if !ok {
			return blocked("scanner workspace unavailable"), false
		}
		if err := ctl.SetScannerWorkspace(connID, a); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "SubscribeIndicator":
		var a struct {
			InstanceID string             `json:"instanceId"`
			Symbol     string             `json:"symbol"`
			Timeframe  string             `json:"timeframe"`
			Type       string             `json:"type"`
			Params     map[string]float64 `json:"params"`
		}
		if err := json.Unmarshal(args, &a); err != nil || a.InstanceID == "" {
			return blocked("bad args"), false
		}
		if a.Timeframe == "1s" && !alpacaMarginSymbol.MatchString(a.Symbol) {
			return blocked("1s charts require a U.S. stock"), false
		}
		cd.ind.EnsureIndicator(connID, a.InstanceID, md.IndicatorSpec{
			Symbol: a.Symbol, TF: session.Timeframe(a.Timeframe),
			Type: md.IndicatorType(a.Type), Params: a.Params,
		})
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "UnsubscribeIndicator":
		var a struct {
			InstanceID string `json:"instanceId"`
		}
		if err := json.Unmarshal(args, &a); err != nil || a.InstanceID == "" {
			return blocked("bad args"), false
		}
		cd.ind.ReleaseIndicator(connID, a.InstanceID)
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "EnsureSymbol":
		var a wsmsg.EnsureSymbolArgs
		if err := json.Unmarshal(args, &a); err != nil || a.DemandID == "" {
			return blocked("bad args"), false
		}
		if !supportedMarket(a.Symbol) {
			return blocked("unsupported market"), false
		}
		if reason := cd.probe(ctx, a.Symbol); reason != "" {
			return blocked(reason), false
		}
		d, ok := demandForProfile(fmt.Sprintf("dyn/%d/%s", connID, a.DemandID), a.Symbol, a.Profile)
		if !ok {
			return blocked("bad profile"), false
		}
		cd.dem.EnsureDemand(connID, d)
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "WatchlistAdd":
		var a wsmsg.WatchlistAddArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		wl := cd.watchlist()
		if wl == nil {
			return blocked("watchlist not ready"), false
		}
		sym := watchlist.Normalize(a.Symbol)
		if !strings.HasPrefix(sym, "US.") {
			return blocked("unsupported market"), false
		}
		if reason := cd.probe(ctx, sym); reason != "" {
			return blocked(reason), false
		}
		_, err := wl.Add(sym)
		if errors.Is(err, watchlist.ErrFull) {
			return blocked("watchlist full (400)"), false
		}
		if err != nil {
			return blocked("watchlist error"), false
		}
		wl.Poke()
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "WatchlistRemove":
		var a wsmsg.WatchlistRemoveArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		wl := cd.watchlist()
		if wl == nil {
			return blocked("watchlist not ready"), false
		}
		wl.Remove(a.Symbol) // idempotent — always accepted
		wl.Poke()
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "WatchlistMove":
		var a wsmsg.WatchlistMoveArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		wl := cd.watchlist()
		if wl == nil {
			return blocked("watchlist not ready"), false
		}
		if err := wl.Move(a.Symbol, a.Target, a.Position); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "ReleaseSymbol":
		var a wsmsg.ReleaseSymbolArgs
		if err := json.Unmarshal(args, &a); err != nil || a.DemandID == "" {
			return blocked("bad args"), false
		}
		cd.dem.ReleaseDemand(connID, fmt.Sprintf("dyn/%d/%s", connID, a.DemandID))
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "FocusGroup":
		var a wsmsg.FocusGroupArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		if !supportedMarket(a.Symbol) {
			return blocked("unsupported market"), false
		}
		if reason := cd.probe(ctx, a.Symbol); reason != "" {
			return blocked(reason), false
		}
		// Registers no demand — demands arrive from member panels as they follow.
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "GetVenueSetup":
		file, running, keys, moomooAttempted, err := cd.va.GetVenueSetup()
		if err != nil {
			return blocked("venue read error"), false
		}
		return wsmsg.AckMsg{Status: "accepted", Value: wsmsg.VenueSetup{
			File: venueConfigToWire(file), Running: venueConfigToWire(running), CredKeys: keys,
			Seed: wsmsg.SeedView{MoomooAttempted: moomooAttempted},
		}}, false
	case "SetVenueSetup":
		var a wsmsg.SetVenueSetupArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		if err := cd.va.SetVenueSetup(venueConfigFromWire(a.Venues, a.Gate)); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "GetDataSettings":
		file, running, err := cd.va.GetDataSettings()
		if err != nil {
			return blocked("settings read error"), false
		}
		return wsmsg.AckMsg{Status: "accepted", Value: wsmsg.DataSettingsSetup{
			File: wsmsg.DataSettings(file), Running: wsmsg.DataSettings(running),
			Defaults: wsmsg.DataSettings(config.Default().DataSettings()),
		}}, false
	case "SetDataSettings":
		var a wsmsg.SetDataSettingsArgs
		if err := json.Unmarshal(args, &a); err != nil || !completeDataSettingsArgs(args) {
			return blocked("bad args"), false
		}
		if err := cd.va.SetDataSettings(config.DataSettings(a.Expected), config.DataSettings(a.Settings)); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "PutCredential":
		var a wsmsg.PutCredentialArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		if a.Name == "" || a.KeyID == "" || a.SecretKey == "" {
			return blocked("name, keyId, and secretKey are required"), false
		}
		if err := cd.va.PutCredential(a.Name, a.KeyID, a.SecretKey); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "DeleteCredential":
		var a wsmsg.DeleteCredentialArgs
		if err := json.Unmarshal(args, &a); err != nil || a.Name == "" {
			return blocked("bad args"), false
		}
		if err := cd.va.DeleteCredential(a.Name); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "TestConnection":
		var a wsmsg.TestConnectionArgs
		if err := json.Unmarshal(args, &a); err != nil {
			return blocked("bad args"), false
		}
		pctx, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		r := cd.tester.TestConnection(pctx, a.Broker, a.Env, a.Credentials, a.KeyID, a.SecretKey, a.AccountID)
		return wsmsg.AckMsg{Status: "accepted", Value: resultToWire(r)}, false
	case "FocusMainWorkspace":
		if cd.focusMain == nil || !cd.focusMain() {
			return blocked("native main focus unavailable"), false
		}
		return wsmsg.AckMsg{Status: wsmsg.AckAccepted}, false
	case "RestartEngine":
		if cd.restart == nil {
			return blocked("restart not supported"), false
		}
		time.AfterFunc(restartAckFlushDelay, cd.restart)
		return wsmsg.AckMsg{Status: "accepted"}, false
	case "StartDemo":
		if cd.startDemo == nil {
			return blocked("demo switching not supported"), false
		}
		if err := cd.startDemo(); err != nil {
			return blocked(err.Error()), false
		}
		return wsmsg.AckMsg{Status: wsmsg.AckAccepted}, false
	default:
		return blocked("unknown command: " + name), false
	}
}

func completeDataSettingsArgs(raw json.RawMessage) bool {
	var args struct {
		Expected map[string]json.RawMessage `json:"expected"`
		Settings map[string]json.RawMessage `json:"settings"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return false
	}
	for _, fields := range []map[string]json.RawMessage{args.Expected, args.Settings} {
		for _, key := range []string{"openDHost", "openDPort", "quotaSlots", "scannerPremarketMs", "scannerRTHMs", "yahooNews", "tenSecondDays", "intradayDays", "dailyYears", "barRetentionDays", "recordingEnabled", "recordingRetentionDays", "recordingMaxBytes", "recordingMinFreeBytes"} {
			value, ok := fields[key]
			if !ok || string(value) == "null" {
				return false
			}
		}
	}
	return true
}

// probe validates a symbol exists; returns "" to accept, else a block reason.
// Skipped when the feed is nil (demo/tests) so those paths accept.
func (cd *commands) probe(ctx context.Context, symbol string) string {
	if known := cd.knownSymbol.Load(); known != nil && !instrument.IsPerpetual(symbol) && known.fn(symbol) {
		return ""
	}
	f := cd.feed()
	if f == nil {
		return ""
	}
	err := f.Validate(ctx, symbol)
	switch {
	case err == nil:
		return ""
	case errors.Is(err, feed.ErrUnknownSymbol):
		return "unknown symbol " + symbol
	default:
		if fallback := cd.historyFallback.Load(); fallback != nil && strings.HasPrefix(symbol, "US.") &&
			errors.Is(err, feed.ErrFeedUnavailable) && fallback.fn(ctx, symbol) {
			return ""
		}
		return "feed unavailable"
	}
}

func supportedMarket(sym string) bool {
	_, perpetual := instrument.ParsePerpetual(sym)
	return perpetual || strings.HasPrefix(sym, "US.") || strings.HasPrefix(sym, "HK.")
}

// demandForProfile builds the feed.Demand for a profile. focused adds SubBook
// only for US symbols (HK is LV1: a book sub retries forever). Returns ok=false
// for an unknown profile.
func demandForProfile(id, symbol, profile string) (feed.Demand, bool) {
	switch profile {
	case "chart":
		return feed.ChartDemand(id, symbol), true
	case "watch":
		return feed.WatchDemand(id, symbol), true
	case "book":
		return feed.Demand{ID: id, Symbol: symbol, Subs: []feed.SubType{feed.SubBook}, Focused: true}, strings.HasPrefix(symbol, "US.")
	case "focused":
		subs := []feed.SubType{feed.SubQuote, feed.SubTicker, feed.SubKL1m, feed.SubKLDay}
		if strings.HasPrefix(symbol, "US.") || instrument.IsPerpetual(symbol) {
			subs = append(subs, feed.SubBook)
		}
		return feed.Demand{ID: id, Symbol: symbol, Subs: subs, Focused: true, WantsHistory: true, CachedDaily: true}, true
	case "interest":
		return feed.Demand{ID: id, Symbol: symbol}, true
	default:
		return feed.Demand{}, false
	}
}

func sideFromWire(s wsmsg.Side) exec.Side {
	switch s {
	case wsmsg.SideSell:
		return exec.SideSell
	case wsmsg.SideShort:
		return exec.SideShort
	case wsmsg.SideCover:
		return exec.SideCover
	default:
		return exec.SideBuy
	}
}

func orderTypeFromWire(t wsmsg.OrderType) exec.OrderType {
	switch t {
	case wsmsg.OrderLimit:
		return exec.TypeLimit
	case wsmsg.OrderStop:
		return exec.TypeStop
	case wsmsg.OrderStopLimit:
		return exec.TypeStopLimit
	case wsmsg.OrderLimitIfTouched:
		return exec.TypeLimitIfTouched
	case wsmsg.OrderTrailingStop:
		return exec.TypeTrailingStop
	default:
		return exec.TypeMarket
	}
}

func tifFromWire(t wsmsg.TIF) exec.TIF {
	switch t {
	case wsmsg.TIFGTC:
		return exec.TIFGTC
	case wsmsg.TIFIOC:
		return exec.TIFIOC
	case wsmsg.TIFFOK:
		return exec.TIFFOK
	default:
		return exec.TIFDay
	}
}

// sessionFromWire defaults an absent/unrecognized value to SessionAuto — the
// safe, clock-inferred behavior — so a legacy client that never sends
// `session` (or a stale one) keeps today's submit behavior unchanged.
func sessionFromWire(s wsmsg.OrderSession) exec.OrderSession {
	switch s {
	case wsmsg.SessionRTH:
		return exec.SessionRTH
	case wsmsg.SessionExtended:
		return exec.SessionExtended
	case wsmsg.SessionOvernight:
		return exec.SessionOvernight
	default:
		return exec.SessionAuto
	}
}

func venueToWire(v config.Venue) wsmsg.Venue {
	return wsmsg.Venue{
		ID: v.ID, Broker: v.Broker, Env: v.Env, Credentials: v.Credentials, AccountID: v.AccountID,
		StartingBalance: v.StartingBalance,
		SlippageBps:     v.SlippageBps,
		FillModel:       v.FillModel,
		FillLatencyMs:   v.FillLatencyMs,
	}
}

func gateToWire(g config.Gate) wsmsg.Gate {
	vm := map[string]wsmsg.GateLimitsView{}
	for id, gv := range g.Venue {
		vm[id] = wsmsg.GateLimitsView{MaxOrderValue: gv.MaxOrderValue, MaxPositionValue: gv.MaxPositionValue, MaxPositionShares: gv.MaxPositionShares, MaxOpenOrders: gv.MaxOpenOrders}
	}
	return wsmsg.Gate{
		Global: wsmsg.GlobalLimitsView{MaxDayLoss: g.Global.MaxDayLoss, MaxSymbolPositionValue: g.Global.MaxSymbolPositionValue, MaxSymbolPositionShares: g.Global.MaxSymbolPositionShares},
		Venue:  vm,
	}
}

func venueConfigToWire(vc config.VenueConfig) wsmsg.VenueConfig {
	vs := make([]wsmsg.Venue, 0, len(vc.Venues))
	for _, v := range vc.Venues {
		vs = append(vs, venueToWire(v))
	}
	return wsmsg.VenueConfig{Venues: vs, Gate: gateToWire(vc.Gate)}
}

// resultToWire converts a venueprobe.Result into the TestConnection command's
// AckMsg.Value payload.
func resultToWire(r venueprobe.Result) wsmsg.TestConnectionResult {
	accts := make([]wsmsg.TestAccount, 0, len(r.Accounts))
	for _, a := range r.Accounts {
		accts = append(accts, wsmsg.TestAccount{AccountID: a.AccountID, AccountType: a.AccountType, Env: a.Env})
	}
	return wsmsg.TestConnectionResult{
		OK: r.OK, Env: r.Env, AccountID: r.AccountID, AccountType: r.AccountType,
		Message: r.Message, Accounts: accts,
	}
}

func venueConfigFromWire(venues []wsmsg.Venue, gate wsmsg.Gate) config.VenueConfig {
	vs := make([]config.Venue, 0, len(venues))
	for _, v := range venues {
		vs = append(vs, config.Venue{
			ID: v.ID, Broker: v.Broker, Env: v.Env, Credentials: v.Credentials, AccountID: v.AccountID,
			StartingBalance: v.StartingBalance,
			SlippageBps:     v.SlippageBps,
			FillModel:       v.FillModel,
			FillLatencyMs:   v.FillLatencyMs,
		})
	}
	vm := map[string]config.GateVenue{}
	for id, gv := range gate.Venue {
		vm[id] = config.GateVenue{MaxOrderValue: gv.MaxOrderValue, MaxPositionValue: gv.MaxPositionValue, MaxPositionShares: gv.MaxPositionShares, MaxOpenOrders: gv.MaxOpenOrders}
	}
	return config.VenueConfig{
		Venues: vs,
		Gate:   config.Gate{Global: config.GateGlobal{MaxDayLoss: gate.Global.MaxDayLoss, MaxSymbolPositionValue: gate.Global.MaxSymbolPositionValue, MaxSymbolPositionShares: gate.Global.MaxSymbolPositionShares}, Venue: vm},
	}
}
