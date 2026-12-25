package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

// What a player chooses for an import, and what the launcher remembers of one: a mod an older converter made can be
// converted again from the download it came from, as it was chosen the first time.

// choice is one of the values an option takes, with its name for the panel
type choice struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// converterOptions are what a release's converter lets a player choose, and its importers' versions (converter.json
// "options", which launcher/converter/build.mjs asks the mod tool for). A converter without them takes no choices.
type converterOptions struct {
	// Revisions are the importers' versions; one that isn't named is at 1
	Revisions map[string]int `json:"revisions"`
	Car       struct {
		Classes []choice `json:"classes"`
		Bases   []choice `json:"bases"`
		Sounds  []choice `json:"sounds"`
		Fixes   []string `json:"fixes"`
	} `json:"car"`
}

// revision is the version of the converter's importer for a kind
func (c *converterInfo) revision(kind string) int {
	if c == nil || c.Options == nil || c.Options.Revisions[kind] < 1 {
		return 1
	}
	return c.Options.Revisions[kind]
}

// importOptions are a player's choices for an Assetto Corsa car's import, each empty as the importer decides
type importOptions struct {
	Class string `json:"class,omitempty"`
	Base  string `json:"base,omitempty"`
	// Physics: "keep", its own even when it spins or slides on the test drive; "base", its base model's
	Physics string `json:"physics,omitempty"`
	// SkipFixes are the fixes left out ("all" of them, or by name)
	SkipFixes []string `json:"skipFixes,omitempty"`
	// Skins are the livery folders to take, the first the paint the model is made in
	Skins []string `json:"skins,omitempty"`
	// Sound is the game car it sounds as
	Sound string `json:"sound,omitempty"`
}

const (
	physicsKeep = "keep"
	physicsBase = "base"
	allFixes    = "all"
	// maxSkins and maxSkinName bound the liveries named (the game takes 128 a car)
	maxSkins    = 128
	maxSkinName = 200
	// maxOptionsBody bounds the body of a call that carries choices: 128 livery names fit
	maxOptionsBody = 64 << 10
)

var errBadOptions = errors.New("an import option this converter doesn't take")

// ofOneCar reports whether the choices are one car's own: a pack takes the fixes only
func (o importOptions) ofOneCar() bool {
	return o.Class != "" || o.Base != "" || o.Physics != "" || o.Sound != "" || len(o.Skins) > 0
}

func (o importOptions) empty() bool { return !o.ofOneCar() && len(o.SkipFixes) == 0 }

// check refuses a choice that isn't among the converter's own: only what is listed reaches its command line
func (o importOptions) check(c *converterOptions) error {
	if o.empty() {
		return nil
	}
	if c == nil {
		return errBadOptions
	}
	listed := func(id string, in []choice) bool {
		return id == "" || slices.ContainsFunc(in, func(x choice) bool { return x.ID == id })
	}
	switch {
	case !listed(o.Class, c.Car.Classes), !listed(o.Base, c.Car.Bases), !listed(o.Sound, c.Car.Sounds):
		return errBadOptions
	case o.Physics != "" && o.Physics != physicsKeep && o.Physics != physicsBase:
		return errBadOptions
	case len(o.Skins) > maxSkins || len(o.SkipFixes) > len(c.Car.Fixes)+1:
		return errBadOptions
	}
	for _, f := range o.SkipFixes {
		if f != allFixes && !slices.Contains(c.Car.Fixes, f) {
			return errBadOptions
		}
	}
	for _, s := range o.Skins {
		// A folder's name, in a comma-separated list
		if !validImportName(s) || len(s) > maxSkinName || strings.Contains(s, ",") || strings.TrimSpace(s) != s {
			return errBadOptions
		}
	}
	return nil
}

// flags are the mod tool's options for the choices, for an Assetto Corsa car (none for anything else)
func (o importOptions) flags(kind string) []string {
	if kind != kindACCar {
		return nil
	}
	var out []string
	add := func(name, value string) {
		if value != "" {
			out = append(out, "--"+name+"="+value)
		}
	}
	add("class", o.Class)
	add("base", o.Base)
	switch o.Physics {
	case physicsKeep:
		out = append(out, "--keep-physics")
	case physicsBase:
		out = append(out, "--no-physics")
	}
	if slices.Contains(o.SkipFixes, allFixes) {
		add("skip-fixes", allFixes)
	} else {
		add("skip-fixes", strings.Join(o.SkipFixes, ","))
	}
	add("skins", strings.Join(o.Skins, ","))
	add("sound", o.Sound)
	return out
}

