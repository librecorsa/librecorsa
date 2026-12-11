//go:build windows

package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

// pickFolder shows Windows' folder dialog, opening at start: the folder picked, or "" when it was cancelled. A copy
// of the launcher shows it (runFolderDialog), and says what was picked.
func pickFolder(start string) (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), pickTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, pickFolderArg, start)
	cmd.Env = withoutHandoff(os.Environ())
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err = cmd.Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		picked := strings.TrimRight(out.String(), "\r\n")
		if picked == "" {
			return "", nil
		}
		return filepath.Clean(picked), nil
	case errors.As(err, &exit) && exit.ExitCode() == 1:
		return "", nil
	case stderr.Len() > 0:
		return "", errors.New(strings.TrimSpace(stderr.String()))
	default:
		return "", fmt.Errorf("the folder dialog didn't open: %w", err)
	}
}

// folderDialogAvailable reports whether pickFolder can show a dialog: Windows always has one
func folderDialogAvailable() bool { return true }

// The Common Item Dialog (IFileOpenDialog, shobjidl_core.h), called through its COM interface with nothing but
// Windows' own DLLs
var (
	procCoInitializeEx              = ole32.NewProc("CoInitializeEx")
	procCoUninitialize              = ole32.NewProc("CoUninitialize")
	procCoCreateInstance            = ole32.NewProc("CoCreateInstance")
	procSHCreateItemFromParsingName = shell32.NewProc("SHCreateItemFromParsingName")
	procGetForegroundWindow         = user32.NewProc("GetForegroundWindow")
)

type comGUID struct {
	Data1        uint32
	Data2, Data3 uint16
	Data4        [8]byte
}

var (
	clsidFileOpenDialog = comGUID{0xDC1C5A9C, 0xE88A, 0x4DDE, [8]byte{0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7}}
	iidIFileOpenDialog  = comGUID{0xD57C7288, 0xD4AD, 0x4768, [8]byte{0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60}}
	iidIShellItem       = comGUID{0x43826D1E, 0xE718, 0x42EE, [8]byte{0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE}}
)

const (
	coinitApartmentThreaded = 0x2
	coinitDisableOle1DDE    = 0x4
	clsctxInprocServer      = 0x1

	fosPickFolders     = 0x00000020
	fosForceFileSystem = 0x00000040
	fosPathMustExist   = 0x00000800

	sigdnFileSysPath = 0x80058000

	// HRESULT_FROM_WIN32(ERROR_CANCELLED): the player closed the dialog
	hrCancelled = 0x800704C7
)

// The methods' places in the interfaces' tables: IUnknown's three, then IModalWindow's Show, then IFileDialog's
const (
	vtRelease        = 2
	vtShow           = 3
	vtSetOptions     = 9
	vtGetOptions     = 10
	vtSetFolder      = 12
	vtSetTitle       = 17
	vtGetResult      = 20
	vtGetDisplayName = 5 // IShellItem's
)

// comObject is a COM interface pointer: its first word points at its method table
type comObject struct {
	vtbl *[32]uintptr
}

func (o *comObject) call(method int, args ...uintptr) uint32 {
	r, _, _ := syscall.SyscallN(o.vtbl[method], append([]uintptr{uintptr(unsafe.Pointer(o))}, args...)...)
	return uint32(r)
}

func (o *comObject) release() { o.call(vtRelease) }

func failedHR(hr uint32) bool { return int32(hr) < 0 }

// runFolderDialog shows the folder dialog, opening at start, in front of the window in front (the game's, whose
// button asked for it), and prints the folder picked: exit 0, 1 when cancelled, 2 when it failed
func runFolderDialog(start string) int {
	runtime.LockOSThread()
	fail := func(what string, hr uint32) int {
		fmt.Fprintf(os.Stderr, "%s failed (0x%08X)\n", what, hr)
		return 2
	}
	if r, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded|coinitDisableOle1DDE); failedHR(uint32(r)) {
		return fail("CoInitializeEx", uint32(r))
	}
	defer procCoUninitialize.Call()
	var dlg *comObject
	r, _, _ := procCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsidFileOpenDialog)), 0, clsctxInprocServer,
		uintptr(unsafe.Pointer(&iidIFileOpenDialog)), uintptr(unsafe.Pointer(&dlg)))
	if failedHR(uint32(r)) || dlg == nil {
		return fail("CoCreateInstance(FileOpenDialog)", uint32(r))
	}
	defer dlg.release()
	var opts uint32
	dlg.call(vtGetOptions, uintptr(unsafe.Pointer(&opts)))
	if hr := dlg.call(vtSetOptions, uintptr(opts|fosPickFolders|fosForceFileSystem|fosPathMustExist)); failedHR(hr) {
		return fail("SetOptions", hr)
	}
	if title, err := syscall.UTF16PtrFromString(folderDialogPrompt); err == nil {
		dlg.call(vtSetTitle, uintptr(unsafe.Pointer(title)))
	}
	if start != "" {
		if p, err := syscall.UTF16PtrFromString(start); err == nil {
			var item *comObject
			r, _, _ := procSHCreateItemFromParsingName.Call(uintptr(unsafe.Pointer(p)), 0, uintptr(unsafe.Pointer(&iidIShellItem)), uintptr(unsafe.Pointer(&item)))
			if !failedHR(uint32(r)) && item != nil {
				dlg.call(vtSetFolder, uintptr(unsafe.Pointer(item)))
				item.release()
			}
		}
	}
	owner, _, _ := procGetForegroundWindow.Call()
	hr := dlg.call(vtShow, owner)
	if hr == hrCancelled {
		return 1
	}
	if failedHR(hr) {
		return fail("Show", hr)
	}
	var result *comObject
	if hr := dlg.call(vtGetResult, uintptr(unsafe.Pointer(&result))); failedHR(hr) || result == nil {
		return fail("GetResult", hr)
	}
	defer result.release()
	var name *uint16
	if hr := result.call(vtGetDisplayName, sigdnFileSysPath, uintptr(unsafe.Pointer(&name))); failedHR(hr) || name == nil {
		return fail("GetDisplayName", hr)
	}
	path := utf16At(name)
	procCoTaskMemFree.Call(uintptr(unsafe.Pointer(name)))
	fmt.Println(path)
	return 0
}

// utf16At reads the NUL-ended UTF-16 string at p
func utf16At(p *uint16) string {
	n := 0
	for ptr := unsafe.Pointer(p); *(*uint16)(ptr) != 0; ptr = unsafe.Add(ptr, 2) {
		n++
	}
	return syscall.UTF16ToString(unsafe.Slice(p, n))
}
