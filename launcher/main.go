// Command librecorsa serves LibreCorsa on 127.0.0.1, the live site mirrored and kept on disk (else the static export
// beside it) with the player's mod packages, and opens the game in a Chromium browser as an app window, so the game
// runs online and offline. See README.md.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

// version is set at build time (launcher/build.mjs: -X main.version=<package.json version>)
var version = "dev"

// defaultPort is fixed: the browser keeps a site's saves (laps, settings, imported mods) per origin, and the origin
// includes the port, so a port that changed between runs would start the player over.
const defaultPort = 47826

func main() {
	// Started only to show the folder dialog (folderpicker.go): nothing else, not even the log
	if len(os.Args) == 3 && os.Args[1] == pickFolderArg {
		os.Exit(runFolderDialog(os.Args[2]))
	}
	os.Args = dropFinderArgs(os.Args)
	code := run()
	closeLog()
	os.Exit(code)
}

func run() int {
	gameFlag := flag.String("game", "", "folder of the game's static export (default: game/ beside the launcher, else ../out)")
	modsFlag := flag.String("mods", "", "folder of mod packages (default: Documents/"+appFolderName+"/mods; in a clone ../public/mods)")
	importFlag := flag.String("import", "", "folder of circuits and cars to convert (default: Documents/"+appFolderName+"/import; in a clone import/)")
	converterFlag := flag.String("converter", "", "the converter bundle (default: converter/ beside the launcher, else dist/converter)")
	artFlag := flag.String("art", "", "the launcher art: cover, background, logo, icons (default: art/ beside the launcher, else ../public/press/launcher)")
	toolchainFlag := flag.String("toolchain", "", "where the converter's downloaded tools go (default: toolchain/ in the data folder)")
	siteFlag := flag.String("site", "", "the live site to mirror (default: "+defaultSite+"; none in a clone); \"\" for none")
	dataFlag := flag.String("data", "", "where LibreCorsa keeps its data: the browser profile with the saves, the site's files, the converter's tools (default: the folder picked in the game's settings, else the per-user config folder)")
	cacheFlag := flag.String("cache", "", "where the site's files are kept (default: site/ in the data folder)")
	offline := flag.Bool("offline", false, "never contact the site: what is kept, else the export")
	port := flag.Int("port", thisEdition.port, "port on 127.0.0.1 (keep it fixed: the browser keeps saves per port)")
	noBrowser := flag.Bool("no-browser", false, "only serve; don't open a browser")
	fullscreen := flag.Bool("fullscreen", false, "open the game's window full screen (Playnite's full-screen mode, Steam Big Picture)")
	noUpdate := flag.Bool("no-update", false, "don't check for updates, nor install one")
	// -webgpu, -uncapped-fps
	browserSwitches := browserSwitchFlags(flag.CommandLine)
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println("LibreCorsa launcher", versionName())
		return 0
	}
	if *port < 1 || *port > 65535 {
		fmt.Fprintf(os.Stderr, "--port %d is not a port\n", *port)
		return 2
	}

	// A window app has no terminal: what it prints goes to the log too (applog.go)
	attachParentConsole()
	startLog(logPath())
	// From the launcher that installed an update, if it started this one (update_apply.go)
	handedOver := takeHandoff()

	exeDir := programDir()
	// Started as an app (not with --no-browser from a terminal, nor by go run, nor by an update trying itself), a
	// failure to start is shown in a message box too
	asApp := !*noBrowser && handedOver.From == "" && exeDir != "" && !isGoRunDir(exeDir)
	given := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { given[f.Name] = true })
	// The data folder: --data, else the one picked in the game, else the config folder (datafolder.go)
	cfg := configDir()
	choice, err := readDataChoice(cfg)
	if err != nil && !given["data"] {
		return failStart(asApp, fmt.Sprintf("%v\nDelete it to use the default folder, or start LibreCorsa with --data <folder>.", err))
	}
	dataRoot, dataFrom, err := resolveDataRoot(*dataFlag, given["data"], choice, cfg)
	if errors.Is(err, errDataMissing) {
		return failStart(asApp, missingDataMessage(dataRoot, cfg))
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	owned := ownedParts(given["cache"], given["toolchain"])
	gameDir, inClone, err := resolveGameDir(*gameFlag, exeDir)
	if err != nil {
		return failStart(asApp, err.Error())
	}
	// Beside the launcher; in a clone (serving ../out, or `go run .`, whose binary sits in a temporary folder) the mods
	// in public/mods, where `npm run mod -- index` lists them for the dev server too, and the import folder and the
	// converter (launcher/converter/build.mjs) in launcher/
	clone := inClone || exeDir == "" || isGoRunDir(exeDir)
	beside := func(flagValue, release, inClone string) (string, error) {
		switch {
		case flagValue != "":
			return filepath.Abs(flagValue)
		case clone:
			return filepath.Abs(inClone)
		default:
			return filepath.Join(exeDir, release), nil
		}
	}
	// The player's folders: in Documents/LibreCorsa (folders.go), or in a clone where they were
	modsDir, err := playerFolder(*modsFlag, "mods", filepath.Join("..", "public", "mods"), clone)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	importDir, err := playerFolder(*importFlag, "import", "import", clone)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	converterDir, err := beside(*converterFlag, "converter", filepath.Join("dist", "converter"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	// The cover, background, logo and icons game launchers show (build.mjs copies public/press/launcher)
	artDir, err := beside(*artFlag, "art", filepath.Join("..", "public", "press", "launcher"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	artNote := artDir
	if !isDir(artDir) {
		artNote = "none (" + artDir + " isn't there)"
	}
	// A test build stays out of the folders of the LibreCorsa installed (testbuild.go)
	var installed []string
	if thisEdition.test {
		installed = installedFolders()
		if err := checkApart([]string{dataRoot, modsDir, importDir, *toolchainFlag, *cacheFlag}, installed); err != nil {
			return failStart(asApp, err.Error())
		}
	}
	// The toolchain and the site's files: where their flags say, else in the data folder (once it is in place, below)
	toolchainDir := *toolchainFlag
	if toolchainDir != "" {
		if toolchainDir, err = filepath.Abs(toolchainDir); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	}
	// The live site in a release; in a clone the developer's own build, unless --site says otherwise
	site, err := resolveSite(*siteFlag, given["site"], clone)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	cacheDir := *cacheFlag
	if cacheDir != "" {
		if cacheDir, err = filepath.Abs(cacheDir); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	}

	origin := fmt.Sprintf("http://127.0.0.1:%d", *port)
	playURL := origin + "/play"

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		if isLauncher(origin) {
			fmt.Printf("LibreCorsa is already running at %s\n", playURL)
			if !*noBrowser {
				openGame(playURL, dataRoot, *fullscreen, browserSwitches(runtime.GOOS))
			}
			return 0
		}
		if now, _ := readDataChoice(cfg); now.Pending != nil && now.Pending.Move && dataFrom != sourceFlag {
			// A launcher holds the port while it moves the data, before it answers
			return failStart(asApp, fmt.Sprintf("LibreCorsa is moving its data to %s. It opens the game when that's done.", now.Pending.Dir))
		}
		return failStart(asApp, fmt.Sprintf("Port %d on 127.0.0.1 is in use by another program, so LibreCorsa can't start.\n"+
			"Close that program, or start with --port <n> (your saves stay with the port they were made on).\n(%v)", *port, err))
	}
	// An update downloaded earlier goes in place now, before anything is opened, and the new launcher takes over
	exe, _ := os.Executable()
	updates := newUpdater(updaterConfig{
		version: version, goos: runtime.GOOS, goarch: runtime.GOARCH, exe: exe, clone: clone || thisEdition.test, off: *noUpdate,
		keys: updatePublicKeys, dir: filepath.Join(configDir(), "update"), args: os.Args[1:],
	})
	if st := updates.pending(); st != nil && handedOver.From == "" {
		ln.Close()
		if updates.install(st, handoff{}, origin) == nil {
			return 0
		}
		if ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port)); err != nil {
			return failStart(asApp, fmt.Sprintf("LibreCorsa couldn't take port %d back after a failed update: %v", *port, err))
		}
	}
	// A change of data folder the player asked for goes in place now, before anything opens the folder; the port held
	// keeps a second launcher out meanwhile
	if dataFrom == sourceFlag {
		if err := os.MkdirAll(dataRoot, 0o755); err != nil {
			ln.Close()
			return failStart(asApp, fmt.Sprintf("Can't create the data folder %s: %v", dataRoot, err))
		}
	} else if choice.Pending != nil {
		dataRoot = changeDataFolder(cfg, dataRoot, choice, owned, asApp)
		choice, _ = readDataChoice(cfg)
		dataFrom = sourceDefault
		if choice.Dir != "" {
			dataFrom = sourceSaved
		}
	}
	if toolchainDir == "" {
		toolchainDir = filepath.Join(dataRoot, partToolchain)
	}
	if cacheDir == "" {
		cacheDir = filepath.Join(dataRoot, partSite)
	}
	// After the port: a second start hands over to the first without needing to write anywhere
	if err := makeModsDir(modsDir); err != nil {
		ln.Close()
		return failStart(asApp, fmt.Sprintf("Can't create the mods folder %s: %v", modsDir, err))
	}

	s, err := newServer(gameDir, modsDir, modHashesCachePath(cfg), *port)
	if err != nil {
		ln.Close()
		return failStart(asApp, err.Error())
	}
	defer s.Close()
	siteNote := "none (the export only)"
	if site != "" {
		cache, err := openSiteCache(cacheDir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "can't use the cache folder %s: %v (the site's files won't be kept)\n", cacheDir, err)
			cache = nil
		}
		m, err := newMirror(site, cache, *offline)
		if err != nil {
			return failStart(asApp, err.Error())
		}
		m.exportFirst = thisEdition.test
		s.enableSite(m)
		siteNote = site + ", kept in " + cacheDir
		if cache == nil {
			siteNote = site + ", not kept"
		}
		if *offline {
			siteNote += " (offline: what is kept, else the export)"
		}
		if m.exportFirst {
			siteNote += " (the game itself is the export's: the site only gives the hosted files it lacks)"
		}
	}
	if handedOver.Secret != "" {
		s.session.adopt(handedOver.Secret)
	}
	// The import folder, and the converter if the release has one: the game runs without either
	convNote := "none (converting circuits and cars needs a release's converter/ folder)"
	conv, convErr := loadConverter(writableConverter(converterDir))
	if convErr == nil {
		convNote = fmt.Sprintf("%s (%s)", conv.Dir, strings.Join(conv.Importers, ", "))
	} else if !errors.Is(convErr, os.ErrNotExist) {
		convNote = fmt.Sprintf("%s can't be used: %v", converterDir, convErr)
	}
	if err := makeImportDir(importDir); err != nil {
		fmt.Fprintf(os.Stderr, "can't create the import folder %s: %v\n", importDir, err)
	}
	// The API answers even without the folder (the panel lists it empty): the app's calls (appapi.go) go through it
	js := newJobs(importDir, modsDir, conv, newToolchain(toolchainDir, runtime.GOOS, runtime.GOARCH))
	js.records.path = importRecordsPath(cfg)
	// The converter reads hosted files through the launcher's own server, so through the site's mirror
	js.site = "http://" + ln.Addr().String()
	s.enableImports(importDir, js)
	srv := &http.Server{Handler: s, ReadHeaderTimeout: 10 * time.Second}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()

	// Ctrl+C stops the server cleanly from here on, while a browser starts too
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// The app around the game (appapi.go, lifetime.go): it quits with the game's window, opens the player's folders, and
	// updates itself
	converting := func() bool { return s.imports != nil && s.imports.jobs.running() }
	var endsBrowser func(int) error
	if runtime.GOOS == "darwin" {
		endsBrowser = endBrowser
	}
	life := newLifetime(*noBrowser, func() bool { return converting() || updates.installing.Load() }, endsBrowser)
	data := newDataFolders(dataPlace{
		cfg: cfg, defaultRoot: cfg, current: dataRoot, owned: owned,
		// An update replaces the launcher's own folder, and the system clears its temporary one; a test build's data never
		// goes in the folders of the LibreCorsa installed
		forbidden: append([]string{exeDir, executableDir(), appBundleOf(executableDir()), os.TempDir()}, installed...),
	}, cfg, dataFrom, choice)
	data.busy = func() bool { return converting() || updates.installing.Load() }
	var openedProfile atomic.Value
	openedProfile.Store("")
	data.profile = func() string { return openedProfile.Load().(string) }
	s.enableApp(&appAPI{
		folders: map[string]string{"mods": modsDir, "import": importDir, "data": dataRoot},
		life:    life, updates: updates, busy: converting, open: openFolder,
		steam: newSteam(runtime.GOOS, executablePath(), artDir, clone || thisEdition.test),
		data:  data,
	})
	// The wheel's force feedback and telemetry bridge `npm run ffb` would run (ffbrelay.go), so players need neither
	relay := startFfbRelay(exeDir, clone)
	s.ffb = relay.running
	updates.cleanupAfterStart(ctx, handedOver.From != "")
	go updates.runChecks(ctx)
	// A release puts itself where the system lists programs: the app menu on Linux, the Start menu on Windows
	listed := !clone && !thisEdition.test
	if runtime.GOOS == "linux" && listed {
		installDesktopEntry(exeDir)
	}
	if runtime.GOOS == "windows" && listed {
		if program := executablePath(); program != "" {
			installStartMenuEntry(program)
		}
	}

	// The address that opens the game with this run's session (session.go), good once: the window it opens may convert
	openURL := s.session.openURL(origin)
	shown := playURL
	if *noBrowser {
		shown = openURL + "\n        (once; then " + playURL + ")"
	}
	fmt.Printf("LibreCorsa %s\n  site: %s\n  game: %s\n  data: %s (%s)\n  mods: %s\n  import: %s\n  converter: %s\n  art: %s\n  open: %s\n", versionName(), siteNote, gameDir, dataRoot, dataFrom, modsDir, importDir, convNote, artNote, shown)
	switch {
	case handedOver.KeepWindow:
		// The game's window stayed open through the update: this launcher lives with its browser
		life.watch(watchPID(handedOver.BrowserPID))
		if browsers := findChromiums(); len(browsers) > 0 {
			home, _ := os.UserHomeDir()
			openedProfile.Store(browserProfileDir(browsers[0], home, dataRoot))
		}
	case !*noBrowser:
		proc, profile := openGame(openURL, dataRoot, *fullscreen, browserSwitches(runtime.GOOS))
		openedProfile.Store(profile)
		life.watch(proc)
	}
	go life.run(ctx)
	if *noBrowser {
		fmt.Println("Press Ctrl+C to stop.")
	} else {
		fmt.Println("Close the game's window to quit.")
	}
	restart, dataRestart := false, false
	select {
	case err := <-served:
		fmt.Fprintln(os.Stderr, err)
		return 1
	case <-ctx.Done():
	case <-life.Done():
		fmt.Printf("Quitting: %s\n", life.Reason())
	case <-updates.restartRequested():
		restart = true
	case <-data.restartRequested():
		dataRestart = true
	}
	// Lets go of the wheel, and of the bridge's port for a launcher an update starts
	relay.close()
	shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	// Downloads still running after that are cut, before the folders close under them
	if srv.Shutdown(shutdown) != nil {
		srv.Close()
	}
	if restart {
		// "Restart to update": the new launcher takes the port, the session and the game's window
		stop()
		s.Close()
		return updates.restartForUpdate(handoff{Secret: s.session.current(), BrowserPID: life.browserPID(), KeepWindow: true}, origin)
	}
	if dataRestart {
		// A new data folder: the browser ends (its profile can't move while it runs), and a new launcher moves the data
		// and opens the game on it
		stop()
		endBrowserForMove(life.watched())
		s.Close()
		return restartForData(handoff{Secret: s.session.current()})
	}
	return 0
}

