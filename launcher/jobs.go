package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"
)

// The converter's jobs: setting up the toolchain, or converting one folder of the import folder into a mod package.
// One runs at a time; the Mods panel starts it and polls its status. A job's programs run with a fixed argv (never
// through a shell), in the converter's folder, with an environment of their own, and their output goes only to the
// job's log.

// errBusy is a job asked for while one runs
var errBusy = errors.New("a conversion or download is already running")

type jobState string

const (
	jobRunning   jobState = "running"
	jobDone      jobState = "done"
	jobFailed    jobState = "failed"
	jobCancelled jobState = "cancelled"
)

// jobStatus is what the Mods panel polls (`GET /__launcher/convert`)
type jobStatus struct {
	ID     int      `json:"id"`
	Type   string   `json:"type"` // "toolchain", "convert" or "test"
	State  jobState `json:"state"`
	Folder string   `json:"folder,omitempty"`
	Kind   string   `json:"kind,omitempty"`
	// Step is what it is doing: "uv", "node" (downloading), "python" (uv fetching Python and the packages), "convert"
	Step      string `json:"step,omitempty"`
	Done      int64  `json:"done,omitempty"`
	Total     int64  `json:"total,omitempty"`
	StartedAt int64  `json:"startedAt"`
	EndedAt   int64  `json:"endedAt,omitempty"`
	Error     string `json:"error,omitempty"`
	// Log is the tail of the programs' output; LogLines counts every line
	Log      []string `json:"log"`
	LogLines int      `json:"logLines"`
	// Packages are the mod packages the conversion wrote or changed, with their credits and licences
	Packages []convertedPackage `json:"packages,omitempty"`
	// Problems are the package check's failures; Notes the lines of the log about the source's licence
	Problems []string `json:"problems,omitempty"`
	Notes    []string `json:"notes,omitempty"`

	// Item is the converted item's path in the folder ("" for the folder itself, or when it converts all it holds)
	Item string `json:"item,omitempty"`
	// Lines is the racing-line mode a conversion with a circuit in it runs ("quick", "good", "best")
	Lines string `json:"lines,omitempty"`
	// Steps are what the job did and does, in order: the launcher's own (by ID: "unpack", "copy", "convert",
	// "check") and the converter's (its `==> <step>` lines, by title), each "running", "done", "failed" or
	// "cancelled"
	Steps []jobStep `json:"steps,omitempty"`
	// Progress is the converter's last `progress: <n>% <what>` line in the running step
	Progress *jobProgress `json:"progress,omitempty"`
	// Warnings are the converter's `warning: <sentence>` lines
	Warnings []string `json:"warnings,omitempty"`
	// Summary is the converter's `done: <summary>` line; Reason its `failed: <reason>` line on a failure, which Error
	// then carries too (the plain reason, for a page that shows Error only)
	Summary string `json:"summary,omitempty"`
	Reason  string `json:"reason,omitempty"`
	// Package is the installed package a test drives (`mod-tool test`), and Results what it found, a sentence each
	// (its `result:` lines), its Problems its `problem:` lines
	Package string   `json:"package,omitempty"`
	Results []string `json:"results,omitempty"`

	// Options are the player's choices for the import (or the check), when there were any
	Options *importOptions `json:"options,omitempty"`
	// Fixes are what the importer changed in the cars' data so that they drive (its `fix:` lines; each is among the
	// warnings too, for a page that doesn't know them)
	Fixes []jobFix `json:"fixes,omitempty"`
	// Offers are the cars whose own physics may be kept all the same (its `offer: keep-physics` lines)
	Offers []jobOffer `json:"offers,omitempty"`
	// Car is what a check found out of a car (its `car:` line)
	Car *carFinding `json:"car,omitempty"`
	// Update: a conversion of mods an older importer made (startUpdate)
	Update bool `json:"update,omitempty"`
}

type jobStep struct {
	ID    string `json:"id,omitempty"`
	Title string `json:"title,omitempty"`
	// Name is what the launcher's step works on: the item's folder name
	Name  string `json:"name,omitempty"`
	State string `json:"state"`
}

type jobProgress struct {
	Percent float64 `json:"percent"`
	What    string  `json:"what,omitempty"`
}

const (
	stepRunning   = "running"
	stepDone      = "done"
	stepFailed    = "failed"
	stepCancelled = "cancelled"
)

// startStep ends the running step (done) and starts another. The converter's first step takes the place of the
// launcher's own "convert", which stands for the converter only while it says nothing of its own steps.
func (s *jobStatus) startStep(step jobStep) {
	s.endStep(stepDone)
	if step.ID == "" && len(s.Steps) > 0 {
		if last := s.Steps[len(s.Steps)-1]; last.ID == "convert" {
			s.Steps = s.Steps[:len(s.Steps)-1]
		}
	}
	step.State = stepRunning
	s.Steps = append(s.Steps, step)
	if len(s.Steps) > maxSteps {
		s.Steps = slices.Delete(s.Steps, 0, len(s.Steps)-maxSteps)
	}
	s.Progress = nil
}

// endStep ends the running step, if there is one
func (s *jobStatus) endStep(state string) {
	if n := len(s.Steps); n > 0 && s.Steps[n-1].State == stepRunning {
		s.Steps[n-1].State = state
	}
}

// maxSteps and maxWarnings bound what a chatty converter fills the status with
const (
	maxSteps    = 60
	maxWarnings = 40
	maxProblems = 40
	// maxPackWarnings bounds the warnings of every item of a pack together
	maxPackWarnings = 200
)

type job struct {
	status jobStatus
	log    *ringLog
	cancel context.CancelFunc
	done   chan struct{}
}

// jobs runs the converter's jobs for one launcher
type jobs struct {
	importDir string
	modsDir   string
	conv      *converterInfo // nil: the release has no converter
	tc        *toolchain
	// scanner reads the archives in the import folder
	scanner *archiveScanner
	// site is the launcher's own address (http://127.0.0.1:<port>), which serves the site's mirror: the converter reads
	// hosted files it needs from it (RISE Motordrome's track data for a car's wheel-force fit), never from a copy of its
	// own. Empty: none passed on
	site string

	// run runs one of the toolchain's programs (runTool; a test's own)
	run func(ctx context.Context, log *ringLog, env []string, argv ...string) error

	// records is what the installed packages were converted from, and how (options.go)
	records importRecords

	mu       sync.Mutex
	last     *job
	next     int
	peekOnce sync.Once
}

