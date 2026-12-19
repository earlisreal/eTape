import { candleOffsetTicks, type CandleRiskEntry, type RiskEntryTemplate } from "./actionTemplate";
import { resolveLimitCushionPrice } from "./priceSource";
import type { Order } from "../../wire/contract";
import { floorFractionalShares } from "./sizing";
import { isWorking } from "../../wire/orderStatus";

function priceBeyondWick(price: number, ticks: number, above: boolean): number {
    const scale = price < 1 ? 10000 : 100;
    const rounded = Math.round(price * scale);
    const boundary = rounded / scale;
    const difference = boundary - price;
    const onTick = Math.abs(difference) <= price * Number.EPSILON * 4;
    // Number valid prices on one grid: index 10,000 is $1.00, then one index per cent.
    const index = scale === 10000 ? rounded : 10000 + (rounded - 100);
    const steps = ticks - Number(!onTick && (above ? difference > 0 : difference < 0));
    const next = index + (above ? steps : -steps);
    if (!Number.isSafeInteger(next)) return NaN;
    return next <= 10000 ? next / 10000 : (100 + (next - 10000)) / 100;
}

export function candleProtectivePrice(candle: { high: number; low: number }, short: boolean, ticks?: number): number {
    if (!Number.isFinite(candle.high) || !Number.isFinite(candle.low) || candle.low <= 0 || candle.high < candle.low) return NaN;
    return priceBeyondWick(short ? candle.high : candle.low, candleOffsetTicks(ticks), short);
}

export function nearestRiskDepth(levels: readonly number[], requested: number): number | undefined {
    let index = -1;
    for (const [i, price] of levels.entries()) {
        if (!Number.isFinite(price) || price <= 0) continue;
        if (index < 0 || Math.abs(i + 1 - requested) < Math.abs(index + 1 - requested)) index = i;
    }
    return levels[index];
}

export function candleRiskPrices(candle: {high: number; low: number}, preset: CandleRiskEntry) {
    const {high, low} = candle;
    if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0 || high < low) return null;
    const long = preset.side === "BUY";
    const buy = priceBeyondWick(long ? high : low, candleOffsetTicks(preset.entryTicks), long);
    const sell = priceBeyondWick(long ? low : high, candleOffsetTicks(preset.protectionTicks), !long);
    return buy > 0 && sell > 0 ? { buy, sell } : null;
}

export function riskEntryProtection(orders: readonly Order[], qty: number, venue: string, symbol: string): { owner?: Order; stop?: Order; error?: string } {
    const working = orders.filter(o => o.venue === venue && o.symbol === symbol && isWorking(o.status));
    if (qty === 0) return working.length ? { error: "Risk entry requires no other working orders." } : {};
    const stop = working.find(o => o.side === (qty < 0 ? "COVER" : "SELL") && o.riskEntryId);
    const owner = stop && orders.find(o => o.id === stop.riskEntryId && o.venue === venue && o.symbol === symbol);
    if (!stop || !owner?.riskEntry)
        return { error: "Risk entry requires a flat symbol or a healthy Chart Risk Entry stop." };
    const h = stop.held, r = owner.riskEntry;
    if (r.closing || r.protectionCanceled || r.failure || !h || !["WAITING", "ARMED"].includes(h.phase)
        || h.childClientId || h.cancelRequested || h.deadlineMs <= Date.now() || h.trail?.retired || h.trail?.triggered
        || stop.action && ["REQUESTED", "UNKNOWN"].includes(stop.action.phase))
        return { error: "Add requires healthy untriggered shared protection." };
    if (h.trail && h.trail.config.pricing !== "CUSHION") return { error: "Add requires stop-relative Limit Cushion protection." };
    if (Math.abs(stop.leavesQty - Math.abs(qty)) > 1e-9) return { error: "Add requires full confirmed shared protection." };
    if (working.some(o => o.id !== stop.id)) return { error: "Only one pending Chart Risk Entry is allowed; clear other working orders first." };
    return { owner, stop };
}

export function riskEntryAddTemplate(template: RiskEntryTemplate, owner?: Order, stop?: Order): RiskEntryTemplate {
    if (!owner?.riskEntry || !stop) return template;
    const protection = stop.held?.trail?.config;
    return { ...template, sellCushion: protection?.cushion ?? owner.riskEntry.sellCushion, protectionStopDistancePct: undefined,
        ...(protection ? { protection } : { protection: undefined }) };
}
export function riskEntrySize(template: RiskEntryTemplate, buyStop: number, sellStop: number, cash: number, bp: number, savedBudget?: number, short = false, shortFunds = bp, fractional = false, prices: { entryLimit?: number | undefined; lastEligiblePrice?: number | undefined } = {}) {
    const { entryLimit, lastEligiblePrice } = prices;
    const gap = Math.abs(buyStop - sellStop);
    const resolve = (cushion: RiskEntryTemplate["buyCushion"], pct: number | undefined) =>
        pct === undefined || cushion.bookLevel ? cushion : { value: gap * pct / 100, unit: "$" };
    const buyCushion = resolve(template.buyCushion, template.entryStopDistancePct);
    const sellCushion = resolve(template.sellCushion, template.protectionStopDistancePct);
    const buyLimit = entryLimit ?? (buyCushion.bookLevel ? buyStop : resolveLimitCushionPrice(short ? "SHORT" : "BUY", buyStop, buyCushion.value, buyCushion.unit === "%" ? "%" : "$"));
    const sellLimit = sellCushion.bookLevel ? sellStop : resolveLimitCushionPrice(short ? "COVER" : "SELL", sellStop, sellCushion.value, sellCushion.unit === "%" ? "%" : "$");
    const budget = savedBudget ?? (template.mode === "Dollar" ? template.value : (template.mode === "CashPct" ? cash : bp) * template.value / 100);
    const funds = short ? shortFunds : template.mode === "CashPct" ? cash : bp;
    const riskEntryPrice = lastEligiblePrice ?? buyLimit;
    const riskExitPrice = lastEligiblePrice === undefined ? sellLimit : sellStop;
    const gapAtRiskPrices = short ? riskExitPrice - riskEntryPrice : riskEntryPrice - riskExitPrice;
    const distance = lastEligiblePrice === undefined ? Math.round(gapAtRiskPrices * 10000) / 10000 : gapAtRiskPrices;
    const qty = distance > 0 && buyLimit > 0 && sellLimit > 0 && Number.isFinite(budget) && budget > 0 && Number.isFinite(funds)
        ? Math.max(0, fractional && !short
            ? floorFractionalShares(Math.min(budget / distance, funds / buyLimit))
            : Math.min(Math.floor(budget / distance + 1e-9), Math.floor(funds / (short ? buyStop : buyLimit) + 1e-9))) : 0;
    return { buyLimit, sellLimit, buyCushion, sellCushion, budget, qty, gap, risk: qty * distance, notional: qty * buyLimit };
}
