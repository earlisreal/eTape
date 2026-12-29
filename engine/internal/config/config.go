// Package config loads eTape's bootstrap TOML config (~/.eTape/config.toml).
// Only the sections the current plan needs are defined; the struct grows in
// later plans. A missing file yields defaults; a malformed file is an error.
package config

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/BurntSushi/toml"
	"github.com/earlisreal/eTape/engine/internal/atomicfile"
)

// OpenD locates the local OpenD gateway.
type OpenD struct {
	Host string `toml:"host"`
	Port int    `toml:"port"`
}

// Addr returns host:port for net.Dial.
func (o OpenD) Addr() string { return net.JoinHostPort(o.Host, strconv.Itoa(o.Port)) }

// Feed configures the market-data feed adapter.
type Feed struct {
	ExtendedTime        bool `toml:"extended_time"`
	OvernightData       bool `toml:"overnight_data"`
	UnsubHysteresisSecs int  `toml:"unsub_hysteresis_secs"`
	// QuotaSlots is the local admission cap; keep it at or below OpenD entitlement.
	QuotaSlots int `toml:"quota_slots"`
	// QuotaWarnHeadroom: warn when account-wide remaining subscription slots
	// drop below this (three focused US symbols' worth). Poll cadence is a
	// code constant (see internal/quota).
	QuotaWarnHeadroom int `toml:"quota_warn_headroom"`
	// HistQuotaWarnRemain: warn when rolling seven-day historical K-line slots remaining
	// drop below this.
	HistQuotaWarnRemain int `toml:"hist_quota_warn_remain"`
}

// MD configures the market-data core.
type MD struct {
	TapeRing      int    `toml:"tape_ring"`
	SessionAnchor string `toml:"session_anchor"` // "HH:MM" ET
}

// AnchorSecs parses SessionAnchor into seconds-since-ET-midnight.
func (m MD) AnchorSecs() (int64, error) {
	t, err := time.Parse("15:04", m.SessionAnchor)
	if err != nil {
		return 0, fmt.Errorf("config: session_anchor %q must be HH:MM: %w", m.SessionAnchor, err)
	}
	return int64(t.Hour())*3600 + int64(t.Minute())*60, nil
}

// Store configures SQLite persistence (journal, bar archives, config, sys_events).
type Store struct {
	DBPath        string `toml:"db_path"`        // empty → resolved to ~/.eTape/etape.db by main
	RetentionDays int    `toml:"retention_days"` // 10s bars pruned at boot beyond this many calendar days; 0 disables
	FlushMs       int    `toml:"flush_ms"`       // writer batch-flush interval
}

// TickRecording controls the isolated market-data evidence archive at boot.
type TickRecording struct {
	Enabled       bool  `toml:"enabled"`
	RetentionDays int   `toml:"retention_days"`
	MaxBytes      int64 `toml:"max_bytes"`
	MinFreeBytes  int64 `toml:"min_free_bytes"`
}

// Venue is one configured execution venue.  ->  [[venue]]
type Venue struct {
	ID              string  `toml:"id"`                   // slug used in events, topics, commands, gate config
	Broker          string  `toml:"broker"`               // tradezero | alpaca | moomoo | sim
	Env             string  `toml:"env"`                  // paper | live
	Credentials     string  `toml:"credentials"`          // key into ~/.eTape/credentials.json
	AccountID       string  `toml:"account_id"`           // broker-specific (TZ accountId, moomoo accID)
	StartingBalance float64 `toml:"starting_balance"`     // sim only; <=0 => DefaultSimStartingBalance
	SlippageBps     float64 `toml:"slippage_bps"`         // sim only; extra adverse bps applied to marketable fills; <=0 => off
	FillModel       string  `toml:"fill_model,omitempty"` // stock simulator; empty defaults to realistic
	FillLatencyMs   int     `toml:"fill_latency_ms"`      // sim only; submit->fill delay, event-time gated; <=0 => off
}

// DefaultSimStartingBalance is what a sim venue is funded with when
// starting_balance is absent or <= 0.
const DefaultSimStartingBalance = 100_000.0

