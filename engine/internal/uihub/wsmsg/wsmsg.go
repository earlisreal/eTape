// Package wsmsg is the eTape engine<->UI WebSocket contract: pure DTO structs
// with explicit json tags. It imports stdlib only so tygo can compile it into
// ui/src/gen without pulling domain types. Domain->wire mappers live in the
// parent uihub package, never here.
package wsmsg

import "encoding/json"

// Topic is the logical channel a snapshot/delta belongs to.
type Topic string

const (
	TopicAlertsState   Topic = "alerts.state"
	TopicAlertsTrigger Topic = "alerts.trigger"
	TopicQuote         Topic = "md.quote"
	TopicBook          Topic = "md.book"
	TopicTape          Topic = "md.tape"
	TopicTapeStatus    Topic = "md.tape.status"
	TopicBars          Topic = "md.bars"
	TopicIndicator     Topic = "md.indicator"

	TopicScannerRank           Topic = "scanner.rank"
	TopicScannerTradeRate      Topic = "scanner.trade_rate"
	TopicScannerHistoryChanged Topic = "scanner.history.changed"
	TopicScannerHit            Topic = "scanner.hit"
	TopicNews                  Topic = "news.item"
	TopicStockDetail           Topic = "stock.detail"
	TopicWatchlistRows         Topic = "watchlist.rows"

	TopicExecAccount      Topic = "exec.account"
	TopicExecPositions    Topic = "exec.positions"
	TopicExecOrders       Topic = "exec.orders"
	TopicExecClosedOrders Topic = "exec.closedOrders"
	TopicExecFills        Topic = "exec.fills"
	TopicExecStatus       Topic = "exec.status"
	TopicExecTrades       Topic = "exec.trades"

	TopicSysHealth  Topic = "sys.health"
	TopicSysSession Topic = "sys.session"
	TopicSysEvents  Topic = "sys.events"
	TopicSysBoot    Topic = "sys.boot"
	TopicConfig     Topic = "config"
)

// AllTopics is the set a client may subscribe to (server-side allow-list).
var AllTopics = map[Topic]bool{
	TopicAlertsState: true, TopicAlertsTrigger: true,
	TopicQuote: true, TopicBook: true, TopicTape: true, TopicTapeStatus: true, TopicBars: true, TopicIndicator: true,
	TopicScannerRank: true, TopicScannerTradeRate: true, TopicScannerHit: true, TopicScannerHistoryChanged: true, TopicNews: true, TopicStockDetail: true, TopicWatchlistRows: true,
	TopicExecAccount: true, TopicExecPositions: true, TopicExecOrders: true,
	TopicExecClosedOrders: true,
	TopicExecFills:        true, TopicExecStatus: true, TopicExecTrades: true,
	TopicSysHealth: true, TopicSysSession: true, TopicSysEvents: true, TopicSysBoot: true, TopicConfig: true,
}

// Wire enum types (string literals matching ui/src/wire/contract.ts).
type Side string

const (
	SideBuy   Side = "BUY"
	SideSell  Side = "SELL"
	SideShort Side = "SHORT"
	SideCover Side = "COVER"
)

type OrderType string

const (
	OrderMarket         OrderType = "MARKET"
	OrderLimit          OrderType = "LIMIT"
	OrderStop           OrderType = "STOP"
	OrderStopLimit      OrderType = "STOP_LIMIT"
	OrderLimitIfTouched OrderType = "LIMIT_IF_TOUCHED"
	OrderTrailingStop   OrderType = "TRAILING_STOP"
)

type TIF string

const (
	TIFDay TIF = "DAY"
	TIFGTC TIF = "GTC"
	TIFIOC TIF = "IOC"
	TIFFOK TIF = "FOK"
)

// OrderSession mirrors exec.OrderSession on the wire.
type OrderSession string

const (
	SessionAuto      OrderSession = "AUTO"
	SessionRTH       OrderSession = "RTH"
	SessionExtended  OrderSession = "EXTENDED"
	SessionOvernight OrderSession = "OVERNIGHT"
)

type OrderStatus string

const (
	StatusSubmitted       OrderStatus = "SUBMITTED"
	StatusAccepted        OrderStatus = "ACCEPTED"
	StatusPartiallyFilled OrderStatus = "PARTIALLY_FILLED"
	StatusFilled          OrderStatus = "FILLED"
	StatusCanceled        OrderStatus = "CANCELED"
	StatusRejected        OrderStatus = "REJECTED"
	StatusExpired         OrderStatus = "EXPIRED"
	StatusBlocked         OrderStatus = "BLOCKED"
	StatusReplaced        OrderStatus = "REPLACED"
)

type TickDirection string

