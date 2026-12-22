import type { SnapshotMsg, DeltaMsg, TopicName, Tick } from "../wire/contract";
import { perf } from "../perf/PerfMonitor";
import { QuoteStore } from "./QuoteStore";
import { PriceAlertStore } from "./PriceAlertStore";
import { BookStore } from "./BookStore";
import { TapeRing } from "./TapeRing";
import { TapeStatusStore } from "./TapeStatusStore";
import { BarStore } from "./BarStore";
import { IndicatorStore } from "./IndicatorStore";
import { HealthStore } from "./HealthStore";
import { SessionStore } from "./SessionStore";
import { BootStore } from "./BootStore";
import { ExecStore } from "./ExecStore";
import { ScannerHistoryChanges } from "./ScannerHistoryChanges";
import { ScannerTradeRateStore } from "./ScannerTradeRateStore";
import type { ScannerHistoryChanged, ScannerTradeRates } from "../wire/contract";
import { ScannerStore } from "./ScannerStore";
import { WatchlistStore } from "./WatchlistStore";
import { NewsStore } from "./NewsStore";
import { StockDetailStore } from "./StockDetailStore";
import { FillStore } from "./FillStore";
import { TradeStore } from "./TradeStore";
import { MarketClock } from "./MarketClock";
import { DrawingStore } from "../render/chart/drawings/store";
import { DrawingToolStyleStore } from "../render/chart/drawings/toolStyles";

export interface Stores {
  priceAlerts: PriceAlertStore;
  quote: QuoteStore;
  book: BookStore;
  tape: TapeRing;
  tapeStatus: TapeStatusStore;
  bars: BarStore;
  indicators: IndicatorStore;
  health: HealthStore;
  session: SessionStore;
  boot: BootStore;
  exec: ExecStore;
  scanner: ScannerStore;
  scannerTradeRate: ScannerTradeRateStore;
  scannerHistoryChanges: ScannerHistoryChanges;
  watchlist: WatchlistStore;
  news: NewsStore;
  stockDetail: StockDetailStore;
  fills: FillStore;
  trades: TradeStore;
  marketClock: MarketClock;
  drawings: DrawingStore;
  drawingToolStyles: DrawingToolStyleStore;
}

export function makeStores(): Stores {
  return {
    priceAlerts: new PriceAlertStore(),
    quote: new QuoteStore(),
    book: new BookStore(),
    tape: new TapeRing(),
    tapeStatus: new TapeStatusStore(),
    bars: new BarStore(),
    indicators: new IndicatorStore(),
    health: new HealthStore(),
    session: new SessionStore(),
    boot: new BootStore(),
    exec: new ExecStore(),
    scanner: new ScannerStore(),
    scannerTradeRate: new ScannerTradeRateStore(),
    scannerHistoryChanges: new ScannerHistoryChanges(),
    watchlist: new WatchlistStore(),
    news: new NewsStore(),
    stockDetail: new StockDetailStore(),
    fills: new FillStore(),
    trades: new TradeStore(),
    marketClock: new MarketClock(),
    drawings: new DrawingStore(),
    drawingToolStyles: new DrawingToolStyleStore(),
  };
}

export function routeToStore(stores: Stores, m: SnapshotMsg | DeltaMsg): void {
  switch (m.topic) {
    case "alerts.state":
    case "alerts.trigger": stores.priceAlerts.apply(m); return;
    case "md.quote": stores.quote.apply(m); return;
    case "md.book": stores.book.apply(m); return;
    case "md.tape": {
      const ticks = m.payload as Tick[];
      perf.countTicks(ticks.length); // no-op while perf is disabled (the default)
      if (m.kind === "delta" && ticks.length > 0) stores.health.markFeedAlive();
      stores.tape.apply(m);
      return;
    }
    case "md.tape.status": stores.tapeStatus.apply(m); return;
    case "md.bars": stores.bars.apply(m); return;
    case "md.indicator": stores.indicators.applyWire(m); return;
    case "scanner.history.changed": stores.scannerHistoryChanges.publish(m.payload as ScannerHistoryChanged); return;
    case "scanner.trade_rate": stores.scannerTradeRate.apply(m.payload as ScannerTradeRates); return;
    case "scanner.rank":
    case "scanner.hit": stores.scanner.apply(m); return;
    case "watchlist.rows": stores.watchlist.apply(m); return;
    case "news.item": stores.news.apply(m); return;
    case "stock.detail": stores.stockDetail.apply(m); return;
    case "exec.account":
      stores.exec.apply(m);
      for (const a of stores.exec.accounts()) {
        if (!a.paper) continue;
        stores.fills.setPaperPeriod(a.venue, a.paper.period);
        stores.trades.setPaperPeriod(a.venue, a.paper.period);
      }
      return;
    case "exec.positions":
    case "exec.orders":
    case "exec.closedOrders":
    case "exec.status": stores.exec.apply(m); return;
    case "exec.fills": stores.fills.apply(m); return;
    case "exec.trades": stores.trades.apply(m); return;
    case "sys.health":
    case "sys.events": stores.health.apply(m); return;
    case "sys.session": stores.session.apply(m); return;
    case "sys.boot": stores.boot.apply(m); return;
    case "config": return; // handled by workspace.ts, not a store
  }
}

export interface TopicSubscriber {
  subscribe(topic: TopicName, cb: (m: SnapshotMsg | DeltaMsg) => void): () => void;
}

export function connectStores(client: TopicSubscriber, stores: Stores, topics: TopicName[]): () => void {
  const offs = topics.map((t) => client.subscribe(t, (m) => routeToStore(stores, m)));
  return () => offs.forEach((off) => off());
}
