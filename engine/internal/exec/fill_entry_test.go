package exec

import "testing"

func TestFillEntryPriceFollowsRemainingPosition(t *testing.T) {
	const venue, symbol = VenueID("sim"), "US.AAPL"
	core := &Core{state: NewState([]VenueID{venue})}
	core.state.SetPositionsReady(venue, true)

	for _, step := range []struct {
		side  Side
		qty   float64
		price float64
		entry float64
	}{
		{SideBuy, 100, 10, 0},
		{SideSell, 50, 11, 10},
		{SideBuy, 50, 12, 0},
		{SideSell, 120, 13, 11}, // Long residual at $11, then short 20 at $13.
		{SideCover, 20, 12, 13},
	} {
		fill := Fill{Venue: venue, Symbol: symbol, Side: step.side, Qty: step.qty, Price: step.price}
		if got := core.fillEntryPrice(OrderFilled{F: fill}); got != step.entry {
			t.Errorf("%s %g @ %g: entry = %g, want %g", step.side, step.qty, step.price, got, step.entry)
		}
		core.applyPositionEffect(BrokerPositionEffect{Venue: venue, Symbol: symbol, Side: step.side, Qty: step.qty, Price: step.price})
	}
}
