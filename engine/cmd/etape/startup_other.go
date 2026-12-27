//go:build !windows

package main

import "os"

func launchStartupSplash() *os.File { return nil }
