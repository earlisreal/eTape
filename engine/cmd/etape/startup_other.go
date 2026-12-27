//go:build !windows

package main

import "os"

func launchStartupSplash() (*os.File, func()) { return nil, nil }