// executableDir is the folder holding the launcher binary ("" if unknown)
func executableDir() string {
	exe := executablePath()
	if exe == "" {
		return ""
	}
	return filepath.Dir(exe)
}

// executablePath is the launcher binary, links followed ("" if unknown)
func executablePath() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return exe
}

// resolveGameDir picks the export to serve: --game, else game/ beside the launcher (a release), else ../out from the
// working directory (running from launcher/ in a clone after `npm run build`: `inClone`)
func resolveGameDir(flagValue, exeDir string) (dir string, inClone bool, err error) {
	if flagValue != "" {
		if !isExport(flagValue) {
			return "", false, fmt.Errorf("--game %s: no index.html there (expected the game's static export, `out/` after npm run build)", flagValue)
		}
		dir, err = filepath.Abs(flagValue)
		return dir, false, err
	}
	if exeDir != "" && isExport(filepath.Join(exeDir, "game")) {
		return filepath.Join(exeDir, "game"), false, nil
	}
	if clone := filepath.Join("..", "out"); isExport(clone) {
		dir, err = filepath.Abs(clone)
		return dir, true, err
	}
	return "", false, errors.New("can't find the game: put its static export in game/ beside the launcher, or pass --game <dir>")
}

// isGoRunDir reports whether dir is where `go run` builds its binary (a temporary folder that goes when it stops)
func isGoRunDir(dir string) bool {
	return strings.Contains(filepath.ToSlash(dir), "/go-build")
}

