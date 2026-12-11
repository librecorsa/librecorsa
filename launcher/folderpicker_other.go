//go:build !windows

package main

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// pickFolder shows the system's folder dialog, opening at start: the folder picked, or "" when it was cancelled
func pickFolder(start string) (string, error) {
	name, args := folderDialogCommand(runtime.GOOS, start, exec.LookPath)
	if name == "" {
		return "", errNoDialog
	}
	ctx, cancel := context.WithTimeout(context.Background(), pickTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		// zenity and kdialog say a cancel with 1 alone; osascript with error -128 (anything else is an error)
		if errors.As(err, &exit) && (runtime.GOOS != "darwin" || strings.Contains(stderr.String(), "-128")) {
			return "", nil
		}
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return "", errors.New(msg)
		}
		return "", err
	}
	picked := strings.TrimRight(string(out), "\r\n")
	if picked == "" {
		return "", nil
	}
	return filepath.Clean(picked), nil
}

// folderDialogCommand is the program that shows a folder dialog on goos, found with lookPath ("" when there is
// none). The prompt and the folder are arguments of their own, never part of a script.
func folderDialogCommand(goos, start string, lookPath func(string) (string, error)) (string, []string) {
	if goos == "darwin" {
		return "/usr/bin/osascript", []string{
			"-e", "on run argv",
			// Its dialog in front of the game's window
			"-e", "activate",
			"-e", "try",
			"-e", "set here to POSIX file (item 2 of argv) as alias",
			"-e", "on error",
			"-e", "set here to path to home folder",
			"-e", "end try",
			"-e", "return POSIX path of (choose folder with prompt (item 1 of argv) default location here)",
			"-e", "end run",
			"--", folderDialogPrompt, start,
		}
	}
	if p, err := lookPath("zenity"); err == nil {
		args := []string{"--file-selection", "--directory", "--title=" + folderDialogPrompt}
		if start != "" {
			args = append(args, "--filename="+strings.TrimSuffix(start, "/")+"/")
		}
		return p, args
	}
	if p, err := lookPath("kdialog"); err == nil {
		return p, []string{"--title", folderDialogPrompt, "--getexistingdirectory", start}
	}
	return "", nil
}

// folderDialogAvailable reports whether pickFolder can show a dialog
func folderDialogAvailable() bool {
	name, _ := folderDialogCommand(runtime.GOOS, "", exec.LookPath)
	return name != ""
}

// runFolderDialog is the Windows dialog's child process: nothing to show elsewhere
func runFolderDialog(string) int { return 2 }
