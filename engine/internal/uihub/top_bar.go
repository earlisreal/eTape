package uihub

import (
	"context"
	"errors"
	"time"

	"github.com/earlisreal/eTape/engine/internal/eligibility"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type topBarCall struct {
	done     chan struct{}
	finished bool
	expires  time.Time
	retryAt  time.Time
	value    wsmsg.TopBarEligibility
	visits   map[string]int
}

func (q *queries) queryTopBarEligibility(ctx context.Context, a wsmsg.QueryTopBarEligibilityArgs) wsmsg.TopBarEligibility {
	a.Symbol = canonicalEligibilitySymbol(a.Symbol)
	result := wsmsg.TopBarEligibility{Venue: a.Venue, Symbol: a.Symbol, Refresh: a.Refresh}
	if !alpacaMarginSymbol.MatchString(a.Symbol) || len(a.Refresh) == 0 || len(a.Refresh) > 256 {
		result.Error = "Invalid eligibility target"
		return result
	}
	if q.eligibility == nil {
		result.Error = "Eligibility unavailable"
		return result
	}
	provider, _ := q.eligibility.ProviderFor(exec.VenueID(a.Venue))
	source, ok := provider.(eligibility.TopBarProvider)
	if !ok {
		result.Error = "Eligibility unavailable for this venue"
		return result
	}

	now := q.clk.Now()
	key := a
	key.Window, key.Visit = "", 0
	q.topBarMu.Lock()
	var oldestKey wsmsg.QueryTopBarEligibilityArgs
	var oldest time.Time
	for checkKey, call := range q.topBarChecks {
		if call.finished && !call.expires.After(now) {
			delete(q.topBarChecks, checkKey)
			continue
		}
		if call.finished && (oldest.IsZero() || call.expires.Before(oldest)) {
			oldestKey, oldest = checkKey, call.expires
		}
	}
	call := q.topBarChecks[key]
	if call != nil && call.join(a) {
		q.topBarMu.Unlock()
		select {
		case <-call.done:
			return topBarResult(call, q.clk.Now())
		case <-ctx.Done():
			result.Error = "Eligibility check disconnected"
			return result
		}
	}
	if q.topBarChecks == nil {
		q.topBarChecks = make(map[wsmsg.QueryTopBarEligibilityArgs]*topBarCall)
	}
	if len(q.topBarChecks) >= 128 && call == nil {
		if oldest.IsZero() {
			q.topBarMu.Unlock()
			result.RetryMs = 500
			return result
		}
		delete(q.topBarChecks, oldestKey)
	}
	call = &topBarCall{done: make(chan struct{})}
	call.join(a)
	q.topBarChecks[key] = call
	q.topBarMu.Unlock()

	// Several windows can share one admitted check. Closing its first window
	// does not cancel delivery to the others. The lookup has its own deadline.
	request, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	asset, err := source.CheckTopBarEligibility(request, a.Symbol)
	cancel()
	switch {
	case errors.Is(err, eligibility.ErrAssetNotFound):
		result.Error = "Alpaca has no asset listing for this symbol"
	case errors.Is(err, context.DeadlineExceeded):
		result.Error = "Alpaca eligibility check timed out"
	case err != nil:
		result.Error = "Could not check eligibility with Alpaca"
	case asset.RetryAfter == 0:
		result.Flags = wsmsg.VenueInstrumentEligibility{Supported: true, Found: true,
			Tradable: asset.Tradable, Shortable: asset.Shortable, Marginable: asset.Marginable,
			Fractionable: asset.Fractionable, FractionalEHEnabled: asset.FractionalEHEnabled}
		result.Status, result.Borrow, result.CheckedMs = asset.Status, asset.Borrow, asset.CheckedAt.UnixMilli()
	}
	result.RateLimited = asset.Sent && asset.RetryAfter > 0

	now = q.clk.Now()
	q.topBarMu.Lock()
	call.value, call.finished = result, true
	call.expires = now.Add(2 * time.Second)
	if asset.RetryAfter > 0 {
		call.retryAt = now.Add(asset.RetryAfter)
		if call.retryAt.Before(call.expires) {
			call.expires = call.retryAt
		}
	}
	close(call.done)
	q.topBarMu.Unlock()
	return topBarResult(call, now)
}

// Coalesce simultaneous reconnects across workspaces. A new reconnect from
// an already participating window starts a new check.
func (call *topBarCall) join(a wsmsg.QueryTopBarEligibilityArgs) bool {
	if !a.Reconnect || a.Window == "" || len(a.Window) > 64 {
		return true
	}
	if visit, ok := call.visits[a.Window]; ok {
		return visit == a.Visit
	}
	if call.visits == nil {
		call.visits = make(map[string]int)
	}
	if len(call.visits) < 128 {
		call.visits[a.Window] = a.Visit
	}
	return true
}

func topBarResult(call *topBarCall, now time.Time) wsmsg.TopBarEligibility {
	value := call.value
	if !call.retryAt.IsZero() {
		value.RetryMs = max(1, call.retryAt.Sub(now).Milliseconds()+1)
	}
	return value
}

func (q *queries) topBarSession() wsmsg.TopBarSession {
	now := q.clk.Now()
	phase := session.PhaseAt(now)
	d := session.Schedule(now)
	end := d.Date.AddDate(0, 0, 1)
	if d.TradingDay {
		pre := time.Date(d.Date.Year(), d.Date.Month(), d.Date.Day(), 4, 0, 0, 0, session.Loc())
		for _, boundary := range []time.Time{pre, d.Open, d.Close, d.DataClose} {
			if boundary.After(now) {
				end = boundary
				break
			}
		}
	}
	return wsmsg.TopBarSession{Phase: phase.String(), PhaseRefreshMs: end.Sub(now).Milliseconds() + 1}
}