const (
	DirBuy     TickDirection = "BUY"
	DirSell    TickDirection = "SELL"
	DirNeutral TickDirection = "NEUTRAL"
)

// TickTransactionType is the normalized transaction category retained from
// the feed. It describes scoring eligibility, not participant identity.
type TickTransactionType string

const (
	TransactionRegular             TickTransactionType = "regular"
	TransactionOddLot              TickTransactionType = "oddLot"
	TransactionIntermarketSweep    TickTransactionType = "intermarketSweep"
	TransactionIntermarketSweepOdd TickTransactionType = "intermarketSweepOddLot"
	TransactionExcluded            TickTransactionType = "excluded"
	TransactionUnknown             TickTransactionType = "unknown"
)

// TickTradeReportCondition is the exact stable condition name stamped by the
// market-data core. RawType and RawTypeSign remain diagnostic fields on Tick.
type TickTradeReportCondition string

const (
	TradeConditionUnknown                     TickTradeReportCondition = "unknown"
	TradeConditionAutomaticMatch              TickTradeReportCondition = "automaticMatch"
	TradeConditionLate                        TickTradeReportCondition = "late"
	TradeConditionNonAutomaticMatch           TickTradeReportCondition = "nonAutomaticMatch"
	TradeConditionSameBrokerAutomaticMatch    TickTradeReportCondition = "sameBrokerAutomaticMatch"
	TradeConditionSameBrokerNonAutomaticMatch TickTradeReportCondition = "sameBrokerNonAutomaticMatch"
	TradeConditionOddLot                      TickTradeReportCondition = "oddLot"
	TradeConditionAuction                     TickTradeReportCondition = "auction"
	TradeConditionBunchedTrade                TickTradeReportCondition = "bunchedTrade"
	TradeConditionCashSale                    TickTradeReportCondition = "cashSale"
	TradeConditionIntermarketSweep            TickTradeReportCondition = "intermarketSweep"
	TradeConditionBunchedSold                 TickTradeReportCondition = "bunchedSold"
	TradeConditionPriceVariation              TickTradeReportCondition = "priceVariation"
	TradeConditionRule127Or155                TickTradeReportCondition = "rule127Or155"
	TradeConditionDelayed                     TickTradeReportCondition = "delayed"
	TradeConditionMarketCenterOfficialClose   TickTradeReportCondition = "marketCenterOfficialClose"
	TradeConditionNextDaySettlement           TickTradeReportCondition = "nextDaySettlement"
	TradeConditionMarketCenterOpening         TickTradeReportCondition = "marketCenterOpening"
	TradeConditionPriorReferencePrice         TickTradeReportCondition = "priorReferencePrice"
	TradeConditionMarketCenterOfficialOpen    TickTradeReportCondition = "marketCenterOfficialOpen"
	TradeConditionSeller                      TickTradeReportCondition = "seller"
	TradeConditionFormT                       TickTradeReportCondition = "formT"
	TradeConditionExtendedHours               TickTradeReportCondition = "extendedHours"
	TradeConditionContingent                  TickTradeReportCondition = "contingent"
	TradeConditionAveragePrice                TickTradeReportCondition = "averagePrice"
	TradeConditionOTCSold                     TickTradeReportCondition = "otcSold"
	TradeConditionOddLotIntermarketSweep      TickTradeReportCondition = "oddLotIntermarketSweep"
	TradeConditionDerivativelyPriced          TickTradeReportCondition = "derivativelyPriced"
	TradeConditionReopeningPrice              TickTradeReportCondition = "reopeningPrice"
	TradeConditionClosingPrice                TickTradeReportCondition = "closingPrice"
	TradeConditionCorrectedComprehensiveLate  TickTradeReportCondition = "correctedComprehensiveLatePrice"
	TradeConditionOverseas                    TickTradeReportCondition = "overseas"
)

type TickDeliverySource string

const (
	DeliveryUnknown            TickDeliverySource = "unknown"
	DeliveryRealtime           TickDeliverySource = "realtime"
	DeliveryDisconnectBackfill TickDeliverySource = "disconnectBackfill"
	DeliveryCache              TickDeliverySource = "cache"
)

// SignificanceLevel is the engine-stamped adaptive share-size emphasis.
type SignificanceLevel string

const (
	SignificanceNone        SignificanceLevel = "none"
	SignificanceLarge       SignificanceLevel = "large"
	SignificanceExceptional SignificanceLevel = "exceptional"
)

type SignificancePool string

const (
	SignificancePoolRTH      SignificancePool = "RTH"
	SignificancePoolExtended SignificancePool = "EXTENDED"
)

type SignificanceState string

