package exec

import (
	"context"
	"errors"

	"github.com/earlisreal/eTape/engine/internal/instrument"
)

// ErrFlattenRejected marks a definitive rejected close or batch with
// known per-position replies. A partial result can leave reducing orders.
var ErrFlattenRejected = errors.New("venue rejected all or part of flatten")

// Capabilities advertises what a venue's adapter supports natively so the Core
// and gate can adapt (e.g. TZ emulates replace; only Alpaca flattens).
type Capabilities struct {
	NativeReplace    bool // Alpaca PATCH, moomoo ModifyOrder-Normal; TZ false
	FlattenAll       bool // Alpaca DELETE /v2/positions only
	OvernightSession bool // Alpaca (Blue Ocean), moomoo (OVERNIGHT); TZ false
	ResetBalance     bool // sim only — a real venue's account can't be reset
	MarketOutsideRTH bool // sim only — real brokers require limits outside RTH
	// AuthoritativeDayPnL keeps the broker's account DayPnL in the displayed
	// account projection; other venues continue using eTape's local cycle
	// projection.
	AuthoritativeDayPnL bool
	// CalculatedDayPnL marks a venue whose account-wide day P&L is calculated
	// from a persisted trading-close baseline (currently moomoo).
	CalculatedDayPnL bool
	// DayLossActiveVenueOnly is retained for config/fixture compatibility; the
	// global gate now always aggregates eligible live venues.
	DayLossActiveVenueOnly bool
	// ReconciledPerpetual uses a durable adapter journal and authoritative
	// position snapshots.
	ReconciledPerpetual bool
	// EngineHeldPerpetualRiskEntry supports position-bound reduce-only closes.
	EngineHeldPerpetualRiskEntry bool
	// WholePositionPerpetualRiskEntry also supports adds and a shared stop.
	WholePositionPerpetualRiskEntry bool
}

// Broker is the per-venue adapter contract. One instance per configured venue;
// implemented by broker/sim here and broker/tradezero, broker/alpaca in Plan 5.
type Broker interface {
	Capabilities() Capabilities
	SubmitOrder(ctx context.Context, req OrderRequest) (OrderAck, error)
	ReplaceOrder(ctx context.Context, orderID string, req ReplaceRequest) error
	CancelOrder(ctx context.Context, orderID string) error
	CancelAll(ctx context.Context, symbol string) error
	// Flatten closes all open positions on the venue via the broker's native
	// close-all primitive (Alpaca DELETE /v2/positions). Venues whose
	// Capabilities.FlattenAll is false return an "unsupported" error and the
	// Core never calls it.
	Flatten(ctx context.Context) error
	// ResetBalance cancels resting orders, flattens positions, and reseeds the
	// account snapshot to startingCash. Venues whose Capabilities.ResetBalance
	// is false return an "unsupported" error and the Core never calls it.
	ResetBalance(ctx context.Context, startingCash float64) error
	Snapshot(ctx context.Context) (AccountSnapshot, []Position, []Order, error)
	Events() <-chan BrokerEvent
}

type PerpetualBroker interface {
	Broker
	ContractRules(symbol string) (instrument.ContractRules, bool)
	FairPrice(symbol string) (float64, bool)
}

type PerpetualOpeningLimit struct {
	Leverage     int
	MaxContracts int64
	MaxLeverage  int
}

type PerpetualOpeningTerms struct {
	Long, Short PerpetualOpeningLimit
	Notional    *instrument.NotionalRisk
	PositionID  string
	Collateral  float64
}

type perpetualOpeningTermReader interface {
	OpeningTerms(context.Context, string) (PerpetualOpeningTerms, error)
	CachedOpeningTerms(string) (PerpetualOpeningTerms, error)
}

// BrokerEvent is anything a Broker pushes: order-lifecycle events (which also
// satisfy Event and are persisted), connection transitions, and account/position
// reconcile snapshots (which are not persisted).
type BrokerEvent interface{ isBrokerEvent() }

// BrokerActionOutcome reports an adapter call that returned without an
// authoritative order event. Errors are conservatively unknown: a timeout may
// occur after the venue applied the action.
type BrokerActionOutcome struct {
	V      VenueID
	OID    string
	Kind   OrderActionKind
	Reason string
}

// BrokerSubmitOutcome resolves a SELL submit request without converting an
// ambiguous transport error into a terminal rejection that releases shares.
type BrokerSubmitOutcome struct {
	V        VenueID
	OID      string
	Accepted bool
	Reason   string
}

