package tickstore_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/earlisreal/eTape/engine/internal/tickstore"
)

func TestForeignWALDoesNotJustifyRetiringCaptures(t *testing.T) {
	dir := t.TempDir()
	s, err := tickstore.Open(tickstore.Options{Directory: dir, MinFreeBytes: 1})
	if err != nil {
		t.Fatal(err)
	}
	closeArchive(t, s)
	kept := archiveFiles(t, dir)[0]
	info, err := os.Stat(kept)
	if err != nil {
		t.Fatal(err)
	}

	foreign := filepath.Join(dir, "tick-20260101-0123456789abcdef0123456789abcdef-000001.sqlite")
	if err := os.WriteFile(foreign, []byte("foreign"), 0600); err != nil {
		t.Fatal(err)
	}
	const foreignWAL = 4 << 20
	if err := os.WriteFile(foreign+"-wal", make([]byte, foreignWAL), 0600); err != nil {
		t.Fatal(err)
	}
	limit := info.Size() + foreignWAL + (3 << 20)
	s, err = tickstore.Open(tickstore.Options{Directory: dir, MinFreeBytes: 1, MaxBytes: limit})
	if err != nil {
		t.Fatal(err)
	}
	closeArchive(t, s)
	if _, err := os.Stat(kept); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(foreign); err != nil || string(got) != "foreign" {
		t.Fatalf("foreign file was changed: %v", err)
	}
	if wal, err := os.Stat(foreign + "-wal"); err != nil || wal.Size() != foreignWAL {
		t.Fatalf("foreign WAL was changed: %v", err)
	}
}
