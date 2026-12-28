package wsmsg

import "encoding/json"

// ---- market-data payloads (timestamps are ISO-8601 UTC strings) ----

type Quote struct {
	Symbol        string             `json:"symbol"`
	Bid           float64            `json:"bid"`
	Ask           float64            `json:"ask"`
	Last          float64            `json:"last"`
	Ts            string             `json:"ts"`
	Mark          float64            `json:"mark,omitempty"`
	Index         float64            `json:"index,omitempty"`
	FundingRate   *float64           `json:"fundingRate,omitempty"`
	NextFundingMs int64              `json:"nextFundingMs,omitempty"`
	Contract      *PerpetualContract `json:"contract,omitempty"`
}

type PerpetualContract struct {
	Base           string              `json:"base"`
	Settlement     string              `json:"settlement"`
	Multiplier     string              `json:"multiplier"`
	PriceTick      string              `json:"priceTick"`
	QuantityStep   int64               `json:"quantityStep"`
	Minimum        int64               `json:"minimum"`
	Maximum        int64               `json:"maximum"`
	MinLeverage    int                 `json:"minLeverage"`
	MaxLeverage    int                 `json:"maxLeverage"`
	TakerFee       string              `json:"takerFee"`
	TradingEnabled bool                `json:"tradingEnabled"`
	RiskTiers      []PerpetualRiskTier `json:"riskTiers,omitempty"`
}

type PerpetualRiskTier struct {
	MaxContracts   int64   `json:"maxContracts"`
	MaxLeverage    int     `json:"maxLeverage"`
	Maintenance    float64 `json:"maintenance"`
	LiquidationFee float64 `json:"liquidationFee"`
}

type BookLevel struct {
	Price float64 `json:"price"`
	Size  float64 `json:"size"`
}

type EstimatedLULD struct {
	Lower        float64 `json:"lower"`
	Upper        float64 `json:"upper"`
	Reference    float64 `json:"reference"`
	Tier         string  `json:"tier"`
	State        string  `json:"state"`
	Reason       string  `json:"reason"`
	RegistryAsOf string  `json:"registryAsOf"`
}

type Book struct {
	Symbol        string         `json:"symbol"`
	Bids          []BookLevel    `json:"bids"`
	Asks          []BookLevel    `json:"asks"`
	Ts            string         `json:"ts"`
	EstimatedLULD *EstimatedLULD `json:"estimatedLuld,omitempty"`
}

type Tick struct {
	Symbol          string                   `json:"symbol"`
	Price           float64                  `json:"price"`
	Size            float64                  `json:"size"`
	Direction       TickDirection            `json:"direction"`
	TransactionType TickTransactionType      `json:"transactionType"`
	Significance    SignificanceLevel        `json:"significance"`
	Condition       TickTradeReportCondition `json:"condition"`
	RawType         int32                    `json:"rawType"`
	RawTypeSign     int32                    `json:"rawTypeSign"`
	DeliverySource  TickDeliverySource       `json:"deliverySource"`
	RangeEligible   bool                     `json:"rangeEligible"`
	LastEligible    bool                     `json:"lastEligible"`
	VolumeEligible  bool                     `json:"volumeEligible"`
	Ts              string                   `json:"ts"`
}

type SignificanceStatus struct {
	Symbol               string            `json:"symbol"`
	Pool                 SignificancePool  `json:"pool"`
	BaselineCount        int               `json:"baselineCount"`
	LargeAvailable       bool              `json:"largeAvailable"`
	LargeThreshold       int64             `json:"largeThreshold"`
	ExceptionalAvailable bool              `json:"exceptionalAvailable"`
	ExceptionalThreshold int64             `json:"exceptionalThreshold"`
	Provisional          bool              `json:"provisional"`
	Full                 bool              `json:"full"`
	State                SignificanceState `json:"state"`
}

type Bar struct {
	SecondLive  bool     `json:"secondLive,omitempty"`
	Symbol      string   `json:"symbol"`
	Timeframe   string   `json:"timeframe"`
	BucketStart string   `json:"bucketStart"`
	O           float64  `json:"o"`
	H           float64  `json:"h"`
	L           float64  `json:"l"`
	C           float64  `json:"c"`
	V           float64  `json:"v"`
	Turnover    *float64 `json:"turnover,omitempty"`
	InProgress  bool     `json:"inProgress"`
	Gap         bool     `json:"gap,omitempty"`
	VolumeOnly  bool     `json:"volumeOnly,omitempty"`
}

type IndicatorPoint struct {
	TimeMs int64   `json:"timeMs"`
	Value  float64 `json:"value"`
}

// ---- execution payloads (timestamps are epoch-ms numbers) ----

type Order struct {
	PaperAhead          *float64     `json:"paperAhead,omitempty"`
	PaperWaiting        string       `json:"paperWaiting,omitempty"`
	Venue               string       `json:"venue"`
	ID                  string       `json:"id"`
	Symbol              string       `json:"symbol"`
	Side                Side         `json:"side"`
	Type                OrderType    `json:"type"`
	TIF                 TIF          `json:"tif"`
	Session             OrderSession `json:"session"`
	Qty                 float64      `json:"qty"`
	DeferredPositionPct float64      `json:"deferredPositionPct,omitempty"`
	LimitPrice          float64      `json:"limitPrice"`
	StopPrice           float64      `json:"stopPrice"`
	Status              OrderStatus  `json:"status"`
	ExecutedQty         float64      `json:"executedQty"`
	LeavesQty           float64      `json:"leavesQty"`
	AvgFillPrice        float64      `json:"avgFillPrice"`
	RejectReason        string       `json:"rejectReason"`
	ReplacesID          string       `json:"replacesId"`
	CreatedMs           int64        `json:"createdMs"`
	UpdatedMs           int64        `json:"updatedMs"`
	Held                *HeldOrder   `json:"held,omitempty"`
	Action              *OrderAction `json:"action,omitempty"`
	RiskEntry           *RiskEntry   `json:"riskEntry,omitempty"`
	RiskEntryID         string       `json:"riskEntryId,omitempty"`

	PendingProtectionPrice  float64             `json:"pendingProtectionPrice,omitempty"`
	PerpetualRisk           *PerpetualRiskTerms `json:"perpetualRisk,omitempty"`
	WholePositionProtection bool                `json:"wholePositionProtection,omitempty"`
}

type PerpetualRiskTerms struct {
	Budget        float64      `json:"budget"`
	Leverage      int          `json:"leverage"`
	AutoLeverage  bool         `json:"autoLeverage,omitempty"`
	OpeningMaxQty int64        `json:"openingMaxQty,omitempty"`
	EntryCushion  LimitCushion `json:"entryCushion"`
	StopID        string       `json:"stopId,omitempty"`
	SharedStopID  string       `json:"sharedStopId,omitempty"`
	WholePosition bool         `json:"wholePosition,omitempty"`
}

type LimitCushion struct {
	BookLevel int     `json:"bookLevel,omitempty"`
	Value     float64 `json:"value"`
	Unit      string  `json:"unit"`
}

