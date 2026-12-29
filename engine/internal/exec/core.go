package exec

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/instrument"
	"github.com/earlisreal/eTape/engine/internal/session"
)

// defaultRecoverSnapshotTimeout bounds each venue's Snapshot call during
// Recover when CoreConfig.RecoverSnapshotTimeout is unset. It is a short,
// fixed deadline, not the venue's own HTTP-client timeout (which can be
// 10-20+s) â€” one misconfigured/unreachable venue must not stall the whole
// boot sequence (Recover must fully complete before uihub starts listening).
const defaultRecoverSnapshotTimeout = 5 * time.Second

// Command is a UIâ†’engine execution command. Sealed union.
type Command interface{ isCommand() }

type SubmitOrder struct {
	PaperPeriod         string
	BookPrice           *BookPrice
	BookSizing          *BookSizing
	Perpetual           *PerpetualOrder
	Venue               VenueID
	Symbol              string
	Side                Side
	Type                OrderType
	TIF                 TIF
	Session             OrderSession
	Qty                 float64
	DeferredPositionPct float64
	LimitPrice          float64
	StopPrice           float64
	RouteExpected       HeldRoute
	RouteDeadlineMs     int64
}
type CancelOrder struct {
	Venue   VenueID
	OrderID string
}
type ReplaceOrder struct {
	ExpectedRiskEntryPhase  string
	ExpectedStopPrice       float64
	ExpectedProtectionPrice float64
	PendingProtection       bool
	Venue                   VenueID
	OrderID                 string
	Qty                     float64
	LimitPrice              float64
	StopPrice               float64
	ExpectedHeldPhase       HeldPhase
}
type Flatten struct{ Venue VenueID }
type KillSwitch struct{ Venue VenueID }
type Arm struct{}
type Disarm struct{}
type ConfigureHeldDemand struct{ Demand HeldDemandController }
type ResumeHeldOrder struct {
	Venue   VenueID
	OrderID string
}
type AcknowledgeHeldStopLimit struct {
	Venue    VenueID
	Identity string
}
type AcknowledgeHeldLimitIfTouched struct {
	Venue    VenueID
	Identity string
}

// ResetBalance is sim-only: cancels resting orders, flattens positions, and
// reseeds the account to the venue's configured starting balance (Core's
// booted CoreConfig.StartingBalance, never a value from the command itself).
type ResetBalance struct {
	Venue  VenueID
	Period string
}
type SetActiveVenue struct{ Venue VenueID }

func (SubmitOrder) isCommand()                   {}
func (CancelOrder) isCommand()                   {}
func (ReplaceOrder) isCommand()                  {}
func (Flatten) isCommand()                       {}
func (KillSwitch) isCommand()                    {}
func (Arm) isCommand()                           {}
func (Disarm) isCommand()                        {}
func (ConfigureHeldDemand) isCommand()           {}
func (ResumeHeldOrder) isCommand()               {}
func (AcknowledgeHeldStopLimit) isCommand()      {}
func (AcknowledgeHeldLimitIfTouched) isCommand() {}
func (ResetBalance) isCommand()                  {}
func (SetActiveVenue) isCommand()                {}

// CmdAck is the synchronous accepted|blocked ack; order outcomes arrive later as
// Updates.
type CmdAck struct {
	Accepted bool
	Reason   string
	OrderID  string
}

type cmdReq struct {
	cmd   Command
	reply chan CmdAck
}

type eligiblePreviewReq struct {
	symbol string
	reply  chan EligiblePrintPreview
	market chan ImmediateRiskMarket
}

// markState is the Core's latest-mark map; implements MarkSource.
type markState map[string]float64

func (m markState) LastTrade(sym string) (float64, bool) { v, ok := m[sym]; return v, ok }

// Core is the single-writer execution coordinator.
type Core struct {
	recoveryCalls sync.WaitGroup
	recovering    bool
	// RecoveryProgress reports local history reads and completed broker checks.
	RecoveryProgress       func(string)
	paperCalls             sync.WaitGroup
	paperCallTails         map[stockPaperBroker]chan struct{}
	venues                 []VenueID
	gate                   GateConfig
	store                  EventStore
	brokers                map[VenueID]Broker
	clk                    clock.Clock
	idgen                  *OrderIDGen
	syslog                 func(kind, detail string)
	startingBalance        map[VenueID]float64
	recoverSnapshotTimeout time.Duration

	cmds    chan cmdReq
	bevents chan BrokerEvent
	markCh  chan Mark
	printCh chan executionInput
	preview chan eligiblePreviewReq
	updates chan Update
	dropped atomic.Uint64

	state *State
	marks markState

	trades               *RoundTripAggregator
	positionOpens        *RoundTripAggregator
	cycles               *cycleProjection
	closed               *closedOrders
	closedRecoveryCutoff int64
	heldDemand           HeldDemandController
	printHealthy         bool
	lastPrintGapMs       int64
	lastPrintSeq         map[string]int64
	lastPrintDay         map[string]int64
	lastEligible         map[string]EligiblePrint
	perpetualBooks       map[string]TrailBook
	perpetualQuoteWait   map[string]bool
	protectionPrices     map[string]*protectionPrice
	protectionPending    map[string]pendingProtection
	protectionBooks      map[string]bool
	trailBooks           map[string]TrailBook
	trailCycles          map[trailCycleKey]trailCycle
	trailCandles         map[string]TrailCandle
	trailBookGeneration  uint64
	heldLiveIdentity     map[VenueID]string
	heldLiveAck          map[VenueID]string
	heldLiveLITAck       map[VenueID]string
	shutdownHeld         HeldShutdownSummary
	positionExecIDs      map[string]bool
	protectionChecks     map[VenueID]*protectionCheck
	pendingRiskLateExits map[string]riskLateExit
	protectionRevision   map[VenueID]uint64
	trailPositionChecks  map[VenueID]*trailPositionCheck
	recoveredWholeRisk   map[string]bool
}

// CoreConfig configures NewCore.
type CoreConfig struct {
	Venues  []VenueID
	Gate    GateConfig
	Store   EventStore
	Brokers map[VenueID]Broker
	Clock   clock.Clock
	IDGen   *OrderIDGen
	SysLog  func(kind, detail string) // optional; store.AppendSysEvent in prod
	// StartingBalance is the sim-only per-venue amount ResetBalance reseeds the
	// account to; baked in at boot, never read fresh from a command.
	StartingBalance map[VenueID]float64
	// RecoverSnapshotTimeout bounds each venue's Broker.Snapshot call during
	// Recover, so one misconfigured/unreachable venue can't stall the whole
	// boot past a short, fixed deadline. Zero means use
	// defaultRecoverSnapshotTimeout.
	RecoverSnapshotTimeout         time.Duration
	ActiveVenue                    VenueID
	HeldStopLimitLiveIdentity      map[VenueID]string
	HeldStopLimitAcknowledged      map[VenueID]string
	HeldLimitIfTouchedAcknowledged map[VenueID]string
}

func NewCore(cfg CoreConfig) *Core {
	sl := cfg.SysLog
	if sl == nil {
		sl = func(string, string) {}
	}
	recoverSnapshotTimeout := cfg.RecoverSnapshotTimeout
	if recoverSnapshotTimeout <= 0 {
		recoverSnapshotTimeout = defaultRecoverSnapshotTimeout
	}
	c := &Core{
		venues:                 cfg.Venues,
		gate:                   cfg.Gate,
		store:                  cfg.Store,
		brokers:                cfg.Brokers,
		clk:                    cfg.Clock,
		idgen:                  cfg.IDGen,
		syslog:                 sl,
		startingBalance:        cfg.StartingBalance,
		recoverSnapshotTimeout: recoverSnapshotTimeout,
		cmds:                   make(chan cmdReq),
		bevents:                make(chan BrokerEvent, 1024),
		markCh:                 make(chan Mark, 256),
		printCh:                make(chan executionInput, 8192),
		preview:                make(chan eligiblePreviewReq),
		updates:                make(chan Update, 4096),
		state:                  NewState(cfg.Venues),
		marks:                  markState{},
		trades:                 NewRoundTripAggregator(),
		positionOpens:          NewRoundTripAggregator(),
		cycles:                 newCycleProjection(),
		closed:                 newClosedOrders(),
		lastPrintSeq:           make(map[string]int64),
		lastPrintDay:           make(map[string]int64),
		lastEligible:           make(map[string]EligiblePrint),
		perpetualBooks:         make(map[string]TrailBook),
		perpetualQuoteWait:     make(map[string]bool),
		positionExecIDs:        make(map[string]bool),
		protectionChecks:       make(map[VenueID]*protectionCheck),
		protectionRevision:     make(map[VenueID]uint64),
		trailPositionChecks:    make(map[VenueID]*trailPositionCheck),
		recoveredWholeRisk:     make(map[string]bool),
		heldLiveIdentity:       cloneVenueStrings(cfg.HeldStopLimitLiveIdentity),
		heldLiveAck:            cloneVenueStrings(cfg.HeldStopLimitAcknowledged),
		heldLiveLITAck:         cloneVenueStrings(cfg.HeldLimitIfTouchedAcknowledged),
	}
	for v := range cfg.Gate.AccountRequired {
		// The stale transition is emitted only after the poller's five-failure
		// grace period; until then a venue is considered freshly armed.
		c.state.SetAccountFresh(v, true)
	}
	c.state.SetActiveVenue(cfg.ActiveVenue)
	// Master always boots disarmed â€” Recover never touches arm state, so a
	// restart is fully disarmed until a deliberate arm click.
	return c
}

func cloneVenueStrings(src map[VenueID]string) map[VenueID]string {
	dst := make(map[VenueID]string, len(src))
	for venue, value := range src {
		dst[venue] = value
	}
	return dst
}

func (c *Core) Updates() <-chan Update { return c.updates }

func (c *Core) DroppedUpdates() uint64 { return c.dropped.Load() }

// ShutdownHeldSummary is read after Run returns and summarizes the held-order
// safeguards performed during clean shutdown.
func (c *Core) ShutdownHeldSummary() HeldShutdownSummary { return c.shutdownHeld }

// Do submits a command and blocks for its accepted|blocked ack. Safe from any
// goroutine.
func (c *Core) Do(cmd Command) CmdAck {
	return c.DoContext(context.Background(), cmd)
}

// DoContext is the shutdown-safe form used by runtime observers that may be
// called while the top-level engine context is being canceled.
func (c *Core) DoContext(ctx context.Context, cmd Command) CmdAck {
	reply := make(chan CmdAck, 1)
	select {
	case c.cmds <- cmdReq{cmd: cmd, reply: reply}:
	case <-ctx.Done():
		return CmdAck{Accepted: false, Reason: "execution core stopped"}
	}
	select {
	case ack := <-reply:
		return ack
	case <-ctx.Done():
		return CmdAck{Accepted: false, Reason: "execution core stopped"}
	}
}

// FeedMark delivers a last-trade mark; keep-latest, drop-on-full (never blocks
// the caller â€” mirrors md.Core's mark path).
func (c *Core) FeedMark(m Mark) {
	select {
	case c.markCh <- m:
	default:
	}
}

// FeedEligiblePrint is intentionally lossless: dropping a trigger print would
// make locally-held custody unsafe, so this lane backpressures at capacity.
func (c *Core) FeedEligiblePrint(ctx context.Context, p EligiblePrint) {
	select {
	case c.printCh <- executionInput{Print: p}:
	case <-ctx.Done():
	}
}

// PreviewEligiblePrint reads the same single-writer trust state used for
// trigger evaluation. It never treats cached quote/snapshot prices as live.
func (c *Core) PreviewEligiblePrint(ctx context.Context, symbol string) EligiblePrintPreview {
	reply := make(chan EligiblePrintPreview, 1)
	select {
	case c.preview <- eligiblePreviewReq{symbol: symbol, reply: reply}:
	case <-ctx.Done():
		return EligiblePrintPreview{}
	}
	select {
	case preview := <-reply:
		return preview
	case <-ctx.Done():
		return EligiblePrintPreview{}
	}
}

// PublishBrokerEvent is the observer seam used by account polling and other
// engine-owned sources that are not broker event channels.
func (c *Core) PublishBrokerEvent(be BrokerEvent) {
	select {
	case c.bevents <- be:
	default:
		// Account refreshes are periodic; a full queue is safer to drop than to
		// block the poller and stall all venue refreshes.
	}
}

// emit sends an update; drop-and-count on overflow (uihub owns coalescing).
func (c *Core) emit(u Update) {
	select {
	case c.updates <- u:
	default:
		c.dropped.Add(1)
	}
}

