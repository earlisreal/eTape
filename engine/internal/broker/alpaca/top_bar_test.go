package alpaca

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/creds"
	"github.com/earlisreal/eTape/engine/internal/eligibility"
	"github.com/earlisreal/eTape/engine/internal/exec"
)

func TestTopBarCheckReadsCurrentAssetWithoutChangingOrderEligibility(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/v2/assets", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `[{"symbol":"ABC","tradable":true,"shortable":true}]`)
	})
	mux.HandleFunc("/v2/assets/ABC", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"symbol":"ABC","status":"active","tradable":false,"shortable":false}`)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	clk := clock.NewFake(time.Unix(0, 0))
	a, err := New(Config{Venue: "paper", RESTBase: server.URL, Clock: clk})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.LoadActiveAssets(t.Context()); err != nil {
		t.Fatal(err)
	}
	clk.Advance(time.Second)
	current, err := a.CheckTopBarEligibility(t.Context(), "US.ABC")
	if err != nil || current.Tradable == nil || *current.Tradable {
		t.Fatalf("Top Bar check = %+v, err = %v", current, err)
	}
	order, found, err := a.VenueInstrumentEligibility(t.Context(), "US.ABC")
	if err != nil || !found || order.Tradable == nil || !*order.Tradable {
		t.Fatalf("existing eligibility = %+v, found = %v, err = %v", order, found, err)
	}
}

func TestTopBarCheckHandlesUnavailableAndPartialAssets(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/v2/assets/INACTIVE", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"symbol":"INACTIVE","status":"inactive","tradable":false}`)
	})
	mux.HandleFunc("/v2/assets/WRONG", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"symbol":"OTHER","status":"active","tradable":true}`)
	})
	mux.HandleFunc("/v2/assets/SLOW", func(_ http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	clk := clock.NewFake(time.Unix(0, 0))
	a, err := New(Config{Venue: "paper", RESTBase: server.URL, Clock: clk})
	if err != nil {
		t.Fatal(err)
	}
	asset, err := a.CheckTopBarEligibility(t.Context(), "US.INACTIVE")
	if err != nil || asset.Status != "inactive" || asset.Tradable == nil || *asset.Tradable || asset.Shortable != nil {
		t.Fatalf("inactive asset with omitted shortable: %+v, %v", asset, err)
	}
	clk.Advance(time.Second)
	if check, err := a.CheckTopBarEligibility(t.Context(), "US.MISSING"); !errors.Is(err, eligibility.ErrAssetNotFound) || !check.CheckedAt.IsZero() {
		t.Fatalf("missing asset: %+v, %v", check, err)
	}
	clk.Advance(time.Second)
	if check, err := a.CheckTopBarEligibility(t.Context(), "US.WRONG"); err == nil || !check.CheckedAt.IsZero() {
		t.Fatalf("mismatched symbol: %+v, %v", check, err)
	}
	clk.Advance(time.Second)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Millisecond)
	defer cancel()
	if check, err := a.CheckTopBarEligibility(ctx, "US.SLOW"); !errors.Is(err, context.DeadlineExceeded) || !check.CheckedAt.IsZero() {
		t.Fatalf("request deadline: %+v, %v", check, err)
	}
}

func TestTopBarCheckYieldsWhenTradingHasUsedOneToken(t *testing.T) {
	var calls atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/v2/account", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"id":"example"}`)
	})
	mux.HandleFunc("/v2/assets/ABC", func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		fmt.Fprint(w, `{"symbol":"ABC","status":"active"}`)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	clk := clock.NewFake(time.Unix(0, 0))
	a, err := New(Config{Venue: "paper", RESTBase: server.URL, Clock: clk})
	if err != nil {
		t.Fatal(err)
	}
	if _, admitted, _, err := a.PollAccount(t.Context()); err != nil || !admitted {
		t.Fatalf("account poll admitted=%v, err=%v", admitted, err)
	}
	check, err := a.CheckTopBarEligibility(t.Context(), "US.ABC")
	if err != nil || check.RetryAfter <= 0 || calls.Load() != 0 {
		t.Fatalf("background work consumed the reserve: %+v, %v, %d requests", check, err, calls.Load())
	}
	clk.Advance(check.RetryAfter)
	if check, err := a.CheckTopBarEligibility(t.Context(), "US.ABC"); err != nil || check.CheckedAt.IsZero() {
		t.Fatalf("after token refill: %+v, %v", check, err)
	}
}

