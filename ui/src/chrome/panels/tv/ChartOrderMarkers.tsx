import { formatStockChartPrice } from "../../../render/format";
import { formatExecutionQuantity } from "../../exec/sizing";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import type { AckMsg, Order, ReplaceOrderArgs, TrailConfig } from "../../../wire/contract";
import {TrailEditor} from "../../exec/TrailEditor";
import {trailDetails,trailError,trailModeLabel} from "../../exec/trailing";
import type { ChartApiFacade } from "../../../render/chart/ChartApiFacade";
import { chartOrderMarkers, markerId, markerSide, nearestPriceLines, orderActionPending, orderMarkerChipYs, snapOrderMarkerPrice, type ChartOrderMarker } from "../../../render/chart/orderMarkers";
import type { OrderConfig, PlaceOrderTemplate } from "../../exec/actionTemplate";
import { chartBindingForModifiers, chartConditionalTemplate } from "../../exec/resolveChartConditionalOrder";
import type { Tool } from "../../../render/chart/drawings/interaction";
import {riskEntrySize} from "../../exec/riskEntry";
import { perpetualRiskSize, perpetualTick, wholePositionCloseStatus } from "../../exec/perpetual";
import {resolveLimitCushionPrice} from "../../exec/priceSource";
import type { TvChrome } from "../../../render/chart/tvTheme";
import { Dialog } from "../../controls/Dialog";
import { Button } from "../../controls/Button";
import { attachOrderPillLayer } from "./orderPillLayer";
import type {ExecStore} from "../../../data/ExecStore";
import type {QuoteStore} from "../../../data/QuoteStore";

type Pending = { kind: "replace" | "cancel"; price?: number; stop: boolean; confirmedPrice?: number; outcome: "requested" | "unknown" };
type Drag = { id: string; pointerId: number; marker: ChartOrderMarker; startX: number; startY: number; startPrice: number; price: number; moved: boolean; entryPhase:string; previewQty:number };

interface Props {
  execStore?:ExecStore;
  quoteStore?:QuoteStore;
  chrome: TvChrome;
  availableCash?: number;
  buyingPower?: number;
  orders: Iterable<Order>;
  venue: string;
  symbol: string;
  pinned: boolean;
  sendCommand(name: string, args: unknown): Promise<AckMsg>;
  hostRef: MutableRefObject<HTMLDivElement | null>;
  facadeRef: MutableRefObject<ChartApiFacade | null>;
  rightAxisWidth: number;
  layoutRef: MutableRefObject<() => void>;
  chooserOpenRef: MutableRefObject<boolean>;
  config?: OrderConfig;
  activeTool?: Tool;
}

interface Group { key: string; price: number; kind: ChartOrderMarker["kind"]; markers: ChartOrderMarker[]; pending?: Pending }

const budgetPercent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });

function budgetWarningText(overBudget: number): string {
  if (!overBudget) return "";
  const percent = overBudget < 0.01 ? "less than 1%" : budgetPercent.format(overBudget);
  return `Estimated risk ${percent} above budget`;
}

function paintPriceLabel(label: HTMLElement, priceText: string, details: string, warning: string) {
  const price = label.querySelector("[data-order-price-text]");
  if (price) price.textContent = priceText;
  const icon = label.querySelector<HTMLElement>("[data-order-budget-warning]");
  if (icon) icon.style.display = warning ? "inline-block" : "none";
  label.title = warning ? `${details}\n${warning}` : details;
  if (warning) label.setAttribute("aria-description", warning);
  else label.removeAttribute("aria-description");
}

function priceText(price: number, symbol: string): string {
  return symbol.startsWith("US.") ? formatStockChartPrice(price) : price.toFixed(price < 1 ? 4 : 2);
}
function markerPriceText(marker: ChartOrderMarker, price: number): string {
  return marker.order.symbol.startsWith("PERP.") ? String(price) : priceText(price, marker.order.symbol);
}
function markerLabel(marker: ChartOrderMarker, price: number): string {
  const label = markerPriceText(marker, price);
  if (marker.kind === "market") return `${label} · MKT`;
  return marker.kind === "pending-protection" ? `${label} · ${markerSide(marker)} PENDING` : label;
}
function orderTitle(marker: ChartOrderMarker): string {
  if (marker.kind === "pending-protection") return `${markerSide(marker)} pending protective stop`;
  if (marker.kind === "market") return `${marker.order.side} MARKET · ${marker.phase} · trigger`;
  if(marker.order.held?.trail && marker.kind!=="limit")return `${marker.order.side} ${trailModeLabel(marker.order)} TRAIL · ${marker.phase}`;
  if (marker.kind === "stop") return `${marker.order.side} ${marker.order.leavesQty} ${marker.order.wholePositionProtection ? "lots · Whole-position stop" : "contract stop"} · ${wholePositionCloseStatus(marker.order) ?? marker.phase}`;
  const type = marker.order.type === "LIMIT_IF_TOUCHED" ? "LIT" : marker.kind === "limit" ? "LIMIT" : "STOP-LIMIT";
  return `${marker.order.side} ${marker.order.leavesQty.toLocaleString("en-US")} ${type}${marker.order.riskEntry ? ` · Risk Entry ${marker.phase}` : marker.order.riskEntryId ? ` · Linked Protection ${marker.phase}` : ""}`;
}

