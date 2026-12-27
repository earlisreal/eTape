// Package openbrowser launches the local UI in the OS browser, so a boot of
// cmd/etape (in particular `-demo`) gives an immediate, no-terminal-typing
// smoke test of the running engine instead of requiring the user to copy an
// address into a browser manually.
package openbrowser

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"time"
)

const (
	ownedChromeProfilePrefix = "etape-chrome-"
	mainWindowCaptureTimeout = 10 * time.Second
)

// WindowSpec describes the initial normal bounds for one restored workspace.
type WindowSpec struct {
	URL           string
	X, Y          int
	Width, Height int
}

// OwnedBrowser is the auto-opened Windows Chrome app and its private profile.
// The process identity is carried across Windows engine restarts so the same
// browser window remains owned until the final clean shutdown.
type OwnedBrowser struct {
	pid        int
	startToken uint64
	profileDir string
	url        string
	chrome     string
	done       <-chan struct{}

	focusMu             sync.Mutex
	mainWindow          uintptr
	mainWindowReady     chan struct{}
	mainWindowReadyOnce sync.Once
	closed              bool

	closeOnce sync.Once
	closeErr  error
	cleanOnce sync.Once
}

// Open launches url in a detached browser process. Windows tries Chrome
// application mode first and falls back to the OS default handler; other
// platforms use their existing default-browser command. It returns as soon
// as the launcher process has been spawned (via exec.Cmd.Start, not Run) — it
// never waits for the browser itself to exit. Errors are expected to be
// non-fatal to the caller: a machine without a browser handler configured
// should still get a running engine.
func Open(url string) error {
	return open(runtime.GOOS, url, findChrome, (*exec.Cmd).Start)
}

// OpenOwned opens the startup UI in an isolated Windows Chrome app and forwards
// optional restored workspace specs through the same private profile. If Chrome
// is unavailable, it preserves Open's default-browser fallback and returns no
// owned handle. Non-Windows launches remain unchanged.
func OpenOwned(url string, restored ...WindowSpec) (*OwnedBrowser, error) {
	if runtime.GOOS != "windows" {
		return nil, Open(url)
	}
	chrome := findChrome()
	if chrome == "" {
		slog.Warn("owned Chrome unavailable; using default browser", "restoredWindows", len(restored))
		return nil, Open(url)
	}
	profileDir, err := os.MkdirTemp("", ownedChromeProfilePrefix)
	if err != nil {
		slog.Warn("create owned Chrome profile; using default browser", "err", err, "restoredWindows", len(restored))
		return nil, openDefault(url)
	}
	cmd := ownedChromeCommand(chrome, url, profileDir)
	if err := cmd.Start(); err != nil {
		slog.Warn("start owned Chrome; using default browser", "err", err, "restoredWindows", len(restored))
		_ = os.RemoveAll(profileDir)
		return nil, openDefault(url)
	}
	startToken, err := ownedProcessStartTime(cmd.Process.Pid)
	if err != nil {
		slog.Warn("identify owned Chrome process; using default browser", "err", err, "restoredWindows", len(restored))
		_ = stopOwnedProcess(cmd.Process.Pid, 0, true)
		_ = os.RemoveAll(profileDir)
		return nil, openDefault(url)
	}
	done := make(chan struct{})
	owned := &OwnedBrowser{pid: cmd.Process.Pid, startToken: startToken, profileDir: profileDir, url: url, chrome: chrome, done: done, mainWindowReady: make(chan struct{})}
	go func() {
		defer owned.markMainWindowReady()
		restoreOwnedProcessWindows(cmd.Process.Pid, startToken, chrome, profileDir, restored, owned.setMainWindow)
	}()
	go func() {
		_ = cmd.Wait()
		close(done)
		owned.cleanup()
	}()
	return owned, nil
}

// AdoptOwned reconnects a Windows engine restart to the startup Chrome app
// launched by the previous engine process.
func AdoptOwned(pid int, startToken uint64, profileDir, url string, mainWindow uintptr) (*OwnedBrowser, error) {
	if runtime.GOOS != "windows" {
		return nil, fmt.Errorf("owned Chrome is supported only on Windows")
	}
	if pid <= 0 || startToken == 0 || profileDir == "" || url == "" {
		return nil, fmt.Errorf("invalid owned Chrome identity")
	}
	if err := verifyOwnedProcess(pid, startToken); err != nil {
		return nil, err
	}
	return &OwnedBrowser{pid: pid, startToken: startToken, profileDir: profileDir, url: url, chrome: findChrome(), mainWindow: mainWindow}, nil
}

// RelaunchArgs carries ownership to the replacement Windows engine process.
func (b *OwnedBrowser) RelaunchArgs() []string {
	if b == nil {
		return nil
	}
	b.waitMainWindowReady()
	b.focusMu.Lock()
	mainWindow := b.mainWindow
	b.focusMu.Unlock()
	args := []string{
		"-owned-browser-pid", strconv.Itoa(b.pid),
		"-owned-browser-start", strconv.FormatUint(b.startToken, 10),
		"-owned-browser-profile", b.profileDir,
		"-owned-browser-url", b.url,
	}
	if mainWindow != 0 {
		args = append(args, "-owned-browser-main-hwnd", strconv.FormatUint(uint64(mainWindow), 10))
	}
	return args
}

