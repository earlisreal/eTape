package store

// schemaSQL is eTape's SQLite schema for archived bars, config docs,
// sys_events, and execution persistence. All timestamps are epoch
// milliseconds (INTEGER), matching the domain's TsMs/BucketMs int64 fields.
const schemaSQL = `
CREATE TABLE IF NOT EXISTS scanner_history (
 id INTEGER PRIMARY KEY,
 workspace_id TEXT NOT NULL,
 panel_id TEXT NOT NULL,
 cycle_start_ms INTEGER NOT NULL,
 hit_ms INTEGER NOT NULL,
 hit_date TEXT NOT NULL,
 session TEXT NOT NULL,
 symbol TEXT NOT NULL,
 price REAL,
 change_pct REAL,
 float_shares REAL,
 session_volume INTEGER,
 trades_per_min INTEGER,
 trade_rate_seconds INTEGER,
 trade_rate_sample_ms INTEGER,
 UNIQUE(workspace_id,panel_id,cycle_start_ms,symbol)
);
CREATE INDEX IF NOT EXISTS scanner_history_page ON scanner_history(workspace_id,panel_id,hit_date,hit_ms DESC,id DESC);
CREATE INDEX IF NOT EXISTS scanner_history_expiry ON scanner_history(hit_date);

CREATE TABLE IF NOT EXISTS scanner_boards (
	scanner_id TEXT PRIMARY KEY,
	cycle_ms INTEGER NOT NULL,
	payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bars_10s (
  symbol TEXT NOT NULL, ts INTEGER NOT NULL,
  o REAL, h REAL, l REAL, c REAL, v INTEGER,
  PRIMARY KEY (symbol, ts)
);
CREATE TABLE IF NOT EXISTS bars_1m (
  symbol TEXT NOT NULL, ts INTEGER NOT NULL,
  o REAL, h REAL, l REAL, c REAL, v INTEGER,
  PRIMARY KEY (symbol, ts)
);
CREATE TABLE IF NOT EXISTS bars_daily (
  symbol TEXT NOT NULL, ts INTEGER NOT NULL,
  o REAL, h REAL, l REAL, c REAL, v INTEGER,
  PRIMARY KEY (symbol, ts)
);
CREATE TABLE IF NOT EXISTS bar_archive_ranges (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (symbol, timeframe, from_ts, to_ts)
);
CREATE INDEX IF NOT EXISTS idx_bar_archive_ranges_lookup
  ON bar_archive_ranges(symbol, timeframe, from_ts, to_ts);
CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS price_alerts (
  id TEXT PRIMARY KEY, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS price_alert_triggers (
  id TEXT PRIMARY KEY, alert_id TEXT NOT NULL, ts INTEGER NOT NULL, payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_price_alert_triggers_ts ON price_alert_triggers(ts);
CREATE TABLE IF NOT EXISTS sys_events (
  seq    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,
  kind   TEXT    NOT NULL,
  detail TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS exec_events (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       INTEGER NOT NULL,
  source   TEXT    NOT NULL,
  venue    TEXT    NOT NULL,
  type     TEXT    NOT NULL,
  order_id TEXT    NOT NULL,
  payload  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exec_events_ts ON exec_events(ts);
CREATE INDEX IF NOT EXISTS idx_exec_events_order_id ON exec_events(order_id);
CREATE TABLE IF NOT EXISTS fills (
  fill_id  INTEGER PRIMARY KEY AUTOINCREMENT,
  seq      INTEGER NOT NULL REFERENCES exec_events(seq),
  order_id TEXT    NOT NULL,
  symbol   TEXT    NOT NULL,
  side     TEXT    NOT NULL,
  qty      REAL    NOT NULL,
  price    REAL    NOT NULL,
  ts       INTEGER NOT NULL,
  venue    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fills_seq ON fills(seq);
CREATE INDEX IF NOT EXISTS idx_fills_venue_seq ON fills(venue,seq);
CREATE INDEX IF NOT EXISTS idx_fills_symbol_ts ON fills(symbol, ts);
CREATE INDEX IF NOT EXISTS idx_fills_venue_ts ON fills(venue, ts);
CREATE TABLE IF NOT EXISTS exec_cycle_checkpoints (
  venue TEXT PRIMARY KEY,
  start_ts INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_periods (
  id TEXT PRIMARY KEY, venue TEXT NOT NULL, started_ms INTEGER NOT NULL,
  ended_ms INTEGER, payload TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS paper_active_venue ON paper_periods(venue) WHERE ended_ms IS NULL;
CREATE TABLE IF NOT EXISTS paper_executions (
  id TEXT PRIMARY KEY, period TEXT NOT NULL REFERENCES paper_periods(id),
  seq INTEGER NOT NULL UNIQUE REFERENCES exec_events(seq)
);
CREATE INDEX IF NOT EXISTS paper_executions_period ON paper_executions(period,seq);
CREATE TABLE IF NOT EXISTS paper_trades (
  seq INTEGER PRIMARY KEY REFERENCES exec_events(seq),
  period TEXT NOT NULL REFERENCES paper_periods(id), cycle TEXT NOT NULL UNIQUE, payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS paper_trades_period ON paper_trades(period,seq DESC);
`
