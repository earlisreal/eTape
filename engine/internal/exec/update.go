package exec

// Update is a typed change the Core emits for uihub (Plan 6 maps these to the
// exec.* WS topics and owns coalescing). Sealed union.
type Update interface{ isExecUpdate() }

type OrderUpdate struct{ Order Order }
type ClosedOrderUpdate struct{ ClosedOrder ClosedOrder }
type FillUpdate struct{ Fill Fill }
type AccountUpdate struct {
	Account         AccountSnapshot
	PaperReset      bool
	MasterArmed     bool
	CycleStartMs    int64
	CycleRealized   float64
	DisplayRealized float64
	DisplayDayPnL   float64
}
type PositionUpdate struct{ Position Position }
type PositionReadinessUpdate struct {
	Venue VenueID
	Ready bool
}

type ProtectionWarning struct {
	Symbol string
	Qty    float64
	Reason string
	State  string // checking, unverified, or open
}

type ProtectionWarningsUpdate struct {
	Venue    VenueID
	Warnings []ProtectionWarning
}
type FlattenPendingUpdate struct {
	Venue   VenueID
	Pending bool
}
type StatusUpdate struct {
	Venue       VenueID
	Connected   bool
	MasterArmed bool
	Note        string
}
type HeldStopLimitAckUpdate struct {
	Venue        VenueID
	Acknowledged bool
}
type HeldLimitIfTouchedAckUpdate struct {
	Venue        VenueID
	Acknowledged bool
}
type TradeUpdate struct{ Trade ClosedTrade }

func (OrderUpdate) isExecUpdate()                 {}
func (ClosedOrderUpdate) isExecUpdate()           {}
func (FillUpdate) isExecUpdate()                  {}
func (AccountUpdate) isExecUpdate()               {}
func (PositionUpdate) isExecUpdate()              {}
func (PositionReadinessUpdate) isExecUpdate()     {}
func (ProtectionWarningsUpdate) isExecUpdate()    {}
func (FlattenPendingUpdate) isExecUpdate()        {}
func (StatusUpdate) isExecUpdate()                {}
func (HeldStopLimitAckUpdate) isExecUpdate()      {}
func (HeldLimitIfTouchedAckUpdate) isExecUpdate() {}
func (TradeUpdate) isExecUpdate()                 {}