func (b *OwnedBrowser) setMainWindow(hwnd uintptr) {
	b.focusMu.Lock()
	if !b.closed {
		b.mainWindow = hwnd
	}
	b.focusMu.Unlock()
	b.markMainWindowReady()
}

func (b *OwnedBrowser) markMainWindowReady() {
	if b.mainWindowReady != nil {
		b.mainWindowReadyOnce.Do(func() { close(b.mainWindowReady) })
	}
}

func (b *OwnedBrowser) waitMainWindowReady() {
	b.focusMu.Lock()
	ready, captured := b.mainWindowReady, b.mainWindow != 0
	b.focusMu.Unlock()
	if ready == nil || captured {
		return
	}
	timer := time.NewTimer(mainWindowCaptureTimeout)
	defer timer.Stop()
	select {
	case <-ready:
	case <-timer.C:
	}
}

// WaitMainWindow waits for the initial window capture, or its bounded fallback.
func (b *OwnedBrowser) WaitMainWindow() { b.waitMainWindowReady() }

// FocusMain restores and foregrounds the owned main workspace. Native
// behavior is supplied by the platform adapter; the mutex serializes focus,
// replacement, and shutdown so concurrent requests cannot create duplicates.
func (b *OwnedBrowser) FocusMain() error {
	if b == nil {
		return errors.New("owned browser unavailable")
	}
	b.focusMu.Lock()
	defer b.focusMu.Unlock()
	if b.closed {
		return errors.New("owned browser closed")
	}
	return focusOwnedMainLocked(b)
}

// Close terminates the private Chrome process tree, closing every window owned
// by eTape. The process and its temporary profile are then cleaned up.
func (b *OwnedBrowser) Close() error {
	if b == nil {
		return nil
	}
	b.closeOnce.Do(func() {
		b.closeErr = b.close()
	})
	return b.closeErr
}

func (b *OwnedBrowser) close() error {
	b.focusMu.Lock()
	b.closed = true
	b.focusMu.Unlock()
	b.markMainWindowReady()
	if done, err := ownedProcessExited(b.pid, b.startToken, b.done); err != nil {
		return err
	} else if !done {
		if err := stopOwnedProcess(b.pid, b.startToken, true); err != nil {
			return fmt.Errorf("stop owned Chrome: %w", err)
		}
	}
	b.cleanup()
	return nil
}

func (b *OwnedBrowser) cleanup() {
	if b == nil || b.profileDir == "" {
		return
	}
	b.cleanOnce.Do(func() { _ = os.RemoveAll(b.profileDir) })
}

func ownedProcessExited(pid int, startToken uint64, done <-chan struct{}) (bool, error) {
	if done != nil {
		select {
		case <-done:
			return true, nil
		default:
		}
	}
	exists, err := ownedProcessExists(pid, startToken)
	return !exists, err
}

func open(goos, url string, discoverChrome func() string, start func(*exec.Cmd) error) error {
	if goos == "windows" {
		if chrome := discoverChrome(); chrome != "" {
			if err := start(chromeCommand(chrome, url)); err == nil {
				return nil
			}
		}
	}
	return start(command(goos, url))
}

func openDefault(url string) error {
	return command(runtime.GOOS, url).Start()
}

// command builds the OS-specific default-browser command for goos. Split out
// from Open so it can be unit-tested without actually spawning a browser
// process.
func command(goos, url string) *exec.Cmd {
	switch goos {
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		return exec.Command("open", url)
	default: // linux and everything else
		return exec.Command("xdg-open", url)
	}
}

func chromeCommand(chrome, url string) *exec.Cmd {
	return exec.Command(chrome, "--app="+url, "--start-maximized")
}

func ownedChromeCommand(chrome, url, profileDir string) *exec.Cmd {
	return exec.Command(chrome,
		"--app="+url,
		"--user-data-dir="+profileDir,
		"--no-first-run",
		"--no-default-browser-check",
	)
}

func ownedChromeWindowCommand(chrome, url, profileDir string, spec WindowSpec) *exec.Cmd {
	return exec.Command(chrome,
		"--app="+url,
		"--user-data-dir="+profileDir,
		"--no-first-run",
		"--no-default-browser-check",
		"--window-position="+strconv.Itoa(spec.X)+","+strconv.Itoa(spec.Y),
		"--window-size="+strconv.Itoa(spec.Width)+","+strconv.Itoa(spec.Height),
	)
}

func findChrome() string {
	return findChromeWith(exec.LookPath, os.Stat, os.Getenv)
}

func findChromeWith(
	lookPath func(string) (string, error),
	stat func(string) (os.FileInfo, error),
	getenv func(string) string,
) string {
	if path, err := lookPath("chrome.exe"); err == nil && path != "" {
		return path
	}

	for _, envName := range []string{"PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"} {
		root := getenv(envName)
		if root == "" {
			continue
		}
		path := filepath.Join(root, "Google", "Chrome", "Application", "chrome.exe")
		if info, err := stat(path); err == nil && !info.IsDir() {
			return path
		}
	}
	return ""
}
