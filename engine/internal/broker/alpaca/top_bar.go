package alpaca

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/earlisreal/eTape/engine/internal/eligibility"
)

const (
	topBarRequestsPerMinute = 20
	topBarTradingReserve    = 20
	topBarTokenWait         = 350 * time.Millisecond
)

// TopBarBudget shares the display allowance across adapters in one engine.
// The Trading API's existing admission rules remain independent.
type TopBarBudget struct {
	mu          sync.Mutex
	credentials map[[2]string]*topBarAllowance
	accounts    map[[2]string]*topBarAllowance
}

type topBarAllowance struct {
	sent       []time.Time
	reset      time.Time
	remaining  int
	blocked    time.Time
	identified bool
}

func NewTopBarBudget() *TopBarBudget {
	return &TopBarBudget{
		credentials: make(map[[2]string]*topBarAllowance),
		accounts:    make(map[[2]string]*topBarAllowance),
	}
}

func (rc *restClient) topBarAllowanceLocked() *topBarAllowance {
	key := [2]string{rc.base, rc.keyID}
	if allowance := rc.topBarBudget.credentials[key]; allowance != nil {
		return allowance
	}
	allowance := &topBarAllowance{}
	rc.topBarBudget.credentials[key] = allowance
	return allowance
}

func (rc *restClient) identifyTopBarAccount(id string) {
	if id == "" {
		return
	}
	b := rc.topBarBudget
	b.mu.Lock()
	defer b.mu.Unlock()
	current := rc.topBarAllowanceLocked()
	key := [2]string{rc.base, id}
	known := b.accounts[key]
	if known == nil {
		current.identified = true
		b.accounts[key] = current
		return
	}
	if known == current {
		return
	}
	known.sent = append(known.sent, current.sent...)
	slices.SortFunc(known.sent, time.Time.Compare)
	known.blocked = laterTime(known.blocked, current.blocked)
	known.observe(current.remaining, current.reset)
	for credential, allowance := range b.credentials {
		if allowance == current {
			b.credentials[credential] = known
		}
	}
}

func laterTime(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

func (a *topBarAllowance) observe(remaining int, reset time.Time) {
	if reset.IsZero() || reset.Before(a.reset) {
		return
	}
	if reset.After(a.reset) {
		a.reset, a.remaining = reset, remaining
	} else {
		a.remaining = min(a.remaining, remaining)
	}
}

func (rc *restClient) observeTopBarBudget(resp *http.Response) {
	if resp.StatusCode != http.StatusTooManyRequests && resp.Header.Get("X-RateLimit-Remaining") == "" {
		return
	}
	now := rc.clk.Now()
	epoch, resetErr := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64)
	reset := time.Unix(epoch, 0)
	if resetErr != nil || !reset.After(now) || reset.After(now.Add(2*time.Minute)) {
		reset = time.Time{}
	}
	remaining, err := strconv.Atoi(resp.Header.Get("X-RateLimit-Remaining"))
	limit, limitErr := strconv.Atoi(resp.Header.Get("X-RateLimit-Limit"))
	if limitErr == nil && limit > 0 {
		remaining = min(remaining, limit)
	}
	b := rc.topBarBudget
	b.mu.Lock()
	defer b.mu.Unlock()
	a := rc.topBarAllowanceLocked()
	if err == nil && remaining >= 0 {
		a.observe(remaining, reset)
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		if reset.IsZero() {
			reset = now.Add(time.Minute)
		}
		a.blocked = laterTime(a.blocked, reset)
	}
}

func (rc *restClient) admitTopBarCheck(ctx context.Context) (time.Duration, error) {
	b := rc.topBarBudget
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	now := rc.clk.Now()
	a := rc.topBarAllowanceLocked()
	next := rc.topBarNextRequestLocked(now, a)
	if next.After(now) {
		return next.Sub(now), nil
	}
	if !rc.bucket.AllowWithReserve(4) {
		return topBarTokenWait, nil
	}
	a.sent = append(a.sent, now)
	if a.reset.After(now) {
		a.remaining--
	}
	return 0, nil
}

func (rc *restClient) topBarNextRequestLocked(now time.Time, account *topBarAllowance) time.Time {
	var sent []time.Time
	var next time.Time
	seen := make(map[*topBarAllowance]bool)
	for key, allowance := range rc.topBarBudget.credentials {
		// Until the ordinary account reads establish identities, another key
		// in this environment could belong to the same account.
		if key[0] != rc.base || seen[allowance] ||
			(allowance != account && allowance.identified && account.identified) {
			continue
		}
		seen[allowance] = true
		allowance.sent = slices.DeleteFunc(allowance.sent, func(t time.Time) bool { return !t.Add(time.Minute).After(now) })
		sent = append(sent, allowance.sent...)
		next = laterTime(next, allowance.blocked)
		if allowance.remaining <= topBarTradingReserve {
			next = laterTime(next, allowance.reset)
		}
	}
	if excess := len(sent) - topBarRequestsPerMinute; excess >= 0 {
		slices.SortFunc(sent, time.Time.Compare)
		next = laterTime(next, sent[excess].Add(time.Minute))
	}
	return next
}

func (a *Adapter) CheckTopBarEligibility(ctx context.Context, symbol string) (eligibility.TopBarCheck, error) {
	rc := a.rest
	wait, err := rc.admitTopBarCheck(ctx)
	if err != nil || wait > 0 {
		return eligibility.TopBarCheck{RetryAfter: wait}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	symbol = assetCacheKey(symbol)
	resp, err := rc.doHTTPWithHeaders(ctx, http.MethodGet, "/v2/assets/"+url.PathEscape(symbol), nil, nil)
	if err != nil {
		return eligibility.TopBarCheck{}, err
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		_ = resp.Body.Close()
		rc.topBarBudget.mu.Lock()
		delay := rc.topBarAllowanceLocked().blocked.Sub(rc.clk.Now())
		rc.topBarBudget.mu.Unlock()
		return eligibility.TopBarCheck{RetryAfter: max(delay, time.Millisecond), Sent: true}, nil
	}
	asset, err := decodeAssetLookup(resp, symbol)
	if err != nil {
		return eligibility.TopBarCheck{}, err
	}
	if asset.Symbol == "" {
		return eligibility.TopBarCheck{}, eligibility.ErrAssetNotFound
	}
	if asset.Status != "" && asset.Status != "active" && asset.Status != "inactive" {
		return eligibility.TopBarCheck{}, errors.New("unrecognized asset status")
	}
	return eligibility.TopBarCheck{
		Eligibility: eligibility.Eligibility{
			Tradable: asset.Tradable, Shortable: asset.Shortable, Marginable: asset.Marginable,
			Fractionable: asset.Fractionable, FractionalEHEnabled: assetFractionalEH(asset),
		},
		Status: asset.Status, Borrow: asset.BorrowStatus, CheckedAt: a.clk.Now(),
	}, nil
}
