# Account Fills Diff

Add **Diff** beside **Price** in Account → Fills for stocks and perpetuals. The
column shows how far a closing execution moved from the position's weighted-average
entry price immediately before the fill. Gains are positive for both directions.
For a reversal, use the entry price of the portion the fill closed.

- The execution core captures the entry reference before updating the position.
  It requires a ready position and a fill that can be compared to it. Cumulative
  price estimates and observations that rely on an already-updated position
  snapshot leave the reference absent.
- The store reads the optional reference from the fill's existing execution-event
  JSON. The live feed and cycle query deliver the same optional field. Older rows
  retain their existing data and show a dash.
- The Account table supports numeric sorting, saved column widths, and an
  entry-price tooltip. A break-even fill shows zero. The chart can continue using
  its existing fill projection if it loads before the Account table.

Verify closing fills before and after reload, both signs and directions,
break-even, missing references, numeric sorting, and narrow layouts. The optional
field requires no SQLite migration and can be omitted by older builds.