// jobFix is a change the importer made to a car's data so that it drives (its `fix: {…}` lines)
type jobFix struct {
	// Name is the car it was made to, in a pack
	Name string `json:"name,omitempty"`
	Kind string `json:"kind"`
	From string `json:"from"`
	To   string `json:"to"`
	Why  string `json:"why"`
}

// jobOffer is a car whose own physics were left out only for how it handles, which the player may keep all the same
type jobOffer struct {
	Folder string `json:"folder"`
	Item   string `json:"item"`
	Name   string `json:"name"`
}

const maxJobFixes = 400

// parseFix reads a `fix:` line's JSON, its texts cut to a size a panel shows
func parseFix(text string) (jobFix, bool) {
	var f jobFix
	if json.Unmarshal([]byte(text), &f) != nil || f.Kind == "" || f.Why == "" {
		return jobFix{}, false
	}
	f.Name = ""
	f.Kind, f.From, f.To, f.Why = cutText(f.Kind, 40), cutText(f.From, 200), cutText(f.To, 200), cutText(f.Why, 1000)
	return f, true
}

// cutText is s without control characters, cut to n bytes at a character's edge
func cutText(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}

// carFinding is what the check found out of a car (its `car: {…}` line), read into fields of our own so that the panel
// gets nothing else
type carFinding struct {
	Name     string   `json:"name"`
	Base     choice   `json:"base"`
	Class    choice   `json:"class"`
	Physics  string   `json:"physics"`
	Keepable bool     `json:"keepable,omitempty"`
	OwnSound bool     `json:"ownSound"`
	Sound    string   `json:"sound"`
	Liveries []string `json:"liveries"`
}

func parseCarFinding(text string) (*carFinding, bool) {
	var c carFinding
	if json.Unmarshal([]byte(text), &c) != nil || c.Base.ID == "" {
		return nil, false
	}
	c.Name = cutText(c.Name, 200)
	c.Liveries = capLines(c.Liveries, maxSkins)
	if c.Liveries == nil {
		c.Liveries = []string{}
	}
	return &c, true
}

// importRecord is what an installed package was converted from, and how
type importRecord struct {
	Kind string `json:"kind"`
	// Folder is the import folder's entry, Item the circuit or car in it
	Folder   string        `json:"folder"`
	Item     string        `json:"item,omitempty"`
	Lines    string        `json:"lines,omitempty"`
	Options  importOptions `json:"options,omitzero"`
	Revision int           `json:"revision"`
}

const importRecordsFormat = 1

// importRecords is the launcher's memory of its conversions (imports.json, in the default config folder). It is kept
// outside the packages: a package's content hash covers every file in it, and what one player's import folder held or
// what they chose is nobody else's business when a package is shared.
type importRecords struct {
	path string // "": kept in memory only
	mu   sync.Mutex
	read bool
	byID map[string]importRecord
	// facts are what was read of the packages without a record, by their mod.json's stamp
	facts map[string]packageFacts
}

type packageFacts struct {
	stamp, name, from string
	car               bool
}

func (r *importRecords) load() {
	if r.read {
		return
	}
	r.read = true
	r.byID = map[string]importRecord{}
	r.facts = map[string]packageFacts{}
	if r.path == "" {
		return
	}
	b, err := os.ReadFile(r.path)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("imports: ignoring unreadable %s: %v", r.path, err)
		}
		return
	}
	var f struct {
		Format   int                     `json:"format"`
		Packages map[string]importRecord `json:"packages"`
	}
	if err := json.Unmarshal(b, &f); err != nil || f.Format != importRecordsFormat {
		log.Printf("imports: ignoring %s (format %d): %v", r.path, f.Format, err)
		return
	}
	for id, rec := range f.Packages {
		if packageIDPattern.MatchString(id) {
			r.byID[id] = rec
		}
	}
}