func newJobs(importDir, modsDir string, conv *converterInfo, tc *toolchain) *jobs {
	js := &jobs{importDir: importDir, modsDir: modsDir, conv: conv, tc: tc}
	js.run = js.runTool
	js.scanner = newArchiveScanner(importDir, js.peekDir)
	return js
}

// peekDir makes a private folder in the toolchain's folder (this user's alone, on a disk with room) to unpack an
// archive found inside an archive into, to be read. What an earlier launcher left there goes the first time.
func (js *jobs) peekDir() (string, error) {
	if err := js.tc.makeDir(); err != nil {
		return "", err
	}
	base := filepath.Join(js.tc.dir, "peek")
	js.peekOnce.Do(func() { os.RemoveAll(base) })
	if err := os.MkdirAll(base, 0o700); err != nil {
		return "", err
	}
	return os.MkdirTemp(base, "scan-*")
}

// status is the running or last job's status (nil before the first)
func (js *jobs) status() *jobStatus {
	js.mu.Lock()
	defer js.mu.Unlock()
	return js.statusLocked()
}

// statusLocked is status, with js.mu held
func (js *jobs) statusLocked() *jobStatus {
	if js.last == nil {
		return nil
	}
	s := js.last.status
	s.Log, s.LogLines = js.last.log.tail(logTail)
	if s.Log == nil {
		// An empty list, not null, for the panel
		s.Log = []string{}
	}
	s.Packages = slices.Clone(s.Packages)
	s.Steps = slices.Clone(s.Steps)
	s.Warnings = slices.Clone(s.Warnings)
	s.Problems = slices.Clone(s.Problems)
	s.Fixes = slices.Clone(s.Fixes)
	s.Offers = slices.Clone(s.Offers)
	if s.Progress != nil {
		p := *s.Progress
		s.Progress = &p
	}
	return &s
}

// logTail is how many of the log's last lines a status carries
const logTail = 200

// start begins a job unless one runs: work runs in the background with a context the job's cancel ends
func (js *jobs) start(typ, folder, kind string, work func(ctx context.Context, j *job) error) (*jobStatus, error) {
	js.mu.Lock()
	if js.last != nil && js.last.status.State == jobRunning {
		js.mu.Unlock()
		return nil, errBusy
	}
	js.next++
	// A conversion's limit is each item's own (convertItem): a pack of a hundred cars takes longer than any one should
	ctx, cancel := context.WithCancel(context.Background())
	if typ != "convert" {
		cancel()
		ctx, cancel = context.WithTimeout(context.Background(), maxJobTime)
	}
	j := &job{
		status: jobStatus{ID: js.next, Type: typ, State: jobRunning, Folder: folder, Kind: kind, StartedAt: time.Now().UnixMilli()},
		log:    newRingLog(2000),
		cancel: cancel,
		done:   make(chan struct{}),
	}
	js.last = j
	// Its status as started, before the work can end it: the answer to the start says "running" whatever happens next,
	// so the panel watches it and shows how it ended
	started := js.statusLocked()
	js.mu.Unlock()

	go func() {
		defer close(j.done)
		defer cancel()
		err := guarded(j.log, func() error { return work(ctx, j) })
		js.mu.Lock()
		defer js.mu.Unlock()
		j.status.EndedAt = time.Now().UnixMilli()
		j.status.Progress = nil
		switch {
		case err == nil:
			j.status.State = jobDone
			j.status.endStep(stepDone)
		case errors.Is(ctx.Err(), context.Canceled):
			j.status.State = jobCancelled
			j.status.endStep(stepCancelled)
		default:
			j.status.State = jobFailed
			j.status.endStep(stepFailed)
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				err = errTookTooLong
			}
			j.status.Error = err.Error()
		}
	}()
	return started, nil
}

// running reports whether a job runs
func (js *jobs) running() bool {
	js.mu.Lock()
	defer js.mu.Unlock()
	return js.last != nil && js.last.status.State == jobRunning
}

// maxJobTime bounds a job, and each circuit or car of a conversion: a large circuit, racing lines included, takes
// minutes, not hours
const maxJobTime = 3 * time.Hour

// errTookTooLong is a job, or one item of a conversion, stopped at maxJobTime
var errTookTooLong = fmt.Errorf("it ran for %.0f hours, the longest a conversion may take, and was stopped before it was finished. Details shows the step it was on", maxJobTime.Hours())

// errOwnFault is a panic caught by guarded
var errOwnFault = errors.New("the launcher ran into a fault of its own")

// guarded runs f and gives a fault of the launcher's own (a panic, in it or in a library reading a damaged file) as an
// error, its trace in the log: one bad download must never close the launcher, and the game with it
func guarded(log *ringLog, f func() error) (err error) {
	defer func() {
		if p := recover(); p != nil {
			if log != nil {
				log.add(fmt.Sprintf("panic: %v", p))
				for _, l := range strings.Split(string(debug.Stack()), "\n") {
					log.add(l)
				}
			}
			err = fmt.Errorf("%w (%v): the file may be damaged. Details has the trace", errOwnFault, p)
		}
	}()
	return f()
}

// cancelRunning stops the running job (its programs and theirs); false when none runs
func (js *jobs) cancelRunning() bool {
	js.mu.Lock()
	j := js.last
	running := j != nil && j.status.State == jobRunning
	js.mu.Unlock()
	if !running {
		return false
	}
	j.cancel()
	return true
}

// Close stops a running job and the archives being read, and waits a little for the job's programs to go
func (js *jobs) Close() {
	js.scanner.Close()
	js.mu.Lock()
	j := js.last
	js.mu.Unlock()
	if j == nil {
		return
	}
	j.cancel()
	select {
	case <-j.done:
	case <-time.After(killGrace + 2*time.Second):
	}
}

func (js *jobs) update(j *job, f func(s *jobStatus)) {
	js.mu.Lock()
	defer js.mu.Unlock()
	f(&j.status)
}

