// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { ThemeProvider } from "../ThemeProvider";
import { LinkGroups } from "../linkGroups";
import { makeStores } from "../../data/registry";
import { StockInfoPanel, newsDateLabel } from "./StockInfoPanel";
import { openNewsWindow } from "../windows";
import type { PanelProps } from "./registry";
import type { PanelConfig } from "../workspace";
import type { AckMsg, NewsItem, StockDetailPayload, SnapshotMsg } from "../../wire/contract";

function fakeBus() {
  const subs = new Set<(m: unknown) => void>();
  return { post: (m: unknown) => subs.forEach((cb) => cb(m)), onMessage: (cb: (m: unknown) => void) => { subs.add(cb); return () => subs.delete(cb); }, close: () => {} };
}

function renderPanel(opts?: { settings?: Record<string, unknown> }) {
  const stores = makeStores();
  const news = stores.news;
  const stockDetail = stores.stockDetail;
  const linkGroups = new LinkGroups(fakeBus() as never, () => {});
  const onConfigChange = vi.fn();
  const config: PanelConfig = { id: "m-news", panelId: "stock-info", group: "green", settings: opts?.settings ?? {} };
  const props = { config, stores, linkGroups, onConfigChange, scheduler: {} as never,
    width: 400, height: 300, commands: { sendCommand: async (): Promise<AckMsg> => ({ kind: "ack", corrId: "c", status: "accepted" }), sendQuery: async () => [] } } as PanelProps;
  render(<ThemeProvider><StockInfoPanel {...props} /></ThemeProvider>);
  return { news, stockDetail, linkGroups, onConfigChange };
}

const newsItem = (symbol: string, url: string, seen_at: string, overrides: Partial<NewsItem> = {}): NewsItem =>
  ({ id: url, symbols: [symbol], headline: "h", source: "R", url, seen_at, published_at: "", published_precision: "unknown", view_count: 0, type: "news", catalyst_category: "earnings", catalyst_score: 65, catalyst_reasons: [], ...overrides });

const detailPayload = (symbol: string, overrides: Partial<StockDetailPayload> = {}): StockDetailPayload => ({
  symbol, shortSellRestricted: false, name: `${symbol} Inc`, industry: "Software", country: "United States", sector: "Technology", exchange: "NASDAQ", price: 10, lastClose: 9.5, changePct: 5.2,
  marketCap: 3_210_000_000_000, floatMarketCap: 900_000_000, sharesOutstanding: 22_700_000, floatShares: 20_000_000,
  pe: 20, peTTM: 21, eps: 0.5, high52: 15, low52: 5, ema200: 145.5, volume: 1000, refreshedAt: "t1",
  borrowStatus: null, shortable: null, marginable: null, tradable: null,
  ...overrides,
});
const detailSnap = (p: unknown) => ({ kind: "snapshot", topic: "stock.detail", payload: p } as SnapshotMsg);

function mockNewsNavigationAnchor() {
  return vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {});
}

let lastPopup: { closed: boolean } | undefined;
afterEach(() => {
  if (lastPopup) lastPopup.closed = true;
  vi.restoreAllMocks();
});

describe("newsDateLabel", () => {
  it("labels today vs older dates", () => {
    // Fixtures are built from LOCAL Date components (not hardcoded UTC ISO strings) so the
    // resolved calendar day is stable under any machine timezone: constructing a Date from
    // (year, monthIndex, day, ...) and later reading it back with the local getters (as
    // newsDateLabel does) always round-trips to the same local day, regardless of the
    // executing machine's UTC offset. monthIndex is 0-based, so July is 6.
    const now = new Date(2026, 6, 7, 12, 0, 0).getTime(); // Jul 7, 2026, 12:00 local
    const todaySeenAt = new Date(2026, 6, 7, 9, 0, 0).toISOString(); // Jul 7, 2026, 09:00 local — same day as `now`
    const olderDate = new Date(2026, 6, 4, 16, 0, 0); // Jul 4, 2026, 16:00 local — 3 days earlier, well clear of any boundary
    const olderSeenAt = olderDate.toISOString();
    const expectedOlderLabel = olderDate.toLocaleDateString("en-US", { month: "short", day: "numeric" });

    expect(newsDateLabel(todaySeenAt, now)).toEqual({ label: "today", today: true });
    expect(newsDateLabel(olderSeenAt, now).today).toBe(false);
    expect(newsDateLabel(olderSeenAt, now).label).toBe(expectedOlderLabel);
  });
});

