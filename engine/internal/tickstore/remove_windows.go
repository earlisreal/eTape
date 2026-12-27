package tickstore

import "golang.org/x/sys/windows"

// Check sharing mode before counting this file as reclaimable. Windows
// readers can deny delete access even when the path and metadata match.
func canRemoveSegment(path string) bool {
	ptr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false
	}
	handle, err := windows.CreateFile(ptr, windows.DELETE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return false
	}
	return windows.CloseHandle(handle) == nil
}