// startToolchain downloads uv and Node, and has uv fetch Python and the converters' packages.
// When repair is true, toolchain.json, python/, and uv-cache/ are cleared first for a clean reinstall.
func (js *jobs) startToolchain(repair bool) (*jobStatus, error) {
	if js.conv == nil {
		return nil, errNoConverter
	}
	if !js.tc.ok {
		return nil, errUnsupported
	}
	return js.start("toolchain", "", "", func(ctx context.Context, j *job) error {
		if repair {
			j.log.add("Clearing existing Python installation and uv cache before reinstalling.")
			if err := js.tc.clearPythonState(); err != nil {
				return err
			}
		}
		for _, p := range []pinnedFile{js.tc.pins.UV, js.tc.pins.Node} {
			js.update(j, func(s *jobStatus) { s.Step, s.Done, s.Total = p.Name, 0, p.Size })
			j.log.add(fmt.Sprintf("%s %s: %s (SHA-256 %s)", p.Name, p.Version, p.URL, p.SHA256))
			err := js.tc.install(ctx, p, func(done int64) { js.update(j, func(s *jobStatus) { s.Done = done }) })
			if err != nil {
				return err
			}
			j.log.add(fmt.Sprintf("%s %s: verified and installed in %s", p.Name, p.Version, js.tc.componentDir(p)))
		}
		js.update(j, func(s *jobStatus) { s.Step, s.Done, s.Total = "python", 0, 0 })
		uv := js.tc.uvPath()
		env := js.programEnv()
		python := js.conv.Python.Version
		// Only into the toolchain folder: no `python3.14` on the player's PATH, nothing in the Windows registry
		if err := js.run(ctx, j.log, env, uv, "python", "install", "--no-bin", "--no-registry", python); err != nil {
			return fmt.Errorf("uv python install %s: %w", python, err)
		}
		// The converters' packages, fetched into uv's cache the way runPython (scripts/mods/lib/toolchain.ts) asks for
		// them, so the first conversion finds them there
		for _, req := range js.conv.Python.Requirements {
			argv := []string{uv, "run", "--python", python, "--no-project", "--with-requirements", req, "python", "-c", "pass"}
			if err := js.run(ctx, j.log, env, argv...); err != nil {
				return fmt.Errorf("the packages in %s: %w", req, err)
			}
		}
		if err := js.tc.markReady(js.conv); err != nil {
			return err
		}
		j.log.add("The converter is ready.")
		return nil
	})
}

var (
	errNoConverter  = errors.New("this launcher has no converter (converter/ beside it)")
	errUnsupported  = errors.New("the converter's downloads aren't available for this computer's system")
	errNotReady     = errors.New("the converter's tools aren't downloaded yet")
	errNoImporter   = errors.New("this folder isn't one the converter knows")
	errBadImportArg = errors.New("not a folder in the import folder")
	errNoItem       = errors.New("that circuit or car isn't in it any more")
	errScanning     = errors.New("the launcher is still looking inside it: try again in a moment")
	errBadLines     = errors.New(`the racing lines are "quick", "good" or "best"`)
	errBadPackage   = errors.New("not a package in the mods folder")
)

// startTest drives an installed package with the mod tool's checks (`mod-tool test <mods>/<id>`: its cars on a pad,
// their sound's level, an AI lap of each circuit), the result in plain words. It reads the package and writes nothing
func (js *jobs) startTest(id string) (*jobStatus, error) {
	if js.conv == nil {
		return nil, errNoConverter
	}
	if js.running() {
		return nil, errBusy
	}
	if !packageIDPattern.MatchString(id) {
		return nil, errBadPackage
	}
	root, err := os.OpenRoot(js.modsDir)
	if err != nil {
		return nil, errBadPackage
	}
	info, err := root.Lstat(id)
	manifest, merr := root.Lstat(filepath.Join(id, "mod.json"))
	root.Close()
	if err != nil || merr != nil || !info.IsDir() || info.Mode()&fs.ModeSymlink != 0 || !manifest.Mode().IsRegular() {
		return nil, errBadPackage
	}
	if !js.tc.ready(js.conv) {
		return nil, errNotReady
	}
	return js.start("test", "", "", func(ctx context.Context, j *job) error {
		js.update(j, func(s *jobStatus) {
			s.Package = id
			s.Step = "test"
		})
		modTool := filepath.Join(js.conv.Dir, filepath.FromSlash(js.conv.ModTool))
		j.log.setHook(js.converterLines(j, target{}, "", nil))
		runErr := js.run(ctx, j.log, js.programEnv(), js.tc.nodePath(), modTool, "test", filepath.Join(js.modsDir, id))
		j.log.setHook(nil)
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case runErr != nil:
			lines, _ := j.log.tail(j.log.max)
			return js.failure(j, lines, runErr)
		}
		return nil
	})
}

// The racing lines a circuit's conversion works out for the AI (`{ "lines" }`): how long it searches for them. A
// circuit always gets a line the AI drives; the search makes it a fast one.
const (
	// linesQuick: no search, the minimum-curvature line (about a minute a circuit; the AI clearly slower)
	linesQuick = "quick"
	// linesGood: the light search, one sweep a line (a few minutes a layout). A page that names no mode gets it, as
	// every launcher before the modes did
	linesGood = "good"
	// linesBest: the full search, as the game's own circuits get (a few times longer)
	linesBest = "best"
)

// lineFlags are the mod tool's options for a racing-line mode, for the importers that make circuits (none for a car)
func lineFlags(kind, lines string) []string {
	if kind != kindACTrack && kind != kindSDTrack && kind != kindBlenderTrack {
		return nil
	}
	switch lines {
	case linesQuick:
		return []string{"--no-line-opt"}
	case linesBest:
		return []string{"--best-lines"}
	}
	return nil
}

// convertWait is how long a conversion's start waits for an archive to be read
const convertWait = 15 * time.Second

// startConvert converts what an entry of the import folder (named as listed) holds into packages in the mods folder:
// the item at itemPath when hasItem, else every item in it, one after another. The entry is checked here; each item is
// then copied (its plain files and folders only, through os.Root) or unpacked into a folder of the launcher's own
// that no one else can write to, and the copy is converted: what is in the import folder can change while the
// converter runs, minutes later, without reaching it.
func (js *jobs) startConvert(name, itemPath string, hasItem bool, lines string, opts importOptions) (*jobStatus, error) {
	if js.conv == nil {
		return nil, errNoConverter
	}
	if lines == "" {
		lines = linesGood
	}
	if lines != linesQuick && lines != linesGood && lines != linesBest {
		return nil, errBadLines
	}
	if err := opts.check(js.conv.Options); err != nil {
		return nil, err
	}
	items, err := js.itemsOf(name, itemPath, hasItem)
	if err != nil {
		return nil, err
	}
	// A class, a base or a list of liveries is one car's
	if opts.ofOneCar() && (len(items) != 1 || items[0].Kind != kindACCar) {
		return nil, errBadOptions
	}
	if !js.tc.ready(js.conv) {
		return nil, errNotReady
	}
	targets := make([]target, len(items))
	for i, it := range items {
		targets[i] = target{entry: name, item: it, lines: lines, opts: opts}
	}
	return js.start("convert", name, items[0].Kind, func(ctx context.Context, j *job) error {
		circuits := slices.ContainsFunc(items, func(it importItem) bool { return lineFlags(it.Kind, linesQuick) != nil })
		js.update(j, func(s *jobStatus) {
			if hasItem {
				s.Item = itemPath
			}
			if circuits {
				s.Lines = lines
			}
			if !opts.empty() {
				s.Options = &opts
			}
		})
		return js.convertAll(ctx, j, targets)
	})
}

