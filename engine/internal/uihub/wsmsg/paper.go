package wsmsg

type PaperAccount struct {
	Restored   []string `json:"restored,omitempty"`
	Period     string   `json:"period"`
	StartedMs  int64    `json:"startedMs"`
	Funding    float64  `json:"funding"`
	Total      float64  `json:"total"`
	Realized   float64  `json:"realized"`
	Unrealized float64  `json:"unrealized"`
	Valuation  string   `json:"valuation,omitempty"`
}

type PaperFill struct {
	ID          string `json:"id"`
	Period      string `json:"period"`
	Model       string `json:"model"`
	Reason      string `json:"reason"`
	PriceSource string `json:"priceSource,omitempty"`
	EvidenceMs  int64  `json:"evidenceMs,omitempty"`
}

type PaperPeriod struct {
	ID        string `json:"id"`
	StartedMs int64  `json:"startedMs"`
	EndedMs   int64  `json:"endedMs,omitempty"`
}

type PaperPeriodsResult struct {
	Periods []PaperPeriod `json:"periods"`
	Error   string        `json:"error,omitempty"`
}

type PaperHistoryArgs struct {
	Venue  string `json:"venue"`
	Period string `json:"period"`
	Cycle  string `json:"cycle,omitempty"`
	Before int64  `json:"before,omitempty"`
	Fills  bool   `json:"fills,omitempty"`
}

type PaperHistoryResult struct {
	Trades []ClosedTradeRow `json:"trades"`
	Fills  []Fill           `json:"fills"`
	Before int64            `json:"before,omitempty"`
	Error  string           `json:"error,omitempty"`
}