type RiskEntry struct {
	Immediate                 bool         `json:"immediate,omitempty"`
	MarketOnTriggerRTH        bool         `json:"marketOnTriggerRth,omitempty"`
	EntryStopDistancePct      *float64     `json:"entryStopDistancePct,omitempty"`
	ProtectionStopDistancePct *float64     `json:"protectionStopDistancePct,omitempty"`
	Fractional                bool         `json:"fractional,omitempty"`
	SharedEntryID             string       `json:"sharedEntryId,omitempty"`
	AddStopPrice              float64      `json:"addStopPrice,omitempty"`
	StopApplied               bool         `json:"stopApplied,omitempty"`
	Protection                *TrailConfig `json:"protection,omitempty"`
	StopID                    string       `json:"stopId"`
	Budget                    float64      `json:"budget"`
	Mode                      string       `json:"mode"`
	BuyCushion                LimitCushion `json:"buyCushion"`
	SellCushion               LimitCushion `json:"sellCushion"`
	Closing                   bool         `json:"closing,omitempty"`
	ProtectionCanceled        bool         `json:"protectionCanceled,omitempty"`
	Failure                   string       `json:"failure,omitempty"`
}

type SubmitRiskEntryArgs struct {
	MarketOnTriggerRTH        bool         `json:"marketOnTriggerRth,omitempty"`
	EntryStopDistancePct      *float64     `json:"entryStopDistancePct,omitempty"`
	ProtectionStopDistancePct *float64     `json:"protectionStopDistancePct,omitempty"`
	ExpectedSession           OrderSession `json:"expectedSession,omitempty"`
	Side                      string       `json:"side,omitempty" tstype:"\"BUY\" | \"SHORT\""`
	SharedEntryID             string       `json:"sharedEntryId,omitempty"`
	Protection                *TrailConfig `json:"protection,omitempty"`
	Venue                     string       `json:"venue"`
	Symbol                    string       `json:"symbol"`
	BuyStop                   float64      `json:"buyStop"`
	SellStop                  float64      `json:"sellStop"`
	Mode                      string       `json:"mode"`
	Value                     float64      `json:"value"`
	MaxQty                    float64      `json:"maxQty"`
	BuyCushion                LimitCushion `json:"buyCushion"`
	SellCushion               LimitCushion `json:"sellCushion"`
}

type SubmitImmediateRiskEntryArgs struct {
	Risk          SubmitRiskEntryArgs `json:"risk"`
	EntryLimit    float64             `json:"entryLimit"`
	ReviewedDepth float64             `json:"reviewedDepth,omitempty"`
	CancelAfterMs int64               `json:"cancelAfterMs"`
}

type ImmediateRiskMarket struct {
	Bid               float64   `json:"bid"`
	Ask               float64   `json:"ask"`
	Bids              []float64 `json:"bids"`
	Asks              []float64 `json:"asks"`
	BookValidForMs    int64     `json:"bookValidForMs"`
	LastEligiblePrice float64   `json:"lastEligiblePrice"`
	TradeValidForMs   int64     `json:"tradeValidForMs"`
	Reason            string    `json:"reason,omitempty"`
}

type CryptoScannerRow struct {
	Symbol            string   `json:"symbol"`
	Last              *float64 `json:"last" tstype:"number | null,required"`
	ReportedChangePct *float64 `json:"reportedChangePct" tstype:"number | null,required"`
	Turnover          *float64 `json:"turnover" tstype:"number | null,required"`
}

type CryptoScannerSnapshot struct {
	AsOfMs int64              `json:"asOfMs"`
	Rows   []CryptoScannerRow `json:"rows"`
}

type ListPerpetualMarketsArgs struct {
	Exchange string `json:"exchange,omitempty"`
}

type PerpetualMarket struct {
	Symbol         string `json:"symbol"`
	Exchange       string `json:"exchange"`
	Base           string `json:"base"`
	Settlement     string `json:"settlement"`
	TradingEnabled bool   `json:"tradingEnabled"`
}

type QueryPerpetualOpeningArgs struct {
	Venue  string `json:"venue"`
	Symbol string `json:"symbol"`
}

type PerpetualOpeningLimit struct {
	Leverage     int   `json:"leverage"`
	MaxContracts int64 `json:"maxContracts"`
	MaxLeverage  int   `json:"maxLeverage,omitempty"`
}

type PerpetualNotionalTier struct {
	Maximum   float64 `json:"maximum"`
	Rate      float64 `json:"rate"`
	Deduction float64 `json:"deduction"`
}

type PerpetualRiskPosition struct {
	Qty              float64 `json:"qty"`
	AvgPrice         float64 `json:"avgPrice"`
	Margin           float64 `json:"margin"`
	LiquidationPrice float64 `json:"liquidationPrice"`
	Leverage         int     `json:"leverage"`
}

type PerpetualNotionalRisk struct {
	Mark         float64                 `json:"mark"`
	MinimumValue float64                 `json:"minimumValue"`
	Tiers        []PerpetualNotionalTier `json:"tiers"`
	Position     PerpetualRiskPosition   `json:"position"`
}

type PerpetualOpeningPreview struct {
	Long       PerpetualOpeningLimit  `json:"long"`
	Short      PerpetualOpeningLimit  `json:"short"`
	Reason     string                 `json:"reason,omitempty"`
	Notional   *PerpetualNotionalRisk `json:"notional,omitempty"`
	Collateral float64                `json:"collateral,omitempty"`
}

type SubmitPerpetualRiskEntryArgs struct {
	Venue         string       `json:"venue"`
	Symbol        string       `json:"symbol"`
	Side          Side         `json:"side"`
	Trigger       float64      `json:"trigger"`
	Stop          float64      `json:"stop"`
	Leverage      int          `json:"leverage"`
	AutoLeverage  bool         `json:"autoLeverage,omitempty"`
	Cushion       LimitCushion `json:"cushion"`
	Budget        float64      `json:"budget"`
	MaxQty        float64      `json:"maxQty"`
	CollateralPct bool         `json:"collateralPct"`
	SharedStopID  string       `json:"sharedStopId,omitempty"`
}

type HeldOrder struct {
	BookPrice          *BookPrice  `json:"bookPrice,omitempty"`
	BookPriceReason    string      `json:"bookPriceReason,omitempty"`
	MarketChild        bool        `json:"marketChild,omitempty"`
	PerpetualTriggered bool        `json:"perpetualTriggered,omitempty"`
	Trail              *TrailState `json:"trail,omitempty"`
	Phase              string      `json:"phase"`
	DeadlineMs         int64       `json:"deadlineMs"`
	ChildClientID      string      `json:"childClientId,omitempty"`
	ChildBrokerID      string      `json:"childBrokerId,omitempty"`
	PausedReason       string      `json:"pausedReason,omitempty"`
	CancelRequested    bool        `json:"cancelRequested,omitempty"`
	ResolvedQty        float64     `json:"resolvedQty,omitempty"`
}