// target is one circuit or car to convert: where it is in the import folder, and what was chosen for it
type target struct {
	// entry is the import folder's entry it is in
	entry string
	item  importItem
	lines string
	opts  importOptions
}

// itemsOf are the circuits and cars of the import folder's entry name that a job is asked for: the item at itemPath when
// hasItem, else every item in it. Each is checked here to be one the converter takes.
func (js *jobs) itemsOf(name, itemPath string, hasItem bool) ([]importItem, error) {
	if js.conv == nil {
		return nil, errNoConverter
	}
	// A second press while one runs is told so, before anything else about it (the toolchain may be downloading)
	if js.running() {
		return nil, errBusy
	}
	if !validImportName(name) {
		return nil, errBadImportArg
	}
	root, err := os.OpenRoot(js.importDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	info, err := root.Lstat(name)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 || !(info.IsDir() || info.Mode().IsRegular()) {
		return nil, errBadImportArg
	}
	if info.Mode().IsRegular() && sniffArchive(readHead(root, name, 8)) == "" {
		return nil, errBadImportArg
	}
	entry := detectImport(root, name, js.conv.Importers, js.scanner, time.Now().Add(convertWait))
	if entry.Scanning {
		return nil, errScanning
	}
	items := entry.Items
	if hasItem {
		i := slices.IndexFunc(items, func(it importItem) bool { return it.Path == itemPath })
		if i < 0 {
			return nil, errNoItem
		}
		items = items[i : i+1]
	}
	if len(items) == 0 {
		if entry.Problem != "" {
			return nil, fmt.Errorf("%s: %s", name, entry.Problem)
		}
		return nil, errNoImporter
	}
	for _, it := range items {
		if !it.Available {
			return nil, errNoImporter
		}
		if err := js.checkItem(root, target{entry: name, item: it}); err != nil {
			return nil, err
		}
	}
	return items, nil
}

// checkItem refuses an item in a folder on disk that a link could fill from anywhere: it is converted from a copy
func (js *jobs) checkItem(root *os.Root, t target) error {
	info, err := root.Lstat(t.entry)
	if err != nil {
		return errBadImportArg
	}
	if !t.item.InArchive && info.IsDir() {
		if err := checkImportTree(root, joinItemPath(t.entry, t.item.Path)); err != nil {
			return fmt.Errorf("%s %w", joinItemPath(t.entry, t.item.Path), err)
		}
	}
	return nil
}

// convertAll converts items one after another. One that fails doesn't stop the rest of a pack: what became of each is
// told at the end, among the job's problems. The job fails when none was converted.
func (js *jobs) convertAll(ctx context.Context, j *job, items []target) error {
	settleSwaps(js.modsDir)
	defer settleSwaps(js.modsDir)
	var failed []string
	var last error
	for _, t := range items {
		it := t.item
		// Its own words, not the last item's
		js.update(j, func(s *jobStatus) { s.Reason, s.Summary = "", "" })
		label := ""
		if len(items) > 1 {
			label = it.Name
		}
		err := guarded(j.log, func() error { return js.convertItem(ctx, j, t, label) })
		j.log.setHook(nil)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			last = err
			failed = append(failed, fmt.Sprintf("%s: %s", it.Name, sentence(err.Error())))
			j.log.add(fmt.Sprintf("%s wasn't converted: %v", it.Name, err))
			js.update(j, func(s *jobStatus) { s.endStep(stepFailed) })
		}
	}
	if len(items) == 1 {
		return last
	}
	if len(failed) == 0 {
		js.update(j, func(s *jobStatus) { s.Summary = fmt.Sprintf("converted all %d", len(items)) })
		return nil
	}
	all := len(failed) == len(items)
	js.update(j, func(s *jobStatus) {
		s.Reason, s.Summary = "", ""
		if !all {
			s.Summary = fmt.Sprintf("converted %d of the %d", len(items)-len(failed), len(items))
		}
		s.Problems = append(failed, s.Problems...)
		if !all {
			s.Problems = append([]string{fmt.Sprintf("%d of the %d couldn't be converted; the rest are ready:", len(failed), len(items))}, s.Problems...)
		}
		s.Problems = capLines(s.Problems, maxProblems)
	})
	if all {
		return fmt.Errorf("none of the %d could be converted", len(items))
	}
	return nil
}

// convertItem stages one item, converts it with the mod tool and checks what it wrote, within maxJobTime. label names
// it in what the job tells of it, when the job converts others too ("" when it is the only one)
func (js *jobs) convertItem(whole context.Context, j *job, t target, label string) error {
	ctx, cancel := context.WithTimeout(whole, maxJobTime)
	defer cancel()
	err := js.convertStaged(ctx, j, t, label)
	if err != nil && whole.Err() == nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return errTookTooLong
	}
	return err
}

// withStaged copies or unpacks an item into a private folder and has it worked on there: source is what the mod tool is
// given, env the environment its programs run in. The copy goes at the end.
func (js *jobs) withStaged(ctx context.Context, j *job, t target, work func(source string, staged *stagedItem, env []string) error) error {
	it := t.item
	stepID := "copy"
	if it.InArchive {
		stepID = "unpack"
	}
	js.update(j, func(s *jobStatus) {
		s.Step, s.Done, s.Total = stepID, 0, 0
		s.startStep(jobStep{ID: stepID, Name: it.Name})
	})
	staged, err := js.stageItem(ctx, j, t.entry, it)
	if err != nil {
		if isDiskFull(err) {
			return errDiskFull
		}
		return err
	}
	defer staged.cleanup()
	source := staged.path
	if it.file != "" {
		source = filepath.Join(staged.path, filepath.FromSlash(it.file))
	}
	return work(source, staged, staged.env(js.programEnv()))
}

