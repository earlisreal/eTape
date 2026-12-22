import { ReactStore } from "./store";
import type { SnapshotMsg, DeltaMsg, ClosedOrder, Order, PositionRow, AccountRow, ExecStatus, SubmitOrderArgs } from "../wire/contract";
import { isWorking } from "../wire/orderStatus";

export interface OptimisticOrder { args: SubmitOrderArgs; id: string; createdMs: number }
export interface OrderView { order: Order; optimistic: boolean }

function trailProgress(previous:Order|undefined,next:Order):boolean {
  const a=previous?.held?.trail,b=next.held?.trail;
  if(!previous || !a || !b || a.triggered!==b.triggered || a.retired!==b.retired || a.reservedQty!==b.reservedQty || JSON.stringify(a.config)!==JSON.stringify(b.config))return false;
  const stable={...next,stopPrice:previous.stopPrice,limitPrice:previous.limitPrice,updatedMs:previous.updatedMs,held:{...next.held,trail:a}};
  return JSON.stringify(stable)===JSON.stringify(previous);
}

function riskActivationUnknown(order: Order | undefined): boolean {
  // shortcut: engine reason text identifies activation uncertainty; use a typed outcome if wording changes.
  return !!order?.riskEntry && isWorking(order.status) && order.held?.phase === "UNKNOWN"
    && !!order.held.pausedReason?.startsWith("activation outcome unknown:");
}

interface ExecState {
  accounts: Map<string, AccountRow>;
  positions: PositionRow[];
  orders: Map<string, Order>;
  closedOrders: Map<string, ClosedOrder>;
  optimistic: Map<string, OptimisticOrder>;
  status: ExecStatus | null;
  statusSnapshotRevision: number;
}

function synthOptimistic(o: OptimisticOrder): Order {
  const a = o.args;
  return {
    venue: a.venue, id: o.id, symbol: a.symbol, side: a.side, type: a.type, tif: a.tif, session: a.session,
    qty: a.qty, limitPrice: a.limitPrice, stopPrice: a.stopPrice,
    status: "SUBMITTED", executedQty: 0, leavesQty: a.qty, avgFillPrice: 0,
    rejectReason: "", replacesId: "", createdMs: o.createdMs, updatedMs: o.createdMs,
  };
}

export class ExecStore extends ReactStore<ExecState> {
  private readonly liveTrails=new Map<string,Order>();
  private readonly trailListeners=new Set<()=>void>();
  private trailTimer:ReturnType<typeof setTimeout>|undefined;
  subscribeTrails(cb:()=>void):()=>void {this.trailListeners.add(cb);return()=>{this.trailListeners.delete(cb);};}
  liveOrder(id:string):Order|undefined {return this.liveTrails.get(id)??this.getSnapshot().orders.get(id);}

  private publishTrailProgress(order:Order):void {
    this.liveTrails.set(order.id,order);
    this.trailListeners.forEach(cb=>cb());
    if(this.trailTimer!==undefined)return;
    this.trailTimer=setTimeout(()=>{
      this.trailTimer=undefined;
      if(!this.liveTrails.size)return;
      const current=this.getSnapshot(),orders=new Map(current.orders);
      this.liveTrails.forEach((o,id)=>orders.set(id,o));
      this.set({...current,orders});
    },250);
  }
  private readonly rejectListeners = new Set<(order: Order) => void>();
  private readonly activationUnknownListeners = new Set<(order: Order) => void>();

  constructor() { super({ accounts: new Map(), positions: [], orders: new Map(), closedOrders: new Map(), optimistic: new Map(), status: null, statusSnapshotRevision: 0 }); }

  onOrderRejected(cb: (order: Order) => void): () => void {
    this.rejectListeners.add(cb);
    return () => { this.rejectListeners.delete(cb); };
  }

  onRiskActivationUnknown(cb: (order: Order) => void): () => void {
    this.activationUnknownListeners.add(cb);
    return () => { this.activationUnknownListeners.delete(cb); };
  }

