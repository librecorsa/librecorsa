//go:build !windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// freeSpace is the room left for this user on the drive holding dir
func freeSpace(dir string) (uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, err
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}

// sameVolume reports whether a and b (the nearest folders of each that exist) are on one drive, where a folder moves
// by renaming it
func sameVolume(a, b string) bool {
	var sa, sb syscall.Stat_t
	if syscall.Stat(nearestExisting(a), &sa) != nil || syscall.Stat(nearestExisting(b), &sb) != nil {
		return false
	}
	return sa.Dev == sb.Dev
}

// profileInUse reports whether a Chromium browser runs on the profile: its SingletonLock is a link to
// "<host>-<pid>" while it does, and a process with that number is there
func profileInUse(profile string) bool {
	target, err := os.Readlink(filepath.Join(profile, "SingletonLock"))
	if err != nil {
		return false
	}
	i := strings.LastIndex(target, "-")
	if i < 0 {
		return true
	}
	pid, err := strconv.Atoi(target[i+1:])
	if err != nil || pid <= 0 {
		return true
	}
	err = syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

// askBrowserToEnd asks the game's browser to end as when it is quit from its menu (it closes its windows and saves)
func askBrowserToEnd(pid int) error { return endBrowser(pid) }

// processAlive reports whether a process with that number runs
func processAlive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}
