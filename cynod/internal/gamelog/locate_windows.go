//go:build windows

package gamelog

import "golang.org/x/sys/windows"

func goos() string { return "windows" }

// knownDocuments asks the Known Folder API for Documents; this follows the
// OneDrive Known Folder Move redirect.
func knownDocuments() (string, error) {
	return windows.KnownFolderPath(windows.FOLDERID_Documents, windows.KF_FLAG_DEFAULT)
}
