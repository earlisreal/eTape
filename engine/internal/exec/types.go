// Package exec is eTape's broker-agnostic execution domain: venue-keyed orders,
// fills, positions, and accounts; the append-only event log and its fold; the
// two-layer safety gate; and the Broker/EventStore interfaces adapters and the
// store satisfy. It imports only clock and session (domain siblings) — never
// store, md, uihub, broker adapters, or feed/opend.
package exec

import (
	"errors"
	"fmt"
	"math"
)

type VenueID string

type Side uint8

const (
	SideBuy Side = iota
	SideSell
	SideShort
	SideCover
)

func (s Side) String() string {
	switch s {
	case SideBuy:
		return "BUY"
	case SideSell:
		return "SELL"
	case SideShort:
		return "SHORT"
	case SideCover:
		return "COVER"
	default:
		return fmt.Sprintf("Side(%d)", uint8(s))
	}
}

// sideFromString is the inverse of Side.String(): it parses exactly the four
// uppercase strings that method produces. Anything else reports ok=false —
// a corrupt/unexpected fills row should be skippable, not fatal.
func sideFromString(s string) (Side, bool) {
	switch s {
	case "BUY":
		return SideBuy, true
	case "SELL":
		return SideSell, true
	case "SHORT":
		return SideShort, true
	case "COVER":
		return SideCover, true
	default:
		return 0, false
	}
}

type OrderType uint8

const (
	TypeMarket OrderType = iota
	TypeLimit
	TypeStop
	TypeStopLimit
	TypeLimitIfTouched
	TypeTrailingStop
)

func (t OrderType) String() string {
	switch t {
	case TypeMarket:
		return "MARKET"
	case TypeLimit:
		return "LIMIT"
	case TypeStop:
		return "STOP"
	case TypeStopLimit:
		return "STOP_LIMIT"
	case TypeLimitIfTouched:
		return "LIMIT_IF_TOUCHED"
	case TypeTrailingStop:
		return "TRAILING_STOP"
	default:
		return fmt.Sprintf("OrderType(%d)", uint8(t))
	}
}

type TIF uint8

const (
	TIFDay TIF = iota
	TIFGTC
	TIFIOC
	TIFFOK
)

func (t TIF) String() string {
	switch t {
	case TIFDay:
		return "DAY"
	case TIFGTC:
		return "GTC"
	case TIFIOC:
		return "IOC"
	case TIFFOK:
		return "FOK"
	default:
		return fmt.Sprintf("TIF(%d)", uint8(t))
	}
}

// OrderSession is the trader's explicit session choice for an order, replacing
// pure clock inference. SessionAuto (the zero value, so a legacy/absent value
// decodes safely) resolves to the current session via the server clock at
// adapter time — i.e. today's behavior. RTH/Extended/Overnight are explicit
// overrides. Only a venue whose Capabilities.OvernightSession is true (Alpaca's
// Blue Ocean ATS) can take an explicit Overnight order; the gate blocks it
// elsewhere (see handleSubmit in core.go).
type OrderSession uint8

const (
	SessionAuto OrderSession = iota
	SessionRTH
	SessionExtended
	SessionOvernight
)

func (s OrderSession) String() string {
	switch s {
	case SessionRTH:
		return "RTH"
	case SessionExtended:
		return "EXTENDED"
	case SessionOvernight:
		return "OVERNIGHT"
	default:
		return "AUTO"
	}
}

// ExtendedHoursFor resolves whether extended-hours order handling should
// apply for session s, given autoResult — the caller's own clock-derived
// resolution for SessionAuto (each broker defines "extended" slightly
// differently: TradeZero has no Overnight phase, Alpaca does via Blue Ocean
// ATS). RTH always resolves false; Extended/Overnight always resolve true;
// Auto (and any unrecognized value) defers to autoResult. Shared by the
// Alpaca and TradeZero adapters so this override policy lives in one place.
func ExtendedHoursFor(s OrderSession, autoResult bool) bool {
	switch s {
	case SessionRTH:
		return false
	case SessionExtended, SessionOvernight:
		return true
	default:
		return autoResult
	}
}