// EffectiveStartingBalance resolves the configured starting balance, applying
// DefaultSimStartingBalance when unset/non-positive.
func (v Venue) EffectiveStartingBalance() float64 {
	if v.StartingBalance <= 0 {
		return DefaultSimStartingBalance
	}
	return v.StartingBalance
}

// GateGlobal caps aggregate risk across all venues.  ->  [gate.global]
type GateGlobal struct {
	MaxDayLoss              float64 `toml:"max_day_loss"`
	MaxSymbolPositionValue  float64 `toml:"max_symbol_position_value"`
	MaxSymbolPositionShares float64 `toml:"max_symbol_position_shares"`
}

// GateVenue caps one venue's risk.  ->  [gate.venue.<id>]
type GateVenue struct {
	MaxOrderValue     float64 `toml:"max_order_value"`
	MaxPositionValue  float64 `toml:"max_position_value"`
	MaxPositionShares float64 `toml:"max_position_shares"`
	MaxOpenOrders     int     `toml:"max_open_orders"`
}

// Gate is the two-layer safety-gate config.  ->  [gate]
type Gate struct {
	Global GateGlobal           `toml:"global"`
	Venue  map[string]GateVenue `toml:"venue"`
}

// SeedConfig is the [seed] section: one-shot auto-configuration markers.
type SeedConfig struct {
	MoomooAttempted bool `toml:"moomoo_attempted"`
}

// UIHub is the [uihub] section: the WS/HTTP server the UI connects to.
type UIHub struct {
	Host          string  `toml:"host"`
	Port          int     `toml:"port"`
	DistDir       string  `toml:"dist_dir"`        // path to built ui/dist; empty => no static file serving (dev proxies /ws)
	OutboundQueue int     `toml:"outbound_queue"`  // per-connection outbound buffer depth; lossless lane overflow => drop + force re-snapshot; latest-wins topics (quotes, book, bars, account, positions, scanner rank, health) coalesce instead
	MDRateHz      float64 `toml:"md_rate_hz"`      // flush rate for md.quote/book/bars/tape/indicator
	AccountRateHz float64 `toml:"account_rate_hz"` // flush rate for exec.account
	PositionMs    int     `toml:"position_ms"`     // batch interval for exec.positions
	TapeSnapshot  int     `toml:"tape_snapshot"`   // recent ticks retained per symbol for the tape snapshot
}

func (u UIHub) Addr() string { return net.JoinHostPort(u.Host, strconv.Itoa(u.Port)) }

// Scan is the [scan] section: pre-market/RTH rank scanner + on-demand float cache.
type Scan struct {
	Enabled        bool    `toml:"enabled"`
	PremarketMs    int     `toml:"premarket_ms"` // rank poll interval before 09:30 ET
	RTHMs          int     `toml:"rth_ms"`       // rank poll interval during RTH
	MinChangePct   float64 `toml:"-"`
	MaxFloatShares float64 `toml:"-"`
	MinVolume      int64   `toml:"-"`
	// These legacy inputs remain readable until their defaults have been saved
	// in the database. Pointers distinguish an omitted key from an explicit 0.
	LegacyMinChangePct   *float64 `toml:"min_change_pct,omitempty"`
	LegacyMaxFloatShares *float64 `toml:"max_float_shares,omitempty"`
	LegacyMinVolume      *int64   `toml:"min_volume,omitempty"`
}

// News is the [news] section: Qot_GetSearchNews polling plus optional
// supplemental public sources.
type News struct {
	Enabled          bool `toml:"enabled"`
	YahooEnabled     bool `toml:"yahoo_enabled"` // experimental Yahoo headline supplement; off by default
	WatchMs          int  `toml:"watch_ms"`      // quota-controlled request-slot interval
	ActiveRefreshMs  int  `toml:"active_refresh_ms"`
	ScannerRefreshMs int  `toml:"scanner_refresh_ms"`
	MaxPerReq        int  `toml:"max_per_req"`
	MaxAgeHours      int  `toml:"max_age_hours"`
}