type TrailSessions struct {
	Pre  bool `json:"pre"`
	RTH  bool `json:"rth"`
	Post bool `json:"post"`
}
type TrailConfig struct {
	BookLevel int           `json:"bookLevel,omitempty"`
	Mode      string        `json:"mode"`
	Value     float64       `json:"value"`
	Sessions  TrailSessions `json:"sessions"`
	Pricing   string        `json:"pricing"`
	Cushion   LimitCushion  `json:"cushion"`
	QuoteSide string        `json:"quoteSide,omitempty"`
	Offset    LimitCushion  `json:"offset"`
	Timeframe string        `json:"timeframe,omitempty"`
	Buffer    LimitCushion  `json:"buffer"`
}
type TrailCandle struct {
	Symbol    string  `json:"symbol"`
	Timeframe string  `json:"timeframe"`
	StartMs   int64   `json:"startMs"`
	EndMs     int64   `json:"endMs"`
	Low       float64 `json:"low"`
	High      float64 `json:"high"`
}
type TrailState struct {
	PositionCycle string       `json:"positionCycle,omitempty"`
	Floor         float64      `json:"floor,omitempty"`
	Config        TrailConfig  `json:"config"`
	Watermark     float64      `json:"watermark"`
	Stop          float64      `json:"stop"`
	Limit         float64      `json:"limit"`
	Triggered     bool         `json:"triggered,omitempty"`
	Retired       bool         `json:"retired,omitempty"`
	ReservedQty   float64      `json:"reservedQty,omitempty"`
	Reference     *TrailCandle `json:"reference,omitempty"`
}
type SubmitTrailArgs struct {
	Venue       string      `json:"venue"`
	Symbol      string      `json:"symbol"`
	Side        Side        `json:"side"`
	PositionPct float64     `json:"positionPct"`
	Config      TrailConfig `json:"config"`
}
type ConfigureTrailArgs struct {
	Venue             string      `json:"venue"`
	OrderID           string      `json:"orderId"`
	ExpectedHeldPhase string      `json:"expectedHeldPhase"`
	ExpectedStop      float64     `json:"expectedStop"`
	Config            TrailConfig `json:"config"`
}

type OrderAction struct {
	Kind                string  `json:"kind"`
	Phase               string  `json:"phase"`
	PreviousLimitPrice  float64 `json:"previousLimitPrice,omitempty"`
	PreviousStopPrice   float64 `json:"previousStopPrice,omitempty"`
	RequestedLimitPrice float64 `json:"requestedLimitPrice,omitempty"`
	RequestedStopPrice  float64 `json:"requestedStopPrice,omitempty"`
	RequestedQty        float64 `json:"requestedQty,omitempty"`
	Reason              string  `json:"reason,omitempty"`
}

// ClosedOrder is a read-only historical order-leg projection. ID is the
// projection row key; it may differ from the live domain order ID for a
// replaced leg.
type ClosedOrder struct {
	Venue               string       `json:"venue"`
	ID                  string       `json:"id"`
	Symbol              string       `json:"symbol"`
	Side                Side         `json:"side"`
	Type                OrderType    `json:"type"`
	TIF                 TIF          `json:"tif"`
	Session             OrderSession `json:"session"`
	Qty                 float64      `json:"qty"`
	DeferredPositionPct float64      `json:"deferredPositionPct,omitempty"`
	LimitPrice          float64      `json:"limitPrice"`
	StopPrice           float64      `json:"stopPrice"`
	Status              OrderStatus  `json:"status"`
	ExecutedQty         float64      `json:"executedQty"`
	LeavesQty           float64      `json:"leavesQty"`
	AvgFillPrice        float64      `json:"avgFillPrice"`
	RejectReason        string       `json:"rejectReason"`
	ReplacesID          string       `json:"replacesId"`
	CreatedMs           int64        `json:"createdMs"`
	UpdatedMs           int64        `json:"updatedMs"`
	Held                *HeldOrder   `json:"held,omitempty"`
	Action              *OrderAction `json:"action,omitempty"`
}

type Fill struct {
	Paper      *PaperFill `json:"paper,omitempty"`
	Venue      string     `json:"venue"`
	OrderID    string     `json:"orderId"`
	Symbol     string     `json:"symbol"`
	Side       Side       `json:"side"`
	Qty        float64    `json:"qty"`
	Price      float64    `json:"price"`
	TsMs       int64      `json:"tsMs"`
	EntryPrice float64    `json:"entryPrice,omitempty"`
}

// ClosedTradeRow is one completed round trip: a position that opened from flat
// and returned to flat, with weighted-average entry/exit and net realized P&L.
type ClosedTradeRow struct {
	PaperCycle  string  `json:"paperCycle,omitempty"`
	PaperPeriod string  `json:"paperPeriod,omitempty"`
	ForcedReset bool    `json:"forcedReset,omitempty"`
	Venue       string  `json:"venue"`
	Symbol      string  `json:"symbol"`
	IsLong      bool    `json:"isLong"`
	Qty         float64 `json:"qty"`
	EntryPrice  float64 `json:"entryPrice"`
	ExitPrice   float64 `json:"exitPrice"`
	Realized    float64 `json:"realized"`
	OpenMs      int64   `json:"openMs"`
	CloseMs     int64   `json:"closeMs"`
	Seq         int64   `json:"seq"`
}

// PositionRow.Venue is a pointer so a cross-venue net row serializes venue:null.
// tstype forces tygo to emit a literal `| null` union instead of `venue?:`.
type PositionRow struct {
	Venue           *string `json:"venue" tstype:"string | null,required"`
	Symbol          string  `json:"symbol"`
	Qty             float64 `json:"qty"`
	AvgPrice        float64 `json:"avgPrice"`
	UnrealizedPnl   float64 `json:"unrealizedPnl"`
	DayBasis        float64 `json:"dayBasis"`
	OpenedMs        int64   `json:"openedMs"`
	Leverage        int     `json:"leverage,omitempty"`
	MarginUsed      float64 `json:"marginUsed,omitempty"`
	ProtectionPrice float64 `json:"protectionPrice,omitempty"`
}

type AccountRow struct {
	Paper             *PaperAccount `json:"paper,omitempty"`
	Currency          string        `json:"currency,omitempty"`
	MarginUsed        float64       `json:"marginUsed,omitempty"`
	FundingPnl        float64       `json:"fundingPnl,omitempty"`
	Venue             string        `json:"venue"`
	Equity            float64       `json:"equity"`
	BuyingPower       float64       `json:"buyingPower"`
	AvailableCash     float64       `json:"availableCash"`
	SodEquity         float64       `json:"sodEquity"`
	Realized          float64       `json:"realized"`
	DayPnl            float64       `json:"dayPnl"`
	DayPnlSource      string        `json:"dayPnlSource,omitempty"`
	DayPnlProvisional bool          `json:"dayPnlProvisional,omitempty"`
	Leverage          float64       `json:"leverage"`
	TsMs              int64         `json:"tsMs"`
	CycleStartMs      int64         `json:"cycleStartMs"`
	CycleRealized     float64       `json:"cycleRealized"`
}

type GateLimitsView struct {
	MaxOrderValue     float64 `json:"maxOrderValue"`
	MaxPositionValue  float64 `json:"maxPositionValue"`
	MaxPositionShares float64 `json:"maxPositionShares"`
	MaxOpenOrders     int     `json:"maxOpenOrders"`
}

type GlobalLimitsView struct {
	MaxDayLoss              float64 `json:"maxDayLoss"`
	MaxSymbolPositionValue  float64 `json:"maxSymbolPositionValue"`
	MaxSymbolPositionShares float64 `json:"maxSymbolPositionShares"`
}

