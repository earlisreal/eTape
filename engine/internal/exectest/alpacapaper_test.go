package exectest

import (
	"context"
	"encoding/json"
	"math/rand"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/broker/alpaca"
	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/config"
	"github.com/earlisreal/eTape/engine/internal/creds"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/session"
)

// waitForBrokerEvent drains ch until pred matches an event, or fails the test
// after a timeout. Named distinctly from lifecycle_test.go's waitUpdate
// (which drains exec.Core's Update channel, not an adapter's raw
// exec.BrokerEvent channel).
func waitForBrokerEvent(t *testing.T, ch <-chan exec.BrokerEvent, pred func(exec.BrokerEvent) bool) exec.BrokerEvent {
	t.Helper()
	deadline := time.After(15 * time.Second)
	for {
		select {
		case e := <-ch:
			if pred(e) {
				return e
			}
		case <-deadline:
			t.Fatal("waitForBrokerEvent: timed out waiting for a matching event")
			return nil
		}
	}
}

// TestAlpacaPaper_SubmitCancel_OptIn is an opt-in, real-network integration
// test against Alpaca's PAPER API (never live). It is skipped unless
// ETAPE_ALPACA_PAPER=1 or ETAPE_ALPACA_PAPER=overnight is set for an explicitly
// authorized paper check. CI never sets it. The overnight mode checks the
// active session before submitting and exercises the explicit route.
//
// When it does run, it places a single $1 limit buy on AAPL — far enough
// below any realistic market price that it can never be marketable — asserts
// it reaches Accepted, then cancels it immediately. Paper only.
func TestAlpacaPaper_SubmitCancel_OptIn(t *testing.T) {
	orderSession := exec.SessionAuto
	switch os.Getenv("ETAPE_ALPACA_PAPER") {
	case "overnight":
		if session.PhaseAt(time.Now()) != session.Overnight {
			t.Fatal("the overnight paper check requires an open overnight session")
		}
		orderSession = exec.SessionOvernight
	case "1":
	default:
		t.Skip("set ETAPE_ALPACA_PAPER=1 or overnight to run the paper integration test")
	}
	f, err := creds.Load(creds.DefaultPath())
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(filepath.Join(filepath.Dir(creds.DefaultPath()), "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	var credentials string
	for _, venue := range cfg.Venues {
		if venue.Broker == "alpaca" && venue.Env == "paper" {
			credentials = venue.Credentials
			break
		}
	}
	if credentials == "" {
		t.Fatal("no configured Alpaca paper credentials")
	}
	pair, err := f.Get(credentials)
	if err != nil {
		t.Fatal(err)
	}

	al, err := alpaca.New(alpaca.Config{Venue: "alpaca-paper", Env: "paper", Creds: pair, Clock: clock.System{}})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	go al.Run(ctx)

	oid := exec.NewOrderIDGen(clock.System{}, rand.New(rand.NewSource(time.Now().UnixNano()))).Next()
	cleaned := false
	t.Cleanup(func() {
		if !cleaned {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := al.CancelOrder(cleanupCtx, oid); err != nil {
				t.Logf("paper cleanup for client order %s: %v", oid, err)
			}
		}
	})
	ack, err := al.SubmitOrder(ctx, exec.OrderRequest{
		Venue: "alpaca-paper", Symbol: "AAPL", Side: exec.SideBuy, Type: exec.TypeLimit, TIF: exec.TIFDay,
		Qty: 1, LimitPrice: 1.00, ClientOrderID: oid, Session: orderSession,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !ack.Accepted {
		cleaned = true
		t.Fatalf("paper order rejected: %s", ack.Message)
	}
	if orderSession == exec.SessionOvernight {
		waitForPaperOvernightStatus(t, pair, oid, "accepted", "new")
		if err := al.CancelOrder(ctx, oid); err != nil {
			t.Fatalf("cancel: %v", err)
		}
		waitForPaperOvernightStatus(t, pair, oid, "canceled")
		cleaned = true
		t.Log("Alpaca paper overnight limit accepted and canceled")
		return
	}
	waitForBrokerEvent(t, al.Events(), func(e exec.BrokerEvent) bool { oa, ok := e.(exec.OrderAccepted); return ok && oa.OID == oid })
	if err := al.CancelOrder(ctx, oid); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	waitForBrokerEvent(t, al.Events(), func(e exec.BrokerEvent) bool { oc, ok := e.(exec.OrderCanceled); return ok && oc.OID == oid })
	cleaned = true
	t.Logf("Alpaca paper %s limit accepted and canceled", orderSession)
}

func waitForPaperOvernightStatus(t *testing.T, pair creds.Pair, oid string, states ...string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	var status string
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://paper-api.alpaca.markets/v2/orders:by_client_order_id?client_order_id="+url.QueryEscape(oid), nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("APCA-API-KEY-ID", pair.KeyID)
		req.Header.Set("APCA-API-SECRET-KEY", pair.SecretKey)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var order struct {
			Status        string `json:"status"`
			FilledQty     string `json:"filled_qty"`
			ExtendedHours bool   `json:"extended_hours"`
		}
		err = json.NewDecoder(resp.Body).Decode(&order)
		resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK || !order.ExtendedHours || order.FilledQty != "0" {
			t.Fatalf("unexpected paper order response: HTTP %d, status %q, extended hours %t, filled quantity %q, decode %v",
				resp.StatusCode, order.Status, order.ExtendedHours, order.FilledQty, err)
		}
		status = order.Status
		for _, state := range states {
			if status == state {
				return
			}
		}
		select {
		case <-ctx.Done():
			t.Fatalf("paper order stayed %q, expected %v", status, states)
		case <-ticker.C:
		}
	}
}
