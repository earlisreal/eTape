package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDuplicateLaunchChecksServingWorkspace(t *testing.T) {
	db := t.TempDir() + "/workspace.db"
	server := httptest.NewServer(serveWorkspace(http.NotFoundHandler(), db))
	addr := strings.TrimPrefix(server.URL, "http://")
	if !existingWorkspaceReady(addr, db) {
		t.Fatal("ready workspace did not acknowledge its store")
	}
	if existingWorkspaceReady(addr, db+".other") {
		t.Fatal("another workspace accepted the readiness probe")
	}
	server.Close()
	if existingWorkspaceReady(addr, db) {
		t.Fatal("closed workspace still appears ready")
	}
}