type OrderStatus uint8

const (
	StatusSubmitted OrderStatus = iota
	StatusAccepted
	StatusPartiallyFilled
	StatusFilled
	StatusCanceled
	StatusRejected
	StatusExpired
	StatusBlocked
	StatusReplaced
)

func (s OrderStatus) String() string {
	switch s {
	case StatusSubmitted:
		return "SUBMITTED"
	case StatusAccepted:
		return "ACCEPTED"
	case StatusPartiallyFilled:
		return "PARTIALLY_FILLED"
	case StatusFilled:
		return "FILLED"
	case StatusCanceled:
		return "CANCELED"
	case StatusRejected:
		return "REJECTED"
	case StatusExpired:
		return "EXPIRED"
	case StatusBlocked:
		return "BLOCKED"
	case StatusReplaced:
		return "REPLACED"
	default:
		return fmt.Sprintf("OrderStatus(%d)", uint8(s))
	}
}

type HeldPhase string

const (
	HeldWaiting         HeldPhase = "WAITING"
	HeldWaitingQuote    HeldPhase = "WAITING_QUOTE"
	HeldArmed           HeldPhase = "ARMED"
	HeldPaused          HeldPhase = "PAUSED"
	HeldActivating      HeldPhase = "ACTIVATING"
	HeldWorking         HeldPhase = "WORKING"
	HeldUnknown         HeldPhase = "UNKNOWN"
	HeldCancelRequested HeldPhase = "CANCEL_REQUESTED"
)

// HeldOrder is durable engine-side trigger state attached to the visible
// parent order. ChildClientID is persisted before the first venue POST.
type HeldOrder struct {
	BookPrice           *BookPrice  `json:"bookPrice,omitempty"`
	BookPriceReason     string      `json:"bookPriceReason,omitempty"`
	BookLimitPrice      float64     `json:"bookLimitPrice,omitempty"`
	MarketChild         bool        `json:"marketChild,omitempty"`
	Trail               *TrailState `json:"trail,omitempty"`
	Phase               HeldPhase   `json:"phase"`
	DeadlineMs          int64       `json:"deadlineMs"`
	ResumeAfterMs       int64       `json:"resumeAfterMs,omitempty"`
	ChildClientID       string      `json:"childClientId,omitempty"`
	ChildBrokerID       string      `json:"childBrokerId,omitempty"`
	PausedReason        string      `json:"pausedReason,omitempty"`
	CancelRequested     bool        `json:"cancelRequested,omitempty"`
	CancelSent          bool        `json:"cancelSent,omitempty"`
	ResolvedQty         float64     `json:"resolvedQty,omitempty"`
	PerpetualTriggered  bool        `json:"perpetualTriggered,omitempty"`
	PerpetualPositionID string      `json:"perpetualPositionId,omitempty"`
	PerpetualArmPending bool        `json:"perpetualArmPending,omitempty"`
	PerpetualAddApplied bool        `json:"perpetualAddApplied,omitempty"`
}

type OrderActionKind string
type OrderActionPhase string

const (
	ActionSubmit    OrderActionKind  = "SUBMIT"
	ActionCancel    OrderActionKind  = "CANCEL"
	ActionReplace   OrderActionKind  = "REPLACE"
	ActionRequested OrderActionPhase = "REQUESTED"
	ActionConfirmed OrderActionPhase = "CONFIRMED"
	ActionFailed    OrderActionPhase = "FAILED"
	ActionUnknown   OrderActionPhase = "UNKNOWN"
)

// OrderAction keeps venue-side submit/cancel/replace uncertainty on the durable order row.
type OrderAction struct {
	Kind                OrderActionKind  `json:"kind"`
	Phase               OrderActionPhase `json:"phase"`
	PreviousLimitPrice  float64          `json:"previousLimitPrice,omitempty"`
	PreviousStopPrice   float64          `json:"previousStopPrice,omitempty"`
	RequestedLimitPrice float64          `json:"requestedLimitPrice,omitempty"`
	RequestedStopPrice  float64          `json:"requestedStopPrice,omitempty"`
	RequestedQty        float64          `json:"requestedQty,omitempty"`
	Reason              string           `json:"reason,omitempty"`
}