func (js *jobs) convertStaged(ctx context.Context, j *job, t target, label string) error {
	return js.withStaged(ctx, j, t, func(source string, staged *stagedItem, env []string) error {
		return js.convertCopy(ctx, j, t, label, source, staged, env)
	})
}

// convertCopy converts an item's private copy and checks what came of it
func (js *jobs) convertCopy(ctx context.Context, j *job, t target, label, source string, staged *stagedItem, env []string) error {
	it := t.item
	js.update(j, func(s *jobStatus) {
		s.Step, s.Done, s.Total = "convert", 0, 0
		s.startStep(jobStep{ID: "convert", Name: it.Name})
	})
	// What a stopped conversion left, before and after
	js.conv.clearWork()
	defer js.conv.clearWork()
	before := snapshotPackages(js.modsDir)
	modTool := filepath.Join(js.conv.Dir, filepath.FromSlash(js.conv.ModTool))
	j.log.setHook(js.converterLines(j, t, label, staged.words))
	from := j.log.count()
	argv := append([]string{js.tc.nodePath(), modTool, "import", it.Kind, source, "--out", js.modsDir}, lineFlags(it.Kind, t.lines)...)
	argv = append(argv, t.opts.flags(it.Kind)...)
	runErr := js.run(ctx, j.log, env, argv...)
	j.log.setHook(nil)
	pkgs := changedPackages(js.modsDir, before)
	// This item's own lines: the log holds those of the items before it too
	lines, total := j.log.tail(j.log.max)
	if own := total - from; own < len(lines) {
		lines = lines[len(lines)-max(0, own):]
	}
	for i, l := range lines {
		lines[i] = staged.words(l)
	}
	notes := licenceLines(lines)
	// Each package written is checked as the game will take it (`mod-tool check`), whatever the importer said
	var problems []string
	if ctx.Err() == nil && len(pkgs) > 0 {
		js.update(j, func(s *jobStatus) {
			s.Step = "check"
			if runErr == nil {
				s.startStep(jobStep{ID: "check", Name: it.Name})
			}
		})
		for _, p := range pkgs {
			check := newRingLog(500)
			err := js.run(ctx, check, env, js.tc.nodePath(), modTool, "check", filepath.Join(js.modsDir, p.ID))
			out, _ := check.tail(check.max)
			for _, l := range out {
				j.log.add(l)
			}
			if found := checkProblems(out); len(found) > 0 {
				problems = append(problems, found...)
			} else if err != nil {
				problems = append(problems, fmt.Sprintf("%s: the check failed (%v)", p.ID, err))
			}
		}
	}
	js.update(j, func(s *jobStatus) {
		for _, p := range pkgs {
			if i := slices.IndexFunc(s.Packages, func(q convertedPackage) bool { return q.ID == p.ID }); i >= 0 {
				s.Packages[i] = p
			} else {
				s.Packages = append(s.Packages, p)
			}
		}
		s.Problems = capLines(append(s.Problems, problems...), maxProblems)
		for _, n := range notes {
			if !slices.Contains(s.Notes, n) {
				s.Notes = append(s.Notes, n)
			}
		}
		s.Notes = capLines(s.Notes, 20)
	})
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case runErr != nil:
		return js.failure(j, lines, runErr)
	case len(pkgs) == 0:
		return errors.New("the converter finished without writing a package")
	case len(problems) > 0:
		return errors.New("the package has problems: the game won't load what they touch")
	}
	// How it was made, so that a later importer can make it again
	rec := importRecord{Kind: it.Kind, Folder: t.entry, Item: it.Path, Revision: js.conv.revision(it.Kind)}
	if lineFlags(it.Kind, linesQuick) != nil {
		rec.Lines = t.lines
	}
	if it.Kind == kindACCar {
		rec.Options = t.opts
	}
	ids := make([]string, len(pkgs))
	for i, p := range pkgs {
		ids[i] = p.ID
	}
	js.records.put(ids, rec, func(id string) bool {
		_, err := os.Stat(filepath.Join(js.modsDir, id, "mod.json"))
		return err == nil
	})
	return nil
}

// failure is why a conversion failed, in the player's words: the converter's own `failed:` line, else the last line
// of the log that reads as an error's message (a refusal, an exception's), never a traceback's frames
func (js *jobs) failure(j *job, lines []string, runErr error) error {
	js.mu.Lock()
	reason := j.status.Reason
	js.mu.Unlock()
	if reason == "" {
		reason = lastErrorLine(lines)
	}
	if reason == "" {
		return fmt.Errorf("the converter stopped with an error (%v): the details say where", runErr)
	}
	js.update(j, func(s *jobStatus) { s.Reason = reason })
	return errors.New(reason)
}

// The lines a converter writes for the player (docs/importing-mods.md, "What the converter prints"): its steps, its
// progress in the running step, its warnings, and its last word
var (
	stepLine     = regexp.MustCompile(`^\s*==>\s*(.+)$`)
	progressLine = regexp.MustCompile(`^\s*progress:\s*([0-9]{1,3}(?:\.[0-9]+)?)\s*%\s*(.*)$`)
	warningLine  = regexp.MustCompile(`^\s*warning:\s*(.+)$`)
	doneLine     = regexp.MustCompile(`^done:\s*(.+)$`)
	failedLine   = regexp.MustCompile(`^failed:\s*(.+)$`)
	// A test's findings (`mod-tool test`): what it found, and what fails it
	resultLine  = regexp.MustCompile(`^\s*result:\s*(.+)$`)
	problemLine = regexp.MustCompile(`^\s*problem:\s*(.+)$`)
	// What a car's import changed or could be asked for, and what a check found out of a car, each JSON or a word
	fixLine   = regexp.MustCompile(`^fix:\s*(\{.+\})$`)
	offerLine = regexp.MustCompile(`^offer:\s*keep-physics$`)
	carLine   = regexp.MustCompile(`^car:\s*(\{.+\})$`)
	// An exception's last line (`ValueError: …`, `Error: …`) or a refusal, when there is no `failed:` line
	errorMessageLine = regexp.MustCompile(`^(?:[A-Za-z_][\w.]*(?:Error|Exception|Exit)|Error|refused):\s*(.+)$`)
)