func (c *Core) now() int64 { return c.clk.Now().UnixMilli() }

func isEngineOrderID(id string) bool { return strings.HasPrefix(id, "ET") }

// Recover rebuilds state at boot: replay today's persisted events, then seed
// account/positions/open-orders from each venue's broker snapshot. Call before
// Run.
func (c *Core) Recover(ctx context.Context) error {
	c.recovering = true
	defer func() { c.recovering = false }()
	stage := func(step string) {
		if c.RecoveryProgress != nil {
			c.RecoveryProgress(step)
		}
	}
	c.closed = newClosedOrders()
	cutoffMs := session.PoolDay(c.clk.Now()) * 1000
	c.closedRecoveryCutoff = cutoffMs
	defer func() { c.closedRecoveryCutoff = 0 }()
	fromMs := session.DayMs(c.now())
	stage("Reading execution journal")
	envs, err := c.store.ReadExecEventsSince(fromMs)
	if err != nil {
		return err
	}
	if history, ok := c.store.(perpetualRiskHistoryStore); ok {
		for v, b := range c.brokers {
			if !b.Capabilities().EngineHeldPerpetualRiskEntry {
				continue
			}
			riskEvents, err := history.ReadExecPerpetualRiskOrderHistories(v)
			if err != nil {
				return err
			}
			envs = append(envs, riskEvents...)
		}
		sort.Slice(envs, func(i, j int) bool { return envs[i].Seq < envs[j].Seq })
	}
	perpetualOutcomes := make(map[string]string)
	for i, env := range envs {
		if i > 0 && env.Seq == envs[i-1].Seq {
			continue
		}
		ev, err := DecodeEvent(env.Kind, env.Payload)
		if err != nil {
			return err
		}
		c.state.Apply(ev)
		if change, ok := ev.(HeldOrderChanged); ok && env.Source == SrcLocal.String() &&
			change.Held.Phase == HeldUnknown && change.Held.ChildClientID == change.OID {
			if reason, ok := strings.CutPrefix(change.Held.PausedReason, "activation outcome unknown: "); ok {
				perpetualOutcomes[change.OID] = reason
			}
		}
		if fill, ok := ev.(OrderFilled); ok && fill.PositionExecID != "" {
			c.positionExecIDs[positionExecKey(fill.F.Venue, fill.PositionExecID)] = true
		}
	}
	for v, vs := range c.state.Venues {
		for id, o := range vs.Orders {
			if p := o.Perpetual; p != nil && p.WholePosition && p.IsRiskEntry() && vs.Orders[p.ProtectionID].ID == "" &&
				(o.ExecutedQty > 0 || o.Working() && o.Held != nil && o.Held.ChildClientID != "") {
				c.recoveredWholeRisk[id] = true
			}
			if !o.Working() || o.Action == nil || o.Action.Phase != ActionRequested {
				continue
			}
			action := *o.Action
			action.Phase, action.Reason = ActionUnknown, "engine restarted before venue confirmation"
			if err := c.appendAndFold(OrderActionChanged{V: v, OID: id, Action: action, Ts: c.now()}, SrcReconcile); err != nil {
				return err
			}
		}
	}
	if err := c.recoverPerpetualOrders(); err != nil {
		return err
	}
	if err := c.recoverHeldPerpetualRejections(perpetualOutcomes); err != nil {
		return err
	}
	var history []EventEnvelope
	stage("Restoring Closed Orders")
	if hs, ok := c.store.(closedHistoryStore); ok {
		history, err = hs.ReadExecOrderHistoriesSince(cutoffMs)
		if err != nil {
			return err
		}
	} else {
		history, err = c.store.ReadExecEventsSince(cutoffMs)
		if err != nil {
			return err
		}
	}
	// Recovery can update an older risk entry when only its linked stop was
	// touched after the cutoff. Retain the entry's close from the startup replay.
	history = append(history, envs...)
	sort.SliceStable(history, func(i, j int) bool { return history[i].Seq < history[j].Seq })
	for i, env := range history {
		if i > 0 && env.Seq == history[i-1].Seq {
			continue
		}
		ev, err := DecodeEvent(env.Kind, env.Payload)
		if err != nil {
			return err
		}
		c.closed.apply(ev, env.Seq)
	}
	c.closed.seedState(c.state)
	foundBrokerOrders := make(map[string]bool)
	stage(fmt.Sprintf("Checking brokers 0 of %d", len(c.venues)))
	for i, v := range c.venues {
		b, ok := c.brokers[v]
		if !ok {
			continue
		}
		snapCtx, cancel := context.WithTimeout(ctx, c.recoverSnapshotTimeout)
		acct, pos, orders, err := b.Snapshot(snapCtx)
		cancel()
		stage(fmt.Sprintf("Checking brokers %d of %d", i+1, len(c.venues)))
		if err != nil {
			c.syslog("exec.recover", "snapshot "+string(v)+": "+err.Error())
			continue
		}
		c.state.ReconcileAccount(acct)
		c.positionOpens.reconcilePositions(v, pos)
		c.state.ReconcilePositions(v, pos)
		c.state.SetPositionsReady(v, true)
		externalOrders := make([]Order, 0, len(orders))
		for _, o := range orders {
			o.Venue = v
			foundBrokerOrders[o.ID] = true
			if _, exists := c.state.OrderVenue(o.ID); !exists && !c.closed.hasSeed(o.ID) {
				if isEngineOrderID(o.ID) {
					if err := c.appendAndFold(OrderSubmitted{Order: o}, SrcReconcile); err != nil {
						c.syslog("exec.recover", "persist adopted order "+o.ID+": "+err.Error())
						externalOrders = append(externalOrders, o)
					}
				} else {
					externalOrders = append(externalOrders, o)
				}
			} else {
				c.state.ReconcileOpenOrders(v, []Order{o})
				c.closed.adopt(o)
			}
		}
		c.state.ReconcileExternalOpenOrders(v, externalOrders)
		c.state.Venue(v).flattenBaselineReady = true
		c.maybeClearFlattenPending(v)
	}
	stage("Reconciling orders and protection")
	if hs, ok := c.store.(orderHistoryByIDStore); ok {
		ids := make([]string, 0)
		for _, vs := range c.state.Venues {
			for id, o := range vs.Orders {
				if o.Working() {
					ids = append(ids, id)
				}
			}
		}
		sort.Strings(ids)
		envs, err := hs.ReadExecOrderHistoriesFor(ids)
		if err != nil {
			return err
		}
		actions := make(map[string]OrderAction)
		for _, env := range envs {
			ev, err := DecodeEvent(env.Kind, env.Payload)
			if err != nil {
				return err
			}
			if action, ok := ev.(OrderActionChanged); ok {
				actions[action.OID] = action.Action
			}
		}
		for _, id := range ids {
			venue, ok := c.state.OrderVenue(id)
			if !ok {
				continue
			}
			action, ok := actions[id]
			if !ok {
				continue
			}
			if action.Phase == ActionRequested {
				action.Phase, action.Reason = ActionUnknown, "engine restarted before venue confirmation"
			}
			current := c.order(id)
			if current.Action == nil || *current.Action != action {
				if err := c.appendAndFold(OrderActionChanged{V: venue, OID: id, Action: action, Ts: c.now()}, SrcReconcile); err != nil {
					return err
				}
			}
		}
	}
	for _, vs := range c.state.Venues {
		for _, o := range vs.Orders {
			if _, paper := c.brokers[o.Venue].(stockPaperBroker); paper && o.Working() && (o.Held == nil || o.Held.ChildClientID != "") && !foundBrokerOrders[o.ID] {
				if err := c.appendAndFold(OrderCanceled{V: o.Venue, OID: o.ID, Ts: c.now(), Reason: "simulator engine restarted"}, SrcReconcile); err != nil {
					return err
				}
			}
		}
	}
	for _, id := range c.heldOrderIDs() {
		o := c.order(id)
		if o.Held == nil {
			continue
		}
		h := *o.Held
		if h.PerpetualArmPending {
			if err := c.appendAndFold(OrderRejected{V: o.Venue, OID: id, Ts: c.now(), Reason: "engine stopped before arming was verified; review a new entry"}, SrcReconcile); err != nil {
				return err
			}
			continue
		}
		if h.Trail != nil {
			c.recoverTrail(ctx, o, foundBrokerOrders[id])
			continue
		}
		if o.Perpetual != nil && h.ChildClientID != "" {
			if journal, ok := c.brokers[o.Venue].(perpetualOrderJournal); ok && !slices.Contains(journal.PendingOrderIDs(), id) {
				// The adapter records the child before its first exchange write.
				// An unjournaled activation cannot have reached the venue.
				if o.isPerpetualRiskStop() && !h.CancelRequested {
					h.Phase, h.PausedReason = HeldPaused, "engine stopped before protective close; resume manually"
					h.ChildClientID, h.ChildBrokerID = "", ""
					if err := c.appendAndFold(HeldOrderChanged{V: o.Venue, OID: id, Held: h, Ts: c.now()}, SrcReconcile); err != nil {
						return err
					}
					continue
				}
				if err := c.appendAndFold(OrderRejected{V: o.Venue, OID: id, Ts: c.now(), Reason: "engine stopped before perpetual order submission"}, SrcReconcile); err != nil {
					return err
				}
				continue
			}
		}
		switch h.Phase {
		case HeldWaiting, HeldArmed, HeldWaitingQuote, HeldPaused:
			if c.isFilledFixedRiskStop(o) {
				h.Phase, h.PausedReason = HeldPaused, riskCycleUnverified
			} else if h.Phase == HeldPaused && !stockRiskStopPausedForPrintGap(o) {
				continue
			} else {
				h.Phase, h.PausedReason = HeldPaused, "engine restarted; resume manually"
			}
		case HeldActivating:
			if foundBrokerOrders[id] {
				h.Phase, h.PausedReason = HeldWorking, ""
			} else {
				h.Phase, h.PausedReason = HeldUnknown, "restart during activation; reconcile manually, no repost"
			}
		case HeldUnknown:
			if o.RiskEntry == nil || o.RiskEntry.Immediate == nil || !foundBrokerOrders[id] {
				continue
			}
			if h.CancelRequested {
				h.Phase, h.CancelSent, h.PausedReason = HeldCancelRequested, true, "cancel resubmitted for reconciliation"
			} else {
				h.Phase, h.PausedReason = HeldWorking, ""
			}
		case HeldCancelRequested:
			h.CancelRequested = true
			if foundBrokerOrders[id] {
				h.CancelSent, h.PausedReason = true, "cancel resubmitted for reconciliation"
			} else {
				h.Phase, h.PausedReason = HeldUnknown, "cancel outcome unknown after restart"
			}
		default:
			continue
		}
		if err := c.appendAndFold(HeldOrderChanged{V: o.Venue, OID: o.ID, Held: h, Ts: c.now()}, SrcReconcile); err != nil {
			c.syslog("exec.recover", "persist held recovery "+id+": "+err.Error())
		}
		if h.Phase == HeldCancelRequested && foundBrokerOrders[id] {
			if b := c.brokers[o.Venue]; b != nil {
				c.startVenueAction(ctx, b, o.Venue, id, ActionCancel, ReplaceRequest{})
			}
		}
	}
	for v, vs := range c.state.Venues {
		for id, o := range vs.Orders {
			if !o.Working() || !foundBrokerOrders[id] || o.Action == nil || o.Action.Phase != ActionUnknown {
				continue
			}
			switch o.Action.Kind {
			case ActionSubmit:
				confirmed := *o.Action
				confirmed.Phase, confirmed.Reason = ActionConfirmed, ""
				if err := c.appendAndFold(OrderActionChanged{V: v, OID: id, Action: confirmed, Ts: c.now()}, SrcReconcile); err != nil {
					c.syslog("exec.recover", "persist submit confirmation "+id+": "+err.Error())
				}
			case ActionCancel:
				if o.Held == nil {
					if b := c.brokers[v]; b != nil {
						c.startVenueAction(ctx, b, v, id, ActionCancel, ReplaceRequest{})
					}
				}
			case ActionReplace:
				a := o.Action
				limitMatches := a.RequestedLimitPrice == 0 || math.Abs(o.LimitPrice-a.RequestedLimitPrice) < 1e-8
				stopMatches := a.RequestedStopPrice == 0 || math.Abs(o.StopPrice-a.RequestedStopPrice) < 1e-8
				qtyMatches := a.RequestedQty == 0 || math.Abs(o.Qty-a.RequestedQty) < 1e-8
				if limitMatches && stopMatches && qtyMatches {
					confirmed := *a
					confirmed.Phase, confirmed.Reason = ActionConfirmed, ""
					if err := c.appendAndFold(OrderActionChanged{V: v, OID: id, Action: confirmed, Ts: c.now()}, SrcReconcile); err != nil {
						c.syslog("exec.recover", "persist replace confirmation "+id+": "+err.Error())
					}
				}
			}
		}
	}
	for _, v := range c.venues {
		if c.state.PositionsReady(v) {
			if err := c.retireFlatRiskProtection(ctx, v, ""); err != nil {
				return err
			}
			c.syncPerpetualProtection(ctx, v)
		}
	}
	c.syncRiskVenue(ctx, "")
	for _, v := range c.venues {
		if c.state.PositionsReady(v) {
			c.protectionChecks[v] = &protectionCheck{verified: true, revision: c.protectionRevision[v], nextMs: c.now() + protectionCheckInterval.Milliseconds()}
		}
	}
	c.refreshProtectionWarnings(ctx)
	for _, row := range c.closed.snapshotSince(cutoffMs) {
		c.emit(ClosedOrderUpdate{ClosedOrder: row})
	}
	for _, vs := range c.state.Venues {
		for _, o := range vs.Orders {
			if o.Working() || o.RiskEntry != nil || o.RiskEntryID != "" {
				c.emit(OrderUpdate{Order: o})
			}
		}
	}
	c.recoverCycles(ctx)
	c.seedTrades(ctx)
	for _, v := range c.venues {
		if c.state.PositionsReady(v) {
			c.emit(PositionReadinessUpdate{Venue: v, Ready: true})
		}
	}
	for _, v := range c.venues {
		for _, p := range c.state.Venue(v).Positions {
			c.emitProjectedPosition(p)
		}
		if _, ok := c.brokers[v].(stockPaperBroker); ok {
			c.emitProjectedAccount(v)
		}
	}
	return nil
}