// Order is one order's full lifecycle state. Working = Status in
// {Submitted, Accepted, PartiallyFilled}.
type Order struct {
	PaperAhead          *float64 `json:",omitempty"`
	PaperWaiting        string   `json:",omitempty"`
	Venue               VenueID
	ID                  string
	BrokerOrderID       string `json:",omitempty"`
	Symbol              string
	Side                Side
	Type                OrderType
	TIF                 TIF
	Session             OrderSession
	Qty                 float64
	DeferredPositionPct float64
	LimitPrice          float64
	StopPrice           float64
	Status              OrderStatus
	ExecutedQty         float64
	LeavesQty           float64
	AvgFillPrice        float64
	RejectReason        string
	ReplacesID          string
	CreatedMs           int64
	UpdatedMs           int64
	Held                *HeldOrder
	Action              *OrderAction
	RiskEntry           *RiskEntry
	RiskEntryID         string
	Perpetual           *PerpetualOrder
}

// Working reports whether the order can still fill or be canceled.
func (o Order) Working() bool {
	return o.Status == StatusSubmitted || o.Status == StatusAccepted || o.Status == StatusPartiallyFilled
}

type Fill struct {
	Paper      *PaperExecution `json:"paper,omitempty"`
	Venue      VenueID
	OrderID    string
	Symbol     string
	Side       Side
	Qty        float64
	Price      float64
	TsMs       int64
	Multiplier float64 `json:"multiplier,omitempty"`
	EntryPrice float64 `json:"entryPrice,omitempty"`
}

// Position mirrors the broker's authoritative per-symbol position; Qty is signed
// (positive long, negative short). OpenedMs is the exact opening fill time when
// known; zero means the position predates observed fills or its history is unavailable.
type Position struct {
	Venue            VenueID
	Symbol           string
	Qty              float64
	AvgPrice         float64
	DayBasis         float64
	OpenedMs         int64
	Multiplier       float64
	Leverage         int
	MarginUsed       float64
	IsolatedMargin   float64
	LiquidationPrice float64
	ProtectionPrice  float64
	BrokerPositionID string
}

type AccountSnapshot struct {
	Paper                *PaperAccount `json:",omitempty"`
	StockShortingEnabled bool
	Currency             string
	MarginUsed           float64
	FundingPnL           float64
	Venue                VenueID
	Equity               float64
	BuyingPower          float64
	AvailableCash        float64
	SodEquity            float64
	Realized             float64
	DayPnL               float64
	// NetCashFlow is the signed cash deposited into (+) or withdrawn from (-)
	// the account during the current trading cycle. It is used only when a
	// broker does not report an authoritative DayPnL (currently Moomoo).
	NetCashFlow float64
	// DayPnLSource is "broker" for an authoritative broker value and
	// "calculated" for eTape's close-to-close projection. Empty is retained
	// for legacy snapshots that predate the source marker.
	DayPnLSource      string
	DayPnLProvisional bool
	Leverage          float64
	TsMs              int64
}

// OrderRequest is a fully-specified order to one venue. ClientOrderID is set by
// the Core before the gate runs; adapters echo it back on order events.
type OrderRequest struct {
	PaperDeadline int64      `json:"-"`
	PaperPeriod   string     `json:"-"`
	PaperRisk     *PaperRisk `json:"-"`
	Venue         VenueID
	Symbol        string
	Side          Side
	Type          OrderType
	TIF           TIF
	Session       OrderSession
	Qty           float64
	LimitPrice    float64
	StopPrice     float64
	ClientOrderID string
	Perpetual     *PerpetualOrder
}

// Validate enforces the "a request without a valid venue is malformed" rule and
// basic field sanity. The gate performs the risk checks; this is structural.
func (r OrderRequest) Validate() error {
	if err := r.ValidateStructure(); err != nil {
		return err
	}
	if r.Qty <= 0 {
		return fmt.Errorf("exec: order request qty %v must be > 0", r.Qty)
	}
	return nil
}