// StockInfo is the [stockinfo] section: Qot_GetSecuritySnapshot (3203) fundamentals
// + Qot_GetOwnerPlate (3207) industry lookup for the focused-symbol Stock Info panel.
type StockInfo struct {
	Enabled       bool `toml:"enabled"`
	RefreshMs     int  `toml:"refresh_ms"`     // snapshot+industry refresh interval
	MaxPerReq     int  `toml:"max_per_req"`    // codes per 3203/3207 request (snapshot caps at 400)
	YahooMetadata bool `toml:"yahoo_metadata"` // best-effort Yahoo profile country/sector/industry fallback
}

// Watchlist is the [watchlist] section: Qot_GetSecuritySnapshot (3203) batch
// polling for the user-pinned Watchlist panel.
type Watchlist struct {
	Enabled bool `toml:"enabled"`
	PollMs  int  `toml:"poll_ms"` // 3203 poll cadence; 0 => 3000
}

// Health is the [health] section: moomoo probe RTT + sys.health/sys.events emission.
type Health struct {
	Enabled bool `toml:"enabled"`
	ProbeMs int  `toml:"probe_ms"` // probe + sys.health emit interval
}

// Backfill is the [backfill] section: deep-history warm-start + gap-fill at boot.
type Backfill struct {
	Enabled       bool           `toml:"enabled"`
	TenSecondDays int            `toml:"ten_second_days"` // calendar days of 10s history; 0 = current trading cycle
	IntradayDays  int            `toml:"intraday_days"`   // calendar days of 1m history to backfill
	DailyYears    int            `toml:"daily_years"`     // calendar years; 0 = since the 2016-01-01 provider floor
	Concurrency   int            `toml:"concurrency"`     // bounded boot worker pool
	Alpaca        BackfillAlpaca `toml:"alpaca"`
	Yahoo         BackfillYahoo  `toml:"yahoo"`
}

// BackfillAlpaca is the [backfill.alpaca] section: the optional 1m-depth
// fallback source. Uses PAPER creds only (free data; live keys untouched).
// CredsKey is an explicit override naming a credentials.json entry; the
// default "" means auto-resolution against the configured Alpaca venues
// instead (see resolveBackfillAlpacaCreds in cmd/etape) — a standalone key
// literal would otherwise drift out of sync with the credentials-store
// redesign, which regenerates key names on every Venues-UI edit. Either path
// refuses an "alpaca-live" key/venue outright.
type BackfillAlpaca struct {
	Enabled  bool   `toml:"enabled"`
	CredsKey string `toml:"creds_key"` // "" => resolve from a configured non-live alpaca venue
	Feed     string `toml:"feed"`      // "iex" (free) | "sip"
}

// BackfillYahoo is the [backfill.yahoo] section: the zero-config daily-history
// fallback (no credentials). A kill switch for when Yahoo's unofficial
// endpoint misbehaves.
type BackfillYahoo struct {
	Enabled bool `toml:"enabled"`
}

// Config is the engine's bootstrap configuration.
type Config struct {
	TickRecording TickRecording `toml:"tick_recording"`
	OpenD         OpenD         `toml:"opend"`
	Feed          Feed          `toml:"feed"`
	MD            MD            `toml:"md"`
	Store         Store         `toml:"store"`
	Venues        []Venue       `toml:"venue"`
	Gate          Gate          `toml:"gate"`
	Seed          SeedConfig    `toml:"seed"`
	UIHub         UIHub         `toml:"uihub"`
	Scan          Scan          `toml:"scan"`
	News          News          `toml:"news"`
	StockInfo     StockInfo     `toml:"stockinfo"`
	Watchlist     Watchlist     `toml:"watchlist"`
	Health        Health        `toml:"health"`
	Backfill      Backfill      `toml:"backfill"`
}

