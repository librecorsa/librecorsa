//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var (
	procGetDiskFreeSpaceExW      = kernel32.NewProc("GetDiskFreeSpaceExW")
	procEnumWindows              = user32.NewProc("EnumWindows")
	procGetWindowThreadProcessId = user32.NewProc("GetWindowThreadProcessId")
	procPostMessageW             = user32.NewProc("PostMessageW")
)

const wmClose = 0x0010

// freeSpace is the room left for this user on the drive holding dir
func freeSpace(dir string) (uint64, error) {
	p, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return 0, err
	}
	var avail uint64
	if r, _, err := procGetDiskFreeSpaceExW.Call(uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&avail)), 0, 0); r == 0 {
		return 0, err
	}
	return avail, nil
}

// sameVolume reports whether a and b are on one drive (the same drive letter or share), where a folder moves by
// renaming it
func sameVolume(a, b string) bool {
	va, vb := filepath.VolumeName(a), filepath.VolumeName(b)
	return va != "" && strings.EqualFold(va, vb)
}

// profileInUse reports whether a Chromium browser runs on the profile: it holds the profile's lockfile open, without
// letting anyone else write to it, and it goes when the browser ends
func profileInUse(profile string) bool {
	f, err := os.OpenFile(filepath.Join(profile, "lockfile"), os.O_WRONLY, 0)
	if err == nil {
		f.Close()
		return false
	}
	return !errors.Is(err, os.ErrNotExist)
}

// askBrowserToEnd asks the game's browser to end by closing its windows, as clicking their close boxes does: it saves
// and ends with the last one
func askBrowserToEnd(pid int) error {
	closed := 0
	cb := syscall.NewCallback(func(hwnd, _ uintptr) uintptr {
		var owner uint32
		procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&owner)))
		if int(owner) == pid {
			if r, _, _ := procPostMessageW.Call(hwnd, wmClose, 0, 0); r != 0 {
				closed++
			}
		}
		return 1
	})
	procEnumWindows.Call(cb, 0)
	if closed == 0 {
		return errors.New("the browser has no window to close")
	}
	return nil
}

// processAlive reports whether a process with that number runs
func processAlive(pid int) bool {
	h, err := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		// One another user runs can't be opened: taken as running
		return errors.Is(err, syscall.ERROR_ACCESS_DENIED)
	}
	defer syscall.CloseHandle(h)
	ev, err := syscall.WaitForSingleObject(h, 0)
	return err == nil && ev == uint32(syscall.WAIT_TIMEOUT)
}