  apply(m: SnapshotMsg | DeltaMsg): void {
    const cur = this.getSnapshot();
    switch (m.topic) {
      case "exec.account": {
        const row = m.payload as AccountRow;
        const accounts = new Map(cur.accounts);
        const previous = accounts.get(row.venue)?.paper?.period;
        accounts.set(row.venue, row);
        if (previous && row.paper && previous !== row.paper.period) {
          const optimistic = new Map(cur.optimistic);
          for (const [id, order] of optimistic) if (order.args.venue === row.venue) optimistic.delete(id);
          this.set({ ...cur, accounts, optimistic });
        } else {
          this.set({ ...cur, accounts });
        }
        return;
      }
      case "exec.positions":
        this.set({ ...cur, positions: m.payload as PositionRow[] }); // full replace (snapshot & delta)
        return;
      case "exec.orders": {
        if(m.kind==="delta") {
          const order=m.payload as Order;
          if(trailProgress(this.liveOrder(order.id),order)){this.publishTrailProgress(order);return;}
        } else {
          this.liveTrails.clear();
          if(this.trailTimer!==undefined){clearTimeout(this.trailTimer);this.trailTimer=undefined;}
        }
        const orders = new Map(cur.orders);
        const optimistic = new Map(cur.optimistic);
        const list = m.kind === "snapshot" ? (m.payload as Order[]) : [m.payload as Order];
        if (m.kind === "snapshot") orders.clear();
        for (const o of list) {
          this.liveTrails.delete(o.id);
          if (m.kind === "delta" && riskActivationUnknown(o) && !riskActivationUnknown(cur.orders.get(o.id))) {
            for (const cb of this.activationUnknownListeners) {
              try { cb(o); } catch { /* a listener must never break order ingestion */ }
            }
          }
          if (m.kind === "delta" && o.status === "REJECTED" && cur.orders.get(o.id)?.status !== "REJECTED") {
            for (const cb of this.rejectListeners) {
              try { cb(o); } catch { /* a listener must never break order ingestion */ }
            }
          }
          orders.set(o.id, o); optimistic.delete(o.id); // real event reconciles the optimistic row
        }
        this.set({ ...cur, orders, optimistic });
        return;
      }
      case "exec.closedOrders": {
        const closedOrders = new Map(cur.closedOrders);
        const list = m.kind === "snapshot" ? (m.payload as ClosedOrder[]) : [m.payload as ClosedOrder];
        if (m.kind === "snapshot") closedOrders.clear();
        for (const o of list) closedOrders.set(o.id, o);
        this.set({ ...cur, closedOrders });
        return;
      }
      case "exec.status":
        this.set({ ...cur, status: m.payload as ExecStatus,
          statusSnapshotRevision: cur.statusSnapshotRevision + (m.kind === "snapshot" ? 1 : 0) }); // full replace
        return;
      default:
        return; // exec.fills is routed to FillStore (Task 14)
    }
  }

  addOptimistic(o: OptimisticOrder): void {
    const cur = this.getSnapshot();
    if (cur.orders.has(o.id)) return; // real order already arrived — no phantom
    const optimistic = new Map(cur.optimistic); optimistic.set(o.id, o);
    this.set({ ...cur, optimistic });
  }

  accounts(): AccountRow[] { return [...this.getSnapshot().accounts.values()]; }
  positions(): PositionRow[] { return this.getSnapshot().positions; }
  status(): ExecStatus | null { return this.getSnapshot().status; }

  // Real orders + not-yet-confirmed optimistic rows, newest first.
  orders(): OrderView[] {
    const cur = this.getSnapshot();
    const views: OrderView[] = [...cur.orders.values()].map((order) => ({ order:this.liveOrder(order.id)??order, optimistic: false }));
    for (const o of cur.optimistic.values()) if (!cur.orders.has(o.id)) views.push({ order: synthOptimistic(o), optimistic: true });
    return views.sort((a, b) => b.order.createdMs - a.order.createdMs);
  }

  closedOrders(): ClosedOrder[] { return [...this.getSnapshot().closedOrders.values()]; }

  workingOrdersFor(symbol?: string, venue?: string): Order[] {
    return this.orders().filter(v=>!v.optimistic).map(v=>v.order)
      .filter((o) => isWorking(o.status) && (symbol === undefined || o.symbol === symbol)
        && (venue === undefined || o.venue === venue) && !o.held?.cancelRequested
        && !(o.action?.kind === "CANCEL" && (o.action.phase === "REQUESTED" || o.action.phase === "UNKNOWN")));
  }
}
