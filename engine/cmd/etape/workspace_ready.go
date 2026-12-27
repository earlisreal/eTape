package main

import (
	"crypto/sha256"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const startupReadyPath = "/startup/ready"

func workspaceIdentity(dbPath string) string {
	path, err := filepath.Abs(dbPath)
	if err != nil {
		path = filepath.Clean(dbPath)
	}
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(path)))
}

func serveWorkspace(handler http.Handler, dbPath string) http.Handler {
	token := workspaceIdentity(dbPath)
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodGet && req.URL.Path == startupReadyPath {
			if req.Header.Get("X-ETape-Workspace") != token {
				http.NotFound(w, req)
			} else {
				w.WriteHeader(http.StatusNoContent)
			}
			return
		}
		handler.ServeHTTP(w, req)
	})
}

func existingWorkspaceReady(addr, dbPath string) bool {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	switch host {
	case "", "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	}
	req, err := http.NewRequest(http.MethodGet, "http://"+net.JoinHostPort(host, port)+startupReadyPath, nil)
	if err != nil {
		return false
	}
	req.Header.Set("X-ETape-Workspace", workspaceIdentity(dbPath))
	client := http.Client{
		Timeout:       300 * time.Millisecond,
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	_ = res.Body.Close()
	return res.StatusCode == http.StatusNoContent
}