// Default returns the built-in defaults used when a field or the whole file is absent.
func Default() Config {
	return Config{
		TickRecording: TickRecording{Enabled: true, RetentionDays: 30, MaxBytes: 10 << 30, MinFreeBytes: 2 << 30},
		OpenD:         OpenD{Host: "127.0.0.1", Port: 11111},
		Feed: Feed{ExtendedTime: true, OvernightData: true, UnsubHysteresisSecs: 300, QuotaSlots: 300,
			QuotaWarnHeadroom: 12, HistQuotaWarnRemain: 10},
		MD:    MD{TapeRing: 65536, SessionAnchor: "09:30"},
		Store: Store{DBPath: "", RetentionDays: 30, FlushMs: 250},
		UIHub: UIHub{
			Host: "127.0.0.1", Port: 8686, DistDir: "",
			OutboundQueue: 4096, MDRateHz: 30, AccountRateHz: 4, PositionMs: 100, TapeSnapshot: 200,
		},
		Scan: Scan{
			Enabled: true, PremarketMs: 1000, RTHMs: 1000,
			MinChangePct: 5, MaxFloatShares: 50_000_000, MinVolume: 100_000,
		},
		News:      News{Enabled: true, YahooEnabled: false, WatchMs: 3100, ActiveRefreshMs: 10000, ScannerRefreshMs: 60000, MaxPerReq: 50, MaxAgeHours: 96},
		StockInfo: StockInfo{Enabled: true, RefreshMs: 15000, MaxPerReq: 400, YahooMetadata: true},
		Watchlist: Watchlist{Enabled: true, PollMs: 3000},
		Health:    Health{Enabled: true, ProbeMs: 5000},
		Backfill: Backfill{Enabled: true, TenSecondDays: 0, IntradayDays: 70, DailyYears: 0, Concurrency: 3,
			Alpaca: BackfillAlpaca{Enabled: true, CredsKey: "", Feed: "sip"},
			Yahoo:  BackfillYahoo{Enabled: true},
		},
	}
}

// Load reads the TOML file at path over the defaults. A non-existent file is
// not an error (defaults are returned); a malformed file is.
func Load(path string) (Config, error) {
	cfg := Default()
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		return cfg, nil
	}
	if _, err := toml.DecodeFile(path, &cfg); err != nil {
		return Config{}, fmt.Errorf("config %s: %w", path, err)
	}
	if cfg.Scan.LegacyMinChangePct != nil {
		cfg.Scan.MinChangePct = *cfg.Scan.LegacyMinChangePct
	}
	if cfg.Scan.LegacyMaxFloatShares != nil {
		cfg.Scan.MaxFloatShares = *cfg.Scan.LegacyMaxFloatShares
	}
	if cfg.Scan.LegacyMinVolume != nil {
		cfg.Scan.MinVolume = *cfg.Scan.LegacyMinVolume
	}
	// Older complete configs encoded the former default directly. Migrate only
	// that known-safe value; other invalid cadence values remain actionable.
	if cfg.News.WatchMs == 3000 {
		cfg.News.WatchMs = 3100
	}
	if cfg.Store.RetentionDays < 0 {
		return Config{}, fmt.Errorf("config %s: store.retention_days must be >= 0", path)
	}
	if r := cfg.TickRecording; r.RetentionDays < 1 || r.MaxBytes < 2<<20 || r.MinFreeBytes < 1 {
		return Config{}, fmt.Errorf("config %s: tick_recording requires retention_days >= 1, max_bytes >= 2097152, min_free_bytes >= 1", path)
	}
	if n := cfg.News; n.WatchMs < 3100 || n.ActiveRefreshMs < n.WatchMs || n.ScannerRefreshMs < n.WatchMs || n.MaxPerReq < 1 || n.MaxPerReq > 100 || n.MaxAgeHours <= 0 {
		return Config{}, fmt.Errorf("config %s: news requires watch_ms >= 3100, refresh intervals >= watch_ms, max_per_req 1..100, and max_age_hours > 0", path)
	}
	return cfg, nil
}

// VenueConfig is the file-writable subset of Config the settings UI edits.
type VenueConfig struct {
	Venues []Venue
	Gate   Gate
}

var venueIDRe = regexp.MustCompile(`^[a-z0-9-]+$`)

var validBrokers = map[string]bool{"tradezero": true, "alpaca": true, "moomoo": true, "sim": true, "mexc-sim": true, "mexc": true, "bingx-vst": true, "bingx-live": true, "binance-demo": true}

// ReadVenueConfig parses the TOML file fresh and returns its venue+gate subset.
// A missing file yields the defaults (not an error), matching boot semantics.
func ReadVenueConfig(path string) (VenueConfig, error) {
	c, err := Load(path)
	if err != nil {
		return VenueConfig{}, err
	}
	return VenueConfig{Venues: c.Venues, Gate: c.Gate}, nil
}

