package main

import (
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"unicode/utf16"
)

//go:embed startup-splash.ps1
var startupSplashScript string

//go:embed assets/splash-mark.png
var startupSplashMark []byte

func launchStartupSplash() *os.File {
	dir, err := os.MkdirTemp("", "etape-startup-")
	if err != nil {
		return nil
	}
	progress, err := os.Create(filepath.Join(dir, "progress"))
	if err != nil {
		_ = os.Remove(dir)
		return nil
	}
	iconPath := filepath.Join(dir, "etape.ico")
	_ = os.WriteFile(iconPath, appIcon, 0600)
	markPath := filepath.Join(dir, "splash-mark.png")
	_ = os.WriteFile(markPath, startupSplashMark, 0600)
	// Windows PowerShell expects UTF-16LE for EncodedCommand.
	var script []byte
	for _, c := range utf16.Encode([]rune(startupSplashScript)) {
		script = binary.LittleEndian.AppendUint16(script, c)
	}
	program := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.Command(program, "-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-EncodedCommand", base64.StdEncoding.EncodeToString(script))
	cmd.Env = append(os.Environ(),
		"ETAPE_STARTUP_PROGRESS="+progress.Name(),
		"ETAPE_SPLASH_PARENT="+strconv.Itoa(os.Getpid()),
		"ETAPE_SPLASH_ICON="+iconPath,
		"ETAPE_SPLASH_MARK="+markPath,
		"ETAPE_SPLASH_SOURCE=0",
		"ETAPE_SPLASH_OWNED=1",
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	remove := func() {
		_ = os.Remove(progress.Name())
		_ = os.Remove(iconPath)
		_ = os.Remove(markPath)
		_ = os.Remove(dir)
	}
	if err := cmd.Start(); err != nil {
		_ = progress.Close()
		remove()
		return nil
	}
	go func() {
		_ = cmd.Wait()
		remove()
	}()
	return progress
}
