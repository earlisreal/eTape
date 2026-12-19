import { formatExecutionQuantity } from "../../exec/sizing";
import { useEffect, useRef, type MutableRefObject } from "react";
import type { AckMsg, ImmediateRiskMarket, StopLimitRoutePreview, SubmitImmediateRiskEntryArgs, SubmitRiskEntryArgs } from "../../../wire/contract";
import type { DemandRegistry } from "../../../wire/DemandRegistry";
import type { PerpetualOpeningPreview } from "../../../gen/wsmsg";
import { isWorking } from "../../../wire/orderStatus";
import type { Stores } from "../../../data/registry";
import type { ChartApiFacade, MainKind } from "../../../render/chart/ChartApiFacade";
import { nearestPriceLines, orderMarkerChipYs, snapOrderMarkerPrice } from "../../../render/chart/orderMarkers";
import { TV_FONT, type TvChrome } from "../../../render/chart/tvTheme";
import type { Tool } from "../../../render/chart/drawings/interaction";
import { CHART_RISK_ENTRY_EVENT, defaultLeverageCap, type OrderConfig, type RiskEntryTemplate } from "../../exec/actionTemplate";
import { candleProtectivePrice, candleRiskPrices, nearestRiskDepth, riskEntrySize, riskEntryProtection, riskEntryAddTemplate } from "../../exec/riskEntry";
import { resolveLimitCushionPrice } from "../../exec/priceSource";
import type { GlobalChartRisk } from "../../exec/globalChartRisk";
import { perpetualRiskSize, perpetualTick } from "../../exec/perpetual";
import {trailError} from "../../exec/trailing";
import type { LinkGroup, LinkGroups } from "../../linkGroups";
import { normalizeSymbol } from "../../symbol";
import { modalTracker } from "../../modalTracker";
import { useToasts } from "../../Toast";
import { attachOrderPillLayer } from "./orderPillLayer";
interface Props {
    chrome: TvChrome;
    panelId: string;
    active: boolean;
    group: LinkGroup;
    symbol: string;
    contextKey: string;
    chartType?: MainKind;
    hostRef: MutableRefObject<HTMLDivElement | null>;
    facadeRef: MutableRefObject<ChartApiFacade | null>;
    stores: Stores;
    linkGroups: LinkGroups;
    config: OrderConfig;
    configLoaded: boolean;
    globalRisk?: GlobalChartRisk | undefined;
    activeTool: Tool;
    chooserOpenRef: MutableRefObject<boolean>;
    layoutRef: MutableRefObject<() => void>;
    demandRegistry?: DemandRegistry | undefined;
    sendCommand(name: string, args: unknown): Promise<AckMsg>;
    sendCommandIfOpen?: ((name: string, args: unknown) => Promise<AckMsg>) | undefined;
    sendQuery(name: string, args: unknown): Promise<unknown>;
    sendQueryIfOpen?: ((name: string, args: unknown) => Promise<unknown>) | undefined;
}
type Draft = {
	sharedEntryId: string;
    template: RiskEntryTemplate;
    buy?: number;
    sell?: number;
    buyX?: number;
    sellX?: number;
    complete: boolean;
    stockShort?: boolean;
    busy: boolean;
    unknown: boolean;
    maxQty: number;
    route?: StopLimitRoutePreview;
    immediateMarket?: { data: ImmediateRiskMarket; expires: number };
    depthLimit?: number;
    error?: string;
};
export function ChartRiskEntry(props: Props): JSX.Element {
    const { push } = useToasts();
    const rootRef = useRef<HTMLDivElement | null>(null);
    const candleLabelRef = useRef<HTMLDivElement | null>(null);
    const pillLayer = useRef<ReturnType<typeof attachOrderPillLayer> | null>(null);
    useEffect(() => {
        if (!props.hostRef.current || !rootRef.current) return;
        const owner = attachOrderPillLayer(props.hostRef.current, rootRef.current);
        pillLayer.current = owner;
        return () => { owner.dispose(); pillLayer.current = null; };
    }, [props.hostRef]);
    const latest = useRef(props);
    latest.current = props;
    const venue = props.linkGroups.venueFor(props.group) ?? "";
    const hasRisk = props.config.templates.some(t => t.kind === "risk");
    useEffect(() => {
        if (!hasRisk || !venue)
            return;
        const panelId = `risk-${props.panelId}`;
        void props.sendCommand("SetAccountDemand", { panelId, venue });
        return () => { void props.sendCommand("SetAccountDemand", { panelId, venue: "" }); };
    }, [props.sendCommand, props.panelId, venue, hasRisk]);
    useEffect(() => {
        const host = props.hostRef.current;
        if (!host)
            return;
        let draft: Draft | null = null;
        let candlePreview: { time: number; loss: number; budget: number | undefined } | undefined;
        let candlePress: { id: number; time: number; x: number; y: number } | undefined;
        let immediatePreview: { args: SubmitImmediateRiskEntryArgs; x: number; y: number; expires: number } | undefined;
        let immediatePress: { proposal: NonNullable<typeof immediatePreview>; id: number } | undefined;
        let autoDirection: "BUY" | "SHORT" | undefined;
        let autoReversed = false;
        let immediateSending = false;
        let marketTimer: ReturnType<typeof setInterval> | undefined;
        let releaseBook: (() => void) | undefined;
        let pointer: {
            id: number;
            x: number;
            y: number;
            endpoint: "buy" | "sell";
            moved: boolean;
            second: boolean;
            axis: boolean;
            price: number;
            editing: boolean;
        } | null = null;
        let frame: number | null = null;
        let hover: PointerEvent | null = null;
        let lastPoint: PointerEvent | null = null;
        let suppressContextMenu = false;
        let opening: PerpetualOpeningPreview | undefined;
        let warming = false;
        let disposed = false;
        const perpetualSide = () => {
            const perp = draft?.template.perpetual;
            if (!perp || !draft) return undefined;
            if (!draft.template.auto || draft.complete) return perp.side;
            if (draft.buy === undefined || draft.sell === undefined || draft.buy === draft.sell) return undefined;
            return draft.sell > draft.buy ? "SHORT" : "BUY";
        };
        const stockBroker = () => latest.current.stores.exec.status()?.venues.find(v => v.venue === venue)?.broker;
        const canDrawStockShort = () => draft?.template.auto && !draft.template.perpetual && ["sim", "alpaca"].includes(stockBroker() ?? "");
        const short = () => {
            if (draft?.template.immediate) return draft.stockShort === true;
            if (draft?.template.candle) return draft.template.candle.side === "SHORT";
            if (draft?.template.perpetual) return perpetualSide() === "SHORT";
            if (draft?.complete) return draft.stockShort === true;
            return !!canDrawStockShort() && draft?.buy !== undefined && draft.sell !== undefined && draft.sell > draft.buy;
        };
        const cursor = (endpoint: "buy" | "sell" | null) => {
            if (!endpoint && host.dataset.orderEntryMode !== "risk") return;
            if (endpoint) host.dataset.orderEntryMode = "risk";
            else if (host.dataset.orderEntryMode === "risk") delete host.dataset.orderEntryMode;
            const color = endpoint ? (endpoint === "buy") !== short() ? latest.current.chrome.up : latest.current.chrome.down : null;
            if (endpoint && hover) latest.current.facadeRef.current?.setOrderCrosshair?.(color, hover);
            else latest.current.facadeRef.current?.setOrderCrosshair?.(color);
            if (!endpoint) { host.title = ""; host.style.cursor = ""; }
        };
        const message = (text: string) => { const el = rootRef.current?.querySelector<HTMLElement>("[data-risk-detail]"); if (el && el.textContent !== text)
            el.textContent = text; };
        const clear = () => { if (draft && latest.current.activeTool === "select") latest.current.facadeRef.current?.setPanZoomEnabled?.(true); draft = null; pointer = null; hover = null;
            candlePreview = undefined; candlePress = undefined;
            immediatePreview = undefined; immediatePress = undefined; autoDirection = undefined; autoReversed = false;
            if (marketTimer !== undefined) { clearInterval(marketTimer); marketTimer = undefined; }
            if (!immediateSending) { releaseBook?.(); releaseBook = undefined; }
            if (candleLabelRef.current) candleLabelRef.current.hidden = true;
            delete host.dataset.riskEntryActive; cursor(null); latest.current.chooserOpenRef.current = false;
            const chooser = rootRef.current?.querySelector<HTMLElement>("[data-risk-chooser]"); if (chooser) chooser.style.display = "none";
            if (rootRef.current)
            rootRef.current.style.display = "none"; pillLayer.current?.clear(); pillLayer.current?.sync(); };
        const editable = () => !!document.activeElement?.closest("input,textarea,select,[contenteditable='true']");
        const executionVenue = () => latest.current.stores.exec.status()?.venues.find(v => v.venue === venue);
        const bingx = () => latest.current.symbol.startsWith("PERP.BINGX.") &&
            ["bingx-vst", "bingx-live"].includes(executionVenue()?.broker ?? "");
        const livePerpetual = () => !!draft?.template.perpetual && executionVenue()?.env === "live" &&
            (executionVenue()?.broker === "mexc" || bingx());
        const needsOpening = () => bingx() || (props.symbol.startsWith("PERP.MEXC.") && executionVenue()?.broker === "mexc");
        const openingLimit = () => {
            const side = perpetualSide();
            return side === "BUY" ? opening?.long : side === "SHORT" ? opening?.short : undefined;
        };
        const contract = () => latest.current.stores.quote.get(latest.current.symbol)?.contract;
        const snap = (value: number) => {
            const rules = draft?.template.perpetual ? contract() : undefined;
            return rules ? perpetualTick(value, rules) : snapOrderMarkerPrice(value);
        };
        const leg = (endpoint: "buy" | "sell") => {
            if (draft?.template.auto && (draft.template.perpetual ? !perpetualSide() : canDrawStockShort() && (!draft.buy || !draft.sell || draft.buy === draft.sell))) return endpoint === "buy" ? "Entry" : "Stop";
            return endpoint === "buy" ? short() ? "SHORT" : "BUY" : short() ? "COVER" : "SELL";
        };
        const pxText = (price: number) => draft?.template.perpetual ? String(price) : price.toFixed(price < 1 ? 4 : 2);
        const usd = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
        const positionQty = () => latest.current.stores.exec.positions()
            .find(pos => pos.venue === venue && pos.symbol === props.symbol)?.qty ?? 0;
        const protection = () => {
            const p = latest.current;
            const qty = positionQty();
            if (p.symbol.startsWith("PERP.")) {
                const working = p.stores.exec.orders().map(v => v.order)
                    .filter(order => order.venue === venue && order.symbol === p.symbol && isWorking(order.status));
                if (bingx() && qty) {
                    const stop = working.find(o => o.wholePositionProtection && o.side === (qty > 0 ? "SELL" : "COVER") &&
                        o.leavesQty === Math.abs(qty) && o.held && ["WAITING", "ARMED"].includes(o.held.phase) &&
                        !o.held.childClientId && !o.held.perpetualTriggered && !o.held.cancelRequested);
                    if (stop && working.length === 1) return { qty, owner: stop, stop, error: undefined };
                    return { qty, owner: stop, stop, error: "An add needs the full shared stop and no other working orders." };
                }
                return { qty, owner: undefined, stop: undefined, error: qty || working.length ? "Start from flat with no working orders." : undefined };
            }
            return { ...riskEntryProtection(p.stores.exec.orders().map(v => v.order), qty, venue, p.symbol), qty };
        };
        const size = (reviewedOnly = true, lastEligiblePrice?: number) => {
            const a = latest.current.stores.exec.accounts().find(a => a.venue === venue);
            if (draft?.template.perpetual) {
                const side = perpetualSide();
                if (!side) return null;
                const terms = openingLimit();
                if (needsOpening() && !terms?.leverage || bingx() && !opening?.notional) return null;
                const template = { ...draft.template, perpetual: { ...draft.template.perpetual, side } };
                const available = Math.min(a?.availableCash ?? 0, opening?.notional ? opening.collateral ?? 0 : Infinity);
                return perpetualRiskSize(template, contract(), draft.buy ?? 0, draft.sell ?? 0, available,
                    reviewedOnly && draft.complete && !pointer ? draft.maxQty : undefined, terms, opening?.notional);
            }
            const context = protection();
            let shortFunds = (a?.buyingPower ?? 0) / 1.03;
            if (short() && stockBroker() === "sim") {
                const store = latest.current.stores.exec;
                shortFunds = a?.equity ?? a?.buyingPower ?? 0;
                for (const position of store.positions()) {
                    if (position.venue === venue) shortFunds -= Math.abs(position.qty) * position.avgPrice;
                }
                for (const { order } of store.orders()) {
                    if (order.venue === venue && isWorking(order.status) && (order.side === "BUY" || order.side === "SHORT") && !order.riskEntryId)
                        shortFunds -= order.leavesQty * Math.max(order.stopPrice ?? 0, order.limitPrice ?? 0);
                }
            }
            const stock = draft && riskEntrySize(riskEntryAddTemplate(draft.template, context.owner, context.stop),
                draft.buy ?? 0, draft.sell ?? 0, a?.availableCash ?? 0, a?.buyingPower ?? 0, undefined, short(), shortFunds,
                !short() && draft.route?.fractionalRisk, { entryLimit: draft.depthLimit, lastEligiblePrice });
            return stock && { ...stock, kind: "stock" as const,
                entryStopDistancePct: draft?.template.entryStopDistancePct,
                protectionStopDistancePct: context.owner ? undefined : draft?.template.protectionStopDistancePct };
        };
        const sizingError = (previewSize?: ReturnType<typeof size>) => {
            const a = latest.current.stores.exec.accounts().find(a => a.venue === venue);
            if (!a || a.tsMs <= 0 || Date.now() - a.tsMs > 30000 || a.tsMs > Date.now() + 1000)
                return "Fresh account data required.";
            if (!draft) return "";
            if (!Number.isFinite(draft.template.value) || draft.template.value <= 0 || (draft.template.mode !== "Dollar" && draft.template.value > 100))
                return "Positive risk value required (percentages at most 100).";
            if (draft.buy !== undefined && draft.sell !== undefined) {
                if (draft.template.auto && draft.sell === draft.buy) return "Choose a stop at a different price from the entry.";
                if (short() ? draft.sell <= draft.buy : draft.sell >= draft.buy)
                    return short() ? "Choose a stop above the short entry." : draft.template.perpetual ? "Choose a stop below the long entry." : "Sell trigger must be below buy trigger.";
                if (needsOpening() && draft.template.perpetual) {
                    if (!opening) return "Waiting for the chart’s opening data.";
                    if (opening.reason) return opening.reason;
                    const terms = openingLimit();
                    if (!terms?.leverage) return "Isolated leverage is unavailable for this direction.";
                    const { leverage, leverageCap, bingxExchangeLeverage } = draft.template.perpetual;
                    if (bingx() && opening.notional?.position.qty !== protection().qty)
                        return "BingX position changed. Review a new chart entry.";
                    if (leverageCap !== undefined || leverage === undefined) {
                        const cap = leverageCap ?? defaultLeverageCap;
                        if (terms.leverage > cap && (!bingx() || !bingxExchangeLeverage))
                            return `Isolated leverage is ${terms.leverage}×, above this preset’s ${cap}× Auto cap.`;
                    } else if (leverageCap === undefined && leverage !== undefined && leverage !== terms.leverage) {
                        return `Isolated leverage is ${terms.leverage}× and this preset uses ${leverage}×. Match the settings before sending.`;
                    }
                    if (terms.maxContracts < (contract()?.minimum ?? 1))
                        return "Isolated opening capacity is below the minimum size.";
                }
                const estimate = previewSize === undefined ? size() : previewSize;
                if (!bingx() && estimate?.kind === "perpetual" && estimate.autoLeverage && !contract()?.riskTiers?.length)
                    return "Isolated risk tiers unavailable for Auto leverage.";
                if (!estimate?.qty || (draft.complete && !draft.maxQty))
                    return draft.template.perpetual ? "Margin, leverage or the liquidation buffer cannot support the minimum contract size." : "Risk or funding budget rounds to zero shares.";
            }
            return "";
        };
        const invalid = (previewSize?: ReturnType<typeof size>) => {
            const context = protection();
            if(!context.stop && draft?.template.protection){const error=trailError(draft.template.protection);if(error)return error;}
            const p = latest.current, status = p.stores.exec.status(), v = status?.venues.find(v => v.venue === venue);
            if ((draft?.template.candle || draft?.template.immediate) && (p.contextKey !== props.contextKey || p.chartType !== props.chartType ||
                !p.linkGroups.matchesOrderContext(p.group, props.symbol, venue, status)))
                return "The chart's order context changed. Start a new setup.";
            if (!p.active || !document.hasFocus() || modalTracker.isOpen() || editable())
                return "Focus the chart to continue.";
            if (!status?.masterArmed)
                return "Trading is locked. Arm the engine first.";
            if (!v?.connected || v.reconcilePending || v.flattenPending || !v.positionDataReady)
                return "Venue or position data unavailable; reconcile first.";
            if (v.env === "live" && !v.heldStopLimitAcknowledged)
                return draft?.template.perpetual
                    ? `Review ${bingx() ? "BingX" : "MEXC"} Live Chart Risk Entry in Settings → Orders & hotkeys and enable Stop-Limit.`
                    : "Review / enable live accounts in Settings → Orders & hotkeys.";
            if (draft?.template.perpetual && v.env === "live" && status.global.maxDayLoss > 0)
                return "The global USD Max Day Loss limit blocks live perpetual openings.";
            const sizing = sizingError(previewSize);
            if (sizing) return sizing;
            if (context.error) return context.error;
            if (draft?.template.perpetual) {
                if (!bingx() && v.broker !== "mexc-sim" && v.broker !== "mexc") return "Select a supported perpetual Execution Venue.";
                if (!contract()?.tradingEnabled) return "Waiting for tradable contract rules.";
                if (bingx() && draft.sharedEntryId !== (context.stop?.id ?? "")) return "Shared protection changed; review a new chart entry.";
                if (bingx() && context.stop && draft.sell !== undefined &&
                    (short() ? draft.sell > context.stop.stopPrice : draft.sell < context.stop.stopPrice))
                    return "An add must keep or tighten the shared stop.";
                return "";
            }
            if (draft && draft.sharedEntryId !== (context.owner?.id ?? "")) return "Shared protection changed; review a new chart risk entry.";
            if (context.qty && draft?.sell !== undefined && (short() ? context.qty > 0 : context.qty < 0))
                return "Choose an entry in the direction of the existing position.";
            if (context.stop && draft?.sell !== undefined &&
                (short() ? draft.sell > context.stop.stopPrice + 1e-9 : draft.sell + 1e-9 < context.stop.stopPrice))
                return short() ? "Add stop must keep or lower the shared stop." : "Add stop must keep or raise the shared stop.";
            if (!draft?.route)
                return draft?.error ?? (draft?.template.immediate ? "Checking execution route…" : "Checking engine trigger source…");
            if (draft.route.reason)
                return draft.route.reason;
            if ((draft.template.candle || draft.template.immediate) && draft.route.stockEligibility?.tradable === false)
                return "The selected venue does not permit trading this stock.";
            if ((draft.template.candle || draft.template.immediate) && short() && stockBroker() === "alpaca" && draft.route.stockEligibility?.shortable === false)
                return "Alpaca does not classify this stock as shortable.";
            return "";
        };
        const paintStatus = (current: Draft, error: string, extra = "") => {
            const status = rootRef.current?.querySelector<HTMLElement>("[data-risk-status]");
            if (!status) return;
            const route = current.route, age = route?.lastEligibleTsMs ? Date.now() - route.lastEligibleTsMs : Infinity;
            const isShort = short();
            const willTrigger = route?.hasTrustedEligiblePrint && age >= 0 && age <= 2000 && current.buy !== undefined && route.lastEligiblePrice !== undefined && (isShort ? route.lastEligiblePrice <= current.buy : route.lastEligiblePrice >= current.buy);
            const text = current.unknown ? "Submit outcome unknown. Verify Orders; this setup cannot be resent." : current.busy ? "Submitting linked pair…" :
                [error, current.error !== error ? current.error : "", willTrigger ? `${isShort ? "SHORT" : "BUY"} WILL TRIGGER NOW` : "", extra].filter(Boolean).join(" · ");
            if (status.textContent !== text) status.textContent = text;
            status.style.display = text ? "block" : "none";
            status.style.color = current.busy ? latest.current.chrome.text : latest.current.chrome.down;
        };
        const candleAt = (e: PointerEvent | null) => {
            if (!(e?.target instanceof Element) || !host.contains(e.target) ||
                e.target.closest("[data-drawing-ui],[data-order-markers],input,button,select,textarea")) return null;
            const rect = host.getBoundingClientRect(), facade = latest.current.facadeRef.current;
            const x = e.clientX - rect.left, y = e.clientY - rect.top;
            if (!facade || x < 0 || y < 0 || x >= rect.width - facade.priceScaleWidth() || y >= (facade.paneHeights()[0] ?? 0)) return null;
            return facade.candleAt?.(x) ?? null;
        };
        const paintCandleLabel = (current: Draft, candleTime: number | undefined) => {
            const label = candleLabelRef.current;
            const facade = latest.current.facadeRef.current;
            if (!label || !facade) return;
            label.hidden = current.complete;
            if (current.complete) return;

            const isShort = short();
            const { up, down } = latest.current.chrome;
            const text = current.template.immediate ? current.stockShort === undefined ? "Select stop" : isShort ? "▼ SHORT" : "▲ BUY"
                : isShort ? "▼ Candle Short" : "▲ Candle Long";
            if (label.textContent !== text) label.textContent = text;
            label.style.borderColor = isShort ? down : up;
            label.style.color = current.template.immediate && current.stockShort !== undefined ? isShort ? down : up : latest.current.chrome.text;

            const rect = host.getBoundingClientRect();
            const plotWidth = rect.width - facade.priceScaleWidth();
            const plotHeight = facade.paneHeights()[0] ?? rect.height;
            const inset = 6, gap = 12;
            label.style.maxWidth = `${Math.max(0, plotWidth - 2 * inset)}px`;
            const width = label.offsetWidth, height = label.offsetHeight;
            const maxLeft = Math.max(inset, plotWidth - width - inset);
            const maxTop = Math.max(inset, plotHeight - height - inset);
            let left = maxLeft, top = inset;
            if (hover?.target instanceof Node && host.contains(hover.target)) {
                const x = hover.clientX - rect.left, y = hover.clientY - rect.top;
                if (x >= 0 && x < plotWidth && y >= 0 && y < plotHeight) {
                    const candleX = candleTime === undefined ? x : facade.timeToCoordinate(candleTime * 1000) ?? x;
                    const before = Math.min(x, candleX) - width - gap;
                    left = before >= inset ? before : Math.max(x, candleX) + gap;
                    const above = y - height - gap;
                    top = above >= inset ? above : y + gap;
                }
            }
            label.style.transform = `translate(${Math.min(maxLeft, left)}px, ${Math.min(maxTop, top)}px)`;
        };
        const paintCandle = (current: Draft, preset: NonNullable<RiskEntryTemplate["candle"]>) => {
            const direction = short() ? "Short" : "Long";
            const candle = current.complete ? null : candleAt(hover);
            paintCandleLabel(current, candle?.time);
            let estimate: ReturnType<typeof size> | undefined;
            if (!current.complete) {
                const prices = candle && candleRiskPrices(candle, preset);
                if (candle && prices) {
                    current.buy = prices.buy;
                    current.sell = prices.sell;
                    estimate = size(false);
                    candlePreview = { time: candle.time, loss: estimate?.risk ?? 0,
                        budget: estimate?.kind === "stock" ? estimate.budget : undefined };
                } else {
                    delete current.buy;
                    delete current.sell;
                    candlePreview = undefined;
                }
                current.maxQty = estimate?.qty ?? 0;
            }
            if (current.buy === undefined || current.sell === undefined) {
                message(`${direction} · Hover over a candle · Esc cancel`);
            } else {
                const qty = current.maxQty;
                const risk = candlePreview?.loss ?? 0;
                const amount = qty > 0 ? usd(risk) : "—";
                const budget = candlePreview?.budget;
                const budgetText = current.template.useGlobalStockRisk && budget !== undefined && !sizingError(estimate)
                    ? ` · Global budget ${usd(budget)}` : "";
                message(`${direction} · ${formatExecutionQuantity(qty)} ${qty === 1 ? "share" : "shares"} · Est. loss ${amount}${budgetText} · Entry ${pxText(current.buy)} · Stop ${pxText(current.sell)}`);
            }
            paintStatus(current, invalid(estimate));
        };
        const paintImmediate = (current: Draft, preset: NonNullable<RiskEntryTemplate["immediate"]>) => {
            const p = latest.current;
            const market = current.immediateMarket;
            const price = hover && priceAt(hover, false);
            const candle = preset.selection === "candle" ? candleAt(hover) : null;
            const book = market?.data;
            const currentBook = book && market && performance.now() <= market.expires && !book.reason;
            const direction = preset.direction !== "AUTO" ? preset.direction : !currentBook || !price ? undefined :
                price < book.bid ? "BUY" : price > book.ask ? "SHORT" : undefined;
            if (preset.direction === "AUTO" && direction && autoDirection && direction !== autoDirection) autoReversed = true;
            if (direction && !autoReversed) autoDirection = direction;
            if (direction && !autoReversed) current.stockShort = direction === "SHORT";
            else delete current.stockShort;
            const stop = candle ? candleProtectivePrice(candle, short(), preset.protectionTicks) : preset.selection === "price" && price ? snap(price) : NaN;
            let error = !currentBook ? book?.reason || "Waiting for fresh bid, ask and eligible trade." :
                !price ? "Point at a stop in the price plot." :
                autoReversed ? "Move the pointer to choose a direction again." :
                !direction ? "Point below Bid for BUY or above Ask for SHORT." :
                !Number.isFinite(stop) || stop <= 0 ? "Select a valid protective stop." :
                short() && !["sim", "alpaca"].includes(stockBroker() ?? "") ? "Select Simulator or Alpaca for a stock short." :
                short() ? stop <= Math.max(book.ask, book.lastEligiblePrice) ? "Choose a stop above Ask and the latest eligible trade." : "" :
                    stop >= Math.min(book.bid, book.lastEligiblePrice) ? "Choose a stop below Bid and the latest eligible trade." : "";
            immediatePreview = undefined;
            delete current.buy;
            delete current.sell;
            delete current.depthLimit;
            let readout = "";
            let lossEstimate = "";
            let overBudget = false;
            let guide: { entry: number; stop: number } | undefined;
            if (!error && book && market && hover && direction) {
                current.buy = short() ? book.bid : book.ask;
                current.sell = stop;
                const level = current.template.buyCushion.bookLevel;
                const depth = level ? nearestRiskDepth((short() ? book.bids : book.asks) ?? [], level) : undefined;
                if (depth !== undefined) current.depthLimit = resolveLimitCushionPrice(direction, depth, 0, "$");
                const s = size(true, book.lastEligiblePrice);
                error = level && depth === undefined ? "No usable entry depth." : invalid(s);
                if (!error && s?.kind === "stock" && s.qty > 0) {
                    const protectionState = protection();
                    const effective = riskEntryAddTemplate(current.template, protectionState.owner, protectionState.stop);
                    const protectionMarket = protectionState.owner ? protectionState.owner.riskEntry?.marketOnTriggerRth : current.template.marketOnTriggerRth;
                    const expectedSession = protectionState.stop?.session ?? (short() ? "EXTENDED" : current.route?.effectiveSession);
                    const fmt = formatExecutionQuantity;
                    const combined = protectionState.qty ? ` · ${fmt(Math.abs(protectionState.qty))} + ${fmt(s.qty)} = ${fmt(Math.abs(protectionState.qty) + s.qty)} shares` : "";
                    const marketExit = protectionMarket && current.route?.phase === "rth";
                    const protectionText = marketExit ? "Market protection in RTH" :
                        s.sellCushion.bookLevel ? `Protection Book level ${s.sellCushion.bookLevel}` :
                            `Protective limit ${pxText(s.sellLimit)}`;
                    const estimateAtStop = marketExit || !!s.sellCushion.bookLevel;
                    const estimatedExit = estimateAtStop ? stop : s.sellLimit;
                    const estimatedLoss = s.qty * Math.max(0, short() ? estimatedExit - s.buyLimit : s.buyLimit - estimatedExit);
                    overBudget = estimatedLoss > s.budget + .005;
                    lossEstimate = `Est. loss at ${estimateAtStop ? "stop" : "limits"} ${usd(estimatedLoss)}${overBudget ? " · Above budget" : ""}`;
                    readout = `${direction} ${fmt(s.qty)} shares · Risk at last ${book.lastEligiblePrice} ${usd(s.risk)} / ${usd(s.budget)} · Entry ${pxText(s.buyLimit)} · ${protectionState.stop ? "Shared stop" : "Stop"} ${pxText(stop)} · ${protectionText}${combined}`;
                    guide = { entry: s.buyLimit, stop };
                    const args: SubmitImmediateRiskEntryArgs = {
                        risk: {
                            venue, symbol: normalizeSymbol(p.symbol), side: direction, buyStop: current.buy, sellStop: stop,
                            mode: current.template.mode, value: current.template.value, maxQty: s.qty,
                            buyCushion: effective.buyCushion, sellCushion: effective.sellCushion,
                            ...(expectedSession ? { expectedSession } : {}),
                            ...(current.sharedEntryId ? { sharedEntryId: current.sharedEntryId } : {}),
                            ...(current.template.marketOnTriggerRth ? { marketOnTriggerRth: true } : {}),
                            ...(s.entryStopDistancePct !== undefined ? { entryStopDistancePct: s.entryStopDistancePct } : {}),
                            ...(s.protectionStopDistancePct !== undefined ? { protectionStopDistancePct: s.protectionStopDistancePct } : {}),
                            ...(effective.protection ? { protection: effective.protection } : {}),
                        },
                        entryLimit: s.buyLimit, cancelAfterMs: preset.cancelAfterMs,
                        ...(depth === undefined ? {} : { reviewedDepth: depth }),
                    };
                    immediatePreview = { args, x: hover.clientX, y: hover.clientY, expires: market.expires };
                }
            }
            message(readout);
            const status = rootRef.current?.querySelector<HTMLElement>("[data-risk-status]");
            if (status) {
                const text = error || lossEstimate;
                if (status.textContent !== text) status.textContent = text;
                status.style.display = text ? "block" : "none";
                status.style.color = error || overBudget ? p.chrome.down : p.chrome.text;
            }
            paintCandleLabel(current, candle?.time);
            const facade = p.facadeRef.current;
            const height = facade?.paneHeights()[0] ?? 0;
            for (const side of ["buy", "sell"] as const) {
                const line = rootRef.current?.querySelector<HTMLElement>(`[data-risk-${side}]`);
                if (!line) continue;
                const value = guide && (side === "buy" ? guide.entry : guide.stop);
                const y = value && facade?.priceToCoordinate(value);
                line.style.display = y != null && y >= 0 && y < height ? "block" : "none";
                if (y != null) line.style.top = `${y}px`;
                line.style.right = `${facade?.priceScaleWidth() ?? 0}px`;
                line.style.borderColor = (side === "buy") !== short() ? p.chrome.up : p.chrome.down;
            }
        };
        const paint = () => {
            if (!draft || !rootRef.current)
                return;
            rootRef.current.style.display = "block";
            const facade = latest.current.facadeRef.current;
            const bar = rootRef.current.querySelector<HTMLElement>("[data-risk-bar]");
            if (bar) {
                // Volume shares the main pane; indicator panes and the time axis sit below it.
                bar.style.top = `${Math.max(0, (facade?.paneHeights()[0] ?? host.clientHeight) - 6)}px`;
                bar.style.right = `${(facade?.priceScaleWidth() ?? 60) + 8}px`;
            }
            if (draft.template.immediate) {
                paintImmediate(draft, draft.template.immediate);
                return;
            }
            if (draft.template.candle) {
                paintCandle(draft, draft.template.candle);
                return;
            }
            const s = size(), error = invalid();
            const isLivePerpetual = livePerpetual();
            const { up, down } = latest.current.chrome;
            const isShort = short();
            const context = protection();
            const entryMarket = !draft.template.perpetual && draft.template.marketOnTriggerRth === true;
            const protectionMarket = context.owner
                ? context.owner.riskEntry?.marketOnTriggerRth === true
                : entryMarket;
            const qty = s ? draft.complete ? Math.min(draft.maxQty, s.qty) : s.qty : 0;
            const paneHeight = facade?.paneHeights()[0] ?? host.clientHeight;
            const rect = host.getBoundingClientRect();
            const plotWidth = Math.max(0, rect.width - (facade?.priceScaleWidth() ?? 60));
            const inPane = hover && (priceAt(hover) != null || (pointer?.axis && hover.clientX >= rect.left
                && hover.clientX < rect.right && hover.clientY >= rect.top && hover.clientY < rect.top + paneHeight));
            const endpoint = draft.busy || draft.unknown || !inPane ? null : pointer
                ? pointer.endpoint === "buy" && !pointer.editing && pointer.moved ? "sell" : pointer.endpoint
                : draft.complete ? null : draft.buy === undefined ? "buy" : "sell";
            const candidate = endpoint ? pointer || (endpoint === "sell" && draft.sell !== undefined)
                ? draft[endpoint] : priceAt(hover!) : null;
            const candidateY = candidate == null ? null : facade?.priceToCoordinate(candidate);
            const previewVisible = candidateY != null && Number.isFinite(candidateY) && candidateY >= 0 && candidateY < paneHeight;
            const buyY = draft.buy === undefined ? null : facade?.priceToCoordinate(draft.buy);
            const sellY = draft.sell === undefined ? null : facade?.priceToCoordinate(draft.sell);
            const visible = buyY != null && sellY != null && Number.isFinite(buyY) && Number.isFinite(sellY)
                && buyY >= 0 && sellY >= 0 && buyY < paneHeight && sellY < paneHeight
                && draft.buyX !== undefined && draft.sellX !== undefined
                && (draft.complete || (hover && priceAt(hover) != null));
            const arrow = rootRef.current.querySelector<SVGSVGElement>("[data-risk-arrow]");
            const readout = rootRef.current.querySelector<HTMLElement>("[data-risk-readout]");
            if (arrow) arrow.style.display = visible ? "block" : "none";
            if (readout) readout.style.display = visible ? "block" : "none";
            if (visible && arrow && readout) {
                const x = Math.max(4, Math.min(plotWidth - 4, (draft.buyX! + draft.sellX!) / 2));
                const direction = sellY >= buyY ? 1 : -1;
                const headY = sellY - direction * Math.min(6, Math.abs(sellY - buyY));
                arrow.style.width = `${plotWidth}px`;
                arrow.style.height = `${paneHeight}px`;
                const path = arrow.querySelector("path");
                path?.setAttribute("d", `M ${x} ${buyY} V ${sellY} M ${x - 4} ${headY} L ${x} ${sellY} L ${x + 4} ${headY}`);
                path?.setAttribute("stroke", isShort ? up : down);
                const amount = s?.qty ? s.risk * qty / s.qty : 0;
                const unit = draft.template.perpetual ? bingx() ? "lots" : "contracts" : qty === 1 ? "share" : "shares";
                const currency = bingx() && executionVenue()?.broker === "bingx-vst" ? "VST" : "USDT";
                const blocked = sizingError();
                readout.textContent = blocked || !s ? `— ${unit} · Est. risk —` :
                    `${formatExecutionQuantity(qty)} ${unit} · Est. risk ${s.kind === "perpetual" ? `${amount.toFixed(2)} ${currency} · ${s.leverage}×${s.autoLeverage ? " Auto" : ""}` : usd(amount)}`;
                if (s?.kind === "stock" && !blocked && draft.template.useGlobalStockRisk) {
                    readout.textContent += ` · Global budget ${usd(s.budget)}`;
                }
                if (s?.kind === "stock" && qty > 0 && (s.buyCushion.bookLevel || s.sellCushion.bookLevel) && !blocked) {
                    const entry = s.buyCushion.bookLevel ? "Book level " + s.buyCushion.bookLevel : "Limit " + pxText(s.buyLimit);
                    const protection = s.sellCushion.bookLevel ? "Book level " + s.sellCushion.bookLevel : "Limit " + pxText(s.sellLimit);
                    readout.textContent += "\nEstimated at sizing prices · Entry " + pxText(s.buyLimit) + " · Protection " + pxText(s.sellLimit) +
                        "\nEntry " + entry + " · Protection " + protection;
                } else if (s?.kind === "stock" && qty > 0 && (s.entryStopDistancePct !== undefined || s.protectionStopDistancePct !== undefined) && !blocked) {
                    const prices = entryMarket || protectionMarket
                        ? `Sizing prices · Entry ${pxText(s.buyLimit)} · Protection ${pxText(s.sellLimit)}`
                        : `Entry limit ${pxText(s.buyLimit)} · Protection limit ${pxText(s.sellLimit)}`;
                    readout.textContent += `\n${prices}\nLoss at drawn prices ${(qty * s.gap).toLocaleString("en-US", {style:"currency",currency:"USD"})}`;
                }
                if (s?.kind === "perpetual" && qty > 0) {
                    readout.textContent += `\nEst. initial margin ${(s.margin * qty / s.qty).toFixed(2)} ${currency}`;
                    if (bingx()) {
                        const base = Number(contract()?.multiplier ?? 0) * qty;
                        readout.textContent += ` · ${base.toLocaleString("en-US", { maximumFractionDigits: 10 })} ${contract()?.base ?? "base units"}`;
                    }
                }
                if (draft.template.auto && (perpetualSide() || (!draft.template.perpetual && (isShort || draft.sell! < draft.buy!))))
                    readout.textContent = `${isShort ? "Short" : "Long"} · ${readout.textContent}`;
                if (entryMarket || protectionMarket) {
                    const legs = entryMarket && protectionMarket ? "Entry and protection" : entryMarket ? "Entry" : "Protection";
                    readout.textContent += `\n${legs} · Market in regular hours · Slippage can exceed est. risk`;
                }
                if (context.stop) {
                    const existing = Math.abs(context.qty);
                    readout.textContent += `\n${formatExecutionQuantity(existing)} existing + ${formatExecutionQuantity(qty)} added = ${formatExecutionQuantity((existing + qty))} total\nShared stop ${pxText(context.stop.stopPrice)} → ${pxText(draft.sell!)} on first fill · ${context.stop.held?.trail ? "trailing mode retained" : "Fixed"}`;
                }
                readout.style.whiteSpace = "pre-line";
                readout.style.maxWidth = `${Math.max(0, plotWidth - 16)}px`;
                readout.style.left = `${Math.max(4, Math.min(x + 10, plotWidth - readout.offsetWidth - 12))}px`;
                readout.style.top = `${Math.max(4, Math.min((buyY + sellY) / 2 - readout.offsetHeight / 2, paneHeight - readout.offsetHeight - 4))}px`;
            }
            const deadline = draft.route?.deadlineMs ? new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(draft.route.deadlineMs) : "checking";
            const endpoints = (["buy", "sell"] as const).filter(endpoint => draft![endpoint] !== undefined && (endpoint === "buy" || draft!.complete));
            const chipYs = orderMarkerChipYs(endpoints.map(endpoint => facade?.priceToCoordinate(draft![endpoint]!) ?? -10000), paneHeight);
            for (const side of ["buy", "sell"] as const) {
                const line = rootRef.current.querySelector<HTMLElement>(`[data-risk-${side}]`);
                const chip = rootRef.current.querySelector<HTMLElement>(`[data-risk-chip='${side}']`);
                const color = (side === "buy") !== isShort ? up : down;
                const price = draft[side], y = !endpoints.includes(side) || price === undefined ? null : facade?.priceToCoordinate(price);
                const lineY = side === endpoint && previewVisible ? candidateY : y;
                if (line) {
                    line.style.display = lineY == null || lineY < 0 || lineY >= paneHeight ? "none" : "block";
                    line.style.top = `${lineY}px`;
                    line.style.right = `${facade?.priceScaleWidth() ?? 60}px`;
                    line.style.borderColor = color;
                }
                if (chip) {
                    chip.style.color = color;
                    chip.style.borderColor = color;
                    chip.style.display = y == null ? "none" : "flex";
                    chip.style.top = `${chipYs[endpoints.indexOf(side)]}px`;
                    const button = chip.querySelector<HTMLButtonElement>("[data-risk-price]");
                    if (button && price !== undefined) {
                        button.textContent = pxText(price);
                        const limit = side === "buy" ? s?.buyLimit : s?.sellLimit;
                        const limitText = limit === undefined ? "pending" : pxText(limit);
                        const execution = (side === "buy" ? entryMarket : protectionMarket)
                            ? `market in regular hours · extended-hours limit ${limitText}`
                            : `STOP-LIMIT · limit ${limitText}`;
                        button.title = `${draft.complete ? `${formatExecutionQuantity(qty)} planned shares` : "Choose both prices to size shares"}\n${leg(side)} ${execution}\nHeld by eTape · DAY ${deadline} · fees/execution risk excluded\n${draft.busy || draft.unknown ? "" : "Enter send · "}Esc cancel`;
                        if (draft.template.perpetual)
                            button.title = side === "buy" ? `${leg(side)} entry · Last trade triggers a limit using ${short() ? "bid minus" : "ask plus"} cushion · 24 hours` :
                                `${leg(side)} protective stop · Fair price · ${bingx() ? "Whole position · Held by eTape" : `Confirmed fills${isLivePerpetual ? " · Held by eTape" : ""}`}`;
                        button.setAttribute("aria-label", `${draft.template.perpetual || isShort ? leg(side) : side === "buy" ? "Buy" : "Sell"} trigger ${pxText(price)}; drag or use arrow keys to adjust`);
                        button.disabled = draft.busy || draft.unknown;
                    }
                    const cancel = chip.querySelector<HTMLButtonElement>("[data-risk-cancel]");
                    if (cancel) cancel.disabled = draft.busy;
                }
            }
            const label = rootRef.current.querySelector<HTMLElement>("[data-risk-preview-price]");
            if (label) {
                label.style.display = previewVisible ? "block" : "none";
                if (previewVisible && candidate != null) {
                    label.textContent = pxText(candidate);
                    label.style.top = `${Math.max(10.5, Math.min(candidateY!, paneHeight - 10.5))}px`;
                    label.style.left = `calc(100% - ${facade?.priceScaleWidth() ?? 60}px)`;
                    label.style.background = (endpoint === "buy") !== isShort ? up : down;
                    label.style.maxWidth = `${facade?.priceScaleWidth() ?? 60}px`;
                }
            }
            message(draft.template.auto && (draft.template.perpetual || canDrawStockShort()) ? (draft.buy === undefined ? "Click entry, then stop, or drag. Esc cancel." :
                !draft.complete ? "Stop below for long or above for short. Esc cancel." : "") :
                draft.template.perpetual ? (draft.buy === undefined ? `Click ${leg("buy")} entry, then stop; or drag. Esc cancel.` :
                !draft.complete ? `Choose the stop ${short() ? "above" : "below"} the entry. Esc cancel.` : "") :
                draft.buy === undefined ? "Click BUY, then SELL; or drag. Esc cancel." : !draft.complete ? "Choose SELL below BUY. Esc cancel." : "");
            cursor(previewVisible ? endpoint : null);
            if (previewVisible && endpoint && candidate != null) {
                host.dataset.orderCursorPrice = String(candidate);
                host.dataset.orderCursorY = String(candidateY);
                const limit = endpoint === "buy" ? s?.buyLimit : s?.sellLimit;
                host.title = `${draft.complete ? `${formatExecutionQuantity(qty)} planned shares` : "Choose both prices to size shares"}\n${leg(endpoint)} STOP-LIMIT · trigger ${candidate} · limit ${limit ?? "pending"}\nHeld by eTape · DAY ${deadline}\n${venue} · fees/execution risk excluded\nEsc cancel`;
                if (draft.template.perpetual)
                    host.title = endpoint === "buy" ? `${leg(endpoint)} entry · Last trade ${candidate} · Limit uses ${short() ? "bid minus" : "ask plus"} cushion` :
                        `${leg(endpoint)} protective stop · Fair price ${candidate}`;
            }
            paintStatus(draft, error, bingx() ? `${venue} ${isLivePerpetual ? "LIVE" : "VST"} · eTape-held whole-position stop` :
                isLivePerpetual ? `${venue} LIVE · eTape-held fair-price stop` : "");
            pillLayer.current?.sync();
            pillLayer.current?.drag(pointer?.editing ? rootRef.current.querySelector<HTMLElement>(`[data-risk-chip='${pointer.endpoint}']`) : null);
        };
        const schedule = () => { if (frame === null)
            frame = requestAnimationFrame(() => { frame = null; paint(); }); };
        const warmOpening = async () => {
            if (disposed || warming || !props.active || !props.configLoaded || !hasRisk || !needsOpening()) return;
            warming = true;
            const requestedQty = positionQty();
            const terms = await latest.current.sendQuery("QueryPerpetualOpening", { venue, symbol: props.symbol })
                .catch(() => undefined) as PerpetualOpeningPreview | undefined;
            warming = false;
            if (disposed) return;
            opening = terms?.long && terms.short ? terms : undefined;
            if (draft?.complete && !draft.maxQty) draft.maxQty = size(false)?.qty ?? 0;
            paint();
            if (bingx() && positionQty() !== requestedQty) void warmOpening();
        };
        const submit = async () => {
            if (!draft?.complete || draft.busy || draft.unknown || draft.buy === undefined || draft.sell === undefined)
                return;
            const current = draft;
            const symbol = latest.current.symbol;
            const notify = (reason: string, unknown = false) => {
                const detail = unknown ? "status unknown. Verify Orders; do not resubmit." + (reason ? ` ${reason}` : "") : reason;
                push({ level: unknown ? "warn" : "danger", text: `${symbol} (${venue}) Chart Risk Entry ${detail}` });
            };
            // Refresh custody/session at submit; eligible trades govern activation.
            const reviewedRoute = current.route;
            current.busy = true;
            paint();
            try {
                if (!current.template.perpetual)
                    current.route = await latest.current.sendQuery("QueryStopLimitRoute", { tif: "DAY", session: "EXTENDED", symbol, venue, riskEntry: true, riskShort: short(), sharedStopSession: protection().stop?.session }) as StopLimitRoutePreview;
            }
            catch {
                notify("not sent: Engine preview unavailable.");
                if (draft === current) {
                    current.busy = false;
                    current.error = "Engine preview unavailable.";
                    paint();
                }
                return;
            }
            if (draft !== current)
                return;
            const p = latest.current;
            if (!p.linkGroups.matchesOrderContext(p.group, symbol, venue, p.stores.exec.status())) {
                clear();
                return;
            }
            if (!short() && reviewedRoute?.fractionalRisk && (!current.route?.fractionalRisk
                || current.route.effectiveSession !== reviewedRoute.effectiveSession)) {
                current.busy = false;
                current.error = "Fractional session changed. Restart Chart Risk Entry to review.";
                notify(current.error);
                clear();
                return;
            }
            delete current.error;
            const error = invalid();
            const s = size();
            if (error || !s || !s.qty) {
                current.busy = false;
                current.error = error || (current.template.perpetual ? "Zero contracts." : "Zero shares.");
                notify(`not sent: ${current.error}`);
                paint();
                return;
            }
            const context = protection(), effective = riskEntryAddTemplate(current.template, context.owner, context.stop);
            const args: SubmitRiskEntryArgs | undefined = s.kind === "stock" ? { venue, symbol, ...(current.route?.fractionalRisk ? { expectedSession: current.route.effectiveSession } : {}), ...(short() ? {side: "SHORT" as const} : {}), buyStop: current.buy!, sellStop: current.sell!, mode: current.template.mode, value: current.template.value,
                ...(current.sharedEntryId ? { sharedEntryId: current.sharedEntryId } : {}),
                ...(current.template.marketOnTriggerRth ? {marketOnTriggerRth: true} : {}),
                maxQty: Math.min(current.maxQty, s.qty), buyCushion: s.buyCushion, sellCushion: s.sellCushion,
                ...(s.entryStopDistancePct !== undefined ? {entryStopDistancePct: s.entryStopDistancePct} : {}),
                ...(s.protectionStopDistancePct !== undefined ? {protectionStopDistancePct: s.protectionStopDistancePct} : {}),
                ...(effective.protection?{protection:{...effective.protection,cushion:s.sellCushion}}:{}) } : undefined;
            try {
                const ack = s.kind === "perpetual" ? await latest.current.sendCommand("SubmitPerpetualRiskEntry", {
                    venue, symbol, side: s.side, trigger: current.buy, stop: current.sell, leverage: s.leverage,
                    ...(s.autoLeverage ? { autoLeverage: true } : {}),
                    ...(bingx() && current.sharedEntryId ? { sharedStopId: current.sharedEntryId } : {}),
                    cushion: current.template.buyCushion, budget: current.template.value, maxQty: Math.min(current.maxQty, s.qty),
                    collateralPct: current.template.mode !== "Dollar",
                }) : await latest.current.sendCommand("SubmitRiskEntry", args);
                if (ack.ambiguous) notify(ack.reason || "", true);
                else if (ack.status !== "accepted") notify(`rejected: ${ack.reason || "Pair rejected."}`);
                if (draft !== current)
                    return;
                if (ack.ambiguous) {
                    current.unknown = true;
                    current.busy = false;
                    paint();
                }
                else if (ack.status === "accepted")
                    clear();
                else {
                    current.busy = false;
                    current.error = ack.reason || "Pair rejected.";
                    paint();
                }
            }
            catch (error) {
                notify(error instanceof Error ? error.message : "", true);
                if (draft === current) {
                    current.unknown = true;
                    current.busy = false;
                    paint();
                }
            }
        };
        let previewing: Draft | undefined;
        const refreshRoutePreview = async (current: Draft) => {
            if (previewing === current || current.busy || current.template.perpetual) return;
            previewing = current;
            const p = latest.current;
            try {
                const query = current.template.immediate ? p.sendQueryIfOpen ?? p.sendQuery : p.sendQuery;
                const route = await query("QueryStopLimitRoute", { tif: "DAY", session: "EXTENDED", symbol: p.symbol, venue,
                    riskEntry: true, ...(current.template.candle ? { riskShort: short() } : {}), sharedStopSession: protection().stop?.session }) as StopLimitRoutePreview;
                if (draft !== current || current.busy || (current.template.candle && current.complete)) return;
                current.route = route;
                delete current.error;
            } catch {
                if (draft !== current || current.busy || (current.template.candle && current.complete)) return;
                delete current.route;
                current.error = "Engine preview unavailable.";
            } finally {
                if (previewing === current) previewing = undefined;
            }
            paint();
        };
        let marketQuery: Draft | undefined;
        let requestedRevision = "";
        const refreshImmediateMarket = async (current: Draft) => {
            if (marketQuery || draft !== current) return;
            const p = latest.current;
            const symbol = normalizeSymbol(p.symbol);
            const revision = `${p.stores.book.getRev(symbol)}:${p.stores.tape.getRev(symbol)}`;
            if (revision === requestedRevision && current.immediateMarket && performance.now() <= current.immediateMarket.expires) return;
            requestedRevision = revision;
            marketQuery = current;
            const started = performance.now();
            try {
                const data = await (p.sendQueryIfOpen ?? p.sendQuery)("QueryImmediateRiskMarket", { symbol }) as ImmediateRiskMarket;
                if (draft === current && data && (data.reason || (Number.isFinite(data.bid) && Number.isFinite(data.ask)))) {
                    current.immediateMarket = { data, expires: started + (data.reason ? 200 : Math.min(data.bookValidForMs, data.tradeValidForMs)) };
                }
            } catch {
                if (draft === current) delete current.immediateMarket;
            } finally {
                marketQuery = undefined;
                schedule();
            }
        };
        const submitImmediate = async (args: SubmitImmediateRiskEntryArgs) => {
            immediateSending = true;
            clear();
            const label = `${args.risk.symbol} (${venue}) Immediate Chart Risk Entry`;
            try {
                const p = latest.current;
                const ack = await (p.sendCommandIfOpen ?? p.sendCommand)("SubmitImmediateRiskEntry", args);
                if (ack.ambiguous) push({ level: "warn", text: `${label} outcome unknown. Verify Orders before submitting again.` });
                else if (ack.status !== "accepted") push({ level: "danger", text: `${label} rejected · ${ack.reason || "Order unavailable."}` });
            } catch {
                push({ level: "warn", text: `${label} outcome unknown. Verify Orders before submitting again.` });
            } finally {
                releaseBook?.();
                releaseBook = undefined;
                immediateSending = false;
            }
        };
        const initiate = (event: Event) => {
            const p = latest.current, detail = (event as CustomEvent<{
                template: RiskEntryTemplate;
                handled: boolean;
            }>).detail;
            if (detail.handled || !p.active || !p.configLoaded || !p.symbol || !document.hasFocus() || modalTracker.isOpen() || editable() || p.activeTool !== "select" || p.chooserOpenRef.current)
                return;
            if (p.group === null || !venue) {
                if (detail.template.candle || detail.template.immediate) {
                    detail.handled = true;
                    push({ level: "warn", text: "Choose a Link Group and stock Execution Venue for this chart." });
                }
                return;
            }
            detail.handled = true;
            if (draft?.busy || draft?.unknown || immediateSending)
                return;
            let template = detail.template;
            const isPerpetual = p.symbol.startsWith("PERP.");
            if ((template.candle || template.immediate) && !normalizeSymbol(p.symbol).startsWith("US.")) {
                push({ level: "warn", text: template.immediate ? "Immediate presets require a U.S. stock chart." : "Candle presets require a U.S. stock chart." });
                return;
            }
            if (!template.auto && isPerpetual !== !!template.perpetual) {
                push({ level: "warn", text: "Choose a Chart Risk Entry preset for the chart's instrument type." });
                return;
            }
            if (isPerpetual && !p.symbol.startsWith("PERP.MEXC.") && !bingx()) {
                push({ level: "warn", text: "Select a MEXC or BingX Chart Risk Entry venue for this contract." });
                return;
            }
            if (template.auto) {
                template = isPerpetual
                    ? { ...template, perpetual: { side: "BUY", ...template.auto }, protection: undefined }
                    : { ...template, perpetual: undefined };
            }
            if (template.useGlobalStockRisk && normalizeSymbol(p.symbol).startsWith("US.")) {
                const risk = p.globalRisk;
                const value = risk?.values[risk.mode];
                if (!risk || value === undefined) {
                    push({ level: "warn", text: "Set Global Risk in the Top Bar before using this preset." });
                    return;
                }
                // Resolve once at gesture start so later updates leave this draft intact.
                template = { ...template, mode: risk.mode, value };
            }
            if (template.candle || template.immediate?.selection === "candle") {
                if (p.chartType === "line" || p.chartType === "area") {
                    push({ level: "warn", text: "Switch to Candlestick or OHLC Bar to select a candle." });
                    return;
                }
                if (template.candle?.side === "SHORT" && !["sim", "alpaca"].includes(stockBroker() ?? "")) {
                    push({ level: "warn", text: "Select Simulator or Alpaca for a stock short." });
                    return;
                }
            }
            clear();
            hover = lastPoint;
            draft = { template, sharedEntryId: protection().owner?.id ?? "", complete: false, busy: false, unknown: false, maxQty: 0 };
            host.dataset.riskEntryActive = "true";
            p.facadeRef.current?.setPanZoomEnabled?.(false);
            if (template.candle || template.immediate) rootRef.current?.querySelectorAll<HTMLElement | SVGElement>(
                "[data-order-line],[data-risk-preview-price],[data-risk-arrow],[data-risk-readout],[data-risk-chip]",
            ).forEach(el => { el.style.display = "none"; });
            if (template.immediate) {
                const current = draft;
                requestedRevision = "";
                const id = `risk-book-${p.panelId}`;
                const registry = p.demandRegistry;
                if (registry) {
                    releaseBook = () => registry.release(id);
                    void registry.ensure(id, normalizeSymbol(p.symbol), "book").then(ack => {
                        if (draft !== current || ack.status === "accepted") return;
                        push({ level: "warn", text: ack.reason || "Order book subscription unavailable." });
                    }).catch(() => {});
                }
                void refreshImmediateMarket(current);
                marketTimer = setInterval(() => {
                    schedule();
                    void refreshImmediateMarket(current);
                }, 100);
            }
            paint();
            void refreshRoutePreview(draft);
        };
        const priceAt = (e: PointerEvent, snapped = true) => {
            if (draft?.template.auto && draft.template.perpetual && !contract()) return null;
            const rect = host.getBoundingClientRect(), facade = latest.current.facadeRef.current, x = e.clientX - rect.left, y = e.clientY - rect.top;
            if (!facade || x < 0 || y < 0 || x >= rect.width - facade.priceScaleWidth() || y >= (facade.paneHeights()[0] ?? 0))
                return null;
            const price = facade.coordinateToPrice(y);
            return price != null && Number.isFinite(price) && price > 0 ? snapped ? snap(price) : price : null;
        };
        const consume = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
        const cancelOnRightPress = (e: PointerEvent) => {
            consume(e);
            // The browser dispatches contextmenu separately from the button press.
            suppressContextMenu = true;
            clear();
        };
        const contextMenu = (e: MouseEvent) => {
            if (suppressContextMenu && e.button === 2) {
                suppressContextMenu = false;
                consume(e);
            }
        };
        const down = (e: PointerEvent) => {
            suppressContextMenu = false;
            if (draft && e.button === 2) {
                cancelOnRightPress(e);
                return;
            }
            const chip = (e.target as Element)?.closest?.<HTMLElement>("[data-risk-price],[data-risk-choice]");
            if (!draft || draft.busy || draft.unknown || e.button !== 0 || (!chip && (e.target as Element)?.closest?.("[data-drawing-ui],[data-order-markers],input,button,select,textarea")))
                return;
            if (modalTracker.isOpen() || !document.hasFocus()) {
                clear();
                return;
            }
            if (draft.template.immediate) {
                if (priceAt(e) == null) return;
                consume(e);
                const proposal = immediatePreview;
                if (proposal && Math.hypot(e.clientX - proposal.x, e.clientY - proposal.y) < 3 && performance.now() <= proposal.expires) {
                    immediatePress = { proposal, id: e.pointerId };
                }
                return;
            }
            if (draft.template.candle) {
                const candle = candleAt(e);
                if (!draft.complete && candle && candle.time === candlePreview?.time) {
                    consume(e);
                    candlePress = { id: e.pointerId, time: candle.time, x: e.clientX, y: e.clientY };
                }
                return;
            }
            const endpointAtChip = (chip?.dataset.riskPrice ?? chip?.dataset.riskChoice) as "buy" | "sell" | undefined;
            const price = endpointAtChip ? draft[endpointAtChip] ?? null : priceAt(e);
            if (price == null)
                return;
            const facade = latest.current.facadeRef.current;
            const selected = (["buy", "sell"] as const).filter(endpoint => draft![endpoint] !== undefined && (endpoint === "buy" || draft!.complete))
                .map(endpoint => ({ endpoint, price: draft![endpoint]! }));
            const pickingAutoStop = draft.template.auto && !draft.complete && draft.buy !== undefined;
            const hits = chip || pickingAutoStop ? [] : nearestPriceLines(selected, e.clientY - host.getBoundingClientRect().top, p => facade?.priceToCoordinate(p) ?? null);
            if (hits.length > 1) {
                consume(e);
                const chooser = rootRef.current?.querySelector<HTMLElement>("[data-risk-chooser]");
                if (chooser) {
                    for (const endpoint of ["buy", "sell"] as const) {
                        const choice = chooser.querySelector(`[data-risk-choice='${endpoint}']`);
                        if (choice) choice.textContent = leg(endpoint);
                        if (choice) choice.textContent = leg(endpoint);
                    }
                    chooser.style.display = "flex";
                    chooser.style.top = `${e.clientY - host.getBoundingClientRect().top}px`;
                }
                latest.current.chooserOpenRef.current = true;
                return;
            }
            if (draft.complete && !chip && !hits.length) return;
            consume(e);
            const editing = !!chip || hits.length === 1;
            let endpoint: "buy" | "sell" = "sell";
            if (editing) {
                endpoint = endpointAtChip ?? hits[0].endpoint;
                const chooser = rootRef.current?.querySelector<HTMLElement>("[data-risk-chooser]"); if (chooser) chooser.style.display = "none";
                latest.current.chooserOpenRef.current = false;
            }
            else if (draft.buy === undefined) {
                endpoint = "buy";
                draft.buy = price;
                draft.buyX = e.clientX - host.getBoundingClientRect().left;
            }
            else {
                draft.sell = price;
                draft.sellX = e.clientX - host.getBoundingClientRect().left;
            }
            hover = e;
            pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, endpoint, moved: false, second: !editing && endpoint === "sell", axis: editing, price: editing ? draft[endpoint]! : price, editing };
            paint();
        };
        const move = (e: PointerEvent) => {
            lastPoint = e;
            if (!draft || draft.busy || draft.unknown)
                return;
            // A second mouse button pressed during a press or drag dispatches pointermove.
            const pressedPointer = pointer ?? candlePress ?? immediatePress;
            if (pressedPointer && e.pointerId === pressedPointer.id && e.button === 2 && (e.buttons & 2)) {
                cancelOnRightPress(e);
                return;
            }
            if (draft.template.immediate) {
                if (hover && (hover.clientX !== e.clientX || hover.clientY !== e.clientY)) {
                    autoDirection = undefined;
                    autoReversed = false;
                }
                if (immediatePress && Math.hypot(e.clientX - immediatePress.proposal.x, e.clientY - immediatePress.proposal.y) >= 3)
                    immediatePress = undefined;
                hover = e;
                schedule();
                return;
            }
            if (draft.template.candle) {
                if (candlePress && candlePress.id === e.pointerId && Math.hypot(e.clientX - candlePress.x, e.clientY - candlePress.y) >= 3)
                    candlePress = undefined;
                hover = e;
                schedule();
                return;
            }
            if (pointer && e.pointerId !== pointer.id)
                return;
            hover = e;
            if (!pointer && (e.target as Element)?.closest?.("[data-drawing-ui],button,input,select,textarea")) { hover = null; cursor(null); schedule(); return; }
            const facade = latest.current.facadeRef.current;
            const raw = pointer?.axis ? facade?.coordinateToPrice((facade.priceToCoordinate(pointer.price) ?? pointer.y - host.getBoundingClientRect().top) + e.clientY - pointer.y) : priceAt(e);
            const price = raw != null && Number.isFinite(raw) && raw > 0 ? snap(raw) : null;
            if (price == null) {
                if (draft.template.auto && !draft.complete && !pointer?.editing) delete draft.sell;
                cursor(null);
                schedule();
                return;
            }
            if (pointer) {
                consume(e);
                if (Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) >= 3)
                    pointer.moved = true;
                const endpoint = pointer.endpoint === "buy" && !draft.complete && !pointer.editing ? "sell" : pointer.endpoint;
                if (pointer.moved) {
                    draft[endpoint] = price;
                    if (!pointer.editing) draft.sellX = e.clientX - host.getBoundingClientRect().left;
                }
            }
            else if (draft.buy !== undefined && !draft.complete) {
                draft.sell = price;
                draft.sellX = e.clientX - host.getBoundingClientRect().left;
            }
            if (!pointer && (!draft.template.auto || draft.complete)) {
                const hits = nearestPriceLines((["buy", "sell"] as const).filter(endpoint => draft![endpoint] !== undefined && (endpoint === "buy" || draft!.complete)).map(endpoint => ({ price: draft![endpoint]! })),
                    e.clientY - host.getBoundingClientRect().top, p => facade?.priceToCoordinate(p) ?? null);
                host.style.cursor = hits.length ? "ns-resize" : "";
                if (draft.complete) host.title = hits.length ? rootRef.current?.querySelector<HTMLButtonElement>(`[data-risk-price='${draft.buy === hits[0].price ? "buy" : "sell"}']`)?.title ?? "" : "";
            }
            schedule();
        };
        const up = (e: PointerEvent) => {
            if (draft?.template.immediate) {
                const press = immediatePress;
                immediatePress = undefined;
                if (!press || press.id !== e.pointerId) return;
                consume(e);
                const p = latest.current;
                if (e.button === 0 && priceAt(e) != null && Math.hypot(e.clientX - press.proposal.x, e.clientY - press.proposal.y) < 3 &&
                    p.linkGroups.matchesOrderContext(p.group, props.symbol, venue, p.stores.exec.status()) &&
                    p.active && document.hasFocus() && !modalTracker.isOpen()) {
                    void submitImmediate(press.proposal.args);
                }
                return;
            }
            if (draft?.template.candle) {
                const press = candlePress;
                if (!press || press.id !== e.pointerId) return;
                candlePress = undefined;
                consume(e);
                if (e.button === 0 && !draft.complete && press.time === candlePreview?.time && candleAt(e)?.time === press.time &&
                    Math.hypot(e.clientX - press.x, e.clientY - press.y) < 3 && draft.maxQty > 0 && !invalid()) {
                    draft.complete = true;
                    void submit();
                }
                return;
            }
            if (!draft || !pointer || pointer.id !== e.pointerId)
                return;
            consume(e);
            const completed = !pointer.editing && (pointer.second || pointer.moved);
            const corrected = pointer.editing && pointer.moved && draft.complete && draft[pointer.endpoint] !== pointer.price;
            if (completed && draft.template.auto) {
                hover = e;
                const stop = priceAt(e);
                if (stop === null) delete draft.sell;
                else {
                    draft.sell = stop;
                    draft.sellX = e.clientX - host.getBoundingClientRect().left;
                }
            }
            if (pointer.editing) hover = null;
            pointer = null;
            if (completed && draft.sell !== undefined && (!draft.template.auto || draft.buy !== draft.sell)) {
                const side = perpetualSide();
                if (draft.template.auto && draft.template.perpetual && side)
                    draft.template.perpetual.side = side;
                draft.stockShort = !draft.template.perpetual && short();
                draft.complete = true;
            }
            draft.maxQty = size(false)?.qty ?? 0;
            paint();
            if ((completed || corrected) && draft.complete && latest.current.config.chartRiskAutoSend)
                void submit();
        };
        const key = (e: KeyboardEvent) => {
            if (!draft || editable() || modalTracker.isOpen())
                return;
            if ((e.target as Element)?.closest?.("[data-risk-cancel]") && (e.key === "Enter" || e.key === " "))
                return;
            const chip = (e.target as Element)?.closest?.<HTMLElement>("[data-risk-price]");
            if (chip && !draft.busy && !draft.unknown && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                consume(e);
                const endpoint = chip.dataset.riskPrice as "buy" | "sell", price = draft[endpoint];
                if (price !== undefined) {
                    const tick = draft.template.perpetual ? Number(contract()?.priceTick) : price >= 1 ? 0.01 : 0.0001;
                    const next = snap(price + (e.key === "ArrowUp" ? 1 : -1) * tick);
                    if (next > 0) draft[endpoint] = next;
                    draft.maxQty = size(false)?.qty ?? 0;
                    paint();
                }
                return;
            }
            if (e.key === "Escape") {
                consume(e);
                clear();
            }
            else if (e.key === "Enter" && !e.repeat && !draft.template.candle && !draft.template.immediate) {
                consume(e);
                void submit();
            }
        };
        const click = (e: MouseEvent) => { if ((e.target as Element)?.closest?.("[data-risk-cancel]")) clear(); };
        const leave = () => { hover = null; candlePress = undefined; immediatePress = undefined; immediatePreview = undefined; cursor(null); schedule(); };
        window.addEventListener(CHART_RISK_ENTRY_EVENT, initiate);
        host.addEventListener("pointerdown", down, true);
        host.addEventListener("contextmenu", contextMenu, true);
        host.addEventListener("pointerleave", leave);
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", up, true);
        window.addEventListener("keydown", key, true);
        window.addEventListener("blur", clear);
        window.addEventListener("pointercancel", clear);
        rootRef.current?.addEventListener("click", click);
        const resize = new ResizeObserver(schedule);
        resize.observe(host);
        props.layoutRef.current = paint;
        let observedPositionQty = positionQty();
        const unsubscribe = latest.current.stores.exec.subscribe(() => {
            if (bingx()) {
                const qty = positionQty();
                if (qty !== observedPositionQty) {
                    observedPositionQty = qty;
                    void warmOpening();
                }
            }
            schedule();
        });
        const unsubscribeTrails = latest.current.stores.exec.subscribeTrails(schedule);
        const timer = setInterval(() => {
            if (!draft) return;
            paint();
            if (draft.template.immediate || draft.template.candle && !draft.complete && candlePreview) void refreshRoutePreview(draft);
        }, 1000);
        queueMicrotask(() => { void warmOpening(); });
        const openingTimer = setInterval(() => { void warmOpening(); }, 3000);
        return () => {
            disposed = true;
            clear();
            if (props.layoutRef.current === paint) props.layoutRef.current = () => {};
            if (frame !== null)
                cancelAnimationFrame(frame);
            clearInterval(timer);
            clearInterval(openingTimer);
            resize.disconnect();
            unsubscribe();
            unsubscribeTrails();
            window.removeEventListener(CHART_RISK_ENTRY_EVENT, initiate);
            host.removeEventListener("pointerdown", down, true);
            host.removeEventListener("contextmenu", contextMenu, true);
            host.removeEventListener("pointerleave", leave);
            window.removeEventListener("pointermove", move, true);
            window.removeEventListener("pointerup", up, true);
            window.removeEventListener("keydown", key, true);
            window.removeEventListener("blur", clear);
            window.removeEventListener("pointercancel", clear);
            rootRef.current?.removeEventListener("click", click);
        };
    }, [props.active, props.group, props.symbol, props.contextKey, props.chartType, props.activeTool, props.config.templates, props.configLoaded, props.layoutRef, venue, hasRisk, push]);
    return <div ref={rootRef} data-testid="chart-risk-entry" style={{ display: "none", position: "absolute", inset: 0, zIndex: 10, pointerEvents: "none" }}>
    <div ref={candleLabelRef} data-risk-candle-label hidden aria-hidden="true" style={{ position: "absolute", left: 0, top: 0,
      width: "max-content", boxSizing: "border-box", padding: "2px 6px", border: "1px solid", borderRadius: 4,
      color: props.chrome.text, background: props.chrome.bg, font: `600 12px/16px ${TV_FONT}`, overflowWrap: "anywhere" }} />
    <div data-order-line data-risk-buy style={{ position: "absolute", left: 0, borderTop: `2px dashed ${props.chrome.up}` }}/>
    <div data-order-line data-risk-sell style={{ position: "absolute", left: 0, borderTop: `2px dashed ${props.chrome.down}` }}/>
    <div data-risk-preview-price aria-hidden="true" style={{ display: "none", position: "absolute", transform: "translateY(-50%)", height: 21,
      boxSizing: "border-box", padding: "0 6px 0 10px", borderRadius: "0 2px 2px 0", color: "#fff",
      font: `12px/21px ${TV_FONT}`, textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", pointerEvents: "none" }} />
    <svg data-risk-arrow aria-hidden="true" style={{ display: "none", position: "absolute", left: 0, top: 0, overflow: "hidden", pointerEvents: "none" }}>
      <path fill="none" stroke={props.chrome.down} strokeWidth={1.5} />
    </svg>
    <div data-risk-readout style={{ display: "none", position: "absolute", color: props.chrome.text, fontFamily: TV_FONT, fontSize: 12, lineHeight: "16px", textShadow: `0 0 2px ${props.chrome.bg}, 0 0 4px ${props.chrome.bg}`, pointerEvents: "none", overflowWrap: "anywhere" }} />
    <div data-risk-chooser role="dialog" aria-label="Choose draft price" style={{ display:"none",position:"absolute",right:70,pointerEvents:"auto",background:props.chrome.bg,border:`1px solid ${props.chrome.muted}`,padding:4,gap:4 }}>
      <button type="button" data-risk-choice="buy">BUY</button><button type="button" data-risk-choice="sell">SELL</button>
    </div>
    {(["buy", "sell"] as const).map(endpoint => <div key={endpoint} data-risk-chip={endpoint} data-drawing-ui style={{ display:"none",opacity:0,position:"absolute",right:0,transform:"translateY(-50%)",height:20,boxSizing:"border-box",border:`1px solid ${endpoint === "buy" ? props.chrome.up : props.chrome.down}`,borderRadius:3,background:"#0c1017",color:endpoint === "buy" ? props.chrome.up : props.chrome.down,pointerEvents:"auto",font:"600 10px ui-monospace,monospace",whiteSpace:"nowrap" }}>
      <button type="button" data-risk-price={endpoint} style={{border:0,background:"transparent",color:"inherit",font:"inherit",padding:"0 5px",cursor:"ns-resize"}} />
      <button type="button" data-risk-cancel aria-label="Discard risk setup" title="Discard both draft prices" style={{border:0,borderLeft:"1px solid currentColor",background:"transparent",color:"inherit",font:"bold 12px system-ui",padding:"0 5px",cursor:"pointer"}}>×</button>
    </div>)}
    <div data-risk-bar aria-live="polite" style={{ position: "absolute", left: 44, transform: "translateY(-100%)", color: props.chrome.text, fontFamily: TV_FONT, fontSize: 11, lineHeight: "14px", textShadow: `0 0 2px ${props.chrome.bg}, 0 0 4px ${props.chrome.bg}`, pointerEvents: "none", overflowWrap: "anywhere" }}>
      <div data-risk-detail style={{ whiteSpace: "pre-wrap" }}/>
      <div data-risk-status />
    </div>
  </div>;
}