// HeldActivationOutcome is kept separate from OrderRejected because a failed
// child POST may have reached the venue even when its response was lost.
type HeldActivationOutcome struct {
	V        VenueID
	OID      string
	Reason   string
	Deferred bool // adapter confirmed no write because an earlier order is still reconciling
}

// Order-lifecycle events are emitted by adapters AND persisted.
func (OrderAccepted) isBrokerEvent()  {}
func (OrderSubmitted) isBrokerEvent() {}
func (OrderRejected) isBrokerEvent()  {}
func (OrderFilled) isBrokerEvent()    {}
func (OrderCanceled) isBrokerEvent()  {}
func (OrderExpired) isBrokerEvent()   {}
func (OrderReplaced) isBrokerEvent()  {}
func (StreamGap) isBrokerEvent()      {}

type BrokerConnUp struct{ V VenueID }

// BrokerConnDown is a broker's connection-lost transition. Note is an optional
// human-readable reason (e.g. moomoo's "OpenD unreachable") threaded through
// handleBrokerEvent into StatusUpdate.Note for the uihub mirror to surface.
// Emitters that have nothing venue-specific to say (alpaca, tradezero, sim)
// leave it empty; the mirror's non-empty guard means an empty Note here is a
// true no-op, never a clear of a previously-set note.
type BrokerConnDown struct {
	V    VenueID
	Note string
}
type BrokerAccount struct{ Account AccountSnapshot }

// BrokerAccountFresh reports whether the account poller has a recent enough
// snapshot for this venue. It is separate from BrokerAccount so a failed poll
// can trip the global stale-data safety gate without fabricating a balance.
type BrokerAccountFresh struct {
	V     VenueID
	Fresh bool
}
type BrokerPositions struct {
	V         VenueID
	Positions []Position
}
type BrokerPosition struct{ Position Position }
type BrokerPositionEffect struct {
	Venue      VenueID
	Symbol     string
	Side       Side
	Qty, Price float64
	ExecID     string
}
type BrokerExternalOrder struct {
	Venue   VenueID
	Order   Order
	Working bool
}
type BrokerOpenOrders struct {
	V      VenueID
	Orders []Order
}
type BrokerSnapshot struct {
	V         VenueID
	Account   AccountSnapshot
	Positions []Position
	Orders    []Order
	// Observational checks must not synchronize or activate risk protection.
	observational bool
}

func (BrokerConnUp) isBrokerEvent()          {}
func (BrokerConnDown) isBrokerEvent()        {}
func (BrokerAccount) isBrokerEvent()         {}
func (BrokerAccountFresh) isBrokerEvent()    {}
func (BrokerPositions) isBrokerEvent()       {}
func (BrokerPosition) isBrokerEvent()        {}
func (BrokerPositionEffect) isBrokerEvent()  {}
func (BrokerExternalOrder) isBrokerEvent()   {}
func (BrokerOpenOrders) isBrokerEvent()      {}
func (BrokerSnapshot) isBrokerEvent()        {}
func (BrokerActionOutcome) isBrokerEvent()   {}
func (BrokerSubmitOutcome) isBrokerEvent()   {}
func (HeldActivationOutcome) isBrokerEvent() {}

// Mark is a last-trade price the gate values market orders against and the Core
// marks positions with. Its shape matches md.Mark; Plan 6 bridges the two.
type Mark struct {
	Symbol string
	Price  float64
	TsMs   int64
}

// MarkSource reads the latest trade price for a symbol.
type MarkSource interface {
	LastTrade(symbol string) (price float64, ok bool)
}

// EventStore is the persistence seam. Implemented by *store.Store (Task 5).
// AppendExecEvent is synchronous and error-returning: append failure blocks the
// order. ReadExecEventsSince returns events with TsMs >= fromMs, ordered by seq
// (the boot-recovery input). QueryFillsSince returns fills across all
// venues/symbols with TsMs >= fromMs, ordered by (ts, seq) — the Trade History
// boot-seed input (Core.seedTrades).
type EventStore interface {
	AppendExecEvent(env EventEnvelope, fill *FillRow) (seq int64, err error)
	ReadExecEventsSince(fromMs int64) ([]EventEnvelope, error)
	QueryFillsSince(ctx context.Context, fromMs int64) ([]FillRow, error)
}

// closedHistoryStore is an optional persistence seam for startup Closed Orders
// recovery. It returns every event for any order touched at/after the cutoff,
// including that order's pre-cutoff submission history.
type closedHistoryStore interface {
	ReadExecOrderHistoriesSince(fromMs int64) ([]EventEnvelope, error)
}

type orderHistoryByIDStore interface {
	ReadExecOrderHistoriesFor(orderIDs []string) ([]EventEnvelope, error)
}
