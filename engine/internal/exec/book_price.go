package exec

import (
	"fmt"
	"math"
)

// BookPrice is an opt-in price recipe. An empty side selects the aggressive
// side for the order. Offsets use the same signed units as Quote Offset.
type BookPrice struct {
	Level  int          `json:"level"`
	Side   string       `json:"side,omitempty"`
	Offset LimitCushion `json:"offset"`
}

func cushionBookPrice(cushion LimitCushion) *BookPrice {
	if cushion.BookLevel == 0 {
		return nil
	}
	return &BookPrice{Level: cushion.BookLevel}
}

func (p BookPrice) valid() bool {
	return p.Level >= 1 && p.Level <= 60 &&
		(p.Side == "" || p.Side == "BID" || p.Side == "ASK") &&
		(p.Offset.Unit == "" || p.Offset.Unit == "$" || p.Offset.Unit == "%") &&
		!math.IsNaN(p.Offset.Value) && !math.IsInf(p.Offset.Value, 0)
}

func (c *Core) resolveBookPrice(symbol string, side Side, recipe BookPrice, allowCrossedBook bool) (float64, string) {
	b, ok := c.trailBooks[symbol]
	if !ok || b.Generation == 0 || b.depthClockInvalid {
		return 0, "order book unavailable"
	}
	if d, ok := c.heldDemand.(interface{ BookLoss() uint64 }); ok && d.BookLoss() != b.Loss {
		return 0, "order book feed gap"
	}
	if d, ok := c.heldDemand.(BookCoverageController); ok {
		coverage := d.TrailBookCoverage(symbol)
		if coverage == 0 || coverage != b.Coverage {
			return 0, "order book coverage unavailable"
		}
	}
	if !allowCrossedBook && finitePositive(b.Bid) && finitePositive(b.Ask) && b.Bid > b.Ask {
		return 0, "order book crossed"
	}
	levels, label := b.Bids, "Bid"
	if recipe.Side == "ASK" || recipe.Side == "" && (side == SideBuy || side == SideCover) {
		levels, label = b.Asks, "Ask"
	}
	index := -1
	for i, price := range levels {
		if !finitePositive(price) {
			continue
		}
		if index == -1 || absBookDistance(i+1, recipe.Level) < absBookDistance(index+1, recipe.Level) {
			index = i
		}
	}
	if index < 0 {
		return 0, fmt.Sprintf("%s %d unavailable", label, recipe.Level)
	}
	price := levels[index]
	offset := recipe.Offset.Value
	if recipe.Offset.Unit == "%" {
		offset = price * offset / 100
	}
	price = roundTrailPrice(price+offset, side)
	if !finitePositive(price) {
		return 0, "invalid book-derived limit"
	}
	return price, fmt.Sprintf("%s %d requested, %s %d used at %.4f", label, recipe.Level, label, index+1, price)
}

// BookSizing sizes an immediate Limit using the same engine snapshot as price.
type BookSizing struct {
	Mode  string
	Value float64
}

func (c *Core) sizeBookOrder(req OrderRequest, sizing BookSizing) float64 {
	if !finitePositive(sizing.Value) {
		return 0
	}
	if sizing.Mode != "Dollar" && sizing.Value > 100 {
		return 0
	}
	account := c.state.Venue(req.Venue).Account
	positionQty := c.state.VenuePositionShares(req.Venue, req.Symbol)
	var qty float64
	switch sizing.Mode {
	case "Dollar":
		qty = sizing.Value / req.LimitPrice
	case "BuyingPowerPct":
		qty = (account.BuyingPower * sizing.Value / 100) / req.LimitPrice
	case "CashPct":
		qty = (account.AvailableCash * sizing.Value / 100) / req.LimitPrice
	case "PositionFraction":
		position := math.Abs(positionQty)
		if sizing.Value == 100 {
			return position
		}
		qty = position * sizing.Value / 100
	default:
		return 0
	}
	req.Qty = floorStockQuantity(qty)
	if (req.Side != SideSell || positionQty > 0) && c.stockFractionalRouteReason(req) == "" {
		return req.Qty
	}
	return math.Floor(qty)
}

func absBookDistance(a, b int) int {
	return max(a-b, b-a)
}