type VenueStatus struct {
	Venue                          string              `json:"venue"`
	Broker                         Broker              `json:"broker"`
	Env                            string              `json:"env,omitempty"`
	Connected                      bool                `json:"connected"`
	ReconcilePending               bool                `json:"reconcilePending"`
	PositionDataReady              bool                `json:"positionDataReady"`
	ProtectionWarnings             []ProtectionWarning `json:"protectionWarnings,omitempty"`
	FlattenPending                 bool                `json:"flattenPending"`
	Note                           string              `json:"note"`
	LastReconcileMs                *int64              `json:"lastReconcileMs" tstype:"number | null,required"`
	Gate                           GateLimitsView      `json:"gate"`
	HeldStopLimitAcknowledged      bool                `json:"heldStopLimitAcknowledged,omitempty"`
	HeldLimitIfTouchedAcknowledged bool                `json:"heldLimitIfTouchedAcknowledged,omitempty"`
}

type ProtectionWarning struct {
	Symbol string  `json:"symbol"`
	Qty    float64 `json:"qty"`
	Reason string  `json:"reason"`
	State  string  `json:"state"`
}

type ExecStatus struct {
	MasterArmed bool             `json:"masterArmed"`
	Global      GlobalLimitsView `json:"global"`
	Venues      []VenueStatus    `json:"venues"`
}

// VenueInstrumentEligibility is the shared read-only capability used by the
// shell's selected venue/symbol cue. A nil permission was not supplied by the
// venue and must not be rendered as a guess.
type VenueInstrumentEligibility struct {
	FractionalStockOrders bool   `json:"fractionalStockOrders,omitempty"`
	Fractionable          *bool  `json:"fractionable,omitempty" tstype:"boolean | null"`
	FractionalEHEnabled   *bool  `json:"fractionalEhEnabled,omitempty" tstype:"boolean | null"`
	Phase                 string `json:"phase,omitempty"`
	PhaseRefreshMs        int64  `json:"phaseRefreshMs,omitempty"`
	Supported             bool   `json:"supported"`
	Found                 bool   `json:"found"`
	Shortable             *bool  `json:"shortable" tstype:"boolean | null,required"`
	Marginable            *bool  `json:"marginable" tstype:"boolean | null,required"`
	Tradable              *bool  `json:"tradable" tstype:"boolean | null,required"`
	Error                 string `json:"error"`
}

// LocateEligibility is sourced from Alpaca's startup active-assets cache.
// A nil field means Alpaca did not provide that piece of metadata.
type LocateEligibility struct {
	Supported    bool    `json:"supported"`
	Found        bool    `json:"found"`
	BorrowStatus *string `json:"borrowStatus" tstype:"string | null,required"`
	Shortable    *bool   `json:"shortable" tstype:"boolean | null,required"`
	Marginable   *bool   `json:"marginable" tstype:"boolean | null,required"`
	Tradable     *bool   `json:"tradable" tstype:"boolean | null,required"`
	Error        string  `json:"error"`
}

type LocateQuote struct {
	Symbol       string `json:"symbol"`
	AvailableQty int64  `json:"availableQty"`
	Price        string `json:"price"`
	QuotedAt     string `json:"quotedAt"`
}