type cycleStore interface {
	SaveCycleCheckpoint(CycleCheckpoint) error
	LoadCycleCheckpoint(VenueID) (CycleCheckpoint, bool, error)
	QueryVenueFillsSince(context.Context, string, int64) ([]FillRow, error)
}

func (c *Core) recoverCycles(ctx context.Context) {
	start := session.TradingCycleStart(c.clk.Now()).UnixMilli()
	cs, _ := c.store.(cycleStore)
	for _, v := range c.venues {
		positions := make([]Position, 0, len(c.state.Venue(v).Positions))
		for _, p := range c.state.Venue(v).Positions {
			positions = append(positions, p)
		}
		if cs == nil {
			c.cycles.bootstrap(v, start, positions)
			continue
		}
		cp, ok, err := cs.LoadCycleCheckpoint(v)
		if err != nil || !ok || cp.StartMs != start {
			c.cycles.bootstrap(v, start, positions)
			continue
		}
		c.cycles.restore(cp)
		fills, err := cs.QueryVenueFillsSince(ctx, string(v), start)
		if err != nil {
			c.syslog("exec.recover", "cycle fills: "+err.Error())
			continue
		}
		for _, row := range fills {
			side, ok := sideFromString(row.Side)
			if !ok {
				continue
			}
			c.cycles.applyFill(Fill{Venue: v, OrderID: row.OrderID, Symbol: row.Symbol, Side: side, Qty: row.Qty, Price: row.Price, TsMs: row.TsMs})
		}
	}
}

// seedTrades rebuilds today's closed round-trips from persisted fills, so a
// restart doesn't lose Trade History for the current trading day (round trips
// themselves are derived, not persisted â€” only the underlying fills are).
// Scoped to the 20:00-ET pool day (session.PoolDay), NOT the ET-midnight
// boundary Recover's event replay above uses for orders â€” those are
// deliberately different windows. LIMITATION: a position opened before the
// 20:00-ET roll and closed today is misattributed (its opening fills fall
// outside this window) â€” acceptable for an intraday tool; a documented
// follow-up, not fixed here.
func (c *Core) seedTrades(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	fromMs := session.PoolDay(c.clk.Now()) * 1000
	fills, err := c.store.QueryFillsSince(ctx, fromMs)
	if err != nil {
		c.syslog("exec.recover", "seed trades: "+err.Error())
		return
	}
	parsed := make([]Fill, 0, len(fills))
	for _, f := range fills {
		if _, paper := c.brokers[VenueID(f.Venue)].(stockPaperBroker); paper {
			continue
		}
		side, ok := sideFromString(f.Side)
		if !ok {
			c.syslog("exec.recover", "seed trades: unparseable Side "+f.Side+" for "+f.Symbol+"@"+string(f.Venue))
			continue
		}
		parsed = append(parsed, Fill{Venue: VenueID(f.Venue), OrderID: f.OrderID, Symbol: f.Symbol, Side: side, Qty: f.Qty, Price: f.Price, TsMs: f.TsMs, Multiplier: f.Multiplier})
	}
	positions := make([]Position, 0)
	for _, v := range c.venues {
		for _, p := range c.state.Venue(v).Positions {
			positions = append(positions, p)
		}
	}
	c.positionOpens.rebuildOpenPositions(positions, parsed)
	for _, f := range parsed {
		for _, t := range c.trades.applyTradeFill(f) {
			c.emit(TradeUpdate{Trade: t})
		}
	}
}

// Run is the single writer. It pumps every venue's broker events into the inbox
// and processes commands, broker events, and marks one at a time until ctx ends.
//
// Deliberately no panic recovery here: this plan's architecture treats process
// crash+restart as the safe recovery path â€” Recover reconstructs State
// deterministically from the durable event log plus each venue's broker
// snapshot on every boot. Catching a panic and continuing would risk running
// on in-memory state left inconsistent by whatever the panic interrupted
// mid-mutation, which is a worse failure mode than a visible crash.
func (c *Core) Run(ctx context.Context) error {
	defer c.paperCalls.Wait()
	for v, b := range c.brokers {
		go c.pump(ctx, v, b)
	}
	cycleTimer := c.clk.After(time.Until(session.NextTradingCycleStart(c.clk.Now())))
	heldTimer := c.clk.NewTicker(time.Second)
	defer heldTimer.Stop()
	var priceTimer <-chan time.Time
	var priceDeadline int64
	for {
		next := c.protectionDeadline(ctx)
		if cancel := c.immediateCancelDeadline(ctx); cancel > 0 && (next == 0 || cancel < next) {
			next = cancel
		}
		if next != priceDeadline {
			priceDeadline = next
			priceTimer = nil
			if next > 0 {
				priceTimer = c.clk.After(time.Duration(next-c.now()) * time.Millisecond)
			}
		}
		select {
		case <-ctx.Done():
			c.paperCalls.Wait()
			c.shutdownHeldOrders()
			return ctx.Err()
		case req := <-c.cmds:
			if cmd, ok := req.cmd.(SubmitImmediateRiskEntry); ok {
				admission := &immediateRiskAdmission{cmd: cmd, reply: req.reply}
				if ack := c.handleImmediateRiskEntry(ctx, admission); admission.entryID == "" {
					req.reply <- ack
				}
			} else {
				req.reply <- c.handleCmd(ctx, req.cmd)
			}
			c.refreshProtectionWarnings(ctx)
		case be := <-c.bevents:
			c.handleBrokerEvent(ctx, be)
			c.checkTrailPositions(ctx)
		case m := <-c.markCh:
			c.marks[m.Symbol] = m.Price
			c.cycles.mark(m.Symbol, m.Price)
			for _, v := range c.venues {
				c.emitProjectedAccount(v)
			}
		case p := <-c.printCh:
			if p.PerpetualMark != "" {
				c.checkPerpetualRiskStops(ctx, p.PerpetualMark)
			} else if p.Candle != nil {
				c.handleTrailCandle(*p.Candle)
			} else if p.Book != nil {
				if instrument.IsPerpetual(p.Book.Symbol) {
					c.handlePerpetualBook(ctx, *p.Book)
				} else {
					c.handleTrailBook(ctx, *p.Book)
				}
			} else {
				c.handleEligiblePrint(ctx, p.Print)
			}
			if p.Done != nil {
				close(p.Done)
			}
		case req := <-c.preview:
			if req.market != nil {
				req.market <- c.immediateRiskMarket(req.symbol)
				break
			}
			p, ok := c.lastEligible[req.symbol]
			preview := EligiblePrintPreview{}
			if ok && c.printHealthy && c.freshEligiblePrint(p) {
				preview = EligiblePrintPreview{Price: p.Price, TsMs: p.TsMs, Trusted: true}
			}
			req.reply <- preview
		case <-heldTimer.C():
			c.expireHeldOrders(ctx)
			c.refreshHeldPerpetualOpening(ctx)
			c.checkPerpetualRiskStops(ctx, "")
			c.refreshProtectionWarnings(ctx)
		case <-priceTimer:
			priceDeadline = 0
		case <-cycleTimer:
			c.rollCycle()
			cycleTimer = c.clk.After(session.NextTradingCycleStart(c.clk.Now()).Sub(c.clk.Now()))
		}
	}
}

func (c *Core) rollCycle() {
	start := session.TradingCycleStart(c.clk.Now()).UnixMilli()
	cs, _ := c.store.(cycleStore)
	for _, v := range c.venues {
		vs := c.state.Venue(v)
		positions := make([]Position, 0, len(vs.Positions))
		for _, p := range vs.Positions {
			positions = append(positions, p)
		}
		c.cycles.reset(v, start, positions)
		if cs != nil {
			if err := cs.SaveCycleCheckpoint(*c.cycles.byVenue[v]); err != nil {
				c.syslog("exec.cycle", err.Error())
			}
		}
		c.emitProjectedAccount(v)
		for _, p := range positions {
			c.emitProjectedPosition(p)
		}
	}
}

func (c *Core) emitProjectedAccount(v VenueID) {
	acct := c.state.Venue(v).Account
	if acct.TsMs == 0 && acct.Equity == 0 && acct.BuyingPower == 0 && acct.AvailableCash == 0 && acct.Realized == 0 && acct.DayPnL == 0 {
		return
	}
	c.emit(c.projectedAccount(v))
}

func (c *Core) projectedAccount(v VenueID) AccountUpdate {
	acct := c.state.Venue(v).Account
	start, open, realized, day := c.cycles.account(v)
	if paper := acct.Paper; paper != nil && paper.CycleStartMs != 0 {
		return AccountUpdate{Account: acct, MasterArmed: c.state.MasterArmed,
			CycleStartMs: paper.CycleStartMs, CycleRealized: paper.CycleRealized, DisplayDayPnL: acct.DayPnL}
	}
	if acct.Currency == "USDT" || acct.Currency == "VST" {
		open, realized, day = acct.Realized, acct.Realized, acct.DayPnL
	}
	if b := c.brokers[v]; b != nil && (b.Capabilities().AuthoritativeDayPnL || b.Capabilities().CalculatedDayPnL) {
		day = acct.DayPnL
	}
	return AccountUpdate{Account: acct, MasterArmed: c.state.MasterArmed,
		CycleStartMs: start, CycleRealized: realized, DisplayRealized: open, DisplayDayPnL: day}
}

func (c *Core) emitProjectedPosition(p Position) {
	p.DayBasis = c.cycles.position(p.Venue, p.Symbol).Basis
	if opened := c.positionOpens.OpenMs(p.Venue, p.Symbol); opened > 0 {
		p.OpenedMs = opened
	}
	c.emit(PositionUpdate{Position: p})
}

// pump forwards one venue's broker events into the shared inbox.
func (c *Core) pump(ctx context.Context, _ VenueID, b Broker) {
	ch := b.Events()
	for {
		select {
		case <-ctx.Done():
			return
		case be, ok := <-ch:
			if !ok {
				return
			}
			select {
			case c.bevents <- be:
			case <-ctx.Done():
				return
			}
		}
	}
}

// appendAndFold persists an event synchronously (append failure is returned so
// the submit path can block), then folds it and emits the matching Update.
func (c *Core) appendAndFold(ev Event, src Source) error {
	return c.foldEvent(ev, src, 0)
}

