package main

import (
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"
)

type startupProgress struct {
	mu                   sync.Mutex
	file                 *os.File
	started, stepStarted time.Time
	step                 string
	id                   string
	logger               *slog.Logger
	finished             bool
}

func newStartupProgress(visible bool) *startupProgress {
	now := time.Now()
	p := &startupProgress{started: now, stepStarted: now, id: fmt.Sprintf("%d-%d", os.Getpid(), now.UnixMilli())}
	if id := os.Getenv("ETAPE_STARTUP_ID"); id != "" {
		p.id = id
		_ = os.Unsetenv("ETAPE_STARTUP_ID")
	}
	path := os.Getenv("ETAPE_STARTUP_PROGRESS")
	if path != "" {
		// A relaunch must not reuse the launcher-owned progress file.
		_ = os.Unsetenv("ETAPE_STARTUP_PROGRESS")
	}
	if visible {
		if path != "" {
			p.file, _ = os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
		} else {
			p.file = launchStartupSplash()
		}
	}
	return p
}

func (p *startupProgress) write(line string) {
	if p.file != nil {
		_, _ = fmt.Fprintln(p.file, line)
	}
}

func (p *startupProgress) record(now time.Time) {
	if p.step == "" {
		return
	}
	duration := now.Sub(p.stepStarted).Round(time.Millisecond)
	if p.logger != nil {
		p.logger.Info("startup stage", "launch", p.id, "step", p.step,
			"duration", duration, "elapsed", now.Sub(p.started).Round(time.Millisecond))
	}
	p.write(fmt.Sprintf("  %s · %s", p.step, duration))
}

func (p *startupProgress) stage(step string) {
	p.startStep(step, "stage|"+step)
}

func (p *startupProgress) phase(id, step string) {
	p.startStep(step, "phase|"+id+"|"+step)
}

func (p *startupProgress) startStep(step, record string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.finished {
		return
	}
	now := time.Now()
	p.record(now)
	p.step, p.stepStarted = step, now
	p.write(record)
}

func (p *startupProgress) finish(message string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.finished {
		return
	}
	p.finished = true
	p.record(time.Now())
	if message != "" {
		p.write("error|" + strings.ReplaceAll(message, "\n", " "))
	} else {
		p.write("done")
	}
	if p.file != nil {
		_ = p.file.Close()
	}
}
