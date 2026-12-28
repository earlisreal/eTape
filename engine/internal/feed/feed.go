// Package feed defines the broker-agnostic market-data domain: tick, quote,
// book and bar types, the Event union, subscription demands, and the Feed
// interface implemented by feed/opend (live) and the synthetic demo feed.
// It sits at the bottom of the domain graph and imports nothing but stdlib.
package feed

import (
	"context"
	"time"

	"github.com/earlisreal/eTape/engine/internal/instrument"
)

// Direction is the aggressor side of a trade print.
type Direction uint8

const (
	Neutral Direction = iota
	Buy
	Sell
)

func (d Direction) String() string {
	switch d {
	case Buy:
		return "BUY"
	case Sell:
		return "SELL"
	}
	return "NEUTRAL"
}

// TransactionType is the normalized OpenD ticker category used by the tape
// classifier. Unknown values are deliberately not treated as continuous
// trades.
type TransactionType uint8

const (
	TransactionUnknown TransactionType = iota
	TransactionRegular
	TransactionOddLot
	TransactionIntermarketSweep
	TransactionIntermarketSweepOddLot
	TransactionExcluded
)

// TradeReportCondition is the stable, feed-domain name for OpenD's primary
// TickerType. RawType is retained on Tick for diagnostics; policy code uses
// this enum and fails closed for Unknown.
type TradeReportCondition uint8

const (
	TradeConditionUnknown TradeReportCondition = iota
	TradeConditionAutomaticMatch
	TradeConditionLate
	TradeConditionNonAutomaticMatch
	TradeConditionSameBrokerAutomaticMatch
	TradeConditionSameBrokerNonAutomaticMatch
	TradeConditionOddLot
	TradeConditionAuction
	TradeConditionBunchedTrade
	TradeConditionCashSale
	TradeConditionIntermarketSweep
	TradeConditionBunchedSold
	TradeConditionPriceVariation
	TradeConditionRule127Or155
	TradeConditionDelayed
	TradeConditionMarketCenterOfficialClose
	TradeConditionNextDaySettlement
	TradeConditionMarketCenterOpening
	TradeConditionPriorReferencePrice
	TradeConditionMarketCenterOfficialOpen
	TradeConditionSeller
	TradeConditionFormT
	TradeConditionExtendedHours
	TradeConditionContingent
	TradeConditionAveragePrice
	TradeConditionOTCSold
	TradeConditionOddLotIntermarketSweep
	TradeConditionDerivativelyPriced
	TradeConditionReopeningPrice
	TradeConditionClosingPrice
	TradeConditionCorrectedComprehensiveLatePrice
	TradeConditionOverseas
)

func (c TradeReportCondition) String() string {
	conditions := [...]string{
		"unknown", "automaticMatch", "late", "nonAutomaticMatch",
		"sameBrokerAutomaticMatch", "sameBrokerNonAutomaticMatch", "oddLot",
		"auction", "bunchedTrade", "cashSale", "intermarketSweep", "bunchedSold",
		"priceVariation", "rule127Or155", "delayed", "marketCenterOfficialClose",
		"nextDaySettlement", "marketCenterOpening", "priorReferencePrice",
		"marketCenterOfficialOpen", "seller", "formT", "extendedHours", "contingent",
		"averagePrice", "otcSold", "oddLotIntermarketSweep", "derivativelyPriced",
		"reopeningPrice", "closingPrice", "correctedComprehensiveLatePrice", "overseas",
	}
	if int(c) < len(conditions) {
		return conditions[c]
	}
	return conditions[0]
}

// DeliverySource describes how a feed delivered a reported print. It is
// provenance only and never changes statistical eligibility.
type DeliverySource uint8

const (
	DeliveryUnknown DeliverySource = iota
	DeliveryRealtime
	DeliveryDisconnectBackfill
	DeliveryCache
)

func (s DeliverySource) String() string {
	sources := [...]string{"unknown", "realtime", "disconnectBackfill", "cache"}
	if int(s) < len(sources) {
		return sources[s]
	}
	return sources[0]
}

// Tick is one trade print. TsMs is the exchange timestamp (authoritative for
// bucketing); RecvTsMs is feed-local receipt time, used only for latency.
type Tick struct {
	ProcessingOrdinal uint64
	Source            *SourceRef
	Symbol            string
	Seq               int64
	TsMs              int64
	Price             float64
	Volume            int64
	Turnover          float64
	Dir               Direction
	Type              TransactionType
	Condition         TradeReportCondition
	RawType           int32
	TypeSign          int32
	PushDataType      int32
	Delivery          DeliverySource
	RangeEligible     bool
	LastEligible      bool
	VolumeEligible    bool
	RecvTsMs          int64
}

