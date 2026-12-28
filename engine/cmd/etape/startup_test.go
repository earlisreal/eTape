package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStartupProgressFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "progress")
	if err := os.WriteFile(path, []byte("phase|build|Checking build\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ETAPE_STARTUP_PROGRESS", path)
	t.Setenv("ETAPE_STARTUP_ID", "startup-test")
	progress := newStartupProgress(true)
	t.Cleanup(func() { progress.finish("") })
	progress.phase("configuration", "Loading configuration")
	progress.stage("Reading additional settings")
	progress.finish("Configuration could not be read")
	progress.phase("local-store", "Opening local store")
	contents, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var records []string
	for _, line := range strings.Split(string(contents), "\n") {
		if line != "" && !strings.HasPrefix(line, "  ") {
			records = append(records, line)
		}
	}
	want := "phase|build|Checking build\nphase|configuration|Loading configuration\nstage|Reading additional settings\nerror|Configuration could not be read"
	if got := strings.Join(records, "\n"); got != want {
		t.Fatalf("progress records = %q, want %q", got, want)
	}
}
