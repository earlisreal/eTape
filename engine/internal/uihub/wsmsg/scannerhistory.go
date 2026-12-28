package wsmsg

type ScannerHistoryRow struct {
	ID                int64    `json:"id"`
	HitMs             int64    `json:"hitMs"`
	Session           string   `json:"session"`
	Symbol            string   `json:"symbol"`
	Price             *float64 `json:"price" tstype:"number | null,required"`
	ChangePct         *float64 `json:"changePct" tstype:"number | null,required"`
	FloatShares       *float64 `json:"floatShares" tstype:"number | null,required"`
	SessionVolume     *int64   `json:"sessionVolume" tstype:"number | null,required"`
	TradesPerMin      *int     `json:"tradesPerMin,omitempty"`
	TradeRateSeconds  int      `json:"tradeRateSeconds,omitempty"`
	TradeRateSampleMs int64    `json:"tradeRateSampleMs,omitempty"`
}

type ScannerTradeRates struct {
	Rates     map[string]int               `json:"rates"`
	Estimates map[string]TradeRateEstimate `json:"estimates,omitempty"`
}

type TradeRateEstimate struct {
	Rate    int `json:"rate"`
	Seconds int `json:"seconds"`
}

type ScannerHistoryCursor struct {
	HitMs int64 `json:"hitMs"`
	ID    int64 `json:"id"`
}

type ScannerHistoryArgs struct {
	WorkspaceID string                `json:"workspaceId"`
	PanelID     string                `json:"panelId,omitempty"`
	Date        string                `json:"date,omitempty"`
	Limit       int                   `json:"limit,omitempty"`
	Before      *ScannerHistoryCursor `json:"before,omitempty"`
}

type ScannerHistoryPage struct {
	Rows  []ScannerHistoryRow   `json:"rows"`
	Next  *ScannerHistoryCursor `json:"next,omitempty"`
	Error string                `json:"error,omitempty"`
}

type ScannerHistorySource struct {
	PanelID  string `json:"panelId"`
	LastDate string `json:"lastDate"`
}

type ScannerHistorySources struct {
	Sources   []ScannerHistorySource `json:"sources"`
	Today     string                 `json:"today"`
	FirstDate string                 `json:"firstDate"`
	Error     string                 `json:"error,omitempty"`
}

type ScannerHistoryChanged struct {
	WorkspaceID string `json:"workspaceId"`
	PanelID     string `json:"panelId"`
	Date        string `json:"date"`
}
