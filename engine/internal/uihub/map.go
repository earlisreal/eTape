package uihub

import (
	"time"

	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/instrument"
	"github.com/earlisreal/eTape/engine/internal/md"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

// isoMs renders an epoch-ms timestamp as an ISO-8601 UTC string with millisecond
// precision (the format md/scanner/news/sys.events topics use on the wire).
func isoMs(ms int64) string {
	return time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z07:00")
}

func sideToWire(s exec.Side) wsmsg.Side {
	switch s {
	case exec.SideBuy:
		return wsmsg.SideBuy
	case exec.SideSell:
		return wsmsg.SideSell
	case exec.SideShort:
		return wsmsg.SideShort
	case exec.SideCover:
		return wsmsg.SideCover
	default:
		return wsmsg.SideBuy
	}
}

func orderTypeToWire(t exec.OrderType) wsmsg.OrderType {
	switch t {
	case exec.TypeMarket:
		return wsmsg.OrderMarket
	case exec.TypeLimit:
		return wsmsg.OrderLimit
	case exec.TypeStop:
		return wsmsg.OrderStop
	case exec.TypeStopLimit:
		return wsmsg.OrderStopLimit
	case exec.TypeLimitIfTouched:
		return wsmsg.OrderLimitIfTouched
	case exec.TypeTrailingStop:
		return wsmsg.OrderTrailingStop
	default:
		return wsmsg.OrderMarket
	}
}

func tifToWire(t exec.TIF) wsmsg.TIF {
	switch t {
	case exec.TIFDay:
		return wsmsg.TIFDay
	case exec.TIFGTC:
		return wsmsg.TIFGTC
	case exec.TIFIOC:
		return wsmsg.TIFIOC
	case exec.TIFFOK:
		return wsmsg.TIFFOK
	default:
		return wsmsg.TIFDay
	}
}

func sessionToWire(s exec.OrderSession) wsmsg.OrderSession {
	switch s {
	case exec.SessionRTH:
		return wsmsg.SessionRTH
	case exec.SessionExtended:
		return wsmsg.SessionExtended
	case exec.SessionOvernight:
		return wsmsg.SessionOvernight
	default:
		return wsmsg.SessionAuto
	}
}

func statusToWire(s exec.OrderStatus) wsmsg.OrderStatus {
	switch s {
	case exec.StatusSubmitted:
		return wsmsg.StatusSubmitted
	case exec.StatusAccepted:
		return wsmsg.StatusAccepted
	case exec.StatusPartiallyFilled:
		return wsmsg.StatusPartiallyFilled
	case exec.StatusFilled:
		return wsmsg.StatusFilled
	case exec.StatusCanceled:
		return wsmsg.StatusCanceled
	case exec.StatusRejected:
		return wsmsg.StatusRejected
	case exec.StatusExpired:
		return wsmsg.StatusExpired
	case exec.StatusBlocked:
		return wsmsg.StatusBlocked
	case exec.StatusReplaced:
		return wsmsg.StatusReplaced
	default:
		return wsmsg.StatusSubmitted
	}
}

func dirToWire(d feed.Direction) wsmsg.TickDirection {
	switch d {
	case feed.Buy:
		return wsmsg.DirBuy
	case feed.Sell:
		return wsmsg.DirSell
	default:
		return wsmsg.DirNeutral
	}
}

func transactionTypeToWire(t feed.TransactionType) wsmsg.TickTransactionType {
	switch t {
	case feed.TransactionRegular:
		return wsmsg.TransactionRegular
	case feed.TransactionOddLot:
		return wsmsg.TransactionOddLot
	case feed.TransactionIntermarketSweep:
		return wsmsg.TransactionIntermarketSweep
	case feed.TransactionIntermarketSweepOddLot:
		return wsmsg.TransactionIntermarketSweepOdd
	case feed.TransactionExcluded:
		return wsmsg.TransactionExcluded
	default:
		return wsmsg.TransactionUnknown
	}
}

func conditionToWire(c feed.TradeReportCondition) wsmsg.TickTradeReportCondition {
	return wsmsg.TickTradeReportCondition(c.String())
}

func deliverySourceToWire(s feed.DeliverySource) wsmsg.TickDeliverySource {
	switch s {
	case feed.DeliveryRealtime:
		return wsmsg.DeliveryRealtime
	case feed.DeliveryDisconnectBackfill:
		return wsmsg.DeliveryDisconnectBackfill
	case feed.DeliveryCache:
		return wsmsg.DeliveryCache
	default:
		return wsmsg.DeliveryUnknown
	}
}

func mapOrder(o exec.Order) wsmsg.Order {
	var held *wsmsg.HeldOrder
	if o.Held != nil {
		held = mapHeldOrder(*o.Held)
	}
	var action *wsmsg.OrderAction
	if o.Action != nil {
		action = mapOrderAction(*o.Action)
	}
	var risk *wsmsg.RiskEntry
	if r := o.RiskEntry; r != nil {
		risk = &wsmsg.RiskEntry{Immediate: r.Immediate != nil, MarketOnTriggerRTH: r.MarketOnTriggerRTH, Fractional: r.Fractional, StopID: r.StopID, Budget: r.Budget, Mode: r.Mode,
			SharedEntryID: r.SharedEntryID, AddStopPrice: r.AddStopPrice, StopApplied: r.StopApplied,
			EntryStopDistancePct: r.EntryStopDistancePct, ProtectionStopDistancePct: r.ProtectionStopDistancePct,
			BuyCushion:  wsmsg.LimitCushion(r.BuyCushion),
			SellCushion: wsmsg.LimitCushion(r.SellCushion),
			Closing:     r.Closing, ProtectionCanceled: r.ProtectionCanceled, Failure: r.Failure, Protection: mapTrailConfig(r.Protection)}
	}
	var pendingProtectionPrice float64
	var perpetualRisk *wsmsg.PerpetualRiskTerms
	if o.Type == exec.TypeStopLimit && o.Held != nil && o.Working() && o.Perpetual.IsRiskEntry() {
		pendingProtectionPrice = o.Perpetual.ProtectionPrice
		cushion := o.RiskEntryCushion()
		perpetualRisk = &wsmsg.PerpetualRiskTerms{Budget: o.Perpetual.RiskBudget, Leverage: o.Perpetual.Leverage,
			AutoLeverage: o.Perpetual.AutoLeverage, OpeningMaxQty: o.Perpetual.OpeningMaxQty,
			EntryCushion: wsmsg.LimitCushion{Value: cushion.Value, Unit: cushion.Unit}, WholePosition: o.Perpetual.WholePosition,
			StopID: o.Perpetual.ProtectionID}
		if o.Perpetual.WholePosition && o.Perpetual.PositionID != "" {
			perpetualRisk.SharedStopID = o.Perpetual.ProtectionID
		}
	}
	return wsmsg.Order{
		PaperAhead: o.PaperAhead, PaperWaiting: o.PaperWaiting,
		Venue: string(o.Venue), ID: o.ID, Symbol: o.Symbol,
		Side: sideToWire(o.Side), Type: orderTypeToWire(o.Type), TIF: tifToWire(o.TIF),
		Session: sessionToWire(o.Session),
		Qty:     o.Qty, DeferredPositionPct: o.DeferredPositionPct, LimitPrice: o.LimitPrice, StopPrice: o.StopPrice,
		PendingProtectionPrice:  pendingProtectionPrice,
		PerpetualRisk:           perpetualRisk,
		WholePositionProtection: o.Type == exec.TypeStop && o.Perpetual != nil && o.Perpetual.WholePosition,
		Status:                  statusToWire(o.Status), ExecutedQty: o.ExecutedQty, LeavesQty: o.LeavesQty,
		AvgFillPrice: o.AvgFillPrice, RejectReason: o.RejectReason, ReplacesID: o.ReplacesID,
		CreatedMs: o.CreatedMs, UpdatedMs: o.UpdatedMs, Held: held, Action: action,
		RiskEntry: risk, RiskEntryID: o.RiskEntryID,
	}
}

func mapOrderAction(a exec.OrderAction) *wsmsg.OrderAction {
	return &wsmsg.OrderAction{Kind: string(a.Kind), Phase: string(a.Phase), PreviousLimitPrice: a.PreviousLimitPrice,
		PreviousStopPrice: a.PreviousStopPrice, RequestedLimitPrice: a.RequestedLimitPrice,
		RequestedStopPrice: a.RequestedStopPrice, RequestedQty: a.RequestedQty, Reason: a.Reason}
}

func mapHeldOrder(h exec.HeldOrder) *wsmsg.HeldOrder {
	return &wsmsg.HeldOrder{BookPrice: bookPriceToWire(h.BookPrice), BookPriceReason: h.BookPriceReason, Phase: string(h.Phase), DeadlineMs: h.DeadlineMs, ChildClientID: h.ChildClientID,
		PerpetualTriggered: h.PerpetualTriggered, MarketChild: h.MarketChild,
		ChildBrokerID: h.ChildBrokerID, PausedReason: h.PausedReason, CancelRequested: h.CancelRequested, ResolvedQty: h.ResolvedQty, Trail: mapTrail(h.Trail)}
}

func mapClosedOrder(row exec.ClosedOrder) wsmsg.ClosedOrder {
	o := row.Order
	var held *wsmsg.HeldOrder
	if o.Held != nil {
		held = mapHeldOrder(*o.Held)
	}
	var action *wsmsg.OrderAction
	if o.Action != nil {
		action = mapOrderAction(*o.Action)
	}
	return wsmsg.ClosedOrder{
		Venue: string(o.Venue), ID: row.RowID, Symbol: o.Symbol,
		Side: sideToWire(o.Side), Type: orderTypeToWire(o.Type), TIF: tifToWire(o.TIF),
		Session: sessionToWire(o.Session), Qty: o.Qty, DeferredPositionPct: o.DeferredPositionPct, LimitPrice: o.LimitPrice, StopPrice: o.StopPrice,
		Status: statusToWire(o.Status), ExecutedQty: o.ExecutedQty, LeavesQty: o.LeavesQty,
		AvgFillPrice: o.AvgFillPrice, RejectReason: o.RejectReason, ReplacesID: o.ReplacesID,
		CreatedMs: o.CreatedMs, UpdatedMs: o.UpdatedMs, Held: held, Action: action,
	}
}

func mapFill(f exec.Fill) wsmsg.Fill {
	return wsmsg.Fill{
		Paper: mapPaperFill(f.Paper),
		Venue: string(f.Venue), OrderID: f.OrderID, Symbol: f.Symbol,
		Side: sideToWire(f.Side), Qty: f.Qty, Price: f.Price, TsMs: f.TsMs,
		EntryPrice: f.EntryPrice,
	}
}

func mapClosedTrade(t exec.ClosedTrade) wsmsg.ClosedTradeRow {
	return wsmsg.ClosedTradeRow{
		PaperCycle: t.PaperCycle, PaperPeriod: t.PaperPeriod, ForcedReset: t.ForcedReset,
		Venue: string(t.Venue), Symbol: t.Symbol, IsLong: t.IsLong,
		Qty: t.Qty, EntryPrice: t.EntryPrice, ExitPrice: t.ExitPrice, Realized: t.Realized,
		OpenMs: t.OpenMs, CloseMs: t.CloseMs, Seq: t.Seq,
	}
}

// mapPosition maps a venue-scoped position. mark is the latest last-trade price
// (0 if unknown); UnrealizedPnl = (mark - AvgPrice) * Qty with Qty signed.
func mapPosition(p exec.Position, mark float64) wsmsg.PositionRow {
	v := string(p.Venue)
	var upl float64
	if mark != 0 {
		upl = (mark - p.AvgPrice) * p.Qty
	}
	if p.Multiplier > 0 {
		upl *= p.Multiplier
	}
	basis := p.DayBasis
	if basis == 0 {
		basis = p.AvgPrice
	}
	return wsmsg.PositionRow{Venue: &v, Symbol: p.Symbol, Qty: p.Qty, AvgPrice: p.AvgPrice, UnrealizedPnl: upl, DayBasis: basis, OpenedMs: p.OpenedMs,
		Leverage: p.Leverage, MarginUsed: p.MarginUsed, ProtectionPrice: p.ProtectionPrice}
}

func mapAccount(a exec.AccountSnapshot) wsmsg.AccountRow {
	var paper *wsmsg.PaperAccount
	if p := a.Paper; p != nil {
		paper = &wsmsg.PaperAccount{Restored: p.Restored, Period: p.Period, StartedMs: p.StartedMs, Funding: p.Funding, Total: p.Total, Realized: p.Realized, Unrealized: p.Unrealized, Valuation: p.Valuation}
	}
	return wsmsg.AccountRow{
		Paper: paper,
		Venue: string(a.Venue), Equity: a.Equity, BuyingPower: a.BuyingPower,
		AvailableCash: a.AvailableCash, SodEquity: a.SodEquity, Realized: a.Realized,
		DayPnl: a.DayPnL, DayPnlSource: a.DayPnLSource, DayPnlProvisional: a.DayPnLProvisional,
		Leverage: a.Leverage, TsMs: a.TsMs,
		Currency: a.Currency, MarginUsed: a.MarginUsed, FundingPnl: a.FundingPnL,
	}
}

func mapAccountUpdate(u exec.AccountUpdate) wsmsg.AccountRow {
	w := mapAccount(u.Account)
	// Realized is eTape's close-to-close cycle ledger, retained after the
	// position returns flat. Broker Day P&L remains the single account P&L field.
	w.Realized, w.DayPnl, w.CycleStartMs, w.CycleRealized = u.CycleRealized, u.DisplayDayPnL, u.CycleStartMs, u.CycleRealized
	if paper := u.Account.Paper; paper != nil {
		w.RealizedUnknown = paper.RealizedUnknown
	}
	return w
}

func mapQuote(q feed.Quote, bid, ask float64) wsmsg.Quote {
	wire := wsmsg.Quote{Symbol: q.Symbol, Bid: bid, Ask: ask, Last: q.Last, Ts: isoMs(q.TsMs), Mark: q.Mark, Index: q.Index}
	if q.FundingKnown || q.NextFundingMs > 0 {
		wire.FundingRate = &q.FundingRate
		wire.NextFundingMs = q.NextFundingMs
	}
	if q.Contract != nil {
		r := q.Contract
		wire.Contract = &wsmsg.PerpetualContract{
			Base: r.Base, Settlement: r.Settlement, Multiplier: r.Multiplier, PriceTick: r.PriceTick,
			QuantityStep: r.QuantityStep, Minimum: r.Minimum, Maximum: r.Maximum,
			MinLeverage: r.MinLeverage, MaxLeverage: r.MaxLeverage, TakerFee: r.TakerFee, TradingEnabled: r.TradingEnabled,
		}
		for _, tier := range r.RiskTiers {
			wire.Contract.RiskTiers = append(wire.Contract.RiskTiers, wsmsg.PerpetualRiskTier(tier))
		}
	}
	return wire
}

func mapBook(b feed.Book) wsmsg.Book {
	bids := make([]wsmsg.BookLevel, len(b.Bids))
	for i, l := range b.Bids {
		bids[i] = wsmsg.BookLevel{Price: l.Price, Size: instrument.DisplayQuantity(b.Symbol, l.Volume)}
	}
	asks := make([]wsmsg.BookLevel, len(b.Asks))
	for i, l := range b.Asks {
		asks[i] = wsmsg.BookLevel{Price: l.Price, Size: instrument.DisplayQuantity(b.Symbol, l.Volume)}
	}
	return wsmsg.Book{Symbol: b.Symbol, Bids: bids, Asks: asks, Ts: isoMs(b.TsMs)}
}

func mapEstimatedLULD(v md.EstimatedLULD) wsmsg.EstimatedLULD {
	return wsmsg.EstimatedLULD{
		Lower: v.Lower, Upper: v.Upper, Reference: v.Reference,
		Tier: v.Tier, State: string(v.State), Reason: v.Reason, RegistryAsOf: v.RegistryAsOf,
	}
}

func mapTick(t feed.Tick, level wsmsg.SignificanceLevel) wsmsg.Tick {
	return wsmsg.Tick{
		Symbol: t.Symbol, Price: t.Price, Size: instrument.DisplayQuantity(t.Symbol, t.Volume), Direction: dirToWire(t.Dir),
		TransactionType: transactionTypeToWire(t.Type), Significance: level,
		Condition: conditionToWire(t.Condition), RawType: t.RawType, RawTypeSign: t.TypeSign,
		DeliverySource: deliverySourceToWire(t.Delivery), RangeEligible: t.RangeEligible,
		LastEligible: t.LastEligible, VolumeEligible: t.VolumeEligible, Ts: isoMs(t.TsMs),
	}
}

func mapBar(b md.Bar) wsmsg.Bar {
	var turnover *float64
	if b.TurnoverKnown {
		turnover = &b.Turnover
	}
	return wsmsg.Bar{
		Symbol: b.Symbol, Timeframe: string(b.TF), BucketStart: isoMs(b.BucketMs),
		O: b.O, H: b.H, L: b.L, C: b.C, V: instrument.DisplayQuantity(b.Symbol, b.V), InProgress: b.InProgress, Gap: b.Gap,
		VolumeOnly: b.VolumeOnly, SecondLive: b.SecondLive, Turnover: turnover,
	}
}

func mapIndicatorPoint(p md.Point) wsmsg.IndicatorPoint {
	return wsmsg.IndicatorPoint{TimeMs: p.TimeMs, Value: p.Value}
}