// put remembers how packages were made, and forgets those that are gone (installed says which are there)
func (r *importRecords) put(ids []string, rec importRecord, installed func(id string) bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.load()
	for _, id := range ids {
		r.byID[id] = rec
	}
	for id := range r.byID {
		if !installed(id) {
			delete(r.byID, id)
		}
	}
	if r.path == "" {
		return
	}
	b, err := json.MarshalIndent(map[string]any{"format": importRecordsFormat, "packages": r.byID}, "", "  ")
	if err == nil {
		err = writeFileWhole(r.path, append(b, '\n'))
	}
	if err != nil {
		log.Printf("imports: can't remember what was converted in %s: %v", r.path, err)
	}
}

// writeFileWhole writes a file beside its place and renames it into it, so it is never found half written
func writeFileWhole(file string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(file), filepath.Base(file)+".*")
	if err != nil {
		return err
	}
	_, err = tmp.Write(b)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = whileHeld(func() error { return os.Rename(tmp.Name(), file) })
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// olderPackage is an installed package an older version of its importer made, which is worth converting again
type olderPackage struct {
	Package string `json:"package"`
	Name    string `json:"name"`
	// Found: what it was converted from is in the import folder, there to be converted again
	Found bool `json:"found"`

	target target
}

// importedFromFile names the folder a package was converted from (scripts/mods/lib/manifest-file.ts IMPORTED_FROM)
const importedFromFile = "imported-from.txt"

// older lists the installed packages an older version of their importer made. A package with no record (converted
// before the launcher kept any, or on another computer) counts as made by an importer's first version, its source the
// item of the import folder with the name of the folder it came from.
func (js *jobs) older(entries []importEntry) []olderPackage {
	out := []olderPackage{}
	if js.conv == nil || js.conv.Options == nil || !slices.ContainsFunc(js.conv.Importers, func(k string) bool { return js.conv.revision(k) > 1 }) {
		return out
	}
	find := func(kind, folder, item, name string) (target, bool) {
		var byName target
		found := false
		for _, e := range entries {
			for _, it := range e.Items {
				if it.Kind != kind || !it.Available {
					continue
				}
				if folder != "" && e.Name == folder && it.Path == item {
					return target{entry: e.Name, item: it}, true
				}
				if !found && name != "" && strings.EqualFold(it.Name, name) {
					byName, found = target{entry: e.Name, item: it}, true
				}
			}
		}
		return byName, found
	}
	r := &js.records
	r.mu.Lock()
	defer r.mu.Unlock()
	r.load()
	for id, stamp := range snapshotPackages(js.modsDir) {
		if !packageIDPattern.MatchString(id) {
			continue
		}
		facts, known := r.facts[id]
		if !known || facts.stamp != stamp {
			facts = js.packageFacts(id, stamp)
			r.facts[id] = facts
		}
		rec, recorded := r.byID[id]
		if !recorded {
			// Converted cars and circuits keep their folder's name; the one kind whose importer moved on is told by what
			// the package holds
			if facts.from == "" || !facts.car {
				continue
			}
			rec = importRecord{Kind: kindACCar, Revision: 1}
		}
		if rec.Revision >= js.conv.revision(rec.Kind) {
			continue
		}
		p := olderPackage{Package: id, Name: facts.name}
		if p.Name == "" {
			p.Name = id
		}
		name := facts.from
		if name == "" {
			name = path.Base(rec.Item)
		}
		if t, ok := find(rec.Kind, rec.Folder, rec.Item, name); ok {
			t.lines, t.opts = rec.Lines, rec.Options
			p.Found, p.target = true, t
		}
		out = append(out, p)
	}
	slices.SortFunc(out, func(a, b olderPackage) int {
		return strings.Compare(strings.ToLower(a.Name)+a.Package, strings.ToLower(b.Name)+b.Package)
	})
	return out
}

// packageFacts reads what older needs of a package: its name, the folder it came from, whether it holds a car
func (js *jobs) packageFacts(id, stamp string) packageFacts {
	f := packageFacts{stamp: stamp}
	dir := filepath.Join(js.modsDir, id)
	if b, err := os.ReadFile(filepath.Join(dir, importedFromFile)); err == nil && len(b) < 1024 {
		if from := strings.TrimSpace(string(b)); validImportName(from) {
			f.from = from
		}
	}
	if p, ok := readConvertedPackage(filepath.Join(dir, "mod.json")); ok {
		f.name = p.Name
		f.car = slices.ContainsFunc(p.Content, func(c convertedContent) bool { return c.Type == "car" })
	}
	return f
}