// converterLines reads the converter's output as it comes, into the job's steps, progress, warnings and last word.
// t is what it converts; label names the item its warnings are about, in a pack; words puts the launcher's own paths in the player's words.
func (js *jobs) converterLines(j *job, t target, label string, words func(string) string) func(string) {
	most := maxWarnings
	if label != "" {
		most = maxPackWarnings
	}
	return func(line string) {
		// The two that carry data are read whole; the others are words for the player, as the log keeps them
		if !strings.HasPrefix(line, "car:") && !strings.HasPrefix(line, "fix:") {
			line = cutLine(line)
		}
		line = strings.TrimRight(line, " \t")
		if words != nil {
			line = words(line)
		}
		switch {
		case stepLine.MatchString(line):
			title := strings.TrimSpace(stepLine.FindStringSubmatch(line)[1])
			js.update(j, func(s *jobStatus) { s.startStep(jobStep{Title: title}) })
		case progressLine.MatchString(line):
			m := progressLine.FindStringSubmatch(line)
			var pct float64
			fmt.Sscan(m[1], &pct)
			p := &jobProgress{Percent: min(100, max(0, pct)), What: strings.TrimSpace(m[2])}
			js.update(j, func(s *jobStatus) { s.Progress = p })
		case warningLine.MatchString(line):
			w := strings.TrimSpace(warningLine.FindStringSubmatch(line)[1])
			if label != "" {
				w = label + ": " + w
			}
			js.update(j, func(s *jobStatus) {
				if !slices.Contains(s.Warnings, w) && len(s.Warnings) < most {
					s.Warnings = append(s.Warnings, w)
				}
			})
		case doneLine.MatchString(line):
			sum := strings.TrimSpace(doneLine.FindStringSubmatch(line)[1])
			js.update(j, func(s *jobStatus) { s.Summary = sum })
		case failedLine.MatchString(line):
			reason := strings.TrimSpace(failedLine.FindStringSubmatch(line)[1])
			js.update(j, func(s *jobStatus) { s.Reason = reason })
		case resultLine.MatchString(line):
			r := strings.TrimSpace(resultLine.FindStringSubmatch(line)[1])
			js.update(j, func(s *jobStatus) {
				if len(s.Results) < maxWarnings {
					s.Results = append(s.Results, r)
				}
			})
		case fixLine.MatchString(line):
			if fix, ok := parseFix(fixLine.FindStringSubmatch(line)[1]); ok {
				fix.Name = label
				js.update(j, func(s *jobStatus) {
					if len(s.Fixes) < maxJobFixes {
						s.Fixes = append(s.Fixes, fix)
					}
				})
			}
		case offerLine.MatchString(line):
			js.update(j, func(s *jobStatus) {
				if len(s.Offers) < maxWarnings {
					s.Offers = append(s.Offers, jobOffer{Folder: t.entry, Item: t.item.Path, Name: t.item.Name})
				}
			})
		case carLine.MatchString(line):
			if c, ok := parseCarFinding(carLine.FindStringSubmatch(line)[1]); ok {
				js.update(j, func(s *jobStatus) { s.Car = c })
			}
		case problemLine.MatchString(line):
			p := strings.TrimSpace(problemLine.FindStringSubmatch(line)[1])
			js.update(j, func(s *jobStatus) {
				if !slices.Contains(s.Problems, p) && len(s.Problems) < maxWarnings {
					s.Problems = append(s.Problems, p)
				}
			})
		}
	}
}

// lastErrorLine is the last line of a log that reads as an error's message: a `failed:` line, a refusal, or an
// exception's last line (its message, without its type)
func lastErrorLine(lines []string) string {
	for i := len(lines) - 1; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if m := failedLine.FindStringSubmatch(l); m != nil {
			return strings.TrimSpace(m[1])
		}
		if m := errorMessageLine.FindStringSubmatch(l); m != nil {
			if strings.HasPrefix(l, "refused:") {
				return l
			}
			return strings.TrimSpace(m[1])
		}
	}
	return ""
}

// treeSize adds up the sizes of the regular files under a folder of root (for the progress bar; nothing is opened)
func treeSize(root *os.Root, dir string) int64 {
	sub, err := root.OpenRoot(dir)
	if err != nil {
		return 0
	}
	defer sub.Close()
	var n int64
	count := 0
	fs.WalkDir(sub.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		count++
		if err != nil || count > maxImportEntries {
			return fs.SkipAll
		}
		if d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				n += info.Size()
			}
		}
		return nil
	})
	return n
}

// errChangedWhileCopied is a file of the import folder that was replaced while it was copied
var errChangedWhileCopied = errors.New("changed while it was copied: convert it again")

// copyImportTree copies importDir/name into destDir/name (copyTreeInto)
func copyImportTree(ctx context.Context, importDir, name, destDir string) error {
	src, err := os.OpenRoot(importDir)
	if err != nil {
		return err
	}
	defer src.Close()
	if info, err := src.Lstat(name); err != nil || !info.IsDir() {
		return fmt.Errorf("%s is not a folder", name)
	}
	dst, err := os.OpenRoot(destDir)
	if err != nil {
		return err
	}
	defer dst.Close()
	return copyTreeInto(ctx, src, name, dst, name, newUnpackWriter(maxUnpackBytes, nil, nil))
}

// copyTreeInto copies the folder from (in src) to the new folder to (in dst): its folders and regular files only,
// each read through os.Root (nothing outside the folder can be reached, whatever is swapped in) and refused when it
// isn't the file the walk found (a file replaced by a link meanwhile). A link, a device or a pipe stops the copy, as
// checkImportTree does. What is written is counted by w.
func copyTreeInto(ctx context.Context, src *os.Root, from string, dst *os.Root, to string, w *unpackWriter) error {
	sub, err := src.OpenRoot(from)
	if err != nil {
		return err
	}
	defer sub.Close()
	if dir := path.Dir(to); dir != "." {
		if err := dst.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	if err := dst.Mkdir(to, 0o700); err != nil {
		return err
	}
	name := path.Base(from)
	if from == "." {
		name = path.Base(to)
	}
	count := 0
	return fs.WalkDir(sub.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		count++
		if count > maxImportEntries {
			return fmt.Errorf("%s holds more than %d files and folders", name, maxImportEntries)
		}
		if p == "." {
			return nil
		}
		target := to + "/" + p
		switch {
		case d.Type()&fs.ModeSymlink != 0:
			return fmt.Errorf("%s %w (%s): copy the files themselves", name, errLinkInImport, p)
		case d.IsDir():
			return dst.Mkdir(target, 0o700)
		case !d.Type().IsRegular():
			return fmt.Errorf("%s holds %s, which is not a file", name, p)
		}
		walked, err := sub.Lstat(p)
		if err != nil || !walked.Mode().IsRegular() {
			return fmt.Errorf("%s: %s %w", name, p, errChangedWhileCopied)
		}
		in, err := sub.Open(p)
		if err != nil {
			return err
		}
		defer in.Close()
		opened, err := in.Stat()
		if err != nil || !opened.Mode().IsRegular() || !os.SameFile(walked, opened) {
			return fmt.Errorf("%s: %s %w", name, p, errChangedWhileCopied)
		}
		return w.file(ctx, dst, target, in)
	})
}