// ValidateVenueConfig enforces the settings-UI write rules. credKeys is the set
// of credential names currently present in credentials.json. It returns a
// field-naming error on the first violation and writes nothing.
func ValidateVenueConfig(vc VenueConfig, credKeys []string) error {
	keys := map[string]bool{}
	for _, k := range credKeys {
		keys[k] = true
	}
	seen := map[string]bool{}
	ids := map[string]bool{}
	for _, v := range vc.Venues {
		if v.ID == "" || !venueIDRe.MatchString(v.ID) {
			return fmt.Errorf("venue id %q: must be non-empty and match [a-z0-9-]", v.ID)
		}
		if seen[v.ID] {
			return fmt.Errorf("venue id %q: duplicate", v.ID)
		}
		seen[v.ID] = true
		ids[v.ID] = true
		if !validBrokers[v.Broker] {
			return fmt.Errorf("venue %q: unknown broker %q", v.ID, v.Broker)
		}
		if v.Env != "paper" && v.Env != "live" {
			return fmt.Errorf("venue %q: env %q must be paper or live", v.ID, v.Env)
		}
		if (v.Broker == "mexc-sim" || v.Broker == "bingx-vst" || v.Broker == "binance-demo") && v.Env != "paper" {
			return fmt.Errorf("venue %q: %s requires the paper environment", v.ID, v.Broker)
		}
		if (v.Broker == "mexc" || v.Broker == "bingx-live") && v.Env != "live" {
			return fmt.Errorf("venue %q: %s requires the live environment", v.ID, v.Broker)
		}
		switch v.Broker {
		case "tradezero", "alpaca", "mexc", "bingx-vst", "bingx-live", "binance-demo":
			if !keys[v.Credentials] {
				return fmt.Errorf("venue %q: credentials %q names no existing key", v.ID, v.Credentials)
			}
		}
		if v.Broker == "tradezero" && v.AccountID == "" {
			return fmt.Errorf("venue %q: tradezero requires account_id", v.ID)
		}
		if v.Broker == "moomoo" {
			if v.AccountID == "" {
				return fmt.Errorf("venue %q: moomoo requires account_id", v.ID)
			}
			if _, err := strconv.ParseUint(v.AccountID, 10, 64); err != nil {
				return fmt.Errorf("venue %q: moomoo account_id must be numeric: %w", v.ID, err)
			}
		}
		if v.StartingBalance < 0 {
			return fmt.Errorf("venue %q: starting_balance must be >= 0 (0 = default)", v.ID)
		}
		if v.SlippageBps < 0 {
			return fmt.Errorf("venue %q: slippage_bps must be >= 0 (0 = off)", v.ID)
		}
		if v.FillModel != "" && (v.Broker != "sim" || v.FillModel != "book" && v.FillModel != "realistic") {
			return fmt.Errorf("venue %q: invalid stock simulator fill model", v.ID)
		}
		if v.FillLatencyMs < 0 {
			return fmt.Errorf("venue %q: fill_latency_ms must be >= 0 (0 = off)", v.ID)
		}
	}
	g := vc.Gate.Global
	if g.MaxDayLoss < 0 || g.MaxSymbolPositionValue < 0 || g.MaxSymbolPositionShares < 0 {
		return fmt.Errorf("gate.global: caps must be >= 0 (0 = off)")
	}
	for id, gv := range vc.Gate.Venue {
		if !ids[id] {
			return fmt.Errorf("gate.venue.%s: no venue with that id", id)
		}
		if gv.MaxOrderValue < 0 || gv.MaxPositionValue < 0 || gv.MaxPositionShares < 0 || gv.MaxOpenOrders < 0 {
			return fmt.Errorf("gate.venue.%s: caps must be >= 0 (0 = off)", id)
		}
	}
	return nil
}

// WriteVenueConfig re-reads path into a full Config, replaces its Venues and
// Gate, and re-encodes the whole file atomically. On the FIRST UI-driven write
// it copies the original file to path+".bak" (only if that .bak is absent), so
// the hand-written original — comments and all — is preserved forever.
// Decode→encode loses comments/ordering and any keys unknown to Config; that is
// the accepted trade-off (Config is the engine's entire config surface).
func WriteVenueConfig(path string, vc VenueConfig) error {
	return WriteVenueConfigMigrated(path, vc, nil)
}