func (c *Core) foldEvent(ev Event, src Source, seq int64) error {
	var prior Order
	var hadPrior bool
	if filled, ok := ev.(OrderFilled); ok {
		prior = c.order(filled.F.OrderID)
		_, hadPrior = c.state.OrderVenue(filled.F.OrderID)
		qtyDelta := filled.CumQty - prior.ExecutedQty
		// A broker snapshot can already account for part of a queued fill.
		if seq == 0 && hadPrior && prior.Venue == filled.F.Venue && qtyDelta > 0 && finitePositive(filled.F.Qty) &&
			normalizedStockQuantity(filled.F.Symbol, qtyDelta-filled.F.Qty) == 0 {
			filled.F.EntryPrice = c.fillEntryPrice(filled)
		}
		ev = filled
	}
	if seq == 0 {
		env := EnvelopeOf(ev, src, 0)
		fill, _ := FillRowOf(ev)
		var err error
		seq, err = c.store.AppendExecEvent(env, fill)
		if err != nil {
			return err
		}
	}
	c.state.Apply(ev)
	c.protectionRevision[ev.Venue()]++
	if filled, ok := ev.(OrderFilled); ok {
		c.applyPositionFill(filled, prior, hadPrior)
	}
	for _, row := range c.closed.apply(ev, seq) {
		if c.closedRecoveryCutoff == 0 || row.Order.UpdatedMs >= c.closedRecoveryCutoff {
			c.emit(ClosedOrderUpdate{ClosedOrder: row})
		}
	}
	c.emitForEvent(ev)
	if filled, ok := ev.(OrderFilled); ok {
		if p, found := c.state.Venue(filled.F.Venue).Positions[filled.F.Symbol]; found {
			c.emitProjectedPosition(p)
		} else {
			c.emitProjectedPosition(Position{Venue: filled.F.Venue, Symbol: filled.F.Symbol})
		}
	}
	return nil
}

func positionExecKey(v VenueID, id string) string { return string(v) + "\x00" + id }

func (c *Core) fillEntryPrice(e OrderFilled) float64 {
	f := e.F
	if e.PositionFromSnapshot || e.EstimatedPrice || !finitePositive(f.Price) ||
		!c.state.PositionsReady(f.Venue) || c.trailPositionChecks[f.Venue] != nil ||
		(e.PositionExecID != "" && c.positionExecIDs[positionExecKey(f.Venue, e.PositionExecID)]) {
		return 0
	}
	p := c.state.Venue(f.Venue).Positions[f.Symbol]
	if p.Qty == 0 || (p.Qty > 0) == longward(f.Side) || !finitePositive(p.AvgPrice) {
		return 0
	}
	return p.AvgPrice
}

func (c *Core) applyPositionFill(e OrderFilled, prior Order, hadPrior bool) {
	if !c.state.PositionsReady(e.F.Venue) || e.F.Symbol == "" || !hadPrior || e.CumQty <= prior.ExecutedQty {
		return
	}
	if e.PositionExecID != "" {
		key := positionExecKey(e.F.Venue, e.PositionExecID)
		if c.positionExecIDs[key] {
			return
		}
		c.positionExecIDs[key] = true
	}
	if e.PositionFromSnapshot {
		return
	}
	if c.trailPositionChecks[e.F.Venue] != nil {
		return
	}
	// Use the order's cumulative delta, not the push's last-fill quantity. A
	// reconnect snapshot can already include a queued fill; the next fill push
	// then reports a cumulative quantity whose delta is smaller than F.Qty.
	c.applyPositionEffect(BrokerPositionEffect{
		Venue: e.F.Venue, Symbol: e.F.Symbol, Side: e.F.Side,
		Qty: e.CumQty - prior.ExecutedQty, Price: e.F.Price,
	})
}

func (c *Core) applyPositionEffect(e BrokerPositionEffect) bool {
	if !c.state.PositionsReady(e.Venue) || e.Symbol == "" || e.Qty <= 0 || c.riskPositionUncertain(e.Venue, e.Symbol) {
		return false
	}
	if e.ExecID != "" {
		key := positionExecKey(e.Venue, e.ExecID)
		if c.positionExecIDs[key] {
			return false
		}
		c.positionExecIDs[key] = true
	}
	if c.trailPositionChecks[e.Venue] != nil {
		return false
	}
	delta := e.Qty
	if !longward(e.Side) {
		delta = -delta
	}
	vs := c.state.Venue(e.Venue)
	p := vs.Positions[e.Symbol]
	newQty := normalizedStockQuantity(e.Symbol, p.Qty+delta)
	switch {
	case p.Qty == 0 || p.Qty*newQty < 0:
		p.AvgPrice = e.Price
	case p.Qty*delta > 0:
		p.AvgPrice = (math.Abs(p.Qty)*p.AvgPrice + math.Abs(delta)*e.Price) / math.Abs(newQty)
	}
	p.Venue, p.Symbol, p.Qty = e.Venue, e.Symbol, newQty
	if newQty == 0 {
		delete(vs.Positions, e.Symbol)
	} else {
		vs.Positions[e.Symbol] = p
	}
	return true
}

// emitForEvent pushes the Update(s) an event implies.
func (c *Core) emitForEvent(ev Event) {
	if pair, ok := ev.(RiskEntryChanged); ok {
		c.emit(OrderUpdate{Order: pair.Entry})
		if pair.Stop.ID != "" {
			c.emit(OrderUpdate{Order: pair.Stop})
		}
		return
	}
	if flatten, ok := ev.(FlattenPendingChanged); ok {
		c.emit(FlattenPendingUpdate{Venue: flatten.V, Pending: flatten.Pending})
	}
	if f, ok := ev.(OrderFilled); ok {
		c.positionOpens.Apply(f.F.Venue, f.F.Symbol, f.F.Side, f.F.Qty, f.F.Price, f.F.TsMs)
		c.cycles.applyFill(f.F)
		c.emit(FillUpdate{Fill: f.F})
		if f.F.Paper == nil {
			for _, t := range c.trades.applyTradeFill(f.F) {
				c.emit(TradeUpdate{Trade: t})
			}
		}
		c.emitProjectedAccount(f.F.Venue)
	}
	if v, ok := c.state.OrderVenue(ev.OrderID()); ok {
		if o, ok := c.state.Venue(v).Orders[ev.OrderID()]; ok {
			c.emit(OrderUpdate{Order: o})
		}
	}
}

func (c *Core) handleCmd(ctx context.Context, cmd Command) CmdAck {
	switch cm := cmd.(type) {
	case SubmitTrail:
		return c.handleSubmitTrail(ctx, cm)
	case EditTrail:
		return c.configureTrail(ctx, cm.Venue, cm.OrderID, cm.ExpectedHeldPhase, cm.ExpectedStop, cm.Config)
	case SubmitRiskEntry:
		return c.handleRiskEntry(ctx, cm, nil)
	case *immediateRiskAdmission:
		return c.finishImmediateRisk(ctx, cm)
	case SubmitPerpetualRiskEntry:
		return c.handlePerpetualRiskEntry(ctx, cm)
	case SubmitOrder:
		return c.handleSubmit(ctx, cm)
	case CancelOrder:
		return c.handleCancel(ctx, cm)
	case ReplaceOrder:
		return c.handleReplace(ctx, cm)
	case Flatten:
		return c.handleFlatten(ctx, cm)
	case ResetBalance:
		return c.handleResetBalance(ctx, cm)
	case SetActiveVenue:
		return c.handleSetActiveVenue(cm)
	case ConfigureHeldDemand:
		c.heldDemand = cm.Demand
		for _, v := range c.venues {
			c.syncPerpetualProtection(ctx, v)
		}
		return CmdAck{Accepted: true}
	case ResumeHeldOrder:
		return c.handleResumeHeld(ctx, cm)
	case AcknowledgeHeldStopLimit:
		identity := c.heldLiveIdentity[cm.Venue]
		if identity == "" || identity != cm.Identity {
			return CmdAck{Accepted: false, Reason: "live account identity changed; restart before acknowledging"}
		}
		c.heldLiveAck[cm.Venue] = identity
		c.emit(HeldStopLimitAckUpdate{Venue: cm.Venue, Acknowledged: true})
		return CmdAck{Accepted: true}
	case AcknowledgeHeldLimitIfTouched:
		identity := c.heldLiveIdentity[cm.Venue]
		if identity == "" || identity != cm.Identity {
			return CmdAck{Accepted: false, Reason: "live account identity changed; restart before acknowledging"}
		}
		c.heldLiveLITAck[cm.Venue] = identity
		c.emit(HeldLimitIfTouchedAckUpdate{Venue: cm.Venue, Acknowledged: true})
		return CmdAck{Accepted: true}
	case KillSwitch:
		return c.handleKill(ctx, cm)
	case Arm:
		return c.handleArm(ctx, true)
	case Disarm:
		return c.handleArm(ctx, false)
	default:
		return CmdAck{Accepted: false, Reason: "unknown command"}
	}
}