// runTool runs one of the toolchain's programs (or a program with them on PATH), once uv and Node are found to be
// the pinned ones still
func (js *jobs) runTool(ctx context.Context, log *ringLog, env []string, argv ...string) error {
	if err := js.tc.verifyPrograms(); err != nil {
		return err
	}
	return runProgram(ctx, log, js.conv.Dir, env, argv...)
}

// programEnv is the environment the converter's programs get: not the launcher's, so nothing of the player's
// (NODE_OPTIONS, PYTHONPATH, a uv config) changes what they do. PATH starts with the toolchain's Node and uv; what
// the system needs to start a program (its folders, the user's home and temporary folder, the language) is kept.
func (js *jobs) programEnv() []string {
	keep := []string{"HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP", "USERPROFILE",
		"APPDATA", "LOCALAPPDATA", "SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "ProgramData", "PATHEXT",
		"COMSPEC", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"}
	var env []string
	for _, k := range keep {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	dirs := js.tc.pathDirs()
	if p := os.Getenv("PATH"); p != "" {
		dirs = append(dirs, p)
	}
	env = append(env, "PATH="+strings.Join(dirs, string(os.PathListSeparator)))
	env = append(env, js.tc.uvEnv()...)
	if js.site != "" {
		// Where the converter asks for a hosted file first (scripts/mods/lib/ffb-fit.ts): the mirror, kept for offline
		env = append(env, "LIBRECORSA_SITE="+js.site)
	}
	env = append(env,
		// The bundle stays as shipped (no __pycache__ beside the scripts)
		"PYTHONDONTWRITEBYTECODE=1",
		"PYTHONUTF8=1",
		"PYTHONUNBUFFERED=1",
		"NO_COLOR=1",
	)
	return env
}

// runProgram runs argv[0] with argv[1:] in dir, its output (both streams) into log. Its whole process tree is stopped
// when ctx ends.
func runProgram(ctx context.Context, log *ringLog, dir string, env []string, argv ...string) error {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.Stdin = nil
	cmd.Stdout = log
	cmd.Stderr = log
	log.add("$ " + strings.Join(displayArgv(argv), " "))
	tree, err := startTree(cmd)
	if err != nil {
		return err
	}
	exited := make(chan struct{})
	var waitErr error
	go func() {
		waitErr = cmd.Wait()
		tree.release()
		close(exited)
	}()
	select {
	case <-exited:
		log.flush()
		return exitError(waitErr)
	case <-ctx.Done():
		tree.stop(exited)
		select {
		case <-exited:
		case <-time.After(killGrace + 2*time.Second):
		}
		log.flush()
		return ctx.Err()
	}
}

// killGrace is how long a stopped program has to finish before it is killed (a variable for the tests)
var killGrace = 5 * time.Second

func exitError(err error) error {
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return fmt.Errorf("exit status %d", exit.ExitCode())
	}
	return err
}

// displayArgv shows a command with its program's name rather than its full path
func displayArgv(argv []string) []string {
	out := slices.Clone(argv)
	out[0] = filepath.Base(out[0])
	return out
}

// snapshotPackages notes each package folder's mod.json time and size before a conversion
func snapshotPackages(modsDir string) map[string]string {
	seen := map[string]string{}
	entries, _ := os.ReadDir(modsDir)
	for _, e := range entries {
		if !packageIDPattern.MatchString(e.Name()) || !e.IsDir() {
			continue
		}
		if info, err := os.Lstat(filepath.Join(modsDir, e.Name(), "mod.json")); err == nil && info.Mode().IsRegular() {
			seen[e.Name()] = fmt.Sprintf("%d-%d", info.ModTime().UnixNano(), info.Size())
		}
	}
	return seen
}

// convertedPackage is a package a conversion wrote, with the credit and licence the Mods panel shows
type convertedPackage struct {
	ID      string           `json:"id"`
	Name    string           `json:"name"`
	Version string           `json:"version,omitempty"`
	Credit  *convertedCredit `json:"credit,omitempty"`
	// Content are its circuits and cars, each with its own credit when it has one
	Content []convertedContent `json:"content,omitempty"`
}

type convertedContent struct {
	Type string `json:"type"` // "circuit" or "car"
	ID   string `json:"id"`
	Name string `json:"name"`
	// Layout is a circuit's layout, as the game names it (a mod of several layouts is a package of several circuits)
	Layout string           `json:"layout,omitempty"`
	Credit *convertedCredit `json:"credit,omitempty"`
}

// convertedCredit is a credit as the panel shows it: text fields only. A field that isn't text in the mod.json (which
// the package check then reports) is left out rather than passed on, so the panel never gets one it can't show.
type convertedCredit struct {
	Author     string `json:"author,omitempty"`
	License    string `json:"license,omitempty"`
	LicenseURL string `json:"licenseUrl,omitempty"`
	URL        string `json:"url,omitempty"`
	AuthorURL  string `json:"authorUrl,omitempty"`
	Note       string `json:"note,omitempty"`
}

func (c *convertedCredit) UnmarshalJSON(b []byte) error {
	var fields map[string]json.RawMessage
	if json.Unmarshal(b, &fields) != nil {
		// Not an object: no credit
		return nil
	}
	text := func(key string) string {
		var v string
		if json.Unmarshal(fields[key], &v) != nil {
			return ""
		}
		return v
	}
	*c = convertedCredit{Author: text("author"), License: text("license"), LicenseURL: text("licenseUrl"), URL: text("url"),
		AuthorURL: text("authorUrl"), Note: text("note")}
	return nil
}

// orNil is a credit, or nil when it has nothing to show
func (c *convertedCredit) orNil() *convertedCredit {
	if c == nil || *c == (convertedCredit{}) {
		return nil
	}
	return c
}

// changedPackages lists the packages whose mod.json is new or changed since the snapshot
func changedPackages(modsDir string, before map[string]string) []convertedPackage {
	var out []convertedPackage
	for id, stamp := range snapshotPackages(modsDir) {
		if before[id] == stamp {
			continue
		}
		if p, ok := readConvertedPackage(filepath.Join(modsDir, id, "mod.json")); ok && p.ID == id {
			out = append(out, p)
		}
	}
	slices.SortFunc(out, func(a, b convertedPackage) int { return strings.Compare(a.ID, b.ID) })
	return out
}

func readConvertedPackage(file string) (convertedPackage, bool) {
	f, err := os.Open(file)
	if err != nil {
		return convertedPackage{}, false
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 4<<20))
	if err != nil {
		return convertedPackage{}, false
	}
	var m struct {
		ID      string           `json:"id"`
		Name    string           `json:"name"`
		Version string           `json:"version"`
		Credit  *convertedCredit `json:"credit"`
		Tracks  []struct {
			ID     string           `json:"id"`
			Name   string           `json:"name"`
			Layout json.RawMessage  `json:"layout"`
			Credit *convertedCredit `json:"credit"`
		} `json:"tracks"`
		Cars []struct {
			ID     string           `json:"id"`
			Title  string           `json:"title"`
			Credit *convertedCredit `json:"credit"`
		} `json:"cars"`
	}
	if json.NewDecoder(bytes.NewReader(b)).Decode(&m) != nil {
		return convertedPackage{}, false
	}
	p := convertedPackage{ID: m.ID, Name: m.Name, Version: m.Version, Credit: m.Credit.orNil()}
	for _, t := range m.Tracks {
		// Text only, as the credit's fields: the package check reports a layout that isn't
		var layout string
		json.Unmarshal(t.Layout, &layout)
		p.Content = append(p.Content, convertedContent{Type: "circuit", ID: t.ID, Name: t.Name, Layout: layout, Credit: t.Credit.orNil()})
	}
	for _, c := range m.Cars {
		p.Content = append(p.Content, convertedContent{Type: "car", ID: c.ID, Name: c.Title, Credit: c.Credit.orNil()})
	}
	return p, true
}