var errNothingToUpdate = errors.New("none of these mods can be converted again: what they came from isn't in the import folder")

// startUpdate converts the packages named (all, when none is) that an older version of their importer made again, each
// from its source in the import folder and as it was chosen the first time
func (js *jobs) startUpdate(ids []string) (*jobStatus, error) {
	if js.conv == nil {
		return nil, errNoConverter
	}
	if js.running() {
		return nil, errBusy
	}
	entries := []importEntry{}
	root, err := os.OpenRoot(js.importDir)
	if err == nil {
		entries, err = listImports(root, js.conv.Importers, js.scanner, time.Now().Add(convertWait))
		if err != nil {
			root.Close()
			return nil, err
		}
		defer root.Close()
	}
	var targets []target
	for _, p := range js.older(entries) {
		if !p.Found || len(ids) > 0 && !slices.Contains(ids, p.Package) {
			continue
		}
		t := p.target
		// What was chosen then may not be offered any more (a base model the game dropped): the car as the importer decides
		if t.opts.check(js.conv.Options) != nil {
			t.opts = importOptions{}
		}
		if t.lines == "" {
			t.lines = linesGood
		}
		if err := js.checkItem(root, t); err != nil {
			return nil, err
		}
		targets = append(targets, t)
	}
	if len(targets) == 0 {
		return nil, errNothingToUpdate
	}
	if !js.tc.ready(js.conv) {
		return nil, errNotReady
	}
	return js.start("convert", "", targets[0].item.Kind, func(ctx context.Context, j *job) error {
		js.update(j, func(s *jobStatus) { s.Update = true })
		return js.convertAll(ctx, j, targets)
	})
}

// startInspect reads one Assetto Corsa car or circuit of the import folder as its import would, with the same choices,
// and says what would come of it (`mod-tool inspect`): nothing is converted or written but the item's private copy
func (js *jobs) startInspect(name, itemPath string, opts importOptions) (*jobStatus, error) {
	items, err := js.itemsOf(name, itemPath, true)
	if err != nil {
		return nil, err
	}
	if err := opts.check(js.conv.Options); err != nil {
		return nil, err
	}
	it := items[0]
	if it.Kind != kindACCar && it.Kind != kindACTrack {
		return nil, errNoImporter
	}
	if !js.tc.ready(js.conv) {
		return nil, errNotReady
	}
	t := target{entry: name, item: it, opts: opts}
	return js.start("inspect", name, it.Kind, func(ctx context.Context, j *job) error {
		js.update(j, func(s *jobStatus) {
			s.Item = itemPath
			if !opts.empty() {
				s.Options = &opts
			}
		})
		return js.withStaged(ctx, j, t, func(source string, staged *stagedItem, env []string) error {
			js.update(j, func(s *jobStatus) {
				s.Step, s.Done, s.Total = "convert", 0, 0
				s.startStep(jobStep{ID: "inspect", Name: it.Name})
			})
			modTool := filepath.Join(js.conv.Dir, filepath.FromSlash(js.conv.ModTool))
			argv := []string{js.tc.nodePath(), modTool, "inspect", source}
			if it.Kind == kindACCar {
				// The import's own two laps too: which fixes a car needs shows on them
				argv = append(append(argv, "--lap"), opts.flags(it.Kind)...)
			}
			j.log.setHook(js.converterLines(j, t, "", staged.words))
			err := js.run(ctx, j.log, env, argv...)
			j.log.setHook(nil)
			switch {
			case ctx.Err() != nil:
				return ctx.Err()
			case err != nil:
				lines, _ := j.log.tail(j.log.max)
				for i, l := range lines {
					lines[i] = staged.words(l)
				}
				return js.failure(j, lines, err)
			}
			return nil
		})
	})
}

// optionsError says which kind of refusal err is, for the panel
func optionsError(err error) (code string, ok bool) {
	switch {
	case errors.Is(err, errBadOptions):
		return "bad-options", true
	case errors.Is(err, errNothingToUpdate):
		return "nothing-to-update", true
	}
	return "", false
}
