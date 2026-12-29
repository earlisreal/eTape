package opend

import "strings"

const ownerPlateUnsupportedETF = "get stock's sector interface does not support etfs type"

func supportsAllQuoteSessions(r rpc) bool {
	// The handshake exposes major/minor (9.2 = 902), not the minimum build
	// number. A rejection on a supported major/minor can still fall back.
	version, ok := r.(interface{ ServerVer() int32 })
	return !ok || version.ServerVer() >= 902
}

func overnightSetupRejected(message string) bool {
	m := strings.ToLower(message)
	for _, marker := range []string{"quota", "frequency", "rate limit", "too many"} {
		if strings.Contains(m, marker) {
			return false
		}
	}
	for _, marker := range []string{"session", "overnight", "24h", "version", "permission", "authority", "权限", "夜盘", "时段", "版本"} {
		if strings.Contains(m, marker) {
			return true
		}
	}
	return false
}

// IsOwnerPlateUnsupportedETF reports whether OpenD rejected an ETF sector lookup.
func IsOwnerPlateUnsupportedETF(message string) bool {
	return strings.Contains(strings.ToLower(message), ownerPlateUnsupportedETF)
}

// IsSymbolSpecificRequestError is deliberately allow-list based: batch
// splitting multiplies provider calls, so only a response that identifies a
// bad symbol may trigger it. Quota, permission, rate, transport and unknown
// failures stay whole and retry on their normal cadence.
func IsSymbolSpecificRequestError(message string) bool {
	m := strings.ToLower(message)
	for _, marker := range []string{"invalid security", "invalid stock", "invalid code", "unknown security", "security not found", "not available for", ownerPlateUnsupportedETF} {
		if strings.Contains(m, marker) {
			return true
		}
	}
	return false
}