// checkProblems are the problems `mod-tool check` reports (scripts/mods/lib/package-check.ts report): the indented
// lines under its FAIL line
func checkProblems(lines []string) []string {
	var out []string
	failing := false
	for _, l := range lines {
		switch {
		case strings.HasPrefix(l, "FAIL"):
			failing = true
		case failing && strings.HasPrefix(l, "      "):
			out = append(out, strings.TrimSpace(l))
		default:
			failing = false
		}
	}
	return out
}

// licenceTerms finds what an importer says about the source's licence ("for personal use only", "not for
// redistribution"), shown above the log
var licenceTerms = regexp.MustCompile(`(?i)(personal use|private use|non-?commercial|not for (re)?distribution|do not (share|redistribute|upload)|redistribut|licen[cs]e|copyright|all rights reserved)`)

// commandOption marks a line that tells someone at a terminal what to type (`--settings <file>`): the panel's player
// has no command line, so it is left to the log
var commandOption = regexp.MustCompile(`(^|\s)--[a-z]`)

func licenceLines(lines []string) []string {
	var out []string
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t != "" && !strings.HasPrefix(t, "$ ") && licenceTerms.MatchString(t) && !commandOption.MatchString(t) && !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	return capLines(out, 20)
}

func capLines(lines []string, n int) []string {
	if len(lines) > n {
		return lines[:n]
	}
	return lines
}

// ringLog keeps the last lines a job's programs wrote. Carriage returns (a progress bar redrawn in place) end a line
// as a newline does, colour codes are taken out, and a very long line is cut. A hook, while one is set, hears each line
// the programs write as it ends (not the launcher's own), outside the log's lock, and whole up to maxHeardLine: what a
// check found out of a car is one line that names its liveries, which the log's cut would leave no JSON.
type ringLog struct {
	mu      sync.Mutex
	lines   []string
	max     int
	total   int
	partial []byte
	hook    func(line string)
}

func newRingLog(max int) *ringLog { return &ringLog{max: max} }

const (
	maxLogLine   = 2000
	maxHeardLine = 128 << 10
)

var ansiEscape = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)

func (l *ringLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	var ended []string
	for _, b := range p {
		if b == '\n' || b == '\r' {
			if line, ok := l.endLine(); ok {
				ended = append(ended, line)
			}
			continue
		}
		if len(l.partial) < maxHeardLine {
			l.partial = append(l.partial, b)
		}
	}
	hook := l.hook
	l.mu.Unlock()
	if hook != nil {
		for _, line := range ended {
			hook(line)
		}
	}
	return len(p), nil
}

// setHook sets (or with nil, removes) what hears each line
func (l *ringLog) setHook(hook func(string)) {
	l.mu.Lock()
	l.hook = hook
	l.mu.Unlock()
}

// endLine ends the half line, if there is one: into the log cut, and returned whole
func (l *ringLog) endLine() (string, bool) {
	if len(l.partial) == 0 {
		return "", false
	}
	line := ansiEscape.ReplaceAllString(string(l.partial), "")
	l.partial = l.partial[:0]
	line = strings.ToValidUTF8(line, "�")
	if strings.TrimSpace(line) == "" {
		return "", false
	}
	l.push(cutLine(line))
	return line, true
}

// cutLine is a line as the log keeps it
func cutLine(line string) string {
	if len(line) <= maxLogLine {
		return line
	}
	return strings.ToValidUTF8(line[:maxLogLine], "") + "…"
}

func (l *ringLog) push(line string) {
	l.total++
	l.lines = append(l.lines, line)
	if len(l.lines) > l.max {
		l.lines = slices.Delete(l.lines, 0, len(l.lines)-l.max)
	}
}

// add writes a line of the launcher's own
func (l *ringLog) add(line string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.endLine()
	l.push(line)
}

// flush ends a line the program left unfinished
func (l *ringLog) flush() {
	l.mu.Lock()
	line, ok := l.endLine()
	hook := l.hook
	l.mu.Unlock()
	if ok && hook != nil {
		hook(line)
	}
}

// count is how many lines were written so far
func (l *ringLog) count() int {
	_, n := l.tail(0)
	return n
}

// tail is the last n lines, and how many there have been
func (l *ringLog) tail(n int) ([]string, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	from := max(0, len(l.lines)-n)
	return slices.Clone(l.lines[from:]), l.total
}

var _ io.Writer = (*ringLog)(nil)