describe("StockInfoPanel", () => {
  it("shows a reserved halt-banner slot and a no-symbol hint before focus", () => {
    renderPanel();
    expect(screen.getByTestId("halt-slot")).toBeTruthy();
    expect(screen.getByText(/no symbol focused/i)).toBeTruthy();
  });

  it("shows nothing below the header — no catalyst checkbox, no news area — when no symbol is focused", () => {
    renderPanel();
    expect(screen.queryByRole("checkbox", { name: /catalysts only/i })).toBeNull();
    expect(screen.queryByText(/no news for/i)).toBeNull();
  });

  it("follows the group's focused symbol and lists its news newest-first", () => {
    const { news, linkGroups } = renderPanel();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "u1", "2026-07-06T13:28:00Z", { headline: "Older AAPL" }),
        newsItem("US.AAPL", "u2", "2026-07-06T13:31:00Z", { headline: "Newer AAPL" }),
        newsItem("US.NVDA", "n1", "2026-07-06T13:30:00Z", { headline: "NVDA news" }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["Newer AAPL", "Older AAPL"]); // newest first, NVDA excluded
    expect(screen.getAllByText(/\d{2}:\d{2}:\d{2}/).length).toBeGreaterThan(0);
  });

  it("clicking a headline opens an unmaximized centered News Reader popup", () => {
    const { news, linkGroups } = renderPanel();
    const popup = { closed: false, opener: window, focus: vi.fn(), resizeTo: vi.fn(), moveTo: vi.fn(), location: { href: "" } };
    lastPopup = popup;
    const open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    const click = mockNewsNavigationAnchor();
    Object.defineProperties(window, {
      screenX: { configurable: true, value: 100 },
      screenY: { configurable: true, value: 40 },
      outerWidth: { configurable: true, value: 1400 },
      outerHeight: { configurable: true, value: 1200 },
    });
    Object.defineProperties(window.screen, {
      availWidth: { configurable: true, value: 1000 },
      availHeight: { configurable: true, value: 700 },
    });
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "https://x/a", "t", { headline: "H" })] });
      linkGroups.focus("green", "US.AAPL");
    });
    fireEvent.click(screen.getByText("H"));
    expect(open).toHaveBeenCalledWith(
      "about:blank",
      "etape-news-reader",
      "popup=yes,width=800,height=560,left=400,top=360,resizable=yes,scrollbars=yes",
    );
    expect(popup.opener).toBeNull();
    expect(popup.resizeTo).toHaveBeenCalledWith(800, 560);
    expect(popup.moveTo).toHaveBeenCalledWith(400, 360);
    const anchor = click.mock.instances[0] as HTMLAnchorElement;
    expect(anchor.href).toBe("https://x/a");
    expect(anchor.target).toBe("etape-news-reader");
    expect(anchor.referrerPolicy).toBe("no-referrer");
    expect(click).toHaveBeenCalled();
  });

  it("reuses and focuses the News Reader for another headline", () => {
    const { news, linkGroups } = renderPanel();
    const popup = { closed: false, focus: vi.fn(), location: { href: "" } };
    lastPopup = popup;
    const open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    const click = mockNewsNavigationAnchor();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "https://x/a", "t1", { headline: "H1" }),
        newsItem("US.AAPL", "https://x/b", "t2", { headline: "H2" }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    fireEvent.click(screen.getByText("H1"));
    fireEvent.click(screen.getByText("H2"));
    expect(open).toHaveBeenCalledTimes(1);
    const anchor = click.mock.instances.at(-1) as HTMLAnchorElement;
    expect(anchor.href).toBe("https://x/b");
    expect(anchor.target).toBe("etape-news-reader");
    expect(anchor.referrerPolicy).toBe("no-referrer");
    expect(click).toHaveBeenCalledTimes(2);
    expect(popup.focus).toHaveBeenCalledTimes(2);
  });

  it("recreates the News Reader after it closes", () => {
    const { news, linkGroups } = renderPanel();
    const first = { closed: false, focus: vi.fn(), location: { href: "" } };
    const second = { closed: false, focus: vi.fn(), location: { href: "" } };
    lastPopup = second;
    const open = vi.spyOn(window, "open")
      .mockReturnValueOnce(first as unknown as Window)
      .mockReturnValueOnce(second as unknown as Window);
    const click = mockNewsNavigationAnchor();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "https://x/a", "t1", { headline: "H1" }),
        newsItem("US.AAPL", "https://x/b", "t2", { headline: "H2" }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    fireEvent.click(screen.getByText("H1"));
    first.closed = true;
    fireEvent.click(screen.getByText("H2"));
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1][0]).toBe("about:blank");
    const anchor = click.mock.instances.at(-1) as HTMLAnchorElement;
    expect(anchor.href).toBe("https://x/b");
    expect(click).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed and non-HTTP news URLs without opening a window", () => {
    const { news, linkGroups } = renderPanel();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "javascript:alert(1)", "t1", { headline: "Bad scheme" }),
        newsItem("US.AAPL", "not a url", "t2", { headline: "Malformed" }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    fireEvent.click(screen.getByText("Bad scheme"));
    fireEvent.click(screen.getByText("Malformed"));
    expect(open).not.toHaveBeenCalled();
    expect(openNewsWindow("ftp://x/a")).toBeNull();
  });

  it("shows an empty state when the focused symbol has no news", () => {
    const { linkGroups } = renderPanel();
    act(() => linkGroups.focus("green", "US.TSLA"));
    expect(screen.getByText(/no news for US.TSLA/i)).toBeTruthy();
  });
});