func (c *Core) handleSubmit(ctx context.Context, cm SubmitOrder) CmdAck {
	if cm.PaperPeriod != "" && !c.currentPaperPeriod(cm.Venue, cm.PaperPeriod) {
		return CmdAck{Reason: "Simulator account changed. Review the order and retry."}
	}
	if !c.paperReady(cm.Venue) {
		return CmdAck{Reason: "simulator account is still reconciling"}
	}
	if cm.Type == TypeTrailingStop {
		return CmdAck{Reason: "use SubmitTrail with a trailing configuration"}
	}
	req := OrderRequest{
		Venue: cm.Venue, Symbol: cm.Symbol, Side: cm.Side, Type: cm.Type, TIF: cm.TIF,
		Session: cm.Session,
		Qty:     cm.Qty, LimitPrice: cm.LimitPrice, StopPrice: cm.StopPrice,
		ClientOrderID: c.idgen.Next(),
		Perpetual:     cm.Perpetual,
	}
	var bookReason string
	if cm.BookPrice != nil {
		if !strings.HasPrefix(req.Symbol, "US.") || !cm.BookPrice.valid() ||
			(req.Type != TypeLimit && req.Type != TypeStopLimit && req.Type != TypeLimitIfTouched) {
			return CmdAck{Reason: "invalid U.S. stock book price setting", OrderID: req.ClientOrderID}
		}
		if req.Type == TypeLimit {
			req.LimitPrice, bookReason = c.resolveBookPrice(req.Symbol, req.Side, *cm.BookPrice, false)
			if req.LimitPrice <= 0 {
				return CmdAck{Reason: bookReason, OrderID: req.ClientOrderID}
			}
			if cm.BookSizing != nil {
				req.Qty = c.sizeBookOrder(req, *cm.BookSizing)
			}
		}
	}
	if instrument.IsPerpetual(req.Symbol) || req.Perpetual != nil {
		if err := c.validatePerpetual(&req, ""); err != nil {
			return CmdAck{Reason: err.Error(), OrderID: req.ClientOrderID}
		}
		if req.Perpetual.ProtectionPrice > 0 {
			req.Perpetual.ProtectionID = c.idgen.Next()
		}
	}
	deferred := cm.DeferredPositionPct != 0
	if deferred {
		if !math.IsNaN(cm.DeferredPositionPct) && !math.IsInf(cm.DeferredPositionPct, 0) && cm.DeferredPositionPct > 0 && cm.DeferredPositionPct <= 100 &&
			cm.Side == SideSell && cm.Type == TypeStopLimit && cm.TIF == TIFDay && cm.Qty == 0 {
			// The held parent deliberately has no broker quantity until its trigger.
		} else {
			return CmdAck{Accepted: false, Reason: "deferred position sizing requires a zero-quantity DAY SELL stop-limit with position % in (0, 100]", OrderID: req.ClientOrderID}
		}
		if err := req.ValidateStructure(); err != nil {
			return CmdAck{Accepted: false, Reason: err.Error(), OrderID: req.ClientOrderID}
		}
	} else if err := req.Validate(); err != nil {
		return CmdAck{Accepted: false, Reason: err.Error(), OrderID: req.ClientOrderID}
	}
	if deferred && !c.state.PositionsReady(req.Venue) {
		return CmdAck{Accepted: false, Reason: "position data unavailable; reconcile the venue before placing a deferred stop-sell", OrderID: req.ClientOrderID}
	}
	route := RouteNative
	var deadline time.Time
	if req.Type == TypeStopLimit || req.Type == TypeLimitIfTouched {
		var effective OrderSession
		var routeReason string
		switch req.Type {
		case TypeLimitIfTouched:
			route, effective, deadline, routeReason = ResolveLimitIfTouchedRoute(c.clk.Now(), req.TIF, req.Session)
		case TypeStopLimit:
			if deferred {
				route, effective, deadline, routeReason = ResolveDeferredStopSellRoute(c.clk.Now(), req.TIF, req.Session)
			} else {
				route, effective, deadline = ResolveStopLimitRoute(c.clk.Now(), req.TIF, req.Session)
			}
		}
		if route == RouteUnsupported {
			return CmdAck{Accepted: false, Reason: routeReason, OrderID: req.ClientOrderID}
		}
		if cm.RouteExpected != "" && cm.RouteExpected != route {
			return CmdAck{Accepted: false, Reason: "order route changed; review custody and retry", OrderID: req.ClientOrderID}
		}
		if req.Type == TypeLimitIfTouched && route == RouteEngineHeld && cm.RouteDeadlineMs <= 0 {
			return CmdAck{Accepted: false, Reason: "limit-if-touched route preview is required; review custody and retry", OrderID: req.ClientOrderID}
		}
		if req.Type == TypeLimitIfTouched && cm.RouteDeadlineMs != 0 &&
			(route != RouteEngineHeld || deadline.UnixMilli() != cm.RouteDeadlineMs) {
			return CmdAck{Accepted: false, Reason: "order session deadline changed; review custody and retry", OrderID: req.ClientOrderID}
		}
		if route == RouteEngineHeld {
			if identity := c.heldLiveIdentity[req.Venue]; req.Type == TypeStopLimit && identity != "" && c.heldLiveAck[req.Venue] != identity {
				return CmdAck{Accepted: false, Reason: "live engine-held stop-limit requires account acknowledgement", OrderID: req.ClientOrderID}
			}
			if req.Type == TypeLimitIfTouched && c.heldLiveIdentity[req.Venue] != "" && c.heldLiveLITAck[req.Venue] != c.heldLiveIdentity[req.Venue] {
				return CmdAck{Accepted: false, Reason: "live engine-held limit-if-touched requires account acknowledgement", OrderID: req.ClientOrderID}
			}
			req.Session = effective
			if req.Type == TypeStopLimit {
				switch req.Side {
				case SideBuy, SideCover:
					if req.LimitPrice < req.StopPrice {
						return CmdAck{Accepted: false, Reason: "buy stop-limit requires limit at or above trigger", OrderID: req.ClientOrderID}
					}
				case SideSell, SideShort:
					if req.LimitPrice > req.StopPrice {
						return CmdAck{Accepted: false, Reason: "sell stop-limit requires limit at or below trigger", OrderID: req.ClientOrderID}
					}
				}
			}
		}
	}
	if cm.BookPrice != nil && req.Type != TypeLimit && route != RouteEngineHeld {
		return CmdAck{Reason: "book pricing requires eTape-held custody", OrderID: req.ClientOrderID}
	}
	if strings.HasPrefix(req.Symbol, "US.") && req.Qty != math.Trunc(req.Qty) && req.Session == SessionAuto && route == RouteNative {
		switch session.PhaseAt(c.clk.Now()) {
		case session.RTH:
			req.Session = SessionRTH
		case session.PreMarket, session.PostMarket:
			req.Session = SessionExtended
		}
	}
	quantityRoute := req
	if route == RouteEngineHeld {
		quantityRoute.Type = TypeLimit
	}
	if reason := c.stockFractionalReason(quantityRoute); reason != "" {
		return CmdAck{Reason: reason, OrderID: req.ClientOrderID}
	}
	var ok bool
	var reason string
	if deferred {
		ok, reason = EvaluateDeferredAdmission(c.state, c.gate, req)
	} else {
		ok, reason = Evaluate(c.state, c.gate, req, c.marks)
	}
	if !ok {
		ev := OrderBlocked{V: req.Venue, OID: req.ClientOrderID, Req: req, Reason: reason, Ts: c.now()}
		if err := c.appendAndFold(ev, SrcLocal); err != nil {
			slog.Error("exec: append OrderBlocked failed", "err", err)
		}
		return CmdAck{Accepted: false, Reason: reason, OrderID: req.ClientOrderID}
	}
	if c.requiresReductionGuard(req) && !deferred && req.Perpetual == nil {
		if good, why := c.checkSellLeaves(req, req.Qty, ""); !good {
			return CmdAck{Accepted: false, Reason: why, OrderID: req.ClientOrderID}
		}
	}
	b := c.brokers[req.Venue]
	if b == nil {
		return CmdAck{Accepted: false, Reason: "unknown venue", OrderID: req.ClientOrderID}
	}
	if req.Session == SessionOvernight && (req.Type != TypeLimit || (req.TIF != TIFDay && req.TIF != TIFGTC)) {
		return CmdAck{Reason: "overnight orders require a DAY or GTC limit", OrderID: req.ClientOrderID}
	}
	// An explicit Overnight session requires the venue's broker to support it
	// natively (Alpaca's Blue Ocean ATS); TradeZero/sim do not. Block here rather
	// than let the adapter silently fall back to a different session than the
	// trader chose. Auto/RTH/Extended never hit this â€” only an explicit
	// Overnight choice can be capability-blocked.
	if req.Session == SessionOvernight && (b == nil || !b.Capabilities().OvernightSession) {
		reason := "venue does not support overnight session"
		ev := OrderBlocked{V: req.Venue, OID: req.ClientOrderID, Req: req, Reason: reason, Ts: c.now()}
		if err := c.appendAndFold(ev, SrcLocal); err != nil {
			slog.Error("exec: append OrderBlocked failed", "err", err)
		}
		return CmdAck{Accepted: false, Reason: reason, OrderID: req.ClientOrderID}
	}
	// A raw MARKET order outside regular hours cannot be placed on a real venue
	// (TradeZero hard-rejects with R78; Alpaca silently queues it to the next
	// open â€” worse). The UI converts these to marketable limits before they get
	// here; this is the backstop for a bug or a bypassing client. Sim venues are
	// exempt (Capabilities.MarketOutsideRTH) so demo/practice at night fill.
	if req.Type == TypeMarket && session.PhaseAt(c.clk.Now()) != session.RTH &&
		(b == nil || !b.Capabilities().MarketOutsideRTH) {
		reason := "market order outside regular hours (UI converts these to marketable limits)"
		ev := OrderBlocked{V: req.Venue, OID: req.ClientOrderID, Req: req, Reason: reason, Ts: c.now()}
		if err := c.appendAndFold(ev, SrcLocal); err != nil {
			slog.Error("exec: append OrderBlocked failed", "err", err)
		}
		return CmdAck{Accepted: false, Reason: reason, OrderID: req.ClientOrderID}
	}
	if route == RouteEngineHeld {
		if c.heldDemand == nil {
			return CmdAck{Accepted: false, Reason: "execution ticker demand unavailable for held stop-limit", OrderID: req.ClientOrderID}
		}
		if err := c.heldDemand.Acquire(ctx, req.ClientOrderID, req.Symbol); err != nil {
			return CmdAck{Accepted: false, Reason: "execution ticker unavailable: " + err.Error(), OrderID: req.ClientOrderID}
		}
		o := newOrderFromRequest(req, c.now())
		if deferred {
			o.DeferredPositionPct = cm.DeferredPositionPct
		}
		o.Held = &HeldOrder{Phase: HeldWaiting, DeadlineMs: deadline.UnixMilli(), BookPrice: cm.BookPrice}
		if err := c.appendAndFold(OrderSubmitted{Order: o}, SrcLocal); err != nil {
			c.heldDemand.Release(req.ClientOrderID)
			return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error(), OrderID: req.ClientOrderID}
		}
		c.requestProtectionBook(o)
		if last, ok := c.lastEligible[req.Symbol]; ok && c.freshEligiblePrint(last) && HeldOrderTriggered(o.Type, o.Side, last.Price, o.StopPrice) {
			c.activateProtectedStop(ctx, c.order(o.ID), last)
		}
		return CmdAck{Accepted: true, OrderID: req.ClientOrderID}
	}
	// Append OrderSubmitted BEFORE the POST (crash-recovery rule). Append failure
	// blocks submission.
	o := newOrderFromRequest(req, c.now())
	guarded := c.requiresReductionGuard(req) || b.Capabilities().ReconciledPerpetual
	if guarded {
		o.Action = &OrderAction{Kind: ActionSubmit, Phase: ActionRequested}
	}
	if !c.stampPaperRequest(&req, o, 0) {
		return CmdAck{Reason: "simulator account is unavailable", OrderID: o.ID}
	}
	o.Session = req.Session
	if err := c.appendAndFold(OrderSubmitted{Order: o}, SrcLocal); err != nil {
		return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error(), OrderID: req.ClientOrderID}
	}
	c.startBrokerCall(b, func() { c.postSubmit(ctx, b, req, guarded) })
	return CmdAck{Accepted: true, OrderID: req.ClientOrderID, Reason: bookReason}
}

func newOrderFromRequest(req OrderRequest, now int64) Order {
	return Order{Venue: req.Venue, ID: req.ClientOrderID, Symbol: req.Symbol, Side: req.Side,
		Type: req.Type, TIF: req.TIF, Session: req.Session, Qty: req.Qty, LimitPrice: req.LimitPrice,
		StopPrice: req.StopPrice, Status: StatusSubmitted, LeavesQty: req.Qty, CreatedMs: now, UpdatedMs: now, Perpetual: req.Perpetual}
}

const sellLeavesShortfall = "sell quantity exceeds uncommitted long position"

func (c *Core) checkSellLeaves(req OrderRequest, leaves float64, excludeID string) (bool, string) {
	_, reason := c.sellLeavesCheck(req, leaves, excludeID)
	return reason == "", reason
}

func (c *Core) sellLeavesCheck(req OrderRequest, leaves float64, excludeID string) (available float64, reason string) {
	if c.riskPositionUncertain(req.Venue, req.Symbol) {
		return 0, riskPositionUnverified
	}
	if c.trailPositionChecks[req.Venue] != nil {
		return 0, "position attribution pending; reconcile orders and positions"
	}
	if c.state.Venue(req.Venue).FlattenPending {
		return 0, "venue flatten is awaiting authoritative reconciliation"
	}
	if !c.state.PositionsReady(req.Venue) {
		return 0, "position data unavailable; reconcile the venue before selling"
	}
	long := c.state.VenuePositionShares(req.Venue, req.Symbol)
	if longward(req.Side) {
		if long >= 0 {
			return 0, "no open short position to cover"
		}
		long = -long
	} else if long <= 0 {
		return 0, "no open long position to sell"
	}
	available = max(0, long-c.state.VenueReducingCommittedShares(req.Venue, req.Symbol, req.Side, excludeID))
	exceeds := leaves > available+1e-9
	if strings.HasPrefix(req.Symbol, "US.") {
		available = normalizedStockQuantity(req.Symbol, available)
		exceeds = normalizedStockQuantity(req.Symbol, leaves) > available
	}
	if exceeds {
		return available, sellLeavesShortfall
	}
	return available, ""
}

func (c *Core) requiresReductionGuard(req OrderRequest) bool {
	return req.Side == SideSell || req.Side == SideCover || reducesPosition(c.state, req)
}

// postSubmit performs the broker POST off the writer loop. A SELL transport
// error is ambiguous, so its share reservation stays working until reconciliation.
func (c *Core) postSubmit(ctx context.Context, b Broker, req OrderRequest, guarded bool) {
	if b == nil {
		return
	}
	ack, err := b.SubmitOrder(ctx, req)
	if _, local := b.(stockPaperBroker); local && err != nil {
		select {
		case c.bevents <- paperResponse(req.Venue, req.PaperPeriod, OrderRejected{V: req.Venue, OID: req.ClientOrderID, Reason: err.Error(), Ts: c.now()}):
		case <-ctx.Done():
		}
		return
	}
	var declined PerpetualSubmitDeclined
	if errors.As(err, &declined) {
		select {
		case c.bevents <- OrderRejected{V: req.Venue, OID: req.ClientOrderID, Reason: declined.Error(), Ts: c.now()}:
		case <-ctx.Done():
		}
		return
	}
	if guarded {
		outcome := BrokerSubmitOutcome{V: req.Venue, OID: req.ClientOrderID, Accepted: err == nil && ack.Accepted}
		if err != nil {
			outcome.Reason = "transport: " + err.Error()
		} else if !ack.Accepted {
			outcome.Reason = "submit acknowledgement did not confirm acceptance"
		}
		select {
		case c.bevents <- paperResponse(req.Venue, req.PaperPeriod, outcome):
		case <-ctx.Done():
		}
		return
	}
	if err != nil {
		select {
		case c.bevents <- OrderRejected{V: req.Venue, OID: req.ClientOrderID, Reason: "transport: " + err.Error(), Ts: c.now()}:
		case <-ctx.Done():
		}
	}
}

