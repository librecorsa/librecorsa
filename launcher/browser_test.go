package main

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestBrowserProfileDir(t *testing.T) {
	root := "/home/p/.config/LibreCorsa"
	cases := map[string]string{
		"/opt/google/chrome/chrome":                                      "/home/p/.config/LibreCorsa/browser",
		"/var/lib/snapd/snap/bin/chromium":                               "/home/p/snap/chromium/common/LibreCorsa",
		"/snap/bin/chromium":                                             "/home/p/snap/chromium/common/LibreCorsa",
		"/var/lib/flatpak/exports/bin/com.google.Chrome":                 "/home/p/.var/app/com.google.Chrome/config/LibreCorsa",
		"/home/p/.local/share/flatpak/exports/bin/org.chromium.Chromium": "/home/p/.var/app/org.chromium.Chromium/config/LibreCorsa",
	}
	for browser, want := range cases {
		if got := filepath.ToSlash(browserProfileDir(browser, "/home/p", root)); got != want {
			t.Errorf("browserProfileDir(%q) = %q, want %q", browser, got, want)
		}
	}
	// Another data folder takes the profile along; a sandboxed browser's stays in its sandbox
	if got := filepath.ToSlash(browserProfileDir("/opt/google/chrome/chrome", "/home/p", "/mnt/games/LibreCorsa")); got != "/mnt/games/LibreCorsa/browser" {
		t.Errorf("profile in another data folder = %q", got)
	}
	if got := filepath.ToSlash(browserProfileDir("/snap/bin/chromium", "/home/p", "/mnt/games/LibreCorsa")); got != "/home/p/snap/chromium/common/LibreCorsa" {
		t.Errorf("a Snap's profile with another data folder = %q", got)
	}
}

func TestStartReportsAQuickFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sh")
	}
	if _, err := start("sh", "-c", "exit 3"); err == nil {
		t.Error("a program that quits with an error at once counts as started")
	}
	proc, err := start("sh", "-c", "exit 0")
	if err != nil {
		t.Errorf("a program that hands over and quits cleanly counts as failed: %v", err)
	}
	if proc != nil {
		t.Error("a program that handed over is watched")
	}
}

func TestStartWatchesABrowserThatStays(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sh")
	}
	proc, err := start("sh", "-c", "sleep 3")
	if err != nil || proc == nil || proc.pid <= 0 {
		t.Fatalf("a program still running after the grace isn't watched: %v %v", proc, err)
	}
	select {
	case <-proc.exited:
		t.Fatal("it ended at once")
	default:
	}
	select {
	case <-proc.exited:
	case <-time.After(5 * time.Second):
		t.Fatal("its end wasn't seen")
	}
}

func TestWatchPID(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sleep")
	}
	cmd := exec.Command("sleep", "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	proc := watchPID(cmd.Process.Pid)
	if proc == nil {
		t.Fatal("a running process isn't watched")
	}
	cmd.Process.Kill()
	cmd.Wait()
	select {
	case <-proc.exited:
	case <-time.After(5 * time.Second):
		t.Fatal("its end wasn't seen")
	}
	if watchPID(cmd.Process.Pid) != nil {
		t.Error("a process that ended is watched")
	}
}

func TestChromiumArgs(t *testing.T) {
	cases := []struct {
		name           string
		goos           string
		fullscreen     bool
		webgpu         bool
		uncapped       bool
		wantDisable    string
		wantHighPerf   bool
		wantVulkan     bool
		wantUncapped   bool
		wantFullscreen bool
	}{
		{
			name:         "windows default",
			goos:         "windows",
			wantDisable:  "--disable-features=Translate,CalculateNativeWinOcclusion",
			wantHighPerf: true,
		},
		{
			name:           "windows fullscreen webgpu ignored uncapped",
			goos:           "windows",
			fullscreen:     true,
			webgpu:         true,
			uncapped:       true,
			wantDisable:    "--disable-features=Translate,CalculateNativeWinOcclusion",
			wantHighPerf:   true,
			wantVulkan:     false,
			wantUncapped:   true,
			wantFullscreen: true,
		},
		{
			name:         "darwin default",
			goos:         "darwin",
			wantDisable:  "--disable-features=Translate",
			wantHighPerf: true,
		},
		{
			name:           "darwin fullscreen webgpu ignored",
			goos:           "darwin",
			fullscreen:     true,
			webgpu:         true,
			wantDisable:    "--disable-features=Translate",
			wantHighPerf:   true,
			wantVulkan:     false,
			wantFullscreen: true,
		},
		{
			name:         "linux default",
			goos:         "linux",
			wantDisable:  "--disable-features=Translate",
			wantHighPerf: false,
			wantVulkan:   false,
		},
		{
			name:         "linux webgpu enabled",
			goos:         "linux",
			webgpu:       true,
			wantDisable:  "--disable-features=Translate",
			wantHighPerf: false,
			wantVulkan:   true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			extra := append(webgpuArgs(tc.goos, tc.webgpu), uncappedFPSArgs(tc.uncapped)...)
			args := chromiumArgs(tc.goos, "http://127.0.0.1:47826/play", "/tmp/profile", tc.fullscreen, extra...)

			// Chromium ignores earlier duplicate --disable-features= / --enable-features= switches.
			var disableFlags, enableFlags []string
			for _, a := range args {
				if strings.HasPrefix(a, "--disable-features=") {
					disableFlags = append(disableFlags, a)
				}
				if strings.HasPrefix(a, "--enable-features=") {
					enableFlags = append(enableFlags, a)
				}
			}
			if len(disableFlags) != 1 {
				t.Fatalf("got %d --disable-features= flags (%v), want exactly 1", len(disableFlags), disableFlags)
			}
			if disableFlags[0] != tc.wantDisable {
				t.Errorf("disable-features flag = %q, want %q", disableFlags[0], tc.wantDisable)
			}
			if len(enableFlags) > 1 {
				t.Fatalf("got %d --enable-features= flags (%v), want at most 1", len(enableFlags), enableFlags)
			}

			hasHighPerf := slices.Contains(args, "--force_high_performance_gpu")
			if hasHighPerf != tc.wantHighPerf {
				t.Errorf("--force_high_performance_gpu present = %v, want %v (args: %v)", hasHighPerf, tc.wantHighPerf, args)
			}

			hasUnsafeWebGPU := slices.Contains(args, "--enable-unsafe-webgpu")
			hasVulkan := slices.Contains(args, "--enable-features=Vulkan")
			if hasUnsafeWebGPU != tc.wantVulkan || hasVulkan != tc.wantVulkan {
				t.Errorf("linux webgpu flags unsafe=%v vulkan=%v, want %v (args: %v)", hasUnsafeWebGPU, hasVulkan, tc.wantVulkan, args)
			}

			hasVsync := slices.Contains(args, "--disable-gpu-vsync")
			hasFrameLimit := slices.Contains(args, "--disable-frame-rate-limit")
			if hasVsync != tc.wantUncapped || hasFrameLimit != tc.wantUncapped {
				t.Errorf("uncapped fps flags vsync=%v frameLimit=%v, want %v (args: %v)", hasVsync, hasFrameLimit, tc.wantUncapped, args)
			}

			hasFullscreen := slices.Contains(args, "--start-fullscreen")
			if hasFullscreen != tc.wantFullscreen {
				t.Errorf("--start-fullscreen present = %v, want %v", hasFullscreen, tc.wantFullscreen)
			}
		})
	}
}