func TestTopBarCheckSharesAccountBudgetAcrossVenueAliases(t *testing.T) {
	var calls atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/v2/account", func(w http.ResponseWriter, r *http.Request) {
		id := "live"
		if r.Header.Get("APCA-API-KEY-ID") == "paper" {
			id = "paper"
		}
		fmt.Fprintf(w, `{"id":%q}`, id)
	})
	mux.HandleFunc("/v2/assets/ABC", func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		fmt.Fprint(w, `{"symbol":"ABC","status":"active"}`)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	clk := clock.NewFake(time.Unix(0, 0))
	budget := NewTopBarBudget()
	adapter := func(name string) *Adapter {
		a, err := New(Config{Venue: exec.VenueID("venue-" + name), RESTBase: server.URL, Clock: clk,
			Creds: creds.Pair{KeyID: name}, TopBarBudget: budget})
		if err != nil {
			t.Fatal(err)
		}
		if _, admitted, _, err := a.PollAccount(t.Context()); err != nil || !admitted {
			t.Fatalf("account poll admitted=%v, err=%v", admitted, err)
		}
		return a
	}
	first, alias, paper := adapter("first"), adapter("alias"), adapter("paper")
	for i := range 20 {
		clk.Advance(time.Second)
		a := []*Adapter{first, alias}[i%2]
		check, err := a.CheckTopBarEligibility(t.Context(), "US.ABC")
		if err != nil || check.CheckedAt.IsZero() {
			t.Fatalf("request %d: %+v, %v", i, check, err)
		}
	}
	for _, a := range []*Adapter{first, alias} {
		check, err := a.CheckTopBarEligibility(t.Context(), "US.ABC")
		if err != nil || check.RetryAfter != 41*time.Second {
			t.Fatalf("account quota: %+v, %v", check, err)
		}
	}
	if check, err := paper.CheckTopBarEligibility(t.Context(), "US.ABC"); err != nil || check.CheckedAt.IsZero() {
		t.Fatalf("independent account: %+v, %v", check, err)
	}
	clk.Advance(41 * time.Second)
	if check, err := alias.CheckTopBarEligibility(t.Context(), "US.ABC"); err != nil || check.CheckedAt.IsZero() {
		t.Fatalf("quota reset: %+v, %v", check, err)
	}
	if calls.Load() != 22 {
		t.Fatalf("sent %d lookups, want 22", calls.Load())
	}
}

func TestTopBarCheckDefersAfterTradingAPI429(t *testing.T) {
	for _, test := range []struct {
		name   string
		header string
		wait   time.Duration
	}{{"absent", "", time.Minute}, {"valid", "1030", 30 * time.Second},
		{"overflow", "999999999999999999999", time.Minute}, {"distant", "50000", time.Minute}} {
		t.Run(test.name, func(t *testing.T) {
			clk := clock.NewFake(time.Unix(1000, 0))
			mux := http.NewServeMux()
			mux.HandleFunc("/v2/account", func(w http.ResponseWriter, _ *http.Request) {
				if test.header != "" {
					w.Header().Set("X-RateLimit-Reset", test.header)
				}
				w.WriteHeader(http.StatusTooManyRequests)
			})
			mux.HandleFunc("/v2/assets/ABC", func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, `{"symbol":"ABC","status":"active"}`)
			})
			server := httptest.NewServer(mux)
			defer server.Close()
			a, err := New(Config{Venue: "paper", RESTBase: server.URL, Clock: clk})
			if err != nil {
				t.Fatal(err)
			}
			if _, admitted, _, err := a.PollAccount(t.Context()); err == nil || !admitted {
				t.Fatalf("account poll admitted=%v, err=%v", admitted, err)
			}
			if check, err := a.CheckTopBarEligibility(t.Context(), "US.ABC"); err != nil || check.RetryAfter != test.wait {
				t.Fatalf("deferral: %+v, %v", check, err)
			}
			clk.Advance(test.wait)
			if check, err := a.CheckTopBarEligibility(t.Context(), "US.ABC"); err != nil || check.CheckedAt.IsZero() {
				t.Fatalf("after reset: %+v, %v", check, err)
			}
		})
	}
}
