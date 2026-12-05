# Crossed-book pricing for eTape-held stock stops

Status **Implemented**

## Goal

When an eTape-held U.S. stock stop qualifies to trigger and uses Book level
pricing, let it submit at the selected level even if the best bid is above the
best ask. For example, a buy stop set to level 5 uses Ask 5 at trigger time. If
Ask 5 is $10.08, its limit is $10.08 with a zero offset, including when the
book is crossed.

## Scope and behavior

- Apply the rule to Chart Risk Entry opens, adds, and protective legs, other
  eTape-held stock Stop-Limits, and standalone stock Trailing Stops using Quote
  Offset with a Book level. Apply any configured offset and venue price rounding
  as today.
- If the requested level is missing, use the closest usable level on the same
  side. If eTape has no usable price on that side or the feed checks fail, follow
  the existing policy. An opening stop is rejected. A confirmed position-reducing
  protective stop uses the fresh qualifying trade if available or its saved stop
  price. The cross itself never invokes that fallback.
- Use the existing trigger qualification, position and risk checks, and session
  routing. The existing regular-hours Market setting for Chart Risk Entry takes
  precedence. Each activation records one child submission with one resolved
  price and follows the existing broker reconciliation. A working limit stays
  at its submitted price.
- Keep the current price rules for immediate Limit orders, Limit-if-Touched,
  fixed-price stops, and standalone Quote Offset trails without a Book level.
  Broker-native orders and perpetuals are outside this change.

## Implementation

1. In the [depth price resolver](../../engine/internal/exec/book_price.go), make
   the crossed-book check depend on which order is being priced. Keep the checks
   for a current feed generation, clock validity, feed loss, subscription
   coverage, and a usable level on the requested side.
2. In [held activation](../../engine/internal/exec/held_lifecycle.go), allow a
   crossed book when an eligible stock stop is about to submit its Limit child.
   Keep the stricter check in the [immediate order path](../../engine/internal/exec/core.go)
   and for held Limit-if-Touched orders. Update the [execution guide](../../engine/internal/exec/README.md)
   and [user guide](../../README.md) with the accepted behavior.

## Verification

- Verify exact Ask 5 and Bid 5 prices from crossed books for opening and reducing
  stops. Cover Chart Risk Entry, standalone held Stop-Limits, and Book level
  trailing stops. Assert exactly one dispatched child per activation.
- Verify that a shallow crossed book uses the closest usable level on the
  selected side and that a missing side or an invalid feed still follows the
  existing opening and protective behavior.
- Verify that immediate Limit and Limit-if-Touched orders still reject crossed
  depth and that Chart Risk Entry can still use its existing Market setting.
- Exercise the visible trigger and resulting Limit order in Simulator with a
  controlled crossed book. Run the focused Go execution tests, the applicable
  race and build checks, and the full hosted CI required for implementation.

## Rollout and rollback

Use the existing saved presets and order journal. The existing recovery and
Resume rules govern held stops after an update. A child whose price is already
recorded retains it. Reverting the pricing change restores the prior cross check
for future activations. A crossed book can clear before the child arrives, so
the selected limit can submit successfully and still rest unfilled.