func TestFullRateArgs(t *testing.T) {
	cases := []struct {
		goos         string
		wantHighPerf bool
	}{
		{goos: "windows", wantHighPerf: true},
		{goos: "darwin", wantHighPerf: true},
		{goos: "linux", wantHighPerf: false},
	}
	base := []string{
		"--disable-background-timer-throttling",
		"--disable-renderer-backgrounding",
		"--disable-backgrounding-occluded-windows",
	}
	for _, tc := range cases {
		t.Run(tc.goos, func(t *testing.T) {
			got := fullRateArgs(tc.goos)
			for _, flag := range base {
				if !slices.Contains(got, flag) {
					t.Errorf("fullRateArgs(%q) missing %q: %v", tc.goos, flag, got)
				}
			}
			if has := slices.Contains(got, "--force_high_performance_gpu"); has != tc.wantHighPerf {
				t.Errorf("fullRateArgs(%q) --force_high_performance_gpu = %v, want %v", tc.goos, has, tc.wantHighPerf)
			}
		})
	}
}

func TestWebGPUArgs(t *testing.T) {
	cases := []struct {
		goos string
		on   bool
		want []string
	}{
		{goos: "windows", on: false, want: nil},
		{goos: "windows", on: true, want: nil},
		{goos: "darwin", on: false, want: nil},
		{goos: "darwin", on: true, want: nil},
		{goos: "linux", on: false, want: nil},
		{goos: "linux", on: true, want: []string{"--enable-unsafe-webgpu", "--enable-features=Vulkan"}},
	}
	for _, tc := range cases {
		got := webgpuArgs(tc.goos, tc.on)
		if !slices.Equal(got, tc.want) {
			t.Errorf("webgpuArgs(%q, %v) = %v, want %v", tc.goos, tc.on, got, tc.want)
		}
	}
}

func TestUncappedFPSArgs(t *testing.T) {
	cases := []struct {
		on   bool
		want []string
	}{
		{on: false, want: nil},
		{on: true, want: []string{"--disable-gpu-vsync", "--disable-frame-rate-limit"}},
	}
	for _, tc := range cases {
		got := uncappedFPSArgs(tc.on)
		if !slices.Equal(got, tc.want) {
			t.Errorf("uncappedFPSArgs(%v) = %v, want %v", tc.on, got, tc.want)
		}
	}
}

func TestChromiumArgsMergesExtraFeatureFlags(t *testing.T) {
	args := chromiumArgs(
		"windows",
		"http://127.0.0.1:47826/play",
		"/tmp/p",
		false,
		"--disable-features=MediaRouter,Autofill",
		"--enable-features=FooBar",
		"--custom-flag",
	)
	var disableFlags, enableFlags []string
	for _, a := range args {
		if strings.HasPrefix(a, "--disable-features=") {
			disableFlags = append(disableFlags, a)
		}
		if strings.HasPrefix(a, "--enable-features=") {
			enableFlags = append(enableFlags, a)
		}
	}
	if len(disableFlags) != 1 || disableFlags[0] != "--disable-features=Translate,CalculateNativeWinOcclusion,MediaRouter,Autofill" {
		t.Errorf("disableFlags = %v, want single merged switch", disableFlags)
	}
	if len(enableFlags) != 1 || enableFlags[0] != "--enable-features=FooBar" {
		t.Errorf("enableFlags = %v, want [--enable-features=FooBar]", enableFlags)
	}
	if !slices.Contains(args, "--custom-flag") {
		t.Errorf("passthrough flag missing: %v", args)
	}
}
