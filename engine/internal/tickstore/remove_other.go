//go:build !windows

package tickstore

func canRemoveSegment(string) bool { return true }