// ValidateStructure checks the required identity and price fields without
// requiring a resolved quantity. Engine-held percentage orders use this before
// trigger; adapters still receive only requests that pass Validate.
func (r OrderRequest) ValidateStructure() error {
	if r.Venue == "" {
		return errors.New("exec: order request missing venue")
	}
	if r.Symbol == "" {
		return errors.New("exec: order request missing symbol")
	}
	// Validate is *structural* — it checks that a type's required prices are present,
	// not that they are directionally coherent (e.g., a buy stop-limit whose limit sits
	// below its stop). Directional coherence is a UI pre-check (ui/src/chrome/exec/preChecks.ts),
	// and TradeZero itself does not validate it (an inverted stop-limit "sits unfilled" —
	// docs/2026-07-03-tradezero-api.md). Keeping the engine's gate structural mirrors
	// broker behaviour and avoids rejecting an order a broker would accept.
	switch r.Type {
	case TypeLimit:
		if r.LimitPrice <= 0 {
			return errors.New("exec: limit order missing limit price")
		}
	case TypeStop:
		if r.StopPrice <= 0 {
			return errors.New("exec: stop order missing stop price")
		}
	case TypeStopLimit:
		if r.StopPrice <= 0 {
			return errors.New("exec: stop-limit order missing stop price")
		}
		if r.LimitPrice <= 0 {
			return errors.New("exec: stop-limit order missing limit price")
		}
	case TypeLimitIfTouched:
		if !validLimitIfTouchedPrice(r.StopPrice) {
			return errors.New("exec: limit-if-touched order missing trigger price")
		}
		if !validLimitIfTouchedPrice(r.LimitPrice) {
			return errors.New("exec: limit-if-touched order missing limit price")
		}
	}
	return nil
}

func validLimitIfTouchedPrice(price float64) bool {
	if price <= 0 || math.IsNaN(price) || math.IsInf(price, 0) {
		return false
	}
	tick := 0.0001
	if price >= 1 {
		tick = 0.01
	}
	units := price / tick
	return math.Abs(units-math.Round(units)) <= 1e-7
}

type ReplaceRequest struct {
	Qty               float64
	LimitPrice        float64
	StopPrice         float64
	ExpectedStopPrice float64
}

// EligiblePrint is fed only from newly accepted real-time last-eligible
// prints. Gap suspends held-order evaluation until explicit Resume.
type EligiblePrint struct {
	Symbol    string
	ReceiptMs int64
	Price     float64
	TsMs      int64
	RecvTsMs  int64
	Seq       int64
	Gap       bool
}

// EligiblePrintPreview is exposed only while a recent, newly received print
// is trusted for held-order evaluation. Cached and stale values stay hidden.
type EligiblePrintPreview struct {
	Price   float64
	TsMs    int64
	Trusted bool
}

type HeldShutdownSummary struct {
	Paused          int
	CancelRequested int
	Unconfirmed     int
}

type OrderAck struct {
	OrderID       string
	Accepted      bool
	Message       string
	BrokerOrderID string // venue-generated ID in a definitive submit acknowledgement
}

// EventEnvelope is the persisted form of an Event: the indexed columns plus the
// JSON payload. Defined in exec so the store imports exec (never the reverse).
type EventEnvelope struct {
	Seq     int64
	TsMs    int64
	Source  string
	Venue   string
	OrderID string
	Kind    string
	Payload []byte
}

// FillRow is the fills-projection row written in the same transaction as an
// OrderFilled event.
type FillRow struct {
	Paper      *PaperExecution
	OrderID    string
	Symbol     string
	Side       string
	Qty        float64
	Price      float64
	TsMs       int64
	Venue      string
	Multiplier float64
	EntryPrice float64
}

// ExportFillRow is a fills row enriched with its table PK (fill_id), the
// stable key the trade exporter mints externalIds from. Separate from
// FillRow (which has no PK) so the export path is the only reader of
// fill_id.
type ExportFillRow struct {
	Paper  *PaperExecution
	FillID int64
	Symbol string
	Side   string
	Qty    float64
	Price  float64
	TsMs   int64
	Venue  string
}