// ProviderStatus is the source-neutral semantic status of a provider's
// optional security-status field. Unknown means the provider omitted it;
// absence is deliberately not treated as normal.
type ProviderStatus uint8

const (
	ProviderStatusUnknown ProviderStatus = iota
	ProviderStatusNormal
	ProviderStatusNonnormal
)

func (s ProviderStatus) String() string {
	switch s {
	case ProviderStatusNormal:
		return "normal"
	case ProviderStatusNonnormal:
		return "nonnormal"
	default:
		return "unknown"
	}
}

// Quote is the latest basic quote. moomoo's BasicQot carries no bid/ask —
// top-of-book comes from Book; the md core composes the two.
type Quote struct {
	Source            SourceRef
	Symbol            string
	TsMs              int64
	Last              float64
	Open              float64
	High              float64
	Low               float64
	PrevClose         float64
	Mark              float64
	Index             float64
	FundingRate       float64
	FundingKnown      bool
	NextFundingMs     int64
	Contract          *instrument.ContractRules
	Volume            int64
	Turnover          float64
	ProviderSuspended bool
	ProviderStatus    ProviderStatus
}

// BookLevel is one price level of one side.
type BookLevel struct {
	Price  float64
	Volume int64
	Orders int32
}

// Book is a full replacement snapshot of the visible depth (10 levels on US
// LV3). TsMs is OpenD's server receive time — display only, never bucketing.
type Book struct {
	Source  SourceRef
	Symbol  string
	TsMs    int64
	BidTsMs *int64 // independent provider clock; nil and zero remain distinct
	AskTsMs *int64
	Bids    []BookLevel
	Asks    []BookLevel
}

// Bar is a raw OHLCV bar keyed by its bucket START (epoch ms). The adapter
// normalizes moomoo's end-labeled intraday K-lines before they reach here.
type Bar struct {
	Source        SourceRef
	Symbol        string
	BucketMs      int64
	O, H, L, C    float64
	Volume        int64
	Turnover      float64
	TurnoverKnown bool
	Gap           bool // continuity before an archived tick-derived bar
}

// SubType is a broker-agnostic subscription kind.
type SubType uint8

const (
	SubQuote SubType = iota
	SubBook
	SubTicker
	SubKL1m
	SubKLDay
)

// Demand is a consumer's declaration of interest. The subscription manager
// refcounts demands; a symbol's live subscriptions are the union of demands.
type Demand struct {
	ID             string
	Symbol         string
	Subs           []SubType
	Focused        bool // focused symbols survive LRU eviction under quota pressure
	Background     bool // admitted only after ordinary chart/watch/execution demand
	WantsHistory   bool // request archive warming or focused history preparation
	BackgroundSeed bool // cache seed may wait behind interactive panel loads
	CachedDaily    bool // chart demand: seed empty daily archive from OpenD cache
}

// WatchDemand is the tape/scanner profile: live prints plus archive warming,
// without a permanent K_1M subscription.
func WatchDemand(id, symbol string) Demand {
	return Demand{ID: id, Symbol: symbol,
		Subs: []SubType{SubTicker}, WantsHistory: true}
}

// ChartDemand includes K_DAY for live daily updates and the cached-daily read.
func ChartDemand(id, symbol string) Demand {
	subs := []SubType{SubTicker, SubKL1m, SubKLDay}
	if instrument.IsPerpetual(symbol) {
		subs = append(subs, SubBook)
	}
	return Demand{ID: id, Symbol: symbol,
		Subs: subs, Focused: true,
		WantsHistory: true, CachedDaily: true}
}

// Resolution selects a history series.
type Resolution uint8

const (
	Res1m Resolution = iota
	ResDay
)

// Feed is the adapter-agnostic market-data source. Events() is the single
// stream the md core consumes and the journal tees; queries are
// blocking request/response.
type Feed interface {
	Events() <-chan Event
	Ensure(d Demand)
	Release(id string)
	HistoryBars(ctx context.Context, symbol string, res Resolution, from, to time.Time) ([]Bar, error)
	RecentTicks(ctx context.Context, symbol string, n int) ([]Tick, error)
	CachedBars1m(ctx context.Context, symbol string, n int) ([]Bar, error)
	BookSnapshot(ctx context.Context, symbol string) (Book, error)
	QuoteSnapshot(ctx context.Context, symbol string) (Quote, error)
}