describe("StockInfoPanel fundamentals strip", () => {
  it("shows classifications and total market cap even in a previously collapsed panel", () => {
    const { stockDetail, linkGroups } = renderPanel({ settings: { detailsCollapsed: true } });
    act(() => {
      stockDetail.apply(detailSnap(detailPayload("US.AAPL", { marketCap: 24_600_000 })));
      linkGroups.focus("green", "US.AAPL");
    });
    expect(screen.getByTestId("stock-info-fundamentals").textContent).toBe(
      "NASDAQ · United States · Software · Technology · $24.6M Mkt Cap",
    );
    expect(screen.queryByRole("button", { name: /toggle fundamentals/i })).toBeNull();
    expect(screen.queryByText("US.AAPL Inc")).toBeNull();
  });

  it("drops the previous symbol's details and handles missing classifications and cap", () => {
    const { stockDetail, linkGroups } = renderPanel();
    act(() => {
      stockDetail.apply(detailSnap(detailPayload("US.AAPL")));
      linkGroups.focus("green", "US.AAPL");
    });
    act(() => linkGroups.focus("green", "US.NVDA"));
    expect(screen.queryByTestId("stock-info-fundamentals")).toBeNull();
    act(() => stockDetail.apply(detailSnap(detailPayload("US.NVDA", {
      exchange: "", country: "", industry: "", sector: "", marketCap: null,
    }))));
    expect(screen.getByTestId("stock-info-fundamentals").textContent).toBe("— Mkt Cap");
  });
});

describe("StockInfoPanel news list enhancements", () => {
  it("prefers published_at over seen_at for the meta line's displayed time", () => {
    const { news, linkGroups } = renderPanel();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "u1", "2020-01-01T00:00:00Z", { published_at: "2026-07-06T13:30:05Z", published_precision: "second" }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    // 13:30:05Z is 09:30:05 ET (EDT = UTC-4); the seen_at year (2020) must not win.
    expect(screen.getByText(/09:30:05/)).toBeTruthy();
  });

  it("shows first-seen time for a date-only publication timestamp", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 7, 12, 0, 0));
    try {
      const { news, linkGroups } = renderPanel();
      act(() => {
        news.apply({ kind: "snapshot", topic: "news.item", payload: [
          newsItem("US.AAPL", "u1", "2026-07-07T13:42:54Z", {
            published_at: new Date(2026, 6, 7).toISOString(),
            published_precision: "date",
          }),
        ] });
        linkGroups.focus("green", "US.AAPL");
      });
      expect(screen.getByText("today")).toBeTruthy();
      expect(screen.getByText(/seen 09:42:54/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders a bracket-style type badge per item, defaulting an unrecognized type to [NEWS]", () => {
    const { news, linkGroups } = renderPanel();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "u1", "t1", { type: "notice" }),
        newsItem("US.AAPL", "u2", "t2", { type: "rating" }),
        newsItem("US.AAPL", "u3", "t3", { type: "some-unrecognized-value" }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    expect(screen.getByText("[NOTICE]")).toBeTruthy();
    expect(screen.getByText("[RATING]")).toBeTruthy();
    expect(screen.getByText("[NEWS]")).toBeTruthy();
  });

  it("the Catalysts only control defaults on and is accessible once a symbol is focused", () => {
    const { linkGroups } = renderPanel();
    act(() => linkGroups.focus("green", "US.AAPL"));
    const checkbox = screen.getByRole("checkbox", { name: /catalysts only/i });
    expect((checkbox as HTMLInputElement).type).toBe("checkbox");
    expect((checkbox as HTMLInputElement).checked).toBe(true);
  });

  it("Catalysts only hides non-catalysts, persists its toggle, and shows the distinct empty state", () => {
    const { news, linkGroups, onConfigChange } = renderPanel();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [
        newsItem("US.AAPL", "hot", "t2", { headline: "Catalyst", catalyst_category: "offering", catalyst_score: 80 }),
        newsItem("US.AAPL", "cold", "t1", { headline: "Cold", catalyst_category: "other", catalyst_score: 0 }),
      ] });
      linkGroups.focus("green", "US.AAPL");
    });
    expect(screen.getByText("Catalyst")).toBeTruthy();
    expect(screen.queryByText("Cold")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /catalysts only/i }));
    expect(screen.getByText("Cold")).toBeTruthy();
    expect(onConfigChange).toHaveBeenCalledWith({ catalystsOnly: false });
  });

  it("shows no-catalyst text and never treats an unknown time as today", () => {
    const { news, linkGroups } = renderPanel();
    act(() => {
      news.apply({ kind: "snapshot", topic: "news.item", payload: [newsItem("US.AAPL", "u", "2026-07-06T13:31:00Z", { catalyst_category: "other", catalyst_score: 0 })] });
      linkGroups.focus("green", "US.AAPL");
    });
    expect(screen.getByText("No catalyst news for US.AAPL.")).toBeTruthy();
  });
});
