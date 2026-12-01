// Shared "fire this template" logic: resolve→preCheck→submit for place templates,
// dispatch for management templates. Extracted so the keyboard path
// (useHotkeys.ts) and the button deck (a later task) call the exact same code
// and cannot drift. `opts.gateArm` is the one behavioral knob: the keyboard
// path always passes `gateArm: true` (place orders require master-armed);
// the deck passes `gateArm: false` (deck buttons always submit — the
// point of a deck button is a deliberate, already-confirmed click).
// Management actions (cancel/kill) are never gated by armed, in either mode.
import type { Quote, VenueID } from "../../wire/contract";
import { initiateChartRiskEntry, type ActionTemplate } from "./actionTemplate";
import { resolvePlaceTemplate } from "./resolveTemplate";
import type { OrderCommands } from "./commands";
import type { ToastApi } from "../Toast";
import { bareSymbol } from "./orderStatus";

export interface FireContext {
  venue: VenueID; symbol: string; quote?: Quote | undefined;
  buyingPower: number; availableCash: number; positionQty: number; armed: boolean; nowMs: number;
  extHoursMarketBufferPct: number;
}

export function fireTemplate(
  t: ActionTemplate,
  ctx: FireContext,
  oc: OrderCommands,
  toast: ToastApi,
  opts: { gateArm: boolean },
): void {
  if (t.kind === "risk") {
    if (!initiateChartRiskEntry(t)) toast.push({level:"warn",text:"Risk entry requires an active grouped Chart Panel."});
    return;
  }
  if (t.kind === "place") {
	if(t.type==="TRAILING_STOP") {
	  if(!ctx.venue || !ctx.symbol || t.side!=="SELL" && t.side!=="COVER" || !t.trail || t.sizing.mode!=="PositionFraction") {toast.push({level:"danger",text:"Choose a venue, symbol, reducing side, position percentage and trail configuration."});return;}
	  void oc.submitTrail({venue:ctx.venue,symbol:ctx.symbol,side:t.side,positionPct:t.sizing.pct??100,config:t.trail});return;
	}
    if (opts.gateArm && !ctx.armed) { toast.push({ level: "warn", text: "locked — hotkey blocked" }); return; }
    if (ctx.venue === "") {
      toast.push({ level: "danger", text: "no execution venue — set one up in Settings › Venues & creds" });
      return;
    }
    if (ctx.symbol === "") {
      toast.push({ level: "danger", text: "no symbol focused — type a symbol in the order ticket or a linked panel" });
      return;
    }
    if (t.type === "LIMIT" && t.bookLevel && (t.priceSource === "Bid" || t.priceSource === "Ask")) {
      const sizing = t.sizing;
      const bookSizing = sizing.mode === "Shares" ? undefined : {
        mode: sizing.mode, value: sizing.mode === "Dollar" ? sizing.dollar ?? 0 : sizing.pct ?? (sizing.mode === "PositionFraction" ? 100 : 0),
      };
      void oc.submit({
        venue: ctx.venue, symbol: ctx.symbol, side: t.side, type: t.type,
        tif: t.tif, session: t.session ?? "AUTO", qty: sizing.mode === "Shares" ? sizing.shares ?? 0 : 0,
        limitPrice: 0, stopPrice: 0,
        bookPrice: {level: t.bookLevel, side: t.priceSource.toUpperCase(), offset: {value: t.priceOffset, unit: t.priceOffsetUnit ?? "$"}},
        ...(bookSizing ? {bookSizing} : {}),
      }, [t.side, bareSymbol(ctx.symbol), "LMT"].join(" "));
      return;
    }
    const quote = ctx.quote;
    if (!quote) {
      toast.push({ level: "danger", text: `no live quote for ${bareSymbol(ctx.symbol)} yet — waiting for market data` });
      return;
    }
    const place = (stockEligibility?: Awaited<ReturnType<OrderCommands["stockEligibility"]>>) => {
      const r = resolvePlaceTemplate(t, {
        ...(stockEligibility ? { stockEligibility } : {}),
        venue: ctx.venue, symbol: ctx.symbol, quote,
        buyingPower: ctx.buyingPower, availableCash: ctx.availableCash, positionQty: ctx.positionQty, nowMs: ctx.nowMs,
        extHoursMarketBufferPct: ctx.extHoursMarketBufferPct,
      });
      for (const n of r.preCheck.notices) toast.push({ level: "warn", text: n });
      if (!r.preCheck.ok) { toast.push({ level: "danger", text: r.preCheck.errors.join(" ") }); return; }
      void oc.submit(r.args, r.flash);
    };
    if (oc.stockEligibility && t.sizing.mode !== "Shares") void oc.stockEligibility(ctx.venue, ctx.symbol).then(place);
    else place();
    return;
  }

  // management — fires regardless of armed state (closing exposure is never gated)
  switch (t.action) {
    case "CancelLast": void oc.cancelLast(ctx.symbol || undefined, { feedback: "action", venue: ctx.venue }); break;
    case "CancelAllFocused": void oc.cancelAll("focused", ctx.symbol || undefined, { feedback: "action", venue: ctx.venue }); break;
    case "CancelAllEverything": void oc.cancelAll("everything", undefined, { feedback: "action" }); break;
    case "KillSwitch": void oc.kill(); break;
  }
}