type LocateQuoteError struct {
	Symbol  string `json:"symbol"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type LocateQuoteResult struct {
	Quotes []LocateQuote      `json:"quotes"`
	Errors []LocateQuoteError `json:"errors"`
	Error  string             `json:"error"`
}

type LocateRecord struct {
	ID           string `json:"id"`
	Symbol       string `json:"symbol"`
	RequestedQty int64  `json:"requestedQty"`
	LimitPrice   string `json:"limitPrice"`
	AllOrNone    bool   `json:"allOrNone"`
	Status       string `json:"status"`
	CreatedAt    string `json:"createdAt"`
	LocatedQty   int64  `json:"locatedQty"`
	LocatedPrice string `json:"locatedPrice"`
	TotalFee     string `json:"totalFee"`
	ExpiresAt    string `json:"expiresAt"`
}

type LocateListResult struct {
	Locates       []LocateRecord `json:"locates"`
	NextPageToken string         `json:"nextPageToken"`
	Error         string         `json:"error"`
}

// ---- scanner / news / health payloads ----

type ScannerRow struct {
	Symbol              string   `json:"symbol"`
	ShortSellRestricted bool     `json:"shortSellRestricted"`
	ChangePct           *float64 `json:"changePct" tstype:"number | null,required"`         // null = no print yet
	Last                *float64 `json:"last" tstype:"number | null,required"`              // null = no print yet
	FloatShares         *float64 `json:"floatShares" tstype:"number | null,required"`       // ACTUAL shares (engine converts moomoo thousands); null = unknown
	Volume              *int64   `json:"volume" tstype:"number | null,required"`            // latest base daily total; nil = unavailable, zero is valid
	SessionVolume       *int64   `json:"sessionVolume" tstype:"number | null,required"`     // active Scanner session total; nil = unavailable, zero is valid
	Turnover            *float64 `json:"turnover" tstype:"number | null,required"`          // latest base daily dollar total; null = unavailable
	RelativeVolume      *float64 `json:"relativeVolume" tstype:"number | null,required"`    // latest daily volume / historical daily mean; null = unavailable
	ShortInterest       *float64 `json:"shortInterest" tstype:"number | null,required"`     // raw reported shares; null = unavailable
	ShortInterestAsOf   *string  `json:"shortInterestAsOf" tstype:"string | null,required"` // provider report date; null = unavailable
}

type ScannerRankPayload struct {
	ScannerID        string                `json:"scannerId" tstype:"string"`
	Session          string                `json:"session" tstype:"string"`
	RefreshedAt      string                `json:"refreshedAt"`
	DiscoveryAt      string                `json:"discoveryAt"`
	Status           string                `json:"status" tstype:"\"ready\" | \"delayed\" | \"paused\" | \"deleted\""`
	Rows             []ScannerRow          `json:"rows"`
	Filters          ScannerFilters        `json:"filters,omitempty"`
	Baseline         bool                  `json:"baseline,omitempty"`
	QuietSymbols     []string              `json:"quietSymbols,omitempty"` // recovered admissions that seed silently
	SessionAt        string                `json:"sessionAt,omitempty"`    // published session time, independent of quote freshness
	RefreshAvailable *bool                 `json:"refreshAvailable,omitempty"`
	RefreshRevision  uint64                `json:"refreshRevision,omitempty"`
	RefreshResult    *ScannerRefreshResult `json:"refreshResult,omitempty"`
	DeliveryRevision uint64                `json:"-"` // keeps queued ranks on their side of a refresh result
}

type ScannerRefreshResult struct {
	RequestID string `json:"requestId"`
	Error     string `json:"error,omitempty"`
}

type ScannerFilters struct {
	Mode              string   `json:"mode" tstype:"\"gainers\" | \"losers\" | \"most_active\" | \"session_volume\""`
	MinChangePct      float64  `json:"minChangePct"`
	MaxFloatShares    *float64 `json:"maxFloatShares" tstype:"number | null,required"`
	MinVolume         float64  `json:"minVolume"`
	MinSessionVolume  float64  `json:"minSessionVolume"` // active Scanner session share floor; 0 = off
	MinTurnover       float64  `json:"minTurnover"`      // latest daily dollar turnover floor; 0 = off
	MinRelativeVolume float64  `json:"minRelativeVolume"`
	MinPrice          float64  `json:"minPrice"` // Scanner Last floor; 0 = off
	MaxPrice          float64  `json:"maxPrice"` // Scanner Last ceiling; 0 = off
	FloatUnit         string   `json:"floatUnit" tstype:"\"K\" | \"M\""`
	VolumeUnit        string   `json:"volumeUnit" tstype:"\"K\" | \"M\""`
	SessionVolumeUnit string   `json:"sessionVolumeUnit" tstype:"\"K\" | \"M\""`
}

type ScanHitPayload struct {
	ScannerID string `json:"scannerId" tstype:"string"`
	Session   string `json:"session" tstype:"string"`
	Symbol    string `json:"symbol"`
	At        string `json:"at"`
}

// WatchlistRow is one row of the user-pinned watchlist. Last/ChangePct are
// nil until the first successful snapshot for that symbol (ScannerRow
// convention). Not reusing ScannerRow: it carries floatShares (scanner-only),
// and coupling the types drags either's evolution onto the other.
type WatchlistRow struct {
	Symbol           string   `json:"symbol"`
	Last             *float64 `json:"last" tstype:"number | null,required"`
	ChangePct        *float64 `json:"changePct" tstype:"number | null,required"`
	Volume           int64    `json:"volume"`
	SessionChangePct *float64 `json:"sessionChangePct,omitempty" tstype:"number | null"`
	SessionVolume    *int64   `json:"sessionVolume,omitempty" tstype:"number | null"`
}

// WatchlistRowsPayload is the full-snapshot push on topic watchlist.rows.
// Symbols is the authoritative membership + order (always current); Rows may
// lag Symbols by up to one poll (mutation push / failed poll) and is keyed by
// Symbol — the panel renders dashes for a Symbol absent from Rows.
type WatchlistRowsPayload struct {
	RefreshedAt *string        `json:"refreshedAt" tstype:"string | null,required"`
	Symbols     []string       `json:"symbols"`
	Rows        []WatchlistRow `json:"rows"`
	Session     string         `json:"session,omitempty" tstype:"'pre' | 'rth' | 'post' | 'overnight' | 'closed'"`
}

type WatchlistAddArgs struct {
	Symbol string `json:"symbol"`
}

type WatchlistRemoveArgs struct {
	Symbol string `json:"symbol"`
}

type WatchlistMoveArgs struct {
	Symbol   string `json:"symbol"`
	Target   string `json:"target"`
	Position string `json:"position"`
}

// StockDetailPayload is the snapshot for the stock.detail topic: fundamentals
// for the Stock Info panel. Nullable numerics follow the ScannerRow
// convention (`*float64` + tstype) — null means moomoo hasn't returned a
// value for that field yet (e.g. no snapshot fetched, or the field is
// genuinely absent for this instrument type). Alpaca asset fields are
// informational only: false means Alpaca explicitly reported false, while
// null means no Alpaca source, an unavailable field, or a failed request.
type StockDetailPayload struct {
	Symbol              string   `json:"symbol"`
	Name                string   `json:"name"`
	Industry            string   `json:"industry"`
	Country             string   `json:"country"`  // best-effort profile country; empty = unavailable
	Sector              string   `json:"sector"`   // best-effort profile sector; empty = unavailable
	Exchange            string   `json:"exchange"` // NASDAQ/NYSE/AMEX/OTC via moomoo ExchType; "" = unresolved/unknown
	Price               *float64 `json:"price" tstype:"number | null,required"`
	LastClose           *float64 `json:"lastClose" tstype:"number | null,required"`
	ChangePct           *float64 `json:"changePct" tstype:"number | null,required"`
	MarketCap           *float64 `json:"marketCap" tstype:"number | null,required"`         // moomoo IssuedMarketVal
	FloatMarketCap      *float64 `json:"floatMarketCap" tstype:"number | null,required"`    // moomoo OutstandingMarketVal
	SharesOutstanding   *float64 `json:"sharesOutstanding" tstype:"number | null,required"` // moomoo IssuedShares, raw share count
	FloatShares         *float64 `json:"floatShares" tstype:"number | null,required"`       // moomoo OutstandingShares, raw share count
	Pe                  *float64 `json:"pe" tstype:"number | null,required"`                // moomoo PeRate
	PeTTM               *float64 `json:"peTTM" tstype:"number | null,required"`             // moomoo PeTTMRate
	Eps                 *float64 `json:"eps" tstype:"number | null,required"`               // moomoo EarningsPershare
	High52              *float64 `json:"high52" tstype:"number | null,required"`
	Low52               *float64 `json:"low52" tstype:"number | null,required"`
	Ema200              *float64 `json:"ema200" tstype:"number | null,required"`       // 200-day EMA of daily closes; nil until 200 daily bars are backfilled
	Volume              int64    `json:"volume"`                                       // 0 is legitimate
	BorrowStatus        *string  `json:"borrowStatus" tstype:"string | null,required"` // informational; HTB still needs a future locate workflow
	Shortable           *bool    `json:"shortable" tstype:"boolean | null,required"`   // asset-level flag, not short-order authorization
	Marginable          *bool    `json:"marginable" tstype:"boolean | null,required"`  // asset-level flag, not account margin authorization
	Tradable            *bool    `json:"tradable" tstype:"boolean | null,required"`    // asset-level flag, not execution authorization
	ShortSellRestricted bool     `json:"shortSellRestricted"`
	RefreshedAt         string   `json:"refreshedAt"`
}

type NewsItem struct {
	ID                 string   `json:"id"`
	Symbols            []string `json:"symbols"`
	Headline           string   `json:"headline"`
	Source             string   `json:"source"`
	URL                string   `json:"url"`
	SeenAt             string   `json:"seen_at"`
	PublishedAt        string   `json:"published_at"`
	PublishedPrecision string   `json:"published_precision"`
	ViewCount          int64    `json:"view_count"`
	Type               string   `json:"type"` // "news" | "notice" | "rating"
	CatalystCategory   string   `json:"catalyst_category"`
	CatalystScore      int      `json:"catalyst_score"`
	CatalystReasons    []string `json:"catalyst_reasons"`
}

// LinkName and LinkStatus (HealthLink's typed enums) live in wsmsg.go
// alongside the other wire enum types, not here — see the note there.

type HealthLink struct {
	Link   LinkName   `json:"link"`
	Ms     *float64   `json:"ms" tstype:"number | null,required"`
	Min    *float64   `json:"min" tstype:"number | null,required"`
	Avg    *float64   `json:"avg" tstype:"number | null,required"`
	Max    *float64   `json:"max" tstype:"number | null,required"`
	Status LinkStatus `json:"status"`
}

// QuotaInfo is the account-wide moomoo quota snapshot embedded in
// HealthSnapshot when the quota poller has a reading. State is one of
// "ok"|"foreign"|"low"|"exhausted"; HistState is "ok"|"low" (see
// internal/quota). subForeign is subscription slots used by *other* OpenD
// clients on the same account (contention).
type QuotaInfo struct {
	SubUsed    int    `json:"subUsed"`
	SubRemain  int    `json:"subRemain"`
	SubOwn     int    `json:"subOwn"`
	SubForeign int    `json:"subForeign"`
	HistUsed   int    `json:"histUsed"`
	HistRemain int    `json:"histRemain"`
	State      string `json:"state"`
	HistState  string `json:"histState"`
}

type HealthSnapshot struct {
	Links []HealthLink `json:"links"`
	Quota *QuotaInfo   `json:"quota,omitempty"`
}

// SessionSnapshot is the static sys.session topic: which mode the engine
// booted in. Mode is "live" or "demo".
type SessionSnapshot struct {
	Mode string `json:"mode"`
}

// BootStatus is the sys.boot snapshot: the engine's current boot phase, so the
// UI shows a neutral connecting banner during boot instead of the red
// feed-disconnected strip. Snapshot-bearing (like SessionSnapshot):
// re-delivered to every new subscriber, also pushed as a delta on each
// transition. Phase is one of "connecting" | "ready".
type BootStatus struct {
	Phase string `json:"phase"`
}

type AppInfo struct {
	Version string `json:"version"`
}

type SysEvent struct {
	Seq    int64  `json:"seq"`
	Ts     string `json:"ts"`
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
	// Level is "info"|"warn"|"danger"; empty/absent = info. Warn/danger drive
	// UI toasts (see ui/src/data/quotaToasts.ts). Existing events omit it.
	Level string `json:"level,omitempty"`
}

// ---- command / query argument DTOs (moved from wsmsg.go so tygo can still
// generate them while wsmsg.go itself is excluded — see tygo.yaml) ----

type BookPrice struct {
	Level  int          `json:"level"`
	Side   string       `json:"side,omitempty"`
	Offset LimitCushion `json:"offset"`
}

type BookSizing struct {
	Mode  string  `json:"mode"`
	Value float64 `json:"value"`
}

type SubmitOrderArgs struct {
	PaperPeriod         string          `json:"paperPeriod,omitempty"`
	BookPrice           *BookPrice      `json:"bookPrice,omitempty"`
	BookSizing          *BookSizing     `json:"bookSizing,omitempty"`
	Venue               string          `json:"venue"`
	Symbol              string          `json:"symbol"`
	Side                Side            `json:"side"`
	Type                OrderType       `json:"type"`
	TIF                 TIF             `json:"tif"`
	Session             OrderSession    `json:"session"`
	Qty                 float64         `json:"qty"`
	DeferredPositionPct float64         `json:"deferredPositionPct,omitempty"`
	LimitPrice          float64         `json:"limitPrice"`
	StopPrice           float64         `json:"stopPrice"`
	RouteExpected       string          `json:"routeExpected,omitempty"`
	RouteDeadlineMs     int64           `json:"routeDeadlineMs,omitempty"`
	Perpetual           *PerpetualTrade `json:"perpetual,omitempty"`
}

type PerpetualTrade struct {
	Leverage        int     `json:"leverage"`
	ProtectionPrice float64 `json:"protectionPrice,omitempty"`
}

type CancelOrderArgs struct {
	Venue   string `json:"venue"`
	OrderID string `json:"orderId"`
}

type AcknowledgeHeldStopLimitArgs struct {
	Venue string `json:"venue"`
}

type AcknowledgeHeldLimitIfTouchedArgs struct {
	Venue string `json:"venue"`
}

type ReplaceOrderArgs struct {
	ExpectedStopPrice       float64 `json:"expectedStopPrice,omitempty"`
	ExpectedProtectionPrice float64 `json:"expectedProtectionPrice,omitempty"`
	PendingProtection       bool    `json:"pendingProtection,omitempty"`
	ExpectedRiskEntryPhase  string  `json:"expectedRiskEntryPhase,omitempty"`
	ExpectedHeldPhase       string  `json:"expectedHeldPhase,omitempty"`
	Venue                   string  `json:"venue"`
	OrderID                 string  `json:"orderId"`
	Qty                     float64 `json:"qty"`
	LimitPrice              float64 `json:"limitPrice"`
	StopPrice               float64 `json:"stopPrice"`
}

type FlattenArgs struct {
	Venue string `json:"venue"`
}

type ResetBalanceArgs struct {
	Period string `json:"period,omitempty"`
	Venue  string `json:"venue"`
}

type KillSwitchArgs struct {
	Venue string `json:"venue,omitempty"` // omitted/empty => all venues; any scope disarms the global master
}

// ArmArgs is intentionally empty: Arm/Disarm are master-only commands with no
// arguments. Kept as a named type so the command dispatch has something to
// unmarshal into (and tygo has a stable type to regenerate).
type ArmArgs struct{}

type QueryFillsArgs struct {
	Symbol string `json:"symbol"`
	FromMs int64  `json:"fromMs"`
	ToMs   int64  `json:"toMs"`
}

type QueryStopLimitRouteArgs struct {
	Venue                  string       `json:"venue,omitempty"`
	RiskShort              bool         `json:"riskShort,omitempty"`
	SharedStopSession      OrderSession `json:"sharedStopSession,omitempty"`
	RiskEntry              bool         `json:"riskEntry,omitempty"`
	TIF                    TIF          `json:"tif"`
	Session                OrderSession `json:"session"`
	Type                   OrderType    `json:"type,omitempty"`
	Symbol                 string       `json:"symbol,omitempty"`
	DeferredPositionSizing bool         `json:"deferredPositionSizing,omitempty"`
}

type StopLimitRoutePreview struct {
	StockEligibility        *VenueInstrumentEligibility `json:"stockEligibility,omitempty"`
	FractionalRisk          bool                        `json:"fractionalRisk,omitempty"`
	Route                   string                      `json:"route"`
	EffectiveSession        OrderSession                `json:"effectiveSession"`
	Phase                   string                      `json:"phase"`
	DeadlineMs              int64                       `json:"deadlineMs"`
	HasTrustedEligiblePrint bool                        `json:"hasTrustedEligiblePrint,omitempty"`
	LastEligiblePrice       float64                     `json:"lastEligiblePrice,omitempty"`
	LastEligibleTsMs        int64                       `json:"lastEligibleTsMs,omitempty"`
	Reason                  string                      `json:"reason,omitempty"`
	OrderType               OrderType                   `json:"orderType,omitempty"`
}

type QueryAlpacaStockMarginArgs struct {
	Symbol  string `json:"symbol"`
	Refresh bool   `json:"refresh"`
}

type AlpacaStockMargin struct {
	Source      string  `json:"source"`
	Long        *string `json:"long" tstype:"string | null,required"`
	Short       *string `json:"short" tstype:"string | null,required"`
	FetchedAtMs int64   `json:"fetchedAtMs"`
	NextCheckMs int64   `json:"nextCheckMs"`
	Stale       bool    `json:"stale"`
}

type QueryVenueInstrumentEligibilityArgs struct {
	Venue  string `json:"venue"`
	Symbol string `json:"symbol"`
}

type QueryTopBarEligibilityArgs struct {
	Venue     string `json:"venue"`
	Symbol    string `json:"symbol"`
	Refresh   string `json:"refresh"`
	Reconnect bool   `json:"reconnect,omitempty"`
	Window    string `json:"window,omitempty"`
	Visit     int    `json:"visit,omitempty"`
}

type TopBarEligibility struct {
	Venue       string                     `json:"venue"`
	Symbol      string                     `json:"symbol"`
	Refresh     string                     `json:"refresh"`
	Flags       VenueInstrumentEligibility `json:"flags"`
	Status      string                     `json:"status,omitempty"`
	Borrow      *string                    `json:"borrow,omitempty"`
	CheckedMs   int64                      `json:"checkedMs,omitempty"`
	RetryMs     int64                      `json:"retryMs,omitempty"`
	RateLimited bool                       `json:"rateLimited,omitempty"`
	Error       string                     `json:"error,omitempty"`
}

type TopBarSession struct {
	Phase          string `json:"phase"`
	PhaseRefreshMs int64  `json:"phaseRefreshMs"`
}

type QueryLocateEligibilityArgs struct {
	Venue  string `json:"venue"`
	Symbol string `json:"symbol"`
}

type QueryLocateQuotesArgs struct {
	Venue   string   `json:"venue"`
	Symbols []string `json:"symbols"`
}

type QueryLocatesArgs struct {
	Venue     string `json:"venue"`
	Status    string `json:"status"`
	Symbol    string `json:"symbol"`
	Start     string `json:"start"`
	End       string `json:"end"`
	Limit     int    `json:"limit"`
	PageToken string `json:"pageToken"`
}

type QueryLocateArgs struct {
	Venue    string `json:"venue"`
	LocateID string `json:"locateId"`
}

type RequestLocateArgs struct {
	Venue          string `json:"venue"`
	Symbol         string `json:"symbol"`
	Qty            int64  `json:"qty"`
	LimitPrice     string `json:"limitPrice"`
	AllOrNone      bool   `json:"allOrNone"`
	IdempotencyKey string `json:"idempotencyKey"`
}

type QueryCycleFillsArgs struct {
	Venue string `json:"venue"`
}
type CarriedPosition struct {
	Symbol string  `json:"symbol"`
	Qty    float64 `json:"qty"`
}
type QueryCycleFillsResult struct {
	CycleStartMs int64             `json:"cycleStartMs"`
	Carried      []CarriedPosition `json:"carried"`
	Fills        []Fill            `json:"fills"`
}

// ExportFillsArgs selects one venue's fills for the trade-export CSV.
// Preset is one of "today"|"week"|"month"|"all"|"custom"; From/To are
// "YYYY-MM-DD" ET calendar dates, used only when Preset is "custom".
type ExportFillsArgs struct {
	Period string `json:"period,omitempty"`
	Venue  string `json:"venue"`
	Preset string `json:"preset"`
	From   string `json:"from,omitempty"`
	To     string `json:"to,omitempty"`
}

// ExportFillsResult carries the generated CSV (engine is the content source
// of truth) plus a row count for a UI empty-state/toast check.
type ExportFillsResult struct {
	CSV   string `json:"csv"`
	Count int    `json:"count"`
}

type GetConfigArgs struct {
	Key string `json:"key"`
}

type SetConfigArgs struct {
	Key   string          `json:"key"`
	Value json.RawMessage `json:"value"`
}

type DeleteConfigArgs struct {
	Key string `json:"key"`
}

// WindowStateV1 is the machine-local set of workspace windows that were open
// for the active eTape database. Bounds are browser CSS pixels; negative
// coordinates are valid for a monitor positioned left/above the primary one.
type WindowStateV1 struct {
	Version int                `json:"version"`
	Entries []WindowStateEntry `json:"entries"`
}

type WindowStateEntry struct {
	WorkspaceID string `json:"workspaceId"`
	X           int    `json:"x"`
	Y           int    `json:"y"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
}