func (c *Core) handleCancel(ctx context.Context, cm CancelOrder) CmdAck {
	v, ok := c.state.OrderVenue(cm.OrderID)
	if !ok || v != cm.Venue {
		return CmdAck{Accepted: false, Reason: "unknown order", OrderID: cm.OrderID}
	}
	o := c.state.Venue(v).Orders[cm.OrderID]
	if o.RiskEntry != nil {
		defer func() { c.syncRiskProtection(ctx, c.order(o.ID), false) }()
	}
	if o.RiskEntryID != "" {
		entry := c.riskOwner(o)
		if entry.RiskEntry != nil && !entry.RiskEntry.ProtectionCanceled {
			if err := c.cancelRiskProtection(ctx, entry); err != nil {
				return CmdAck{Reason: "cannot persist protection cancellation: " + err.Error(), OrderID: o.ID}
			}
			return CmdAck{Accepted: true, OrderID: o.ID}
		}
	}
	if o.Action != nil && o.Action.Kind == ActionCancel &&
		(o.Action.Phase == ActionRequested || o.Action.Phase == ActionUnknown) {
		return CmdAck{Accepted: false, Reason: "cancel outcome is still unresolved", OrderID: o.ID}
	}
	if o.Action != nil && o.Action.Kind == ActionSubmit &&
		(o.Action.Phase == ActionRequested || o.Action.Phase == ActionUnknown) {
		return CmdAck{Accepted: false, Reason: "submit outcome is still unresolved", OrderID: o.ID}
	}
	if o.Held != nil {
		if o.Held.CancelRequested || o.Held.Phase == HeldCancelRequested {
			return CmdAck{Accepted: false, Reason: "cancel already requested", OrderID: o.ID}
		}
		if o.isPerpetualRiskStop() {
			c.cancelPerpetualRiskEntries(ctx, o)
		}
		switch o.Held.Phase {
		case HeldWaiting, HeldArmed, HeldPaused, HeldWaitingQuote:
			if o.Held.Trail != nil {
				c.retireTrail(ctx, o, "trail canceled")
				return CmdAck{Accepted: true, OrderID: o.ID}
			}
			if err := c.appendAndFold(OrderCanceled{V: o.Venue, OID: o.ID, Ts: c.now()}, SrcLocal); err != nil {
				return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error(), OrderID: o.ID}
			}
			c.releaseHeld(o.ID)
			return CmdAck{Accepted: true, OrderID: o.ID}
		}
		c.requestHeldVenueCancel(ctx, o, "cancel requested")
		return CmdAck{Accepted: true, OrderID: o.ID}
	}
	b := c.brokers[cm.Venue]
	if b == nil {
		return CmdAck{Accepted: false, Reason: "unknown venue", OrderID: o.ID}
	}
	action := OrderAction{Kind: ActionCancel, Phase: ActionRequested, PreviousLimitPrice: o.LimitPrice, PreviousStopPrice: o.StopPrice}
	if err := c.appendAndFold(OrderActionChanged{V: o.Venue, OID: o.ID, Action: action, Ts: c.now()}, SrcLocal); err != nil {
		return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error(), OrderID: o.ID}
	}
	c.startVenueAction(ctx, b, o.Venue, o.ID, ActionCancel, ReplaceRequest{})
	return CmdAck{Accepted: true, OrderID: cm.OrderID}
}

func (c *Core) handleReplace(ctx context.Context, cm ReplaceOrder) CmdAck {
	o := c.order(cm.OrderID)
	if o.Venue == cm.Venue && instrument.IsPerpetual(o.Symbol) {
		return c.replacePerpetualRisk(ctx, cm, o)
	}
	if cm.PendingProtection {
		return CmdAck{Reason: "pending protection unavailable", OrderID: cm.OrderID}
	}
	if o.Venue == cm.Venue && (o.RiskEntry != nil || o.RiskEntryID != "") {
		return c.replaceRisk(ctx, cm, o)
	}
	return c.handleReplaceSingle(ctx, cm)
}

func (c *Core) handleReplaceSingle(ctx context.Context, cm ReplaceOrder) CmdAck {
	v, ok := c.state.OrderVenue(cm.OrderID)
	if !ok || v != cm.Venue {
		return CmdAck{Accepted: false, Reason: "unknown order", OrderID: cm.OrderID}
	}
	o := c.state.Venue(v).Orders[cm.OrderID]
	if o.Action != nil && (o.Action.Phase == ActionRequested || o.Action.Phase == ActionUnknown) {
		return CmdAck{Accepted: false, Reason: "order action outcome is still unresolved", OrderID: o.ID}
	}
	if o.Held != nil {
		if o.Held.Phase == HeldPaused || o.Held.CancelRequested || o.Held.Phase == HeldCancelRequested || o.Held.Phase == HeldUnknown {
			return CmdAck{Accepted: false, Reason: "held order is not modifiable in its current state", OrderID: o.ID}
		}
		if o.Held.Phase == HeldWaiting || o.Held.Phase == HeldArmed {
			stop := cm.StopPrice
			if stop <= 0 {
				stop = o.StopPrice
			}
			if o.Type == TypeStopLimit && ((o.Side == SideBuy || o.Side == SideCover) && o.LimitPrice < stop || (o.Side == SideSell || o.Side == SideShort) && o.LimitPrice > stop) {
				return CmdAck{Accepted: false, Reason: "stop change would put limit on the wrong side of trigger", OrderID: o.ID}
			}
			deferred := o.DeferredPositionPct > 0
			qty := cm.Qty
			if qty <= 0 && !deferred {
				qty = o.ExecutedQty + o.LeavesQty
			}
			if !deferred && qty <= o.ExecutedQty {
				return CmdAck{Accepted: false, Reason: "replacement quantity must exceed executed quantity", OrderID: o.ID}
			}
			if deferred && !c.state.PositionsReady(o.Venue) {
				return CmdAck{Accepted: false, Reason: "position data unavailable; reconcile the venue before editing this stop", OrderID: o.ID}
			}
			req := OrderRequest{Venue: o.Venue, Symbol: o.Symbol, Side: o.Side, Type: o.Type, TIF: o.TIF, Session: o.Session,
				Qty: qty, LimitPrice: o.LimitPrice, StopPrice: stop, ClientOrderID: o.ID}
			if good, reason := c.heldGate(req, o.ID); !good {
				return CmdAck{Accepted: false, Reason: reason, OrderID: o.ID}
			}
			if err := c.appendAndFold(OrderReplaced{V: o.Venue, OID: o.ID, NewQty: qty, NewStop: stop, Ts: c.now()}, SrcLocal); err != nil {
				return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error(), OrderID: o.ID}
			}
			if last, ok := c.lastEligible[o.Symbol]; ok && c.freshEligiblePrint(last) && HeldOrderTriggered(o.Type, o.Side, last.Price, stop) {
				c.activateProtectedStop(ctx, c.order(o.ID), last)
			}
			return CmdAck{Accepted: true, OrderID: o.ID}
		}
		if o.Held.Phase != HeldWorking {
			return CmdAck{Accepted: false, Reason: "held order is not modifiable in its current state", OrderID: o.ID}
		}
		if cm.Qty <= 0 {
			cm.Qty = o.ExecutedQty + o.LeavesQty
		}
		if cm.Qty <= o.ExecutedQty {
			return CmdAck{Accepted: false, Reason: "replacement quantity must exceed executed quantity", OrderID: o.ID}
		}
		cm.StopPrice = o.StopPrice // a triggered child is a LIMIT; never move its trigger.
	}
	b := c.brokers[cm.Venue]
	if b == nil {
		return CmdAck{Accepted: false, Reason: "unknown venue", OrderID: cm.OrderID}
	}
	if cm.Qty <= 0 {
		cm.Qty = o.ExecutedQty + o.LeavesQty
		if cm.Qty <= 0 {
			cm.Qty = o.Qty
		}
	}
	if cm.Qty <= o.ExecutedQty {
		return CmdAck{Accepted: false, Reason: "replacement quantity must exceed executed quantity", OrderID: o.ID}
	}
	if c.requiresReductionGuard(OrderRequest{Venue: o.Venue, Symbol: o.Symbol, Side: o.Side}) && cm.Qty-o.ExecutedQty > o.LeavesQty+1e-9 {
		req := OrderRequest{Venue: o.Venue, Symbol: o.Symbol, Side: o.Side, Qty: cm.Qty}
		if good, reason := c.checkSellLeaves(req, cm.Qty-o.ExecutedQty, o.ID); !good {
			return CmdAck{Accepted: false, Reason: reason, OrderID: o.ID}
		}
	}
	if cm.LimitPrice <= 0 {
		cm.LimitPrice = o.LimitPrice
	}
	if cm.StopPrice <= 0 {
		cm.StopPrice = o.StopPrice
	}
	if cm.LimitPrice <= 0 && o.Type != TypeMarket {
		return CmdAck{Accepted: false, Reason: "replacement limit price must be positive", OrderID: o.ID}
	}
	if _, ok := b.(fractionalStockBroker); ok && (o.Qty != math.Trunc(o.Qty) || cm.Qty != math.Trunc(cm.Qty)) {
		return CmdAck{Reason: "cancel the fractional order before submitting a replacement", OrderID: o.ID}
	}
	rr := ReplaceRequest{Qty: cm.Qty, LimitPrice: cm.LimitPrice, StopPrice: cm.StopPrice}
	action := OrderAction{Kind: ActionReplace, Phase: ActionRequested, PreviousLimitPrice: o.LimitPrice,
		PreviousStopPrice: o.StopPrice, RequestedLimitPrice: cm.LimitPrice, RequestedStopPrice: cm.StopPrice, RequestedQty: cm.Qty}
	if err := c.appendAndFold(OrderActionChanged{V: o.Venue, OID: o.ID, Action: action, Ts: c.now()}, SrcLocal); err != nil {
		return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error(), OrderID: o.ID}
	}
	c.startVenueAction(ctx, b, o.Venue, o.ID, ActionReplace, rr)
	return CmdAck{Accepted: true, OrderID: cm.OrderID}
}

func (c *Core) startBrokerCall(b Broker, call func()) {
	paper, ok := b.(stockPaperBroker)
	if !ok {
		if c.recovering {
			c.recoveryCalls.Go(call)
		} else {
			go call()
		}
		return
	}
	// Keep the core's dispatch order for local submit, replace and cancel.
	if c.paperCallTails == nil {
		c.paperCallTails = make(map[stockPaperBroker]chan struct{})
	}
	period := paper.PaperPeriodID()
	prior, done := c.paperCallTails[paper], make(chan struct{})
	c.paperCallTails[paper] = done
	c.paperCalls.Go(func() {
		defer close(done)
		if prior != nil {
			<-prior
		}
		if paper.PaperPeriodID() == period {
			call()
		}
	})
}

// WaitRecoveryCalls joins calls started by Recover after a failed boot has
// canceled their context. A partially recovered core must never serve clients.
func (c *Core) WaitRecoveryCalls() {
	c.recoveryCalls.Wait()
	c.paperCalls.Wait()
}

func (c *Core) startVenueAction(ctx context.Context, b Broker, venue VenueID, orderID string, kind OrderActionKind, req ReplaceRequest) {
	var period string
	if paper, ok := b.(stockPaperBroker); ok {
		period = paper.PaperPeriodID()
	}
	c.startBrokerCall(b, func() {
		var err error
		if kind == ActionCancel {
			err = b.CancelOrder(ctx, orderID)
		} else {
			err = b.ReplaceOrder(ctx, orderID, req)
		}
		if err == nil {
			return // only the authoritative broker order event confirms an action.
		}
		select {
		case c.bevents <- paperResponse(venue, period, BrokerActionOutcome{V: venue, OID: orderID, Kind: kind, Reason: err.Error()}):
		case <-ctx.Done():
		}
	})
}

func (c *Core) handleFlatten(ctx context.Context, cm Flatten) CmdAck {
	b := c.brokers[cm.Venue]
	if b == nil {
		return CmdAck{Accepted: false, Reason: "unknown venue"}
	}
	if !b.Capabilities().FlattenAll {
		return CmdAck{Accepted: false, Reason: "flatten unsupported on venue"}
	}
	if !c.state.PositionsReady(cm.Venue) {
		return CmdAck{Accepted: false, Reason: "position data unavailable; reconcile the venue before flattening"}
	}
	vs := c.state.Venue(cm.Venue)
	if vs.FlattenPending {
		return CmdAck{Accepted: false, Reason: "venue flatten is awaiting authoritative reconciliation"}
	}
	if c.state.VenueHasReducingCommitments(cm.Venue) {
		return CmdAck{Accepted: false, Reason: "cancel or resolve working SELL/COVER orders before flattening"}
	}
	attemptID := c.idgen.Next()
	if err := c.appendAndFold(FlattenPendingChanged{V: cm.Venue, Pending: true, AttemptID: attemptID, Ts: c.now()}, SrcLocal); err != nil {
		return CmdAck{Accepted: false, Reason: "event append failed: " + err.Error()}
	}
	c.pauseHeldReducingVenue(cm.Venue, "venue flatten requested; resume manually after reconciliation")
	vs.flattenInFlight = true
	if paper, ok := b.(stockPaperBroker); ok {
		err := paper.FlattenPaper(paper.PaperPeriodID())
		vs.flattenInFlight = false
		if err != nil && !errors.Is(err, ErrFlattenRejected) {
			if clearErr := c.appendAndFold(FlattenPendingChanged{V: cm.Venue, Pending: false, Ts: c.now()}, SrcLocal); clearErr != nil {
				c.syslog("exec.flatten", clearErr.Error())
			}
			return CmdAck{Reason: err.Error()}
		}
		if err != nil {
			return CmdAck{Accepted: true, Reason: "Some shares remain open because simulator liquidity was unavailable"}
		}
		return CmdAck{Accepted: true}
	}
	go func() {
		err := b.Flatten(ctx)
		select {
		case c.bevents <- flattenOutcome{venue: cm.Venue, attemptID: attemptID, err: err}:
		case <-ctx.Done():
		}
	}()

	return CmdAck{Accepted: true}
}