// isDir reports whether p is a folder (a link to one counts)
func isDir(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func isExport(dir string) bool {
	info, err := os.Stat(filepath.Join(dir, "index.html"))
	return err == nil && info.Mode().IsRegular()
}

// isLauncher reports whether a LibreCorsa launcher answers at origin. Whatever else holds the port is asked no more
// than that: its redirects aren't followed, and only a few KB of its answer are read
func isLauncher(origin string) bool {
	client := &http.Client{
		Timeout:       2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Get(origin + identityPath)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return false
	}
	var id struct {
		App string `json:"app"`
	}
	return json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&id) == nil && id.App == identityApp
}

// changeDataFolder puts the change saved in choice in place (datafolder.go), saying what went wrong, and returns the
// data folder to use
func changeDataFolder(cfg, from string, choice dataChoice, owned []string, asApp bool) string {
	fmt.Printf("Changing the data folder from %s to %s (move: %v)\n", from, choice.Pending.Dir, choice.Pending.Move)
	started := time.Now()
	root, notes, err := applyDataChange(cfg, cfg, from, choice, owned, profileInUse)
	var message string
	switch {
	case errors.Is(err, errMoveLocked):
		message = "Another LibreCorsa is changing the data folder. Its change goes first."
	case errors.Is(err, errProfileInUse):
		message = "LibreCorsa couldn't move its data yet: the game's browser is still open.\n" +
			"Close the game's window, then start LibreCorsa again to finish the move."
	case err != nil:
		message = fmt.Sprintf("LibreCorsa couldn't change its data folder to %s:\n%v\n\nYour data is still in %s.", choice.Pending.Dir, err, from)
	default:
		fmt.Printf("The data folder is now %s (%s)\n", root, time.Since(started).Round(time.Millisecond))
		for _, n := range notes {
			fmt.Fprintf(os.Stderr, "Couldn't remove the old data: %v\n", n)
		}
		return root
	}
	fmt.Fprintln(os.Stderr, message)
	if asApp {
		// The game opens meanwhile
		go showError(message + "\n\nDetails are in " + logPath())
	}
	return root
}

// browserEndWait is how long the browser has to end before its data moves
const browserEndWait = 20 * time.Second

// endBrowserForMove asks the game's browser to end and waits until it has, or browserEndWait (the new launcher then
// finds the profile still in use, and leaves the move for the next start)
func endBrowserForMove(b *browserProcess) {
	if b == nil {
		return
	}
	fmt.Println("Closing the game's window to change the data folder")
	if err := askBrowserToEnd(b.pid); err != nil {
		fmt.Printf("Couldn't ask the browser to end (%v)\n", err)
	}
	select {
	case <-b.exited:
	case <-time.After(browserEndWait):
		fmt.Println("The browser didn't end in time")
	}
}

// restartForData starts the launcher again, which puts the new data folder in place. It isn't waited for: a move
// takes as long as the data takes to copy.
func restartForData(h handoff) int {
	exe, err := os.Executable()
	if err == nil {
		_, err = startLauncher(exe, os.Args[1:], h)
	}
	if err != nil {
		return failStart(true, fmt.Sprintf("LibreCorsa couldn't start again to change its data folder (%v).\nStart it again: the change is made then.", err))
	}
	return 0
}