export function ChartOrderMarkers(props: Props): JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pillLayer = useRef<ReturnType<typeof attachOrderPillLayer> | null>(null);
  useEffect(() => {
    if (!props.hostRef.current || !rootRef.current) return;
    const owner = attachOrderPillLayer(props.hostRef.current, rootRef.current);
    pillLayer.current = owner;
    return () => { owner.dispose(); pillLayer.current = null; };
  }, [props.hostRef]);
  const orders=useMemo(()=>Array.from(props.orders),[props.orders]);
  const markers = useMemo(() => chartOrderMarkers(orders, props.venue, props.symbol, props.pinned),
    [orders, props.venue, props.symbol, props.pinned]);
  const [pending, setPending] = useState<Map<string, Pending>>(() => new Map());
  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const marker of markers) {
      const action = orderActionPending(marker) ?? pending.get(markerId(marker));
      const waiting = action?.kind === "replace" && action.price !== marker.price ? action : undefined;
      const price = waiting ? waiting.price! : marker.price;
      const groupPrice = marker.order.symbol.startsWith("PERP.") ? price : price.toFixed(4);
      const key = `${markerSide(marker)}:${marker.kind}:${groupPrice}${marker.triggeredStop ? ":triggered-stop" : ""}${marker.order.held?.trail?`:trail:${markerId(marker)}`:""}${waiting ? `:pending:${markerId(marker)}` : ""}`;
      const group = map.get(key) ?? { key, kind: marker.kind, price, markers: [], ...(waiting ? { pending: waiting } : {}) };
      group.markers.push(waiting ? { ...marker, price, draggable: false } : marker); map.set(key, group);
    }
    return [...map.values()];
  }, [markers, pending]);
  const latest = useRef(props);
  latest.current = {...props,orders};
  const drag = useRef<Drag | null>(null);
  const [chooser, setChooser] = useState<string | null>(null);
  const [lineChooser, setLineChooser] = useState<string[] | null>(null);
  const chooserLatest = useRef(false); chooserLatest.current = chooser !== null || lineChooser !== null;
  props.chooserOpenRef.current = chooserLatest.current;
  const groupsLatest = useRef(groups); groupsLatest.current = groups;
  const contractFor = (marker: ChartOrderMarker) => latest.current.quoteStore?.get(marker.order.symbol)?.contract;
  const snapMarker = (marker: ChartOrderMarker, price: number) => {
    if (!marker.order.symbol.startsWith("PERP.")) return snapOrderMarkerPrice(price);
    const contract = contractFor(marker);
    return contract ? perpetualTick(price, contract) : 0;
  };
  const [notice, setNotice] = useState({ text:"" });
  const announcement = notice.text;
  const setAnnouncement = (text:string) => setNotice({ text });
  useEffect(() => {
    if (!notice.text) return;
    const timer = setTimeout(() => setNotice({ text:"" }), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => { setNotice({ text:"" }); }, [props.symbol, props.venue]);
  const [trailEdit,setTrailEdit]=useState<{order:Order;config:TrailConfig}|null>(null);
  const [trailBusy,setTrailBusy]=useState(false);
  const openTrail=(o:Order)=>{
    o=props.execStore?.liveOrder(o.id)??o;
    if(o.held?.trail)setTrailEdit({order:o,config:o.held.trail.config});
  };
  const applyTrail=async()=>{
    if(!trailEdit || trailBusy)return;
    const error=trailError(trailEdit.config);if(error){setAnnouncement(`Trail rejected: ${error}`);return;}
    const {order,config}=trailEdit;setTrailBusy(true);
    try {
      const ack=await props.sendCommand("EditTrail",{venue:order.venue,orderId:order.id,expectedHeldPhase:order.held!.phase,expectedStop:order.stopPrice,config});
      if(ack.ambiguous){setAnnouncement("Trail outcome unknown; verify Orders.");setTrailEdit(null);}
      else if(ack.status!=="accepted")setAnnouncement(`Trail rejected: ${ack.reason??"unknown reason"}`);
      else {setAnnouncement("Trail updated.");setTrailEdit(null);}
    }catch{setAnnouncement("Trail outcome unknown; verify Orders.");setTrailEdit(null);}finally{setTrailBusy(false);}
  };
  const trailActions=(o:Order)=> <>
    {o.held?.trail && !o.held.trail.retired && !o.held.trail.triggered && ["WAITING","ARMED"].includes(o.held.phase) && <button type="button" aria-label="Edit trail" onClick={()=>openTrail(o)}>Edit</button>}
    {o.held?.trail && !o.held.trail.retired && o.held.phase==="PAUSED" && <button type="button" aria-label="Resume trail" onClick={()=>void props.sendCommand("ResumeHeldOrder",{venue:o.venue,orderId:o.id}).then(a=>setAnnouncement(a.status==="accepted"?"Trail resumed; waiting for fresh data.":`Resume rejected: ${a.reason??"unknown"}`))}>Resume</button>}
  </>;

  const riskProposal=(marker:ChartOrderMarker,price:number):{detail:string;qty:number;plannedQty?:number;overBudget?:number;limit?:number}=>{
    const { order } = marker;
    if (marker.kind === "market") return {detail:"", qty:order.leavesQty};
    if (order.perpetualRisk && order.pendingProtectionPrice && !order.held?.childClientId) {
      const terms = order.perpetualRisk;
      const protection = marker.kind === "pending-protection";
      const contract = latest.current.quoteStore?.get(order.symbol)?.contract;
      const estimate = perpetualRiskSize({
        mode: "Dollar", value: terms.budget, buyCushion: terms.entryCushion,
        perpetual: { side: order.side === "SHORT" ? "SHORT" : "BUY", leverage: terms.leverage,
          ...(terms.autoLeverage && !terms.wholePosition ? { leverageCap: terms.leverage } : {}) },
      }, contract && terms.autoLeverage && !terms.wholePosition ? { ...contract, minLeverage: Math.max(contract.minLeverage, terms.leverage) } : contract,
      protection ? order.stopPrice : price, protection ? price : order.pendingProtectionPrice, latest.current.availableCash ?? 0,
      terms.openingMaxQty);
      const currency = latest.current.execStore?.accounts().find(a => a.venue === order.venue)?.currency ?? "USDT";
      return estimate?.qty ? {
        detail: `${estimate.qty} planned ${terms.wholePosition ? "lots" : "contracts"} · Est. risk ${estimate.risk.toFixed(2)} ${currency}`,
        qty: estimate.qty, limit: estimate.buyLimit,
      } : { detail: "Choose a loss-side stop and a price that supports the minimum size.", qty: 0 };
    }
    const all=Array.from(latest.current.orders);
    const entry=marker.order.riskEntry ? marker.order : all.find(o=>o.id===marker.order.riskEntryId);
    const risk=entry?.riskEntry,stop=risk && all.find(o=>o.id===risk.stopId);
    if(!entry || !risk || !stop)return {detail:"",qty:0};
    const trigger=marker.kind!=="limit";
    const isEntry = marker.order.id === entry.id;
    const short = entry.side === "SHORT";
    const cushion=isEntry?risk.buyCushion:risk.sellCushion;
    const limit=trigger && !cushion.bookLevel ? resolveLimitCushionPrice(marker.order.side,price,cushion.value,cushion.unit === "%"?"%":"$") : price;
    if(!isEntry && all.some(o=>o.riskEntry?.sharedEntryId===entry.id))
      return {qty:stop.leavesQty,plannedQty:stop.qty,limit,detail:`${formatExecutionQuantity(stop.leavesQty)} shares · Shared protection`};
    const sellTrigger=risk.sharedEntryId?(short ? Math.min : Math.max)(stop.stopPrice,risk.addStopPrice??stop.stopPrice):marker.order.id!==entry.id && trigger?price:stop.stopPrice;
    const locked=!!entry.held?.childClientId;
    const stopDistance = !locked && trigger && (risk.entryStopDistancePct !== undefined || risk.protectionStopDistancePct !== undefined);
    const entryTrigger = isEntry && trigger ? price : entry.stopPrice;
    if (stopDistance && (short ? entryTrigger >= sellTrigger : entryTrigger <= sellTrigger)) {
      return {qty:0,plannedQty:entry.qty,limit,detail:"Choose a protective stop on the loss side of the entry."};
    }
    const sized=riskEntrySize({kind:"risk",id:entry.id,label:"Risk",mode:risk.mode === "CashPct" ? "CashPct" : risk.mode === "BuyingPowerPct" ? "BuyingPowerPct" : "Dollar",value:risk.budget,buyCushion:risk.buyCushion,sellCushion:risk.sellCushion,
      ...(stopDistance ? {entryStopDistancePct:risk.entryStopDistancePct,protectionStopDistancePct:risk.protectionStopDistancePct} : {})},
      entryTrigger,sellTrigger,latest.current.availableCash ?? 0,latest.current.buyingPower ?? 0,risk.budget,short,undefined,risk.fractional);
    const filledProtection = locked && !isEntry && entry.executedQty > 0;
    let qty = sized.qty;
    if (filledProtection) {
      qty = all.find(o => o.id === order.id)?.leavesQty ?? order.leavesQty;
    } else if (locked) {
      qty = entry.qty;
    } else if (risk.sharedEntryId && stopDistance) {
      qty = Math.min(entry.qty, qty);
    }
    if (stopDistance) {
      const money = (amount:number) => amount.toLocaleString("en-US", {style:"currency",currency:"USD"});
      return {qty,plannedQty:entry.qty,limit:isEntry?sized.buyLimit:sized.sellLimit,
        detail:`${formatExecutionQuantity(qty)} shares · Entry limit ${formatStockChartPrice(sized.buyLimit)} · Protection limit ${formatStockChartPrice(sized.sellLimit)} · Est. risk ${money(qty * Math.abs(sized.buyLimit-sized.sellLimit))} · Loss at drawn prices ${money(qty * sized.gap)}`};
    }
    let overBudget = 0;
    if (filledProtection && entry.avgFillPrice > 0 && risk.budget > 0) {
      const trail = trigger ? order.held?.trail : undefined;
      const exit = trail ? (trail.config.pricing === "QUOTE" ? price : trail.limit) : limit;
      const loss = qty * Math.max(0, short ? exit - entry.avgFillPrice : entry.avgFillPrice - exit);
      if (exit > 0 && loss > risk.budget + 0.005) overBudget = (loss - risk.budget) / risk.budget;
    }
    return {qty,plannedQty:entry.qty,limit,overBudget,detail:`${qty} shares`};
  };
  const groupBudgetWarning = (group: Group) => budgetWarningText(Math.max(0, ...group.markers
    .filter(marker => marker.order.riskEntryId)
    .map(marker => riskProposal(marker, marker.price).overBudget ?? 0)));
  const sideText = (marker: ChartOrderMarker) => markerSide(marker) === "BUY" || markerSide(marker) === "COVER" ? "B" : "S";
  const tooltip = (marker: ChartOrderMarker, price = marker.price, proposed = false) => {
    if (marker.kind === "market") {
      return `${marker.order.side} MARKET · ${formatExecutionQuantity(marker.order.leavesQty)} shares remaining\nTrigger price ${markerPriceText(marker, price)} · ${marker.phase}`;
    }
    const riskOwner = marker.order.riskEntry ?? orders.find(o => o.id === marker.order.riskEntryId)?.riskEntry;
    const regularMarket = marker.kind === "stop-limit" && riskOwner?.marketOnTriggerRth;
    if (marker.order.held?.trail && marker.kind !== "limit") {
      return trailDetails(marker.order) + (regularMarket ? "\nMarket in regular hours · Limit in extended hours" : "");
    }
    const risk = riskProposal(marker, price);
    if (marker.kind === "pending-protection") {
      const terms = marker.order.perpetualRisk;
      const behavior = terms?.sharedStopId ? "Updates shared stop on first confirmed fill" :
        terms?.wholePosition ? "Whole-position stop · Held by eTape" : "Fair price · Activates for confirmed fills";
      return `${orderTitle(marker)} at ${markerPriceText(marker, price)}\n${proposed ? risk.detail : `${marker.order.qty} planned ${terms?.wholePosition ? "lots" : "contracts"}`}\n${behavior}`;
    }
    if (marker.kind === "stop") {
      const close = marker.order.wholePositionProtection
        ? `${marker.order.leavesQty} lots · mark price ${markerPriceText(marker, price)}\nWhole-position market close · Held by eTape`
        : `${marker.order.leavesQty} contracts · fair price ${markerPriceText(marker, price)}\nReduce-only market close`;
      return `${marker.order.side} ${close} · ${wholePositionCloseStatus(marker.order) ?? marker.phase}${marker.order.held?.pausedReason ? ` · ${marker.order.held.pausedReason}` : ""}`;
    }
    const quantity = marker.order.deferredPositionPct !== undefined && marker.kind !== "limit"
      ? `${marker.order.deferredPositionPct}% position · shares determined on trigger`
      : (proposed && risk.detail) || (marker.order.riskEntryId && !marker.order.leavesQty)
        ? `${(proposed ? risk.qty : risk.plannedQty ?? 0).toLocaleString("en-US")} planned shares`
        : `${marker.order.leavesQty.toLocaleString("en-US")} ${marker.order.perpetualRisk?.wholePosition ? "lots" : marker.order.symbol.startsWith("PERP.") ? "contracts" : "shares"}`;
    const limit = risk.limit ?? (marker.kind === "limit" ? price : marker.order.limitPrice);
    const type = regularMarket ? "STOP · Market in regular hours" : marker.kind === "limit" ? "LIMIT" : marker.kind === "limit-if-touched" ? "LIT" : "STOP-LIMIT";
    const limitLabel = regularMarket ? "extended-hours limit" : "limit";
    const add=marker.order.riskEntry?.sharedEntryId && !marker.order.riskEntry.stopApplied?`\nShared stop ${priceText(marker.order.riskEntry.addStopPrice??0, marker.order.symbol)} or higher on first fill`:"";
    const held = marker.order.held;
    const bookLevel = held?.bookPrice?.level ?? held?.trail?.config.bookLevel;
    const priceDetail = bookLevel && !held?.childClientId
      ? "Book level " + bookLevel + " at trigger"
      : limitLabel + " " + markerPriceText(marker, limit);
    const depthFeedback = held?.bookPriceReason ? "\n" + held.bookPriceReason : "";
    const phase = `${marker.phase || marker.order.status}${held?.pausedReason ? ` · ${held.pausedReason}` : ""}`;
    return `${quantity}\n${marker.order.side} ${type} · ${priceDetail}\n${held && marker.kind !== "limit" ? "Held by eTape · " : ""}${marker.order.riskEntry ? "Risk Entry · " : marker.order.riskEntryId ? "Linked Protection · " : ""}${phase}${add}${depthFeedback}`;
  };

  const groupTooltip = (group: Group, warning: string) => group.markers.map(marker => {
    const details = tooltip(marker, marker.price, !!group.pending);
    const markerWarning = group.markers.length === 1 ? warning
      : marker.order.riskEntryId ? budgetWarningText(riskProposal(marker, marker.price).overBudget ?? 0) : "";
    return markerWarning ? `${details}\n${markerWarning}` : details;
  }).join("\n\n");

  const layout = () => {
    const host = latest.current.hostRef.current;
    const facade = latest.current.facadeRef.current;
    if (!host || !facade) return;
    for(const el of host.querySelectorAll<HTMLElement>("[data-order-group]")) {
      const id=el.dataset.orderIds;
      const live=id ? latest.current.execStore?.liveOrder(id):undefined;
      if(!live?.held?.trail || live.held.childClientId || live.held.trail.retired)continue;
      el.dataset.price=String(live.stopPrice);
      const label=el.querySelector<HTMLButtonElement>("[data-order-price]");
      const group = groupsLatest.current.find(group => group.markers.length === 1 && markerId(group.markers[0]) === id);
      if (label && group) {
        const marker = { ...group.markers[0], order: live, price: live.stopPrice };
        const warning = live.riskEntryId ? budgetWarningText(riskProposal(marker, marker.price).overBudget ?? 0) : "";
        paintPriceLabel(label, `${priceText(live.stopPrice, live.symbol)} ${trailModeLabel(live)} ${live.held.phase}`, tooltip(marker), warning);
        label.setAttribute("aria-label", `${live.side} trail at ${priceText(live.stopPrice, live.symbol)}; edit parameters`);
      }
    }
    groupsLatest.current=groupsLatest.current.map(group=>{
      if(group.markers.length!==1 || !group.markers[0].order.held?.trail || group.kind==="limit" || group.kind==="market")return group;
      const live=latest.current.execStore?.liveOrder(group.markers[0].order.id);
      return live?{...group,price:live.stopPrice,markers:[{...group.markers[0],order:live,price:live.stopPrice}]}:group;
    });
    const paneHeight = facade.paneHeights?.()[0] ?? host.getBoundingClientRect().height;
    const rows = [...host.querySelectorAll<HTMLElement>("[data-order-group]")].filter(el => {
      const y = facade.priceToCoordinate(Number(el.dataset.proposedPrice ?? el.dataset.price));
      const visible = y != null && Number.isFinite(y) && y >= 0 && y <= paneHeight;
      el.style.display = visible ? "block" : "none";
      return visible;
    });
    const ys = rows.map(el => facade.priceToCoordinate(Number(el.dataset.price)) ?? -10000);
    const chipYs = orderMarkerChipYs(ys, paneHeight);
    for (const [index, el] of rows.entries()) {
      if (drag.current && el.dataset.orderIds?.split(",").includes(drag.current.id)) continue;
      const price = Number(el.dataset.price);
      const y = facade.priceToCoordinate(price);
      if (y != null && Number.isFinite(y)) el.style.top = `${Math.round(y)}px`;
      const chip = el.querySelector<HTMLElement>("[data-order-chip]");
      if (chip && y != null) chip.style.top = `${Math.round(chipYs[index] - y - 10)}px`;
      const confirmedLine = el.querySelector<HTMLElement>("[data-order-confirmed-line]");
      if (confirmedLine) {
        const confirmedY = facade.priceToCoordinate(Number(el.dataset.confirmedPrice));
        confirmedLine.style.top = confirmedY != null && Number.isFinite(confirmedY) && y != null ? `${Math.round(confirmedY - y)}px` : "-10000px";
      }
    }
    pillLayer.current?.sync();
  };

  useEffect(()=>{
    let frame:number|undefined;
    const off=props.execStore?.subscribeTrails(()=>{if(frame===undefined)frame=requestAnimationFrame(()=>{frame=undefined;layout();});});
    return()=>{off?.();if(frame!==undefined)cancelAnimationFrame(frame);};
  },[props.execStore]);

  useEffect(() => {
    props.layoutRef.current = layout;
    layout();
    return () => { if (props.layoutRef.current === layout) props.layoutRef.current = () => {}; };
  });

  useEffect(() => {
    setPending((current) => {
      const next = new Map(current);
      for (const [id, action] of next) {
        const marker = markers.find((m) => markerId(m) === id);
        if (!marker) { next.delete(id); continue; }
        if (action.kind === "replace" && action.price === (marker.kind === "pending-protection" ? marker.order.pendingProtectionPrice : action.stop ? marker.order.stopPrice : marker.order.limitPrice)) next.delete(id);
        if (action.kind === "cancel" && marker.order.status !== "SUBMITTED" && marker.order.status !== "ACCEPTED" && marker.order.status !== "PARTIALLY_FILLED") next.delete(id);
      }
      return next.size === current.size ? current : next;
    });
    requestAnimationFrame(layout);
  }, [markers]);

  const paintProposal = (id: string, price: number, highlight: boolean) => {
    const host = latest.current.hostRef.current;
    const facade = latest.current.facadeRef.current;
    const row = [...(host?.querySelectorAll<HTMLElement>("[data-order-group]") ?? [])]
      .find((el) => el.dataset.orderIds?.split(",").includes(id));
    if (!row || !facade) return;
    const y = facade.priceToCoordinate(price);
    if (y != null && Number.isFinite(y)) row.style.top = `${Math.round(y)}px`;
    const confirmedLine = row.querySelector<HTMLElement>("[data-order-confirmed-line]");
    const confirmedPrice = drag.current?.startPrice ?? Number(row.dataset.price);
    const confirmedY = facade.priceToCoordinate(confirmedPrice);
    if (confirmedLine && confirmedY != null && Number.isFinite(confirmedY)) {
      confirmedLine.style.display = "block"; confirmedLine.style.top = `${Math.round(confirmedY - (y ?? confirmedY))}px`;
    }
    row.dataset.proposedPrice = String(price);
    const color = highlight ? "#fff29a" : "transparent";
    const chip = row.querySelector<HTMLElement>("[data-order-price]");
    if (chip && drag.current) {
      const group = groupsLatest.current.find(group => group.markers.some(item => markerId(item) === id));
      const marker = group?.markers.find(item => markerId(item) === id) ?? drag.current.marker;
      const proposal = riskProposal(marker, price);
      if (!highlight && group && group.markers.length > 1) {
        const labelText = `${markerLabel(group.markers[0], group.price)} (${group.markers.length})`;
        const warning = groupBudgetWarning(group);
        paintPriceLabel(chip, labelText, groupTooltip(group, warning), warning);
      } else {
        paintPriceLabel(chip, markerLabel(marker, price), tooltip(marker, price, highlight), budgetWarningText(proposal.overBudget ?? 0));
      }
      chip.style.borderColor = color;
    }
    pillLayer.current?.sync();
  };

  useEffect(() => {
    const current = drag.current;
    if (current?.moved) paintProposal(current.id, current.price, true);
  });

  const cancelDrag = () => {
    const current = drag.current;
    if (!current) return;
    paintProposal(current.id, current.startPrice, false);
    const host = latest.current.hostRef.current;
    const row = [...(host?.querySelectorAll<HTMLElement>("[data-order-group]") ?? [])]
      .find((el) => el.dataset.orderIds?.split(",").includes(current.id));
    if (row) { delete row.dataset.proposedPrice; row.querySelector<HTMLElement>("[data-order-price]")?.style.removeProperty("border-color");
      const confirmed = row.querySelector<HTMLElement>("[data-order-confirmed-line]"); if (confirmed) confirmed.style.display = "none"; }
    drag.current = null;
    pillLayer.current?.drag(null);
    pillLayer.current?.sync();
    const hostMode = latest.current.hostRef.current;
    if (hostMode?.dataset.orderEntryMode === "order-drag") { delete hostMode.dataset.orderEntryMode; hostMode.style.cursor = ""; hostMode.title = ""; latest.current.facadeRef.current?.setOrderCrosshair?.(null); latest.current.facadeRef.current?.setPanZoomEnabled?.(!latest.current.activeTool || latest.current.activeTool === "select"); }
    setAnnouncement("Price change canceled.");
  };

  const sendReplace = async (marker: ChartOrderMarker, price: number, observedEntryPhase?:string,approvedQty?:number) => {
    const id = markerId(marker);
    const perpetual = marker.order.symbol.startsWith("PERP.");
    const stop = marker.kind !== "limit";
    const entry=marker.order.riskEntry ? marker.order : Array.from(latest.current.orders).find(o=>o.id===marker.order.riskEntryId);
    const proposal=riskProposal(marker,price);
    const waitingRisk=!!marker.order.perpetualRisk ||
      (!!entry?.riskEntry && (observedEntryPhase ?? (entry.held?.childClientId?"ACTIVATED":"WAITING"))==="WAITING");
    if(waitingRisk && !(approvedQty ?? proposal.qty)){
      setAnnouncement(perpetual ? `Modify rejected: ${proposal.detail}` : "Risk preview unavailable or zero shares; no modification sent.");return;
    }
    const args: ReplaceOrderArgs = {
      venue: marker.order.venue, orderId: marker.order.id,
      qty: waitingRisk ? approvedQty ?? proposal.qty : 0, // waiting pairs cap the approved preview; activated orders preserve quantity.
      limitPrice: stop ? marker.order.limitPrice : price,
      stopPrice: stop ? price : marker.order.stopPrice,
      ...((marker.order.riskEntry || marker.order.riskEntryId) ? {expectedHeldPhase:marker.phase,expectedRiskEntryPhase:observedEntryPhase ?? (entry?.held?.childClientId?"ACTIVATED":"WAITING")} : {}),
      ...(perpetual ? { expectedHeldPhase: marker.phase, expectedStopPrice: marker.order.stopPrice,
        ...(marker.order.pendingProtectionPrice ? { expectedProtectionPrice: marker.order.pendingProtectionPrice } : {}),
        ...(marker.kind === "pending-protection" ? { pendingProtection: true } : {}) } : {}),
    };
    setPending((current) => new Map(current).set(id, { kind: "replace", price, confirmedPrice: marker.price, stop, outcome: "requested" }));
    setAnnouncement(`Modify requested at ${markerPriceText(marker, price)}.${proposal.detail ? ` ${proposal.detail}`:""}`);
    try {
      const ack = await latest.current.sendCommand("ReplaceOrder", args);
      if (ack.ambiguous) {
        setPending((current) => new Map(current).set(id, { kind: "replace", price, confirmedPrice: marker.price, stop, outcome: "unknown" }));
        setAnnouncement("Modify outcome unknown. Verify the order before another change.");
      } else if (ack.status !== "accepted") {
        setPending((current) => { const next = new Map(current); next.delete(id); return next; });
        setAnnouncement(`Modify rejected: ${ack.reason ?? "unknown reason"}.`);
      }
    } catch {
      setPending((current) => new Map(current).set(id, { kind: "replace", price, confirmedPrice: marker.price, stop, outcome: "unknown" }));
      setAnnouncement("Modify outcome unknown. Verify the order before another change.");
    }
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement> | PointerEvent, marker: ChartOrderMarker) => {
    if (!marker.draggable || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    drag.current = { id: markerId(marker), pointerId: event.pointerId, marker, startX: event.clientX, startY: event.clientY,
      startPrice: marker.price, price: marker.price, moved: false,
      entryPhase:(marker.order.riskEntry ? marker.order : Array.from(latest.current.orders).find(o=>o.id===marker.order.riskEntryId))?.held?.childClientId?"ACTIVATED":"WAITING",previewQty:riskProposal(marker,marker.price).qty };
    const row = [...(latest.current.hostRef.current?.querySelectorAll<HTMLElement>("[data-order-group]") ?? [])]
      .find((el) => el.dataset.orderIds?.split(",").includes(markerId(marker)));
    pillLayer.current?.drag(row?.querySelector<HTMLElement>("[data-order-chip]") ?? null);
    const confirmedLine = row?.querySelector<HTMLElement>("[data-order-confirmed-line]");
    const confirmedY = latest.current.facadeRef.current?.priceToCoordinate(marker.price);
    if (confirmedLine && confirmedY != null && Number.isFinite(confirmedY)) {
      confirmedLine.style.display = "block"; confirmedLine.style.top = "0px";
    }
    const host = latest.current.hostRef.current;
    if (host) { host.dataset.orderEntryMode = "order-drag"; host.style.cursor = "ns-resize"; host.title = tooltip(marker); }
    latest.current.facadeRef.current?.setOrderCrosshair?.(sideText(marker) === "B" ? latest.current.chrome.up : latest.current.chrome.down);
    latest.current.facadeRef.current?.setPanZoomEnabled?.(false);
    try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch { /* window listeners cover browsers without capture */ }
  };

  useEffect(() => {
    const closeChooser = () => { setChooser(null); setLineChooser(null); };
    const lineHits = (event: PointerEvent) => {
      const p = latest.current, host = p.hostRef.current, facade = p.facadeRef.current;
      if (!host || !facade || (p.activeTool && p.activeTool !== "select") || host.dataset.riskEntryActive || chooserLatest.current
        || host.dataset.orderEntryMode === "gesture" || (event.target as Element)?.closest?.("[data-drawing-ui],button,input,select,textarea,[contenteditable='true']")) return [];
      const binding = chartBindingForModifiers(event);
      if (binding && p.config && chartConditionalTemplate(p.config.templates.filter((t): t is PlaceOrderTemplate => t.kind === "place"), binding)) return [];
      const rect = host.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
      const height = facade.paneHeights?.()[0] ?? rect.height;
      if (x < 0 || x >= rect.width - p.rightAxisWidth || y < 0 || y >= height) return [];
      return nearestPriceLines(groupsLatest.current.flatMap(group => group.markers), y, price => facade.priceToCoordinate(price));
    };
    const onLineDown = (event: PointerEvent) => {
      if (event.button !== 0 || drag.current || !document.hasFocus()) return;
      const hits = lineHits(event);
      if (!hits.length) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (hits.length > 1) { setLineChooser(hits.map(markerId)); return; }
      startDrag(event, hits[0]);
    };
    const onLineHover = (event: PointerEvent) => {
      if (drag.current) return;
      const host = latest.current.hostRef.current;
      if (!host) return;
      const hits = lineHits(event);
      if (host.dataset.orderEntryMode && host.dataset.orderEntryMode !== "order-hover") return;
      if (hits.length) {
        host.dataset.orderEntryMode = "order-hover";
        host.style.cursor = hits.some(marker => marker.draggable) ? "ns-resize" : "";
        host.title = hits.map(marker => tooltip(marker)).join("\n\n");
      } else if (host.dataset.orderEntryMode === "order-hover") {
        delete host.dataset.orderEntryMode; host.style.cursor = ""; host.title = "";
      }
    };
    const leave = () => {
      const host = latest.current.hostRef.current;
      if (host?.dataset.orderEntryMode === "order-hover") { delete host.dataset.orderEntryMode; host.style.cursor = ""; host.title = ""; }
    };
    const onMove = (event: PointerEvent) => {
      const current = drag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (!current.moved && distance < 3) return;
      const host = latest.current.hostRef.current;
      const rect = host?.getBoundingClientRect();
      const facade = latest.current.facadeRef.current;
      const startY = facade?.priceToCoordinate(current.startPrice);
      const raw = rect && facade?.coordinateToPrice((startY ?? current.startY - rect.top) + event.clientY - current.startY);
      if (raw == null || !Number.isFinite(raw) || raw <= 0) return;
      const price = snapMarker(current.marker, raw);
      if (price <= 0) return;
      current.moved = true; current.price = price;
      current.previewQty = riskProposal(current.marker, current.price).qty;
      paintProposal(current.id, current.price, true);
      if (host) host.title = tooltip(current.marker, current.price, true);
    };
    const onUp = (event: PointerEvent) => {
      const current = drag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const approvedQty = current.previewQty;
      paintProposal(current.id, current.startPrice, false);
      drag.current = null;
      pillLayer.current?.drag(null);
      const host = latest.current.hostRef.current;
      if (host?.dataset.orderEntryMode === "order-drag") { delete host.dataset.orderEntryMode; host.style.cursor = ""; host.title = ""; latest.current.facadeRef.current?.setOrderCrosshair?.(null); latest.current.facadeRef.current?.setPanZoomEnabled?.(!latest.current.activeTool || latest.current.activeTool === "select"); }
      const row = [...(host?.querySelectorAll<HTMLElement>("[data-order-group]") ?? [])]
        .find((el) => el.dataset.orderIds?.split(",").includes(current.id));
      if (row) { delete row.dataset.proposedPrice; row.querySelector<HTMLElement>("[data-order-price]")?.style.removeProperty("border-color");
        const confirmed = row.querySelector<HTMLElement>("[data-order-confirmed-line]"); if (confirmed) confirmed.style.display = "none"; }
      if (current.moved && current.price !== current.startPrice) void sendReplace(current.marker, current.price,current.entryPhase,approvedQty);
      pillLayer.current?.sync();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (drag.current) { event.preventDefault(); cancelDrag(); }
      else if (chooserLatest.current) { event.preventDefault(); closeChooser(); }
    };
    const onRightDown = (event: PointerEvent) => { if (event.button === 2 && drag.current) { event.preventDefault(); cancelDrag(); } };
    const onContext = (event: MouseEvent) => { if (drag.current) { event.preventDefault(); cancelDrag(); } };
    const onOutside = (event: PointerEvent) => {
      if (!chooserLatest.current) return;
      const target = event.target as Element | null;
      if (!target?.closest?.("[role='dialog'][aria-label='Choose chart order']")) closeChooser();
    };
    const host = latest.current.hostRef.current;
    host?.addEventListener("pointerdown", onLineDown, true);
    host?.addEventListener("pointermove", onLineHover, true);
    host?.addEventListener("pointerleave", leave);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointerdown", onRightDown, true);
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("contextmenu", onContext, true);
    window.addEventListener("blur",cancelDrag);
    window.addEventListener("pointercancel",cancelDrag);
    return () => {
      cancelDrag(); leave();
      host?.removeEventListener("pointerdown", onLineDown, true);
      host?.removeEventListener("pointermove", onLineHover, true);
      host?.removeEventListener("pointerleave", leave);
      window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointerdown", onRightDown, true); window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("contextmenu", onContext, true);
      window.removeEventListener("blur",cancelDrag);window.removeEventListener("pointercancel",cancelDrag);
    };
  }, []);

  useEffect(()=>{cancelDrag();pillLayer.current?.clear();setChooser(null);setLineChooser(null);setTrailEdit(null);},[props.venue,props.symbol,props.pinned,props.activeTool]);

  const cancelOrder = async (marker: ChartOrderMarker) => {
    const id = markerId(marker);
    setPending((current) => new Map(current).set(id, { kind: "cancel", stop: false, outcome: "requested" }));
    setAnnouncement(`Cancel requested for ${orderTitle(marker)}.`);
    try {
      const ack = await latest.current.sendCommand("CancelOrder", { venue: marker.order.venue, orderId: marker.order.id });
      if (ack.ambiguous) {
        setPending((current) => new Map(current).set(id, { kind: "cancel", stop: false, outcome: "unknown" }));
        setAnnouncement("Cancel outcome unknown. Verify the order before retrying.");
      } else if (ack.status !== "accepted") {
        setPending((current) => { const next = new Map(current); next.delete(id); return next; });
        setAnnouncement(`Cancel rejected: ${ack.reason ?? "unknown reason"}.`);
      }
    } catch {
      setPending((current) => new Map(current).set(id, { kind: "cancel", stop: false, outcome: "unknown" }));
      setAnnouncement("Cancel outcome unknown. Verify the order before retrying.");
    }
  };

  const adjustByKey = (event: ReactKeyboardEvent<HTMLElement>, marker: ChartOrderMarker) => {
    if (!marker.draggable || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const tick = marker.order.symbol.startsWith("PERP.") ? Number(contractFor(marker)?.priceTick) : marker.price >= 1 ? 0.01 : 0.0001;
    const price = snapMarker(marker, marker.price + (event.key === "ArrowUp" ? tick : -tick));
    if (price > 0 && price !== marker.price) void sendReplace(marker, price);
  };

  const sorted = [...groups].sort((a, b) => a.price - b.price || a.kind.localeCompare(b.kind));
  const stack = new Map<string, number>();
  return <div ref={rootRef} data-testid="chart-order-markers" data-drawing-ui="true" style={{ position:"absolute", inset:0, zIndex:8, pointerEvents:"none", overflow:"hidden" }}>
    {sorted.map((group) => {
      const stackKey = group.price.toFixed(4);
      const stackIndex = stack.get(stackKey) ?? 0; stack.set(stackKey, stackIndex + 1);
      const first = group.markers[0];
      const color = first.triggeredStop ? props.chrome.triggeredStop : sideText(first) === "B" ? props.chrome.up : props.chrome.down;
      const action = group.pending ?? orderActionPending(first) ?? pending.get(markerId(first));
      const paused = first.phase === "PAUSED";
      const opacity = paused || action?.kind === "cancel" ? 0.48 : 1;
      const phaseWarning = first.phase === "ACTIVATING" || first.phase === "UNKNOWN" || first.phase === "CANCEL_REQUESTED";
      const closeStatus = wholePositionCloseStatus(first.order);
      const status = action ? action.outcome === "unknown" ? "UNKNOWN — verify Orders" : action.kind === "cancel" ? "CANCEL REQUESTED" : "MODIFY REQUESTED"
        : first.phase === "WAITING_QUOTE" && first.order.perpetualRisk ? "WAITING FOR QUOTE"
          : closeStatus ?? (phaseWarning || paused ? first.phase : "");
      const warning = groupBudgetWarning(group);
      const ids = group.markers.map(markerId);
      const id = markerId(first);
      const plannedStop = first.kind === "pending-protection";
      const chosen = chooser === group.key || !!lineChooser?.includes(id) && lineChooser[0] === id;
      const choices = lineChooser ? groups.flatMap(g => g.markers).filter(marker => lineChooser.includes(markerId(marker))) : group.markers;
      return <div key={group.key} data-order-group="true" data-order-ids={ids.join(",")} data-price={group.price}
        data-testid={plannedStop ? `pending-protection-${first.order.id}` : undefined}
        data-confirmed-price={group.pending?.confirmedPrice ?? ""} data-kind={group.kind}
        style={{ position:"absolute", left:0, right:0, top:0, height:0, opacity, pointerEvents:"none", "--order-color":color } as CSSProperties}>
        <div data-order-line data-order-confirmed-line="true" aria-hidden="true" style={{ display:group.pending ? "block" : "none", position:"absolute", left:0, right:props.rightAxisWidth, top:0, height:2, opacity:.28,
          background:"repeating-linear-gradient(90deg,var(--order-color) 0 8px,transparent 8px 13px)", pointerEvents:"none" }} />
        <div data-order-line aria-hidden="true" style={{ position:"absolute", left:0, right:props.rightAxisWidth, top:stackIndex, height:2,
          background:"repeating-linear-gradient(90deg,var(--order-color) 0 8px,transparent 8px 13px)", pointerEvents:"none" }} />
        <div data-order-chip style={{ position:"absolute", opacity:0, top:stackIndex * 20 - 10, right:0, display:"flex", alignItems:"center", height:20,
          boxSizing:"border-box",border:`1px ${plannedStop ? "dashed" : "solid"} ${color}`, borderRadius:3, background:"rgba(12,16,23,.96)", color, pointerEvents:"auto", font:"600 10px ui-monospace,monospace", whiteSpace:"nowrap" }}>
          <button type="button" data-testid={`order-label-${id}`} data-order-price="true" onPointerDown={(e) => group.markers.length === 1 && startDrag(e, first)}
            onClick={() => { if (group.markers.length > 1) { setLineChooser(null); setChooser(chosen ? null : group.key); } }}
            onKeyDown={(e) => group.markers.length === 1 && adjustByKey(e, first)}
            title={[groupTooltip(group, warning), status !== closeStatus ? status : ""].filter(Boolean).join("\n")}
            aria-label={group.markers.length > 1 ? `${group.markers.length} ${markerSide(first)} orders at ${markerPriceText(first, group.price)}; choose an order` : `${orderTitle(first)} at ${markerPriceText(first, group.price)}${first.draggable ? "; drag or use arrow keys to adjust" : ""}`}
            aria-description={warning || undefined}
            style={{ border:0, background:"transparent", color:"inherit", height:"100%", padding:"0 5px", cursor:first.draggable ? "ns-resize" : "pointer", font:"inherit" }}>
            <span data-order-budget-warning aria-hidden="true" style={{display:warning ? "inline-block" : "none",
              width:0,height:0,borderLeft:"4px solid transparent",borderRight:"4px solid transparent",
              borderBottom:"8px solid #ffbd51",marginRight:4,pointerEvents:"none"}} />
            <span data-order-price-text style={{pointerEvents:"none"}}>{markerLabel(first, group.price)}{first.order.held?.trail && first.kind!=="limit" && first.kind!=="market"?` ${trailModeLabel(first.order)} ${first.phase}`:""}{group.markers.length > 1 ? ` (${group.markers.length})` : ""}</span>
          </button>
          {group.markers.length===1 && trailActions(first.order)}
          {group.markers.length === 1 && (!plannedStop || first.draggable) && <button type="button" disabled={action?.kind === "cancel"}
            aria-label={plannedStop ? "Cancel pending risk entry" : first.order.riskEntryId?"Cancel Protection":`Cancel ${orderTitle(first)}`} title={plannedStop ? "Cancel both pending Chart Risk Entry legs" : first.order.riskEntryId?"Cancel Protection — cancels remaining entry and linked stops; leaves shares open":`Cancel ${orderTitle(first)}`} onClick={() => void cancelOrder(first)}
            style={{ border:0, borderLeft:`1px solid ${color}`, background:"transparent", color:"inherit", height:"100%", padding:"0 5px", cursor:"pointer", font:"bold 12px system-ui" }}>×</button>}
        </div>
        <div data-order-status data-status={status} style={{display:status ? "block" : "none",position:"absolute",right:props.rightAxisWidth + 4,top:stackIndex * 20 + 12,color:"#ff9d72",background:"#0c1017",fontSize:10}}>{status}</div>
        {chosen && choices.length > 1 && <div role="dialog" aria-label="Choose chart order" style={{ position:"absolute", right:props.rightAxisWidth + 6, top:stackIndex * 18 + 14,
          minWidth:185, padding:5, border:`1px solid ${color}`, borderRadius:4, background:"#111821", boxShadow:"0 4px 18px #0008", pointerEvents:"auto" }}>
          {choices.map((marker) => <div key={markerId(marker)} style={{ display:"flex", gap:4, alignItems:"center", marginBottom:3 }}>
            <button type="button" onPointerDown={(e) => startDrag(e, marker)} onKeyDown={(e) => adjustByKey(e, marker)}
              aria-label={`${orderTitle(marker)} at ${markerPriceText(marker, marker.price)}${marker.draggable ? "; drag or use arrow keys to adjust" : ""}`}
              style={{ flex:1, border:`1px solid ${color}`, borderRadius:3, background:"#0c1017", color, padding:"4px 6px", cursor:marker.draggable ? "ns-resize" : "pointer", textAlign:"left", font:"10px ui-monospace,monospace" }}>
              {orderTitle(marker)} · {marker.order.id.slice(-6)}
            </button>
            {trailActions(marker.order)}
            <button type="button" aria-label={`Cancel ${orderTitle(marker)}`} onClick={() => void cancelOrder(marker)}
              style={{ border:`1px solid ${color}`, borderRadius:3, background:"#0c1017", color, padding:"3px 7px", cursor:"pointer" }}>×</button>
          </div>)}
          <button type="button" aria-label="Close order chooser" onClick={() => { setChooser(null); setLineChooser(null); }} style={{ marginTop:2, border:0, background:"transparent", color:"#ddd", cursor:"pointer", fontSize:10 }}>Close</button>
        </div>}
      </div>;
    })}
    {trailEdit && <Dialog title="Edit trailing stop" onClose={() => setTrailEdit(null)} dismissible={!trailBusy} width={520}>
      <div>Edit trail · {trailEdit.order.symbol} · current stop {priceText(trailEdit.order.stopPrice, trailEdit.order.symbol)} · edits cannot loosen it</div>
      <TrailEditor value={trailEdit.config} lockMode lockSessions onChange={config=>setTrailEdit({...trailEdit,config})}/>
      <div className="dialog-actions" style={{marginTop:16}}><Button type="button" loading={trailBusy} variant="primary" onClick={()=>void applyTrail()}>Apply trail</Button><Button type="button" disabled={trailBusy} onClick={()=>setTrailEdit(null)}>Close</Button></div>
    </Dialog>}
    {/unknown|rejected|unavailable|zero shares/i.test(announcement) && <div role="status" style={{position:"absolute",left:10,bottom:10,maxWidth:"80%",color:"#ff9d72",background:"#0c1017",fontSize:11}}>{announcement}</div>}
    <span aria-live="polite" className="chart-order-announcement" style={{ position:"absolute", width:1, height:1, overflow:"hidden", clipPath:"inset(50%)" }}>{announcement}</span>
  </div>;
}