func (c *Core) handleResetBalance(ctx context.Context, cm ResetBalance) CmdAck {
	b := c.brokers[cm.Venue]
	if b == nil {
		return CmdAck{Accepted: false, Reason: "unknown venue"}
	}
	if !b.Capabilities().ResetBalance {
		return CmdAck{Accepted: false, Reason: "reset balance unsupported on venue"}
	}
	amount := c.startingBalance[cm.Venue]
	if paper, ok := b.(stockPaperBroker); ok {
		if cm.Period == "" || paper.PaperPeriodID() != cm.Period {
			return CmdAck{Reason: "Simulator account changed. Review it and confirm the reset again."}
		}
		account, err := paper.ResetPaper(cm.Period, amount)
		if err != nil {
			return CmdAck{Reason: err.Error()}
		}
		c.resetPaperState(ctx, account)
		return CmdAck{Accepted: true, Reason: fmt.Sprintf("Simulator reset to $%.2f", amount)}
	}
	go func() {
		if err := b.ResetBalance(ctx, amount); err != nil {
			slog.Warn("exec: reset balance failed", "venue", cm.Venue, "err", err)
		}
	}()
	return CmdAck{Accepted: true}
}

func (c *Core) handleKill(ctx context.Context, cm KillSwitch) CmdAck {
	c.disarmRiskEntries(ctx, cm.Venue, true)
	// Kill never places orders: durably request cancellation for every working
	// order on the target venue(s), then disarm.
	// MasterArmed is global, so a venue-scoped kill still locks all trading.
	c.state.SetMasterArmed(false)
	c.disarmHeld(ctx, cm.Venue, true)
	targets := c.venues
	if cm.Venue != "" {
		targets = []VenueID{cm.Venue}
	}
	for _, v := range targets {
		ids := make([]string, 0, len(c.state.Venue(v).Orders))
		for id, o := range c.state.Venue(v).Orders {
			if o.Working() {
				ids = append(ids, id)
			}
		}
		sort.Strings(ids)
		for _, id := range ids {
			c.handleCancel(ctx, CancelOrder{Venue: v, OrderID: id})
		}
	}
	c.syslog("exec.kill", "kill switch: venue="+string(cm.Venue))
	c.emitStatus()
	return CmdAck{Accepted: true}
}

func (c *Core) handleArm(ctx context.Context, on bool) CmdAck {
	if !on {
		c.disarmRiskEntries(ctx, "", false)
	}
	c.state.SetMasterArmed(on)
	if !on {
		c.disarmHeld(ctx, "", false)
	}
	c.emitStatus()
	for _, vv := range c.venues {
		c.emitProjectedAccount(vv)
	}
	return CmdAck{Accepted: true}
}

func (c *Core) handleSetActiveVenue(cm SetActiveVenue) CmdAck {
	if cm.Venue != "" {
		if _, ok := c.state.Venues[cm.Venue]; !ok {
			return CmdAck{Accepted: false, Reason: "unknown venue"}
		}
	}
	c.state.SetActiveVenue(cm.Venue)
	if BreachedDayLoss(c.state, c.gate) && c.state.MasterArmed {
		c.disarmRiskEntries(context.Background(), "", false)
		c.state.SetMasterArmed(false)
		c.syslog("exec.autodisarm", "day-loss breach after active venue change: master disarmed")
		c.emitStatus()
	}
	return CmdAck{Accepted: true}
}

func (c *Core) emitStatus() {
	for _, v := range c.venues {
		c.emit(StatusUpdate{Venue: v, Connected: true, MasterArmed: c.state.MasterArmed})
	}
}

func (c *Core) handleBrokerEvent(ctx context.Context, be BrokerEvent) {
	switch batch := be.(type) {
	case PaperCommit:
		if !c.currentPaperPeriod(batch.Venue, batch.Period) {
			return
		}
		for i, event := range batch.Events {
			var seq int64
			if i < len(batch.Sequences) {
				seq = batch.Sequences[i]
			}
			c.handleBrokerEventAt(ctx, event, seq)
		}
		if batch.Flatten != "" && c.state.Venue(batch.Flatten).FlattenPending {
			if err := c.appendAndFold(FlattenPendingChanged{V: batch.Flatten, Pending: false, Ts: c.now()}, SrcReconcile); err != nil {
				c.syslog("exec.flatten", err.Error())
			}
		}
	case PaperOrderDetails:
		vs := c.state.Venue(batch.Venue)
		if o, ok := vs.Orders[batch.OrderID]; ok && o.Working() {
			o.PaperAhead, o.PaperWaiting = batch.Ahead, batch.Waiting
			vs.Orders[o.ID] = o
			c.emit(OrderUpdate{Order: o})
		}
	default:
		c.handleBrokerEventAt(ctx, be, 0)
	}
}