// SetWindowStateArgs registers the calling browser connection as an open
// workspace and updates its last known normal bounds.
type SetWindowStateArgs struct {
	WorkspaceID string `json:"workspaceId"`
	X           int    `json:"x"`
	Y           int    `json:"y"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
}

type SetAccountDemandArgs struct {
	PanelID string `json:"panelId"`
	Venue   string `json:"venue"`
}

type SetScannerFiltersArgs struct {
	WorkspaceID string         `json:"workspaceId,omitempty" tstype:"string | null,required"`
	PanelID     string         `json:"panelId,omitempty" tstype:"string | null,required"`
	Filters     ScannerFilters `json:"filters"`
}

type ScannerPanelSettings struct {
	PanelID string         `json:"panelId"`
	Filters ScannerFilters `json:"filters"`
}

type RefreshScannerArgs struct {
	WorkspaceID string `json:"workspaceId"`
	PanelID     string `json:"panelId"`
	RequestID   string `json:"requestId"`
}

// SetScannerWorkspaceArgs reports one open workspace's scanner definitions and
// the optional source kept active for Monitoring while this connection is open.
type SetScannerWorkspaceArgs struct {
	WorkspaceID       string                 `json:"workspaceId"`
	Panels            []ScannerPanelSettings `json:"panels"`
	SourceEnabled     bool                   `json:"sourceEnabled"`
	SourceWorkspaceID string                 `json:"sourceWorkspaceId,omitempty"`
	SourcePanelID     string                 `json:"sourcePanelId,omitempty"`
	SourceFilters     *ScannerFilters        `json:"sourceFilters,omitempty"`
}

// ScannerIdentity is stable across every source of the same saved panel.
func ScannerIdentity(workspaceID, panelID string) string {
	return workspaceID + "/" + panelID
}

// EnsureSymbolArgs subscribes a panel's symbol on demand. profile is one of
// "watch" | "focused" | "interest". demandId is the UI panel instance id.
type EnsureSymbolArgs struct {
	DemandID string `json:"demandId"`
	Symbol   string `json:"symbol"`
	Profile  string `json:"profile"`
}

// ReleaseSymbolArgs drops a panel's on-demand subscription.
type ReleaseSymbolArgs struct {
	DemandID string `json:"demandId"`
}

// FocusGroupArgs carries a link-group focus change for engine-side existence
// validation (the demand itself arrives from the member panels).
type FocusGroupArgs struct {
	Group  string `json:"group"`
	Symbol string `json:"symbol"`
}

// QueryChartWindowArgs selects either an exact half-open UTC range or latest
// TailBars bars. Exactly one mode must be supplied.
type QueryChartWindowArgs struct {
	Symbol              string   `json:"symbol"`
	Timeframe           string   `json:"timeframe"`
	FromMs              int64    `json:"fromMs"`
	ToMs                int64    `json:"toMs"`
	TailBars            int      `json:"tailBars"`
	IndicatorSeriesKeys []string `json:"indicatorSeriesKeys"`
	SkipBars            bool     `json:"skipBars,omitempty"`
}

type IndicatorSeriesWindow struct {
	SeriesKey string           `json:"seriesKey"`
	Points    []IndicatorPoint `json:"points"`
}

type QueryChartWindowResult struct {
	Symbol          string                  `json:"symbol"`
	Timeframe       string                  `json:"timeframe"`
	FromMs          int64                   `json:"fromMs"`
	ToMs            int64                   `json:"toMs"`
	Bars            []Bar                   `json:"bars"`
	Indicators      []IndicatorSeriesWindow `json:"indicators"`
	HistoryRevision int64                   `json:"historyRevision"`
	StockDay        *StockSecondDay         `json:"stockDay,omitempty"`
}

type StockSecondDay struct {
	StartMs int64 `json:"startMs"`
	OpenMs  int64 `json:"openMs"`
	CloseMs int64 `json:"closeMs"`
	EndMs   int64 `json:"endMs"`
	NextMs  int64 `json:"nextMs"`
}

type QueryStockSecondHistoryArgs struct {
	Symbol    string `json:"symbol"`
	StartMs   int64  `json:"startMs"`
	Refresh   bool   `json:"refresh,omitempty"`
	RequestID string `json:"requestId,omitempty"`
	Cancel    bool   `json:"cancel,omitempty"`
}

type QueryStockSecondHistoryResult struct {
	Partial bool `json:"partial"`
}

type QueryVolumeProfileArgs struct {
	Symbol    string `json:"symbol"`
	Timeframe string `json:"timeframe"`
	FromMs    int64  `json:"fromMs"`
	ToMs      int64  `json:"toMs"`
	Rows      int    `json:"rows"`
	ValueArea int    `json:"valueArea"`
}

type VolumeProfileRow struct {
	Lower  float64 `json:"lower"`
	Upper  float64 `json:"upper"`
	Volume int64   `json:"volume"`
}

type QueryVolumeProfileResult struct {
	Selection      QueryVolumeProfileArgs `json:"selection"`
	Status         string                 `json:"status"`
	Source         string                 `json:"source"`
	Partial        bool                   `json:"partial"`
	Reasons        []string               `json:"reasons"`
	Rows           []VolumeProfileRow     `json:"rows"`
	CapturedVolume int64                  `json:"capturedVolume"`
	POC            *float64               `json:"poc,omitempty"`
	VAH            *float64               `json:"vah,omitempty"`
	VAL            *float64               `json:"val,omitempty"`
	AsOfMs         int64                  `json:"asOfMs"`
	FirstPrintMs   int64                  `json:"firstPrintMs,omitempty"`
	LastPrintMs    int64                  `json:"lastPrintMs,omitempty"`
}

// ---- venue & credentials config DTOs (settings "Venues & credentials") ----

// Venue mirrors config.Venue (no secret material — Credentials is a key NAME).
type Venue struct {
	ID              string  `json:"id"`
	Broker          string  `json:"broker"`
	Env             string  `json:"env"`
	Credentials     string  `json:"credentials"`
	AccountID       string  `json:"accountId"`
	StartingBalance float64 `json:"startingBalance"` // sim only; <=0 => engine default
	SlippageBps     float64 `json:"slippageBps"`     // sim only; <=0 => off
	FillModel       string  `json:"fillModel,omitempty"`
	FillLatencyMs   int     `json:"fillLatencyMs"` // sim only; <=0 => off
}

// Gate mirrors config.Gate; reuses the existing limit-view shapes.
type Gate struct {
	Global GlobalLimitsView          `json:"global"`
	Venue  map[string]GateLimitsView `json:"venue"`
}

type VenueConfig struct {
	Venues []Venue `json:"venues"`
	Gate   Gate    `json:"gate"`
}

// SeedView mirrors config.SeedConfig for the settings UI: whether the
// one-shot moomoo auto-config has produced a definitive outcome.
type SeedView struct {
	MoomooAttempted bool `json:"moomooAttempted"`
}

// VenueSetup is the GetVenueSetup result. file = parsed from config.toml,
// running = what the engine booted with; the restart banner shows when they
// differ. credKeys = credential NAMES only. seed = the file's [seed] marker.
type VenueSetup struct {
	File     VenueConfig `json:"file"`
	Running  VenueConfig `json:"running"`
	CredKeys []string    `json:"credKeys"`
	Seed     SeedView    `json:"seed"`
}

type SetVenueSetupArgs struct {
	Venues []Venue `json:"venues"`
	Gate   Gate    `json:"gate"`
}

// DataSettings is the file-backed market data and storage settings subset.
type DataSettings struct {
	OpenDHost              string `json:"openDHost"`
	OpenDPort              int    `json:"openDPort"`
	QuotaSlots             int    `json:"quotaSlots"`
	ScannerPremarketMs     int    `json:"scannerPremarketMs"`
	ScannerRTHMs           int    `json:"scannerRTHMs"`
	YahooNews              bool   `json:"yahooNews"`
	TenSecondDays          int    `json:"tenSecondDays"`
	IntradayDays           int    `json:"intradayDays"`
	DailyYears             int    `json:"dailyYears"`
	BarRetentionDays       int    `json:"barRetentionDays"`
	RecordingEnabled       bool   `json:"recordingEnabled"`
	RecordingRetentionDays int    `json:"recordingRetentionDays"`
	RecordingMaxBytes      int64  `json:"recordingMaxBytes"`
	RecordingMinFreeBytes  int64  `json:"recordingMinFreeBytes"`
}

type DataSettingsSetup struct {
	File     DataSettings `json:"file"`
	Running  DataSettings `json:"running"`
	Defaults DataSettings `json:"defaults"`
}

type SetDataSettingsArgs struct {
	Expected DataSettings `json:"expected"`
	Settings DataSettings `json:"settings"`
}

type PutCredentialArgs struct {
	Name      string `json:"name"`
	KeyID     string `json:"keyId"`
	SecretKey string `json:"secretKey"`
}

type DeleteCredentialArgs struct {
	Name string `json:"name"`
}

// ---- test-connection probe (settings "Venues & credentials" Test button) ----

// TestConnectionArgs carries the (possibly not-yet-saved) credential under
// test. KeyID/SecretKey are the typed-but-unsaved values from the UI form
// when non-empty; when both are empty the engine falls back to the saved
// credential named by Credentials.
type TestConnectionArgs struct {
	Broker      string `json:"broker"`
	Env         string `json:"env"`
	Credentials string `json:"credentials"`
	KeyID       string `json:"keyId"`
	SecretKey   string `json:"secretKey"`
	AccountID   string `json:"accountId"`
}

// TestAccount is one candidate account a probe discovered (TradeZero can
// return more than one; the UI offers a picker when len(Accounts) > 1).
type TestAccount struct {
	AccountID   string `json:"accountId"`
	AccountType string `json:"accountType"`
	Env         string `json:"env"`
}

// TestConnectionResult is the TestConnection command's AckMsg.Value payload.
// OK is the auth outcome (distinct from AckMsg.Status, which is the
// transport-level accepted/blocked outcome — a malformed-args request is
// "blocked" at the transport level; a bad API key is a transport-level
// "accepted" ack carrying OK:false here).
type TestConnectionResult struct {
	OK          bool          `json:"ok"`
	Env         string        `json:"env"`
	AccountID   string        `json:"accountId"`
	AccountType string        `json:"accountType"`
	Message     string        `json:"message"`
	Accounts    []TestAccount `json:"accounts"`
}

// ---- demo control ----

// StartDemoArgs is intentionally empty (kept as a named type for tygo
// stability). A UI-triggered demo relaunch takes no knobs — just -demo.
type StartDemoArgs struct{}