const (
	SignificanceStateWarming SignificanceState = "warming"
	SignificanceStateActive  SignificanceState = "active"
	SignificanceStateClosed  SignificanceState = "closed"
)

type Broker string

const (
	BrokerTradeZero   Broker = "tradezero"
	BrokerAlpaca      Broker = "alpaca"
	BrokerMoomoo      Broker = "moomoo"
	BrokerSim         Broker = "sim" // practice venue: demo's injected venue, and any live-configured Broker:"sim" venue
	BrokerMEXCSim     Broker = "mexc-sim"
	BrokerMEXC        Broker = "mexc"
	BrokerBingXVST    Broker = "bingx-vst"
	BrokerBingXLive   Broker = "bingx-live"
	BrokerBinanceDemo Broker = "binance-demo"
)

// AckStatus is AckMsg.Status's typed enum (kept narrow so tygo emits a
// literal union instead of `string`).
type AckStatus string

const (
	AckAccepted AckStatus = "accepted"
	AckBlocked  AckStatus = "blocked"
)

// LinkName identifies a monitored engine<->peer link (typed so tygo would
// emit a literal union instead of `string`, if this file weren't excluded
// from tygo generation — see tygo.yaml frontmatter for the hand-declared
// TS equivalent).
type LinkName string

const (
	LinkUIEngine     LinkName = "ui-engine"
	LinkEngineMoomoo LinkName = "engine-moomoo"
	LinkEngineTZ     LinkName = "engine-tz"
	LinkEngineAlpaca LinkName = "engine-alpaca"
)

// LinkStatus is HealthLink.Status's typed enum.
type LinkStatus string

const (
	LinkOK       LinkStatus = "ok"
	LinkDegraded LinkStatus = "degraded"
	LinkDown     LinkStatus = "down"
)

// ---- server -> client frames ----
// Struct names carry the "Msg" suffix to match ui/src/wire/contract.ts exactly
// (SnapshotMsg/DeltaMsg/AckMsg/PongMsg/ResultMsg) so the tygo output is a
// drop-in for the interim hand-authored contract.

type SnapshotMsg struct {
	Kind    string `json:"kind"` // always "snapshot"
	Topic   Topic  `json:"topic"`
	Key     string `json:"key,omitempty"`
	Payload any    `json:"payload"`
}

type DeltaMsg struct {
	Kind    string `json:"kind"` // always "delta"
	Topic   Topic  `json:"topic"`
	Key     string `json:"key,omitempty"`
	Payload any    `json:"payload"`
}

type AckMsg struct {
	Kind      string    `json:"kind"` // always "ack"
	CorrID    string    `json:"corrId"`
	Status    AckStatus `json:"status"`
	Reason    string    `json:"reason,omitempty"`
	OrderID   string    `json:"orderId,omitempty"`
	Value     any       `json:"value,omitempty"`
	Ambiguous bool      `json:"ambiguous,omitempty"`
}

type PongMsg struct {
	Kind              string `json:"kind"` // always "pong"
	T                 int64  `json:"t"`
	EngineTimeMs      *int64 `json:"engineTimeMs,omitempty"`
	MarketOffsetMs    *int64 `json:"marketOffsetMs,omitempty"`
	MarketSampleAgeMs *int64 `json:"marketSampleAgeMs,omitempty"`
	MarketSampleRttMs *int64 `json:"marketSampleRttMs,omitempty"`
}

type ResultMsg struct {
	Kind    string `json:"kind"` // always "result"
	CorrID  string `json:"corrId"`
	Payload any    `json:"payload"`
}

// ---- client -> server frames ----

type SubscribeMsg struct {
	Kind  string `json:"kind"` // "subscribe"
	Topic Topic  `json:"topic"`
}

type UnsubscribeMsg struct {
	Kind  string `json:"kind"` // "unsubscribe"
	Topic Topic  `json:"topic"`
}

type CommandMsg struct {
	Kind   string          `json:"kind"` // "command"
	CorrID string          `json:"corrId"`
	Name   string          `json:"name"`
	Args   json.RawMessage `json:"args"`
}

type QueryMsg struct {
	Kind   string          `json:"kind"` // "query"
	CorrID string          `json:"corrId"`
	Name   string          `json:"name"`
	Args   json.RawMessage `json:"args"`
}

type PingMsg struct {
	Kind string `json:"kind"` // "ping"
	T    int64  `json:"t"`
}

// Command/query argument DTOs live in payloads.go, not here — see the note
// in tygo.yaml: wsmsg.go is excluded from tygo generation (its envelope
// `kind` discriminants and enum consts are hand-declared as TS literal
// unions in tygo.yaml's frontmatter instead), so any type that needs to be
// tygo-generated must live outside this file.
