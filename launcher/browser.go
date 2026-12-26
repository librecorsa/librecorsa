package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

// The game reads wheels, pedals and pads over WebHID (and the DualSense's triggers), which only Chromium browsers
// have, so one of those is preferred, opened as an app window on a profile of its own.

// browserCandidates lists where Chrome, Edge, Brave and Chromium usually are on goos, most preferred first. getenv
// and home locate the per-user and Program Files folders.
func browserCandidates(goos string, getenv func(string) string, home string) []string {
	var paths []string
	switch goos {
	case "darwin":
		apps := []string{
			"Google Chrome.app/Contents/MacOS/Google Chrome",
			"Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
			"Brave Browser.app/Contents/MacOS/Brave Browser",
			"Chromium.app/Contents/MacOS/Chromium",
		}
		for _, app := range apps {
			paths = append(paths, filepath.Join("/Applications", app))
			if home != "" {
				paths = append(paths, filepath.Join(home, "Applications", app))
			}
		}
	case "windows":
		exes := []string{
			`Google\Chrome\Application\chrome.exe`,
			`Microsoft\Edge\Application\msedge.exe`,
			`BraveSoftware\Brave-Browser\Application\brave.exe`,
			`Chromium\Application\chrome.exe`,
		}
		roots := []string{getenv("ProgramFiles"), getenv("ProgramFiles(x86)"), getenv("LocalAppData")}
		for _, exe := range exes {
			for _, root := range roots {
				if root != "" {
					paths = append(paths, root+`\`+exe)
				}
			}
		}
	default:
		paths = append(paths,
			"/opt/google/chrome/chrome",
			"/opt/microsoft/msedge/msedge",
			"/opt/brave.com/brave/brave",
			"/usr/lib/chromium/chromium",
			"/snap/bin/chromium",
			// Where snapd puts them on Fedora, Arch and openSUSE (no /snap there)
			"/var/lib/snapd/snap/bin/chromium",
		)
		flatpaks := []string{"com.google.Chrome", "com.microsoft.Edge", "com.brave.Browser", "org.chromium.Chromium"}
		roots := []string{"/var/lib/flatpak/exports/bin"}
		if home != "" {
			// A Flatpak installed for this user only
			roots = append(roots, filepath.Join(home, ".local", "share", "flatpak", "exports", "bin"))
		}
		for _, root := range roots {
			for _, id := range flatpaks {
				paths = append(paths, filepath.Join(root, id))
			}
		}
	}
	return paths
}

// browserCommands are the names Chromium browsers go by on PATH, tried after the usual install locations
var browserCommands = []string{
	"google-chrome", "google-chrome-stable", "chrome",
	"microsoft-edge", "microsoft-edge-stable", "msedge",
	"brave-browser", "brave",
	"chromium", "chromium-browser",
}

// findChromiums returns every Chromium browser found, most preferred first: one that won't start leaves the next
func findChromiums() []string {
	home, _ := os.UserHomeDir()
	var found []string
	add := func(p string) {
		if p != "" && !slices.Contains(found, p) {
			found = append(found, p)
		}
	}
	for _, p := range browserCandidates(runtime.GOOS, os.Getenv, home) {
		if isExecutable(p) {
			add(p)
		}
	}
	for _, name := range browserCommands {
		if p, err := exec.LookPath(name); err == nil {
			add(p)
		}
	}
	return found
}

// isExecutable reports whether p is a file this user may run
func isExecutable(p string) bool {
	info, err := os.Stat(p)
	if err != nil || info.IsDir() {
		return false
	}
	return runtime.GOOS == "windows" || info.Mode().Perm()&0o111 != 0
}

// profileRoot is the folder the game's browser profile goes in: the per-user config folder, or on Windows the local
// (not roaming) app data, since the profile holds the circuits and cars the browser downloaded, hundreds of MB
func profileRoot(goos, home string) string {
	dir, err := os.UserConfigDir()
	if goos == "windows" {
		dir, err = os.UserCacheDir()
	}
	if err != nil || dir == "" {
		dir = filepath.Join(home, ".config")
	}
	return dir
}

// browserProfileDir is the browser profile the game runs in, apart from the player's own: its saves live there, in
// the data folder (datafolder.go). A sandboxed browser can only write inside its own folders (a Snap in
// ~/snap/<name>, a Flatpak in the config folder of ~/.var/app/<id>, which its sandbox mounts), so its profile is kept
// there, wherever the data folder is.
func browserProfileDir(browser, home, dataRoot string) string {
	if home != "" {
		// The path as found first (/snap/bin/chromium links to the snap launcher itself), then where its links lead
		paths := []string{filepath.ToSlash(browser)}
		if resolved, err := filepath.EvalSymlinks(browser); err == nil {
			paths = append(paths, filepath.ToSlash(resolved))
		}
		for _, p := range paths {
			if i := strings.Index(p, "/snap/bin/"); i >= 0 && (i == 0 || strings.HasPrefix(p, "/var/lib/snapd/")) {
				return filepath.Join(home, "snap", p[i+len("/snap/bin/"):], "common", appFolderName)
			}
			if i := strings.Index(p, "/flatpak/exports/bin/"); i >= 0 {
				return filepath.Join(home, ".var", "app", p[i+len("/flatpak/exports/bin/"):], "config", appFolderName)
			}
		}
	}
	return filepath.Join(dataRoot, partBrowser)
}

// chromiumArgs opens url as an app window (no tabs or address bar) on the game's own profile, at full rate on goos
// (fullRateArgs), with any extra switches; fullscreen opens it full screen (--fullscreen: Playnite's full-screen mode,
// Steam Big Picture), which F11 (⌃⌘F on a Mac) leaves
func chromiumArgs(goos, url, profile string, fullscreen bool, extra ...string) []string {
	// The game is in the player's language already (src/i18n): Chrome's offer to translate it covers the menus and
	// translates names and numbers that mustn't change. On Windows, also turn off native Win32 occlusion tracking in
	// the same switch (Chromium ignores earlier duplicate --disable-features= switches) so an overlay or second monitor
	// cannot stall frames. Any --disable-features= / --enable-features= in extra are merged into a single switch.
	disabledFeatures := []string{"Translate"}
	if goos == "windows" {
		disabledFeatures = append(disabledFeatures, "CalculateNativeWinOcclusion")
	}
	var enabledFeatures []string
	var passthrough []string
	for _, a := range extra {
		if v, ok := strings.CutPrefix(a, "--disable-features="); ok {
			for _, f := range strings.Split(v, ",") {
				if f != "" {
					disabledFeatures = append(disabledFeatures, f)
				}
			}
			continue
		}
		if v, ok := strings.CutPrefix(a, "--enable-features="); ok {
			for _, f := range strings.Split(v, ",") {
				if f != "" {
					enabledFeatures = append(enabledFeatures, f)
				}
			}
			continue
		}
		passthrough = append(passthrough, a)
	}
	args := []string{
		"--app=" + url,
		"--user-data-dir=" + profile,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-features=" + strings.Join(disabledFeatures, ","),
	}
	if len(enabledFeatures) > 0 {
		args = append(args, "--enable-features="+strings.Join(enabledFeatures, ","))
	}
	args = append(args, fullRateArgs(goos)...)
	if fullscreen {
		args = append(args, "--start-fullscreen")
	}
	return append(args, passthrough...)
}

// fullRateArgs keep the game at full rate whatever else is on screen. Chromium slows a page it takes to be in the
// background, and counts a window another one covers as hidden: its frames stop (the force feedback and the cars on
// screen go with them), its process drops to a low priority (the simulation's worker in it then loses the CPU to
// anything busy), and its page's timers are throttled. The game's window is never in the background while someone
// drives: a wheel's own tool on top of it, or the game on one screen while the player looks at another, must not slow
// it. A window minimised still stops drawing.
//
// On Windows and macOS --force_high_performance_gpu puts all of Chrome's drawing on a laptop's faster GPU. The game
// asks for that GPU already (powerPreference "high-performance"), but Chrome gives it only to the page's WebGL and
// WebGPU and composites the window on the system's default GPU, the one that saves power, handing every frame across.
// With one GPU (most desktops, Apple silicon) nothing changes. Chrome picks no GPU on Linux (PRIME does there). The
// name is the GPU process's workaround, which Chrome copies across from its own command line (Chrome 100 on at least);
// the --force-high-performance-gpu that maps to it only came after Chrome 130.
//
// Chromium's content/ and gpu/ define them, which Edge and Brave build unchanged; Playwright starts Chrome and Edge
// with the first three.
func fullRateArgs(goos string) []string {
	args := []string{
		"--disable-background-timer-throttling",
		"--disable-renderer-backgrounding",
		"--disable-backgrounding-occluded-windows",
	}
	if goos == "windows" || goos == "darwin" {
		args = append(args, "--force_high_performance_gpu")
	}
	return args
}

// uncappedFPSArgs are the switches the -uncapped-fps option adds: frames as fast as the GPU draws them rather than one
// per refresh of the screen (no vsync), for a screen faster than the browser runs or the least input lag. Off by
// default: frames that aren't in step with the screen tear, and the GPU works flat out (heat, fans, a laptop's
// battery). The game's own Frame rate setting still caps the drawing. macOS still composites the window once per
// refresh, so it gains less there. --disable-frame-rate-limit implies --disable-gpu-vsync in today's Chromium; both are
// given, so an older one gets both.
func uncappedFPSArgs(on bool) []string {
	if !on {
		return nil
	}
	return []string{"--disable-gpu-vsync", "--disable-frame-rate-limit"}
}

// browserSwitchFlags adds the options that start the browser with more switches (-webgpu, -uncapped-fps) to fs. Once
// fs is parsed, the function returned gives their switches on goos. An update starts the new launcher with the same
// options.
func browserSwitchFlags(fs *flag.FlagSet) func(goos string) []string {
	// Off by default: see webgpuArgs (the GPUs Chrome leaves out on Linux are blocked for a reason)
	webgpu := fs.Bool("webgpu", false, "Linux: start Chrome with WebGPU switched on (Vulkan) for the Ultra graphics preset; some drivers misbehave")
	// Off by default: see uncappedFPSArgs (tearing, and a GPU working flat out)
	uncapped := fs.Bool("uncapped-fps", false, "draw frames as fast as the GPU can, not once per screen refresh (no vsync): may tear, and heats the GPU")
	return func(goos string) []string {
		return append(webgpuArgs(goos, *webgpu), uncappedFPSArgs(*uncapped)...)
	}
}

// webgpuArgs are the switches the -webgpu option adds, for the game's Ultra preset (which draws with WebGPU). Only on
// Linux, where Chrome still rolls WebGPU out a GPU family at a time (Intel Gen12+ first, newer NVIDIA drivers since)
// and needs Vulkan for it; Windows and macOS have it on already. Off by default on purpose: the GPUs and drivers left
// out are blocked for a reason (crashes, hangs, wrong pixels), and --enable-unsafe-webgpu lifts that blocklist. The
// game falls back to WebGL High by itself when WebGPU fails, but a driver that hangs takes the browser with it.
func webgpuArgs(goos string, on bool) []string {
	if !on || goos != "linux" {
		return nil
	}
	return []string{"--enable-unsafe-webgpu", "--enable-features=Vulkan"}
}

// defaultBrowserCommand opens url in the system's default browser
func defaultBrowserCommand(goos, url string) (string, []string) {
	switch goos {
	case "darwin":
		return "open", []string{url}
	case "windows":
		return "rundll32", []string{"url.dll,FileProtocolHandler", url}
	default:
		return "xdg-open", []string{url}
	}
}

// openGame opens url in a Chromium app window with any extra switches, full screen with fullscreen, on a profile in
// dataRoot, trying each browser found in turn, else in the default browser with a note on what that loses. It returns
// the browser it started, which ends with the game's window, or nil: the default browser, or a Chromium that handed
// the window to a copy of itself already running, leave nothing of the launcher's to watch. That copy keeps the
// switches it started with: they take hold the next time the browser starts. profile is the one the game opened in
// ("" in the default browser, whose profile is the player's own).
func openGame(url, dataRoot string, fullscreen bool, extra []string) (proc *browserProcess, profile string) {
	home, _ := os.UserHomeDir()
	browsers := findChromiums()
	for _, browser := range browsers {
		profile := browserProfileDir(browser, home, dataRoot)
		// The player's saves and the launcher's session cookie: this user's alone
		if err := os.MkdirAll(profile, 0o700); err != nil {
			fmt.Fprintf(os.Stderr, "Couldn't create the browser profile %s for %s: %v\n", profile, browser, err)
			continue
		}
		proc, err := start(browser, chromiumArgs(runtime.GOOS, url, profile, fullscreen, extra...)...)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Couldn't start %s: %v\n", browser, err)
			continue
		}
		fmt.Printf("Opened in %s, on the profile %s\n", browser, profile)
		return proc, profile
	}
	if len(browsers) == 0 {
		fmt.Println("No Chrome, Edge, Brave or Chromium found: opening your default browser.")
	} else {
		fmt.Println("No Chrome, Edge, Brave or Chromium would open the game: opening your default browser.")
	}
	fmt.Println("Wheels, pedals and pads need one of those (WebHID); install one for force feedback.")
	name, args := defaultBrowserCommand(runtime.GOOS, url)
	if _, err := start(name, args...); err != nil {
		fmt.Fprintf(os.Stderr, "Couldn't open a browser (%v). Open %s yourself.\n", err, url)
	}
	// Whatever it started (xdg-open may become the player's own browser) is not the launcher's to watch
	return nil, ""
}

// startGrace is how long a program that fails at once (a sandboxed browser refused its profile folder) takes to say so
const startGrace = 2 * time.Second

// start runs a program without blocking on it: the browser lives on its own (its exit is collected in the background).
// One that quits with an error within startGrace didn't start; one that quits cleanly handed the window to a copy
// already running, and leaves nothing to watch (nil). One still running is returned, to be watched.
func start(name string, args ...string) (*browserProcess, error) {
	cmd := exec.Command(name, args...)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	exited := make(chan struct{})
	var waitErr error
	go func() {
		waitErr = cmd.Wait()
		close(exited)
	}()
	select {
	case <-exited:
		if waitErr != nil {
			return nil, fmt.Errorf("it quit at once (%w)", waitErr)
		}
		return nil, nil
	case <-time.After(startGrace):
	}
	return &browserProcess{pid: cmd.Process.Pid, exited: exited}, nil
}