// WriteVenueConfigMigrated removes legacy scanner fields only if the exact
// values read at boot have already been persisted in the database.
func WriteVenueConfigMigrated(path string, vc VenueConfig, migrated *Scan) error {
	c, err := Load(path)
	if err != nil {
		return err
	}
	c.Venues = vc.Venues
	c.Gate = vc.Gate
	return writeConfig(path, c, migrated)
}

func writeConfig(path string, c Config, migrated *Scan) error {
	if orig, err := os.ReadFile(path); err == nil {
		bak := path + ".bak"
		if _, statErr := os.Stat(bak); errors.Is(statErr, os.ErrNotExist) {
			if err := atomicfile.Write(bak, orig, 0o644); err != nil {
				return fmt.Errorf("config: write .bak: %w", err)
			}
		}
	}
	if migrated != nil && reflect.DeepEqual(c.Scan.LegacyMinChangePct, migrated.LegacyMinChangePct) &&
		reflect.DeepEqual(c.Scan.LegacyMaxFloatShares, migrated.LegacyMaxFloatShares) &&
		reflect.DeepEqual(c.Scan.LegacyMinVolume, migrated.LegacyMinVolume) {
		c.Scan.LegacyMinChangePct = nil
		c.Scan.LegacyMaxFloatShares = nil
		c.Scan.LegacyMinVolume = nil
	}
	var buf strings.Builder
	if err := toml.NewEncoder(&buf).Encode(c); err != nil {
		return fmt.Errorf("config: encode: %w", err)
	}
	if err := atomicfile.Write(path, []byte(buf.String()), 0o644); err != nil {
		return fmt.Errorf("config: write: %w", err)
	}
	return nil
}

// WriteMoomooSeed re-reads path into a full Config, sets
// Seed.MoomooAttempted = true, appends v to Venues when non-nil, and re-encodes
// the whole file atomically — venue and marker land in ONE write so a crash can
// never split "seeded" from "venue exists". v == nil is the marker-only write
// (multi/zero-account outcomes, or a pre-existing hand-added venue). Mechanics
// mirror WriteVenueConfig exactly (same .bak-once semantics, same
// Load → mutate → encode → atomicfile.Write). Does NOT validate — the caller
// (venueadmin) validates the resulting VenueConfig BEFORE calling.
func WriteMoomooSeed(path string, v *Venue) error {
	return WriteMoomooSeedMigrated(path, v, nil)
}

func WriteMoomooSeedMigrated(path string, v *Venue, migrated *Scan) error {
	c, err := Load(path)
	if err != nil {
		return err
	}
	c.Seed.MoomooAttempted = true
	if v != nil {
		c.Venues = append(c.Venues, *v)
	}
	return writeConfig(path, c, migrated)
}

// DefaultVenueConfig is the first-run venue seed: one paper "sim" practice
// venue funded with DefaultSimStartingBalance and no gate caps (matching the
// settings UI's "add venue" default). Kept here so the seed content lives next
// to the Venue schema and stays unit-testable.
func DefaultVenueConfig() VenueConfig {
	return VenueConfig{
		Venues: []Venue{{
			ID: "sim-paper", Broker: "sim", Env: "paper",
			StartingBalance: DefaultSimStartingBalance, // explicit so file + UI both show 100000
		}},
	}
}

// SeedDefaultIfMissing writes DefaultVenueConfig() to path when no config file
// exists yet (first run), so a fresh install comes up with a ready-to-use sim
// practice venue instead of zero configured venues. It is a no-op when the
// file already exists — an existing config, even one the user deliberately
// emptied of venues, is never touched.
func SeedDefaultIfMissing(path string) (seeded bool, err error) {
	if _, statErr := os.Stat(path); statErr == nil {
		return false, nil
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return false, statErr
	}
	// ~/.eTape may not exist yet this early in boot (the db-dir MkdirAll in
	// main runs later), so create the parent dir ourselves.
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return false, err
	}
	if err := WriteVenueConfig(path, DefaultVenueConfig()); err != nil {
		return false, err
	}
	return true, nil
}