func (c *Core) handleBrokerEventAt(ctx context.Context, be BrokerEvent, storedSeq int64) {
	switch result := be.(type) {
	case flattenOutcome:
		c.handleFlattenOutcome(ctx, result)
		return
	case flattenReconcileResult:
		c.finishFlattenSnapshot(ctx, result)
		return
	}
	if observed, ok := be.(PerpetualObservation); ok {
		err := c.foldPerpetualObservation(observed)
		if err == nil {
			err = c.applyPerpetualAddFill(c.order(observed.OrderID))
		}
		if err == nil {
			o := c.order(observed.OrderID)
			if o.Held != nil {
				if !o.Working() {
					c.releaseHeld(o.ID)
				} else if o.Held.ChildClientID != "" && o.Held.ChildBrokerID == "" {
					err = c.recordHeldAcceptance(ctx, o, observed.BrokerOrderID)
				}
			}
		}
		if err != nil {
			c.syslog("exec.perpetual", err.Error())
		} else {
			c.syncPerpetualProtection(ctx, observed.Venue)
		}
		observed.Persisted <- err == nil
		return
	}
	if result, ok := be.(trailPositionCheckResult); ok {
		c.finishTrailPositionCheck(ctx, result)
		return
	}
	// The result wraps an observational BrokerSnapshot, which accounts for its
	// own effects. Do not account for the same position change at both levels.
	if result, ok := be.(protectionCheckResult); ok {
		c.finishProtectionCheck(ctx, result)
		c.refreshProtectionWarnings(ctx)
		return
	}
	// Polls and reconciliation can complete after the venue's reset.
	var account AccountSnapshot
	switch event := be.(type) {
	case BrokerAccount:
		account = event.Account
	case BrokerSnapshot:
		account = event.Account
	}
	if account.Paper != nil && !c.currentPaperPeriod(account.Venue, account.Paper.Period) {
		return
	}
	beforeExposure := c.trailExposure()
	c.checkAbsoluteTrailAttribution(ctx, be, beforeExposure)
	defer func() { c.retireReducedOwnership(ctx, beforeExposure) }()
	defer func() {
		switch e := be.(type) {
		case Event:
			c.riskBrokerEvent(ctx, e.OrderID())
		case HeldActivationOutcome:
			c.riskBrokerEvent(ctx, e.OID)
		case BrokerActionOutcome:
			c.riskBrokerEvent(ctx, e.OID)
		}
		if snapshot, ok := be.(BrokerSnapshot); !ok || !snapshot.observational {
			c.checkPendingRiskLateExits(ctx)
		}
		c.refreshProtectionWarnings(ctx)
	}()
	switch e := be.(type) {
	case HeldActivationOutcome:
		before := c.order(e.OID)
		if before.Held == nil || before.Held.ChildClientID == "" ||
			(before.Held.Phase != HeldActivating && before.Held.Phase != HeldCancelRequested) {
			return
		}
		h := *before.Held
		if e.Deferred && before.isPerpetualRiskStop() {
			if h.CancelRequested {
				_ = c.appendAndFold(OrderCanceled{V: e.V, OID: e.OID, Ts: c.now()}, SrcLocal)
				c.releaseHeld(e.OID)
				return
			}
			h.Phase, h.ChildClientID, h.PausedReason = HeldWaiting, "", e.Reason
			if err := c.appendAndFold(HeldOrderChanged{V: e.V, OID: e.OID, Held: h, Ts: c.now()}, SrcLocal); err != nil {
				c.syslog("exec.held", "persist deferred perpetual close: "+err.Error())
			}
			return
		}
		h.Phase, h.PausedReason = HeldUnknown, "activation outcome unknown: "+e.Reason
		cancelNow := h.CancelRequested && !h.CancelSent
		if cancelNow {
			h.CancelSent = true
		}
		if err := c.appendAndFold(HeldOrderChanged{V: e.V, OID: e.OID, Held: h, Ts: c.now()}, SrcLocal); err != nil {
			c.syslog("exec.held", "persist activation uncertainty "+e.OID+": "+err.Error())
		}
		if cancelNow {
			if b := c.brokers[e.V]; b != nil {
				c.startVenueAction(ctx, b, e.V, e.OID, ActionCancel, ReplaceRequest{})
			}
		}
	case BrokerActionOutcome:
		o := c.order(e.OID)
		if o.Action == nil || o.Action.Kind != e.Kind || o.Action.Phase != ActionRequested {
			return
		}
		action := *o.Action
		action.Phase, action.Reason = ActionUnknown, e.Reason
		if err := c.appendAndFold(OrderActionChanged{V: e.V, OID: e.OID, Action: action, Ts: c.now()}, SrcLocal); err != nil {
			c.syslog("exec.order-action", "persist unknown outcome "+e.OID+": "+err.Error())
		}
	case BrokerSubmitOutcome:
		o := c.order(e.OID)
		if !o.Working() || o.Venue != e.V || o.Action == nil || o.Action.Kind != ActionSubmit ||
			(o.Action.Phase != ActionRequested && o.Action.Phase != ActionUnknown) {
			return
		}
		action := *o.Action
		if e.Accepted {
			action.Phase, action.Reason = ActionConfirmed, ""
		} else {
			action.Phase, action.Reason = ActionUnknown, e.Reason
		}
		if err := c.appendAndFold(OrderActionChanged{V: e.V, OID: e.OID, Action: action, Ts: c.now()}, SrcLocal); err != nil {
			c.syslog("exec.order-action", "persist submit outcome "+e.OID+": "+err.Error())
		}
	case Event: // order-lifecycle or StreamGap â€” persist + fold + emit
		before := c.order(e.OrderID())
		fill, filled := e.(OrderFilled)
		retiredExitFill := false
		var beforeQty float64
		if filled {
			beforeQty = c.state.VenuePositionShares(fill.F.Venue, fill.F.Symbol)
			if before.RiskEntryID != "" && c.isRetiredRiskOrder(before) {
				// A fill racing cancellation may belong to the closed cycle or
				// change subsequent exposure. Only a new baseline can tell.
				retiredExitFill = !fill.PositionFromSnapshot && fill.CumQty > before.ExecutedQty
				fill.PositionFromSnapshot = true
				e = fill
				if fill.CumQty > before.ExecutedQty {
					delete(c.pendingRiskLateExits, before.RiskEntryID)
				}
			}
		}
		if _, accepted := e.(OrderAccepted); accepted && before.isPerpetualRiskStop() && before.Perpetual.WholePosition &&
			(!before.Working() || before.Venue != e.Venue() || before.Held.ChildClientID != before.ID || before.Held.ChildBrokerID != "") {
			return // The close can reconcile before its acknowledgement reaches the core.
		}
		if _, rejected := e.(OrderRejected); rejected && before.Perpetual != nil && before.Status == StatusRejected {
			return // The durable perpetual poller can deliver the rejection first.
		}
		if err := c.foldEvent(e, SrcWS, storedSeq); err != nil {
			slog.Error("exec: append broker event failed", "kind", e.Kind(), "err", err)
			return
		}
		if retiredExitFill {
			c.markRiskPositionUncertain(fill.F.Venue, fill.F.Symbol)
		}
		if gap, ok := e.(StreamGap); ok {
			c.setPositionsReady(gap.V, false)
			c.pauseHeldVenue(gap.V, "broker stream gap; reconcile and resume manually")
		}
		if accepted, ok := e.(OrderAccepted); ok && before.Held != nil && before.Held.ChildClientID != "" &&
			(before.Held.Phase == HeldActivating || before.Held.Phase == HeldCancelRequested || before.Held.CancelRequested ||
				before.RiskEntry != nil && before.RiskEntry.Immediate != nil && before.Held.Phase == HeldUnknown) &&
			(before.RiskEntry == nil || before.RiskEntry.Immediate == nil || before.Working()) {
			if err := c.recordHeldAcceptance(ctx, before, accepted.BrokerOrderID); err != nil {
				c.syslog("exec.held", "persist child acceptance "+before.ID+": "+err.Error())
			}
		}
		if id := e.OrderID(); id != "" {
			if _, rejected := e.(OrderRejected); !rejected {
				c.confirmSellSubmit(e.Venue(), id)
			}
			after := c.order(id)
			if _, filled := e.(OrderFilled); filled && after.Working() && after.RiskEntry != nil && after.RiskEntry.Immediate != nil &&
				after.Held != nil && (after.Held.Phase == HeldActivating || after.Held.Phase == HeldCancelRequested && !after.Held.CancelSent || after.Held.Phase == HeldUnknown) {
				// A fill can be the first proof of a broker order.
				if err := c.recordHeldAcceptance(ctx, after, after.Held.ChildBrokerID); err != nil {
					c.syslog("exec.held", "persist child acceptance from fill "+id+": "+err.Error())
				}
			}
			if before.Held != nil && (after.Status == StatusCanceled || after.Status == StatusRejected || after.Status == StatusExpired || after.Status == StatusFilled) {
				c.releaseHeld(id)
			}
		}
		if filled && c.state.PositionsReady(fill.F.Venue) && !fill.PositionFromSnapshot {
			afterQty := c.state.VenuePositionShares(fill.F.Venue, fill.F.Symbol)
			if beforeQty != afterQty && (afterQty == 0 || beforeQty*afterQty < 0) {
				c.checkFlatRiskProtection(ctx, fill.F.Venue, fill.F.Symbol)
			}
			c.handleClosedCycleFill(ctx, fill, before, beforeQty)
		}
		c.maybeClearFlattenPending(e.Venue())
	case BrokerAccount:
		if b := c.brokers[e.Account.Venue]; b != nil && b.Capabilities().CalculatedDayPnL && e.Account.DayPnLSource == "" {
			previous := c.state.Venue(e.Account.Venue).Account
			e.Account.DayPnL = previous.DayPnL
			e.Account.DayPnLSource = previous.DayPnLSource
			e.Account.DayPnLProvisional = previous.DayPnLProvisional
		}
		previous := c.state.Venue(e.Account.Venue).Account.Paper
		c.state.ReconcileAccount(e.Account)
		if e.Account.Paper != nil && previous != nil && e.Account.Paper.Period != previous.Period {
			c.cycles.reset(e.Account.Venue, session.TradingCycleStart(c.clk.Now()).UnixMilli(), nil)
		}
		if BreachedDayLoss(c.state, c.gate) && c.state.MasterArmed {
			c.disarmRiskEntries(ctx, "", false)
			c.state.SetMasterArmed(false)
			c.syslog("exec.autodisarm", "day-loss breach: master disarmed")
			c.emitStatus()
		}
		c.emitProjectedAccount(e.Account.Venue)
	case BrokerAccountFresh:
		c.state.SetAccountFresh(e.V, e.Fresh)
		if !e.Fresh && c.state.MasterArmed {
			c.disarmRiskEntries(ctx, "", false)
			c.state.SetMasterArmed(false)
			c.syslog("exec.autodisarm", "account data stale: master disarmed")
			c.emitStatus()
		}
	case BrokerPositions:
		c.protectionRevision[e.V]++
		previous := make(map[string]Position, len(c.state.Venue(e.V).Positions))
		for symbol, p := range c.state.Venue(e.V).Positions {
			previous[symbol] = p
		}
		c.positionOpens.reconcilePositions(e.V, e.Positions)
		c.state.ReconcilePositions(e.V, e.Positions)
		c.clearUncertainRiskPositions(e.V, "")
		if vs := c.state.Venue(e.V); vs.flattenAllowResidual {
			vs.flattenPositionsSeen = true
		}
		if c.state.PositionsReady(e.V) {
			c.checkFlatRiskProtection(ctx, e.V, "")
		}
		seen := make(map[string]bool, len(e.Positions))
		for _, p := range e.Positions {
			p.Venue = e.V
			seen[p.Symbol] = true
			c.emitProjectedPosition(p)
		}
		for symbol := range previous {
			if !seen[symbol] {
				c.emitProjectedPosition(Position{Venue: e.V, Symbol: symbol})
			}
		}
	case BrokerPosition:
		p := e.Position
		if p.Venue == "" || !c.state.PositionsReady(p.Venue) {
			return
		}
		c.state.ReconcilePosition(p)
		c.clearUncertainRiskPositions(p.Venue, p.Symbol)
		c.protectionRevision[p.Venue]++
		c.checkFlatRiskProtection(ctx, p.Venue, p.Symbol)
		c.emitProjectedPosition(p)
		c.maybeClearFlattenPending(p.Venue)
	case BrokerPositionEffect:
		if c.applyPositionEffect(e) {
			c.protectionRevision[e.Venue]++
			position := c.state.Venue(e.Venue).Positions[e.Symbol]
			position.Venue, position.Symbol = e.Venue, e.Symbol
			c.emitProjectedPosition(position)
			c.checkFlatRiskProtection(ctx, e.Venue, e.Symbol)
		}
	case BrokerExternalOrder:
		if e.Order.ID == "" {
			return
		}
		c.protectionRevision[e.Venue]++
		if _, known := c.state.OrderVenue(e.Order.ID); !known && !c.closed.hasSeed(e.Order.ID) && !isEngineOrderID(e.Order.ID) {
			c.state.SetExternalOrder(e.Venue, e.Order, e.Working)
		}
		c.maybeClearFlattenPending(e.Venue)
	case BrokerOpenOrders:
		c.protectionRevision[e.V]++
		local, external := make([]Order, 0, len(e.Orders)), make([]Order, 0, len(e.Orders))
		for _, o := range e.Orders {
			o.Venue = e.V
			if _, known := c.state.OrderVenue(o.ID); known || c.closed.hasSeed(o.ID) {
				local = append(local, o)
			} else if isEngineOrderID(o.ID) {
				if err := c.appendAndFold(OrderSubmitted{Order: o}, SrcReconcile); err != nil {
					c.syslog("exec.reconcile", "persist adopted order "+o.ID+": "+err.Error())
					external = append(external, o)
				}
			} else {
				external = append(external, o)
			}
		}
		c.state.ReconcileOpenOrders(e.V, local)
		c.state.ReconcileExternalOpenOrders(e.V, external)
		for _, o := range local {
			c.confirmSellSubmit(e.V, o.ID)
			c.confirmImmediateWorking(ctx, o.ID)
		}
		c.setPositionsReady(e.V, true)
		if vs := c.state.Venue(e.V); vs.flattenPositionsSeen {
			vs.flattenBaselineReady = true
		}
		c.checkFlatRiskProtection(ctx, e.V, "")
		c.syncRiskVenue(ctx, e.V)
		c.maybeClearFlattenPending(e.V)
	case BrokerSnapshot:
		v := e.V
		if v == "" {
			v = e.Account.Venue
		}
		if c.trailPositionChecks[v] != nil && !c.trailSnapshotCurrent(v, e) {
			return
		}
		c.protectionRevision[v]++
		acct := e.Account
		acct.Venue = v
		c.state.ReconcileAccount(acct)
		c.positionOpens.reconcilePositions(v, e.Positions)
		previous := make(map[string]Position, len(c.state.Venue(v).Positions))
		for symbol, p := range c.state.Venue(v).Positions {
			previous[symbol] = p
		}
		c.state.ReconcilePositions(v, e.Positions)
		local, external := make([]Order, 0, len(e.Orders)), make([]Order, 0, len(e.Orders))
		for _, o := range e.Orders {
			o.Venue = v
			if _, known := c.state.OrderVenue(o.ID); known || c.closed.hasSeed(o.ID) || isEngineOrderID(o.ID) {
				local = append(local, o)
				c.closed.adopt(o)
			} else {
				external = append(external, o)
			}
		}
		c.state.ReconcileOpenOrders(v, local)
		c.state.ReconcileExternalOpenOrders(v, external)
		if check := c.trailPositionChecks[v]; check != nil && !e.observational {
			delete(c.trailPositionChecks, v)
			beforeExposure = nil
			c.retireReducedOwnership(ctx, check.before)
			c.trailAttributionReason(v, "")
		}
		for _, o := range local {
			c.confirmSellSubmit(v, o.ID)
			c.confirmImmediateWorking(ctx, o.ID)
			if e.observational {
				c.emit(OrderUpdate{Order: c.order(o.ID)})
			}
		}
		for _, p := range e.Positions {
			p.Venue = v
			delete(previous, p.Symbol)
			c.emitProjectedPosition(p)
		}
		for symbol := range previous {
			c.emitProjectedPosition(Position{Venue: v, Symbol: symbol})
		}
		c.emitProjectedAccount(v)
		if !e.observational {
			c.clearUncertainRiskPositions(v, "")
			c.setPositionsReady(v, true)
			if vs := c.state.Venue(v); vs.flattenAllowResidual {
				vs.flattenBaselineReady = true
			}
			c.syncPerpetualProtection(ctx, v)
			c.checkPerpetualRiskStops(ctx, "")
			c.checkFlatRiskProtection(ctx, v, "")
			c.syncRiskVenue(ctx, v)
		}
		c.maybeClearFlattenPending(v)
	case BrokerConnUp:
		c.protectionRevision[e.V]++
		c.setPositionsReady(e.V, false)
		c.pauseHeldVenue(e.V, "venue connection is reconciling; reconcile and resume manually")
		c.emit(StatusUpdate{Venue: e.V, Connected: true, MasterArmed: c.state.MasterArmed})
	case BrokerConnDown:
		c.protectionRevision[e.V]++
		if broker := c.brokers[e.V]; broker == nil || !broker.Capabilities().ReconciledPerpetual {
			c.printHealthy = false
		}
		c.setPositionsReady(e.V, false)
		c.pauseHeldVenue(e.V, "venue connection lost; reconcile and resume manually")
		c.emit(StatusUpdate{Venue: e.V, Connected: false, MasterArmed: c.state.MasterArmed, Note: e.Note})
	}
}

func (c *Core) setPositionsReady(v VenueID, ready bool) {
	if !ready {
		vs := c.state.Venue(v)
		vs.flattenPositionsSeen, vs.flattenBaselineReady = false, false
	}
	if c.state.PositionsReady(v) == ready {
		return
	}
	c.state.SetPositionsReady(v, ready)
	c.emit(PositionReadinessUpdate{Venue: v, Ready: ready})
}

func (c *Core) maybeClearFlattenPending(v VenueID) {
	vs := c.state.Venue(v)
	if !vs.FlattenPending || vs.flattenInFlight || !vs.PositionsReady {
		return
	}
	if !c.state.FlattenReconciled(v) && (!vs.flattenAllowResidual || !vs.flattenBaselineReady) {
		return
	}
	if err := c.appendAndFold(FlattenPendingChanged{V: v, Pending: false, Ts: c.now()}, SrcReconcile); err != nil {
		c.syslog("exec.flatten", "persist reconciled flatten "+string(v)+": "+err.Error())
	}
}

func (c *Core) confirmSellSubmit(v VenueID, id string) {
	o := c.order(id)
	if !o.Working() || o.Venue != v || o.Action == nil || o.Action.Kind != ActionSubmit ||
		(o.Action.Phase != ActionRequested && o.Action.Phase != ActionUnknown) {
		return
	}
	action := *o.Action
	action.Phase, action.Reason = ActionConfirmed, ""
	if err := c.appendAndFold(OrderActionChanged{V: v, OID: id, Action: action, Ts: c.now()}, SrcReconcile); err != nil {
		c.syslog("exec.reconcile", "persist submit confirmation "+id+": "+err.Error())
	}
}
