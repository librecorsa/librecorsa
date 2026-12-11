package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// zipFile is one entry of a test archive: a file (content), a folder (a name ending in "/"), or a symbolic link (link,
// content its target). encrypted sets the entry's password flag.
type zipFile struct {
	name      string
	content   string
	link      bool
	encrypted bool
}

func zipFiles(t *testing.T, files ...zipFile) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, f := range files {
		h := &zip.FileHeader{Name: f.name, Method: zip.Deflate}
		if f.link {
			h.SetMode(fs.ModeSymlink | 0o777)
		}
		if f.encrypted {
			h.Flags |= 1
		}
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(f.content))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// rarOf writes a RAR 5 archive of stored files (and folders, names ending in "/"): enough of the format for the
// reader, written by hand as no RAR writer is free to use
func rarOf(t *testing.T, files ...zipFile) []byte {
	t.Helper()
	vint := func(b []byte, v uint64) []byte {
		for v >= 0x80 {
			b = append(b, byte(v)|0x80)
			v >>= 7
		}
		return append(b, byte(v))
	}
	var out bytes.Buffer
	out.WriteString("Rar!\x1a\x07\x01\x00")
	block := func(typ, flags uint64, fields []byte, dataSize int) {
		var h []byte
		h = vint(h, typ)
		h = vint(h, flags)
		if flags&2 != 0 {
			h = vint(h, uint64(dataSize))
		}
		h = append(h, fields...)
		sized := vint(nil, uint64(len(h)))
		sized = append(sized, h...)
		binary.Write(&out, binary.LittleEndian, crc32.ChecksumIEEE(sized))
		out.Write(sized)
	}
	block(1, 0, vint(nil, 0), 0)
	for _, f := range files {
		dir := strings.HasSuffix(f.name, "/")
		name := strings.TrimSuffix(f.name, "/")
		var fields []byte
		fileFlags := uint64(0x0004)
		if dir {
			fileFlags = 0x0001
		}
		fields = vint(fields, fileFlags)
		fields = vint(fields, uint64(len(f.content)))
		fields = vint(fields, 0x20)
		if !dir {
			fields = binary.LittleEndian.AppendUint32(fields, crc32.ChecksumIEEE([]byte(f.content)))
		}
		fields = vint(fields, 0)
		fields = vint(fields, 0)
		fields = vint(fields, uint64(len(name)))
		fields = append(fields, name...)
		if dir {
			block(2, 0, fields, 0)
			continue
		}
		block(2, 2, fields, len(f.content))
		out.WriteString(f.content)
	}
	block(5, 0, vint(nil, 0), 0)
	return out.Bytes()
}

// small7z is a 7z (LZMA2, solid) made by 7-Zip of three small files: pack/readme.txt ("For personal use only."),
// pack/content/cars/c7/c7.kn5 and pack/content/cars/c7/data/car.ini
const small7z = "N3q8ryccAAQYOofq2QAAAAAAAAAiAAAAAAAAADsjIoABACJhIGNhcltIRUFERVJdRm9yIHBlcnNvbmFsIHVzZSBvbmx5LgAAAIEzB64P0Hif/J8/R0EFh4ajQDx9Fv65TPNS9qZWMMyLJbGUAZCtSq2beDak/9DVT565e/oMNjRbWtmEA2x+rkbVZlmuIstL4UfjUgFn7LIJzIQa4289sB3p0V8ttxnNAdXYvW3GQpeXQeBpYv0oB234p0YcoD29Eh8/ZNlTOgAICtb676miLHVTeJlDXfo/NC15c4exYzexS6giSljtLlSAQkFMPKh+EC1xJ0A76CAAFwYnAQmAsgAHCwEAASMDAQEFXQAQAAAMge4KAXiykPAAAA=="

func writeFile(t *testing.T, dir, name string, b []byte) {
	t.Helper()
	p := filepath.Join(dir, filepath.FromSlash(name))
	os.MkdirAll(filepath.Dir(p), 0o755)
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
}

// carFiles are an Assetto Corsa car's files, in a folder of that name under prefix
func carFiles(prefix, car string) []zipFile {
	return []zipFile{
		{name: prefix + car + "/data.acd", content: "acd"},
		{name: prefix + car + "/" + car + ".kn5", content: "kn5 model"},
		{name: prefix + car + "/ui/ui_car.json", content: "{}"},
	}
}

func openTestArchive(t *testing.T, dir, name string) *archive {
	t.Helper()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	a, err := openArchive(root, name, sniffArchive(readHead(root, name, 8)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Close() })
	return a
}

func TestArchivePath(t *testing.T) {
	good := map[string]string{
		"car/data.acd":           "car/data.acd",
		`car\data\car.ini`:       "car/data/car.ini",
		"./car//ui/":             "car/ui",
		"./":                     "",
		"Ünïcode/ファイル.txt":       "Ünïcode/ファイル.txt",
		"a/./b":                  "a/b",
		"content/cars/x/y.kn5":   "content/cars/x/y.kn5",
		"trailing/dir/":          "trailing/dir",
		"name with spaces/x.ini": "name with spaces/x.ini",
	}
	for in, want := range good {
		if got, ok := archivePath(in); !ok || got != want {
			t.Errorf("%q: %q %v, want %q", in, got, ok, want)
		}
	}
	for _, bad := range []string{"../evil.txt", "car/../../evil", `..\evil`, "/etc/passwd", `\windows\x`, "C:/x", "c:x", "a\x00b", strings.Repeat("a/", 600)} {
		if got, ok := archivePath(bad); ok {
			t.Errorf("%q allowed as %q", bad, got)
		}
	}
	for _, p := range []string{"CON", "con.txt", "a/nul", "LPT1.ini", "a?b", "trailing.", "trailing ", "a:b", "x/\x01"} {
		if portablePath(p) {
			t.Errorf("%q taken as portable", p)
		}
	}
	for _, p := range []string{"console.txt", "a/b c/d.e", "com10", "Ünïcode"} {
		if !portablePath(p) {
			t.Errorf("%q refused", p)
		}
	}
}

func TestUnpackZip(t *testing.T) {
	dir := t.TempDir()
	files := append(carFiles("pack/content/cars/", "my_car"),
		zipFile{name: "pack/Read me.txt", content: "personal use only"},
		zipFile{name: `pack\content\cars\my_car\data\extra.ini`, content: "backslashes"},
		zipFile{name: "pack/content/cars/my_car/skin.dds", content: "/etc/passwd", link: true},
		zipFile{name: "pack/content/cars/my_car/CON.txt", content: "a device name"},
		zipFile{name: "pack/__MACOSX/._x", content: "junk"},
	)
	writeFile(t, dir, "pack.zip", zipFiles(t, files...))
	a := openTestArchive(t, dir, "pack.zip")
	if a.format != formatZip || a.encrypted || a.unsafe != "" {
		t.Fatalf("%+v", a)
	}
	dest := t.TempDir()
	root, _ := os.OpenRoot(dest)
	defer root.Close()
	var skipped []string
	w := newUnpackWriter(a.unpackLimit(), nil, func(what string) { skipped = append(skipped, what) })
	err := a.unpack(context.Background(), root, func(e archiveMember) (string, bool) {
		rest, ok := strings.CutPrefix(e.path, "pack/content/cars/")
		return rest, ok
	}, w)
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"my_car/data.acd": "acd", "my_car/data/extra.ini": "backslashes", "my_car/my_car.kn5": "kn5 model"} {
		if b, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(name))); err != nil || string(b) != want {
			t.Errorf("%s: %q %v", name, b, err)
		}
	}
	if info, err := os.Lstat(filepath.Join(dest, "my_car", "skin.dds")); err == nil {
		t.Errorf("the link was unpacked: %v", info.Mode())
	}
	if _, err := os.Lstat(filepath.Join(dest, "Read me.txt")); err == nil {
		t.Error("an entry not asked for was unpacked")
	}
	if len(skipped) != 2 || !strings.Contains(skipped[0]+skipped[1], "link") {
		t.Errorf("skipped %v, want the link and the device name told", skipped)
	}
	if w.written != int64(len("acd")+len("kn5 model")+len("{}")+len("backslashes")) {
		t.Errorf("wrote %d bytes", w.written)
	}

	// Past the bound, it stops
	small := newUnpackWriter(5, nil, nil)
	err = a.unpack(context.Background(), root, func(e archiveMember) (string, bool) { return "again/" + e.path, true }, small)
	if !errors.Is(err, errArchiveTooBig) {
		t.Errorf("past the bound: %v", err)
	}
	// A stopped job stops it
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err = a.unpack(ctx, root, func(e archiveMember) (string, bool) { return "stopped/" + e.path, true }, newUnpackWriter(1<<30, nil, nil))
	if !errors.Is(err, context.Canceled) {
		t.Errorf("stopped: %v", err)
	}
}

func TestArchiveRefusals(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "slip.zip", zipFiles(t, zipFile{name: "car/data.acd", content: "x"}, zipFile{name: "../../evil.txt", content: "evil"}))
	writeFile(t, dir, "locked.zip", zipFiles(t, zipFile{name: "car/data.acd", content: "x", encrypted: true}))
	writeFile(t, dir, "cut.zip", zipFiles(t, carFiles("", "car")...)[:40])
	slip := openTestArchive(t, dir, "slip.zip")
	if slip.unsafe != "../../evil.txt" {
		t.Errorf("unsafe %q", slip.unsafe)
	}
	root, _ := os.OpenRoot(t.TempDir())
	defer root.Close()
	all := func(e archiveMember) (string, bool) { return e.path, true }
	if err := slip.unpack(context.Background(), root, all, newUnpackWriter(1<<20, nil, nil)); !errors.Is(err, errArchiveUnsafe) {
		t.Errorf("zip slip: %v", err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(dir), "evil.txt")); err == nil {
		t.Error("evil.txt was written outside")
	}
	locked := openTestArchive(t, dir, "locked.zip")
	if err := locked.unpack(context.Background(), root, all, newUnpackWriter(1<<20, nil, nil)); !errors.Is(err, errArchiveEncrypted) {
		t.Errorf("encrypted: %v", err)
	}
	iroot, _ := os.OpenRoot(dir)
	defer iroot.Close()
	if _, err := openArchive(iroot, "cut.zip", formatZip); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Errorf("cut short: %v", err)
	}
	// Listed with the reason, and nothing to convert
	sc := newArchiveScanner(dir, nil)
	for name, want := range map[string]string{"slip.zip": "outside its folder", "locked.zip": "password", "cut.zip": "damaged"} {
		e := detectImport(iroot, name, []string{kindACCar}, sc, time.Now().Add(5*time.Second))
		if e.Kind != kindArchive || len(e.Items) != 0 || !strings.Contains(e.Problem, want) {
			t.Errorf("%s: %+v", name, e)
		}
	}
}

func TestUnpackRAR(t *testing.T) {
	dir := t.TempDir()
	files := append([]zipFile{{name: "mazda/"}, {name: "mazda/readme.txt", content: "hello"}}, carFiles("", "mazda")...)
	writeFile(t, dir, "mazda.rar", rarOf(t, files...))
	a := openTestArchive(t, dir, "mazda.rar")
	if a.format != formatRAR || len(a.entries) != 5 {
		t.Fatalf("%+v", a.entries)
	}
	dest := t.TempDir()
	root, _ := os.OpenRoot(dest)
	defer root.Close()
	if err := a.unpack(context.Background(), root, func(e archiveMember) (string, bool) { return e.path, true }, newUnpackWriter(1<<20, nil, nil)); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dest, "mazda", "mazda.kn5")); string(b) != "kn5 model" {
		t.Errorf("unpacked %q", b)
	}
	items, _ := findItems(newArchiveTree(a), "mazda")
	if len(items) != 1 || items[0].Path != "mazda" || items[0].Kind != kindACCar {
		t.Errorf("items %+v", items)
	}
}

func TestUnpack7z(t *testing.T) {
	dir := t.TempDir()
	b, _ := base64.StdEncoding.DecodeString(small7z)
	writeFile(t, dir, "c7.zip", b)
	a := openTestArchive(t, dir, "c7.zip")
	if a.format != format7z || a.encrypted {
		t.Fatalf("%+v", a)
	}
	items, _ := findItems(newArchiveTree(a), "c7")
	if len(items) != 1 || items[0].Path != "pack/content/cars/c7" || items[0].Name != "c7" || items[0].Kind != kindACCar {
		t.Fatalf("items %+v", items)
	}
	dest := t.TempDir()
	root, _ := os.OpenRoot(dest)
	defer root.Close()
	if err := a.unpack(context.Background(), root, func(e archiveMember) (string, bool) { return e.path, true }, newUnpackWriter(1<<20, nil, nil)); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dest, "pack", "readme.txt")); string(b) != "For personal use only." {
		t.Errorf("unpacked %q", b)
	}
}

// A circuit or a car is found wherever it is: in content/cars/, beside readmes, several in one folder, in an archive
// in a folder, in an archive in an archive
func TestFindItemsAnywhere(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"pack/readme.txt":                                "personal use",
		"pack/Template/ao.png":                           "png",
		"pack/content/cars/car_a/data.acd":               "acd",
		"pack/content/cars/car_a/a.kn5":                  "kn5",
		"pack/content/cars/car_b/data/car.ini":           "[HEADER]",
		"pack/content/cars/car_b/b.kn5":                  "kn5",
		"pack/content/tracks/ring/ring.kn5":              "kn5",
		"pack/content/tracks/ring/ui/gp/ui_track.json":   "{}",
		"pack/content/tracks/ring/gp/data/surfaces.ini":  "",
		"pack/content/tracks/ring/ui/club/ui_track.json": "{}",
		"plain/notes.txt":                                "nothing here",
	})
	inner := zipFiles(t, carFiles("content/cars/", "zipped_car")...)
	writeFile(t, dir, "download/Read me.txt", []byte("for personal use"))
	writeFile(t, dir, "download/zipped_car.zip", inner)
	outer := zipFiles(t, zipFile{name: "Read me.txt", content: "terms"}, zipFile{name: "Template/x.png", content: "png"}, zipFile{name: "inner.zip", content: string(inner)})
	writeFile(t, dir, "MTRacing.zip", outer)

	root, _ := os.OpenRoot(dir)
	defer root.Close()
	peek := t.TempDir()
	sc := newArchiveScanner(dir, func() (string, error) { return os.MkdirTemp(peek, "scan-*") })
	list, err := listImports(root, []string{kindACCar, kindACTrack}, sc, time.Now().Add(10*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string][]string{}
	for _, e := range list {
		for _, it := range e.Items {
			got[e.Name] = append(got[e.Name], it.Path+"="+it.Kind+":"+it.Name)
		}
		if e.Scanning {
			t.Errorf("%s still scanning", e.Name)
		}
	}
	want := map[string][]string{
		"pack":         {"content/cars/car_a=ac-car:car_a", "content/cars/car_b=ac-car:car_b", "content/tracks/ring=ac-track:ring"},
		"download":     {"zipped_car.zip/content/cars/zipped_car=ac-car:zipped_car"},
		"MTRacing.zip": {"inner.zip/content/cars/zipped_car=ac-car:zipped_car"},
	}
	for name, w := range want {
		if !slices.Equal(got[name], w) {
			t.Errorf("%s: %v, want %v", name, got[name], w)
		}
	}
	if len(got["plain"]) != 0 {
		t.Errorf("plain: %v", got["plain"])
	}
	for _, e := range list {
		if e.Name == "MTRacing.zip" && (e.Kind != kindACCar || !e.Available || e.Archive != "zip" || !e.Items[0].InArchive) {
			t.Errorf("MTRacing.zip as a whole: %+v", e)
		}
	}
	// The archive inside was unpacked to be read, and removed
	if left, _ := os.ReadDir(peek); len(left) != 0 {
		t.Errorf("left in the peek folder: %v", left)
	}
}

// An archive that takes a while to read is listed as being read, and with what it holds once read
func TestScannerDoesNotHoldTheList(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "car.zip", zipFiles(t, carFiles("", "car")...))
	root, _ := os.OpenRoot(dir)
	defer root.Close()
	sc := newArchiveScanner(dir, nil)
	// Both slots taken: the scan waits
	sc.slots <- struct{}{}
	sc.slots <- struct{}{}
	e := detectImport(root, "car.zip", []string{kindACCar}, sc, time.Now().Add(50*time.Millisecond))
	if !e.Scanning || e.Kind != kindArchive || e.Available {
		t.Errorf("while read: %+v", e)
	}
	<-sc.slots
	e = detectImport(root, "car.zip", []string{kindACCar}, sc, time.Now().Add(5*time.Second))
	if e.Scanning || len(e.Items) != 1 || e.Items[0].Path != "car" || !e.Available {
		t.Errorf("once read: %+v", e)
	}
	sc.Close()
}

// A download with no circuit or car in it says what it holds instead, as those passed round beside cars do: an app, an
// extension's add-on, Content Manager presets, liveries, a car's update without its model. One with a car in
// it says nothing of the rest.
func TestDescribeWhatIsNoCar(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "AetherX.rar", rarOf(t, zipFile{name: "Aether X/apps/lua/AetherXApp/AetherXApp.lua", content: "-- app"}))
	writeFile(t, dir, "assist.zip", zipFiles(t,
		zipFile{name: "assettocorsa/extension/lua/joypad-assist/BETA V1/assist.lua", content: "-- assist"},
		zipFile{name: "assettocorsa/extension/lua/joypad-assist/BETA V1/manifest.ini", content: "[ABOUT]"},
	))
	writeFile(t, dir, "Preview presets.zip", zipFiles(t, zipFile{name: "Preview presets/AcTools Content Manager/Presets/Custom Previews/1.cmpreset", content: "{}"}))
	writeFile(t, dir, "data.rar", rarOf(t, zipFile{name: "data/car.ini", content: "[HEADER]"}, zipFile{name: "data/aero.ini", content: "[HEADER]"}))
	writeFile(t, dir, "f1_2025_mod.zip", zipFiles(t,
		zipFile{name: "f1_2025_mod/data.acd", content: "acd"},
		zipFile{name: "f1_2025_mod/apps/lua/F1_2025_Mod_Settings/src/f1_2025_mod.lua", content: "--"},
		zipFile{name: "f1_2025_mod/extension/ext_config.ini", content: ""},
	))
	writeFiles(t, dir, map[string]string{
		"RB22/RB22/RB22/skins/redbull/preview.jpg":    "jpg",
		"RB22/RB22/RB22/extension/ext_config.ini":     "",
		"pack/content/cars/car_a/data.acd":            "acd",
		"pack/content/cars/car_a/a.kn5":               "kn5",
		"pack/apps/lua/Car_Settings/src/settings.lua": "--",
		"model_only/car.kn5":                          "kn5",
		"notes/readme.txt":                            "nothing here",
	})
	root, _ := os.OpenRoot(dir)
	defer root.Close()
	peek := t.TempDir()
	sc := newArchiveScanner(dir, func() (string, error) { return os.MkdirTemp(peek, "scan-*") })
	list, err := listImports(root, []string{kindACCar, kindACTrack}, sc, time.Now().Add(10*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"AetherX.rar":         "Assetto Corsa app",
		"assist.zip":          "add-on for an Assetto Corsa extension",
		"Preview presets.zip": "Content Manager presets",
		"data.rar":            "a car's data but not its model",
		"f1_2025_mod.zip":     "a car's data but not its model",
		"RB22":                "liveries",
		"model_only":          "without what makes it a car",
		"pack":                "",
		"notes":               "",
	}
	for _, e := range list {
		w, ok := want[e.Name]
		if !ok {
			continue
		}
		delete(want, e.Name)
		switch {
		case w == "" && e.Problem != "":
			t.Errorf("%s: %q, want nothing said", e.Name, e.Problem)
		case w != "" && !strings.Contains(e.Problem, w):
			t.Errorf("%s: %q, want it to say %q", e.Name, e.Problem, w)
		case w != "" && len(e.Items) != 0:
			t.Errorf("%s: items %v", e.Name, e.Items)
		}
	}
	if len(want) != 0 {
		t.Errorf("not listed: %v", want)
	}
}

// solidRarOf writes a RAR 5 solid archive of stored files (enough for rardecode to mark entries solid and reject
// random-access File.Open with ErrSolidOpen, exercising the bounded sequential readHead fallback).
func solidRarOf(t *testing.T, files ...zipFile) []byte {
	t.Helper()
	vint := func(b []byte, v uint64) []byte {
		for v >= 0x80 {
			b = append(b, byte(v)|0x80)
			v >>= 7
		}
		return append(b, byte(v))
	}
	var out bytes.Buffer
	out.WriteString("Rar!\x1a\x07\x01\x00")
	block := func(typ, flags uint64, fields []byte, dataSize int) {
		var h []byte
		h = vint(h, typ)
		h = vint(h, flags)
		if flags&2 != 0 {
			h = vint(h, uint64(dataSize))
		}
		h = append(h, fields...)
		sized := vint(nil, uint64(len(h)))
		sized = append(sized, h...)
		binary.Write(&out, binary.LittleEndian, crc32.ChecksumIEEE(sized))
		out.Write(sized)
	}
	// Main archive header with arc5Solid (0x0004)
	block(1, 0, vint(nil, 0x0004), 0)
	for i, f := range files {
		dir := strings.HasSuffix(f.name, "/")
		name := strings.TrimSuffix(f.name, "/")
		var fields []byte
		fileFlags := uint64(0x0004)
		if dir {
			fileFlags = 0x0001
		}
		fields = vint(fields, fileFlags)
		fields = vint(fields, uint64(len(f.content)))
		fields = vint(fields, 0x20)
		if !dir {
			fields = binary.LittleEndian.AppendUint32(fields, crc32.ChecksumIEEE([]byte(f.content)))
		}
		// Mark entries after the first as solid (file5CompSolid = 0x40, method 0 = stored)
		compFlags := uint64(0)
		if !dir && i > 0 {
			compFlags = 0x40
		}
		fields = vint(fields, compFlags)
		fields = vint(fields, 0)
		fields = vint(fields, uint64(len(name)))
		fields = append(fields, name...)
		if dir {
			block(2, 0, fields, 0)
			continue
		}
		block(2, 2, fields, len(f.content))
		out.WriteString(f.content)
	}
	block(5, 0, vint(nil, 0), 0)
	return out.Bytes()
}

func TestUnpackDuplicatesAndCaseCollisions(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "dups.zip", zipFiles(t,
		zipFile{name: "car/data/car.ini", content: "first"},
		zipFile{name: "car/data/car.ini", content: "second"},
		zipFile{name: "car/Skin.dds", content: "upper"},
		zipFile{name: "car/skin.dds", content: "lower"},
	))
	a := openTestArchive(t, dir, "dups.zip")
	dest := t.TempDir()
	root, _ := os.OpenRoot(dest)
	defer root.Close()
	var skipped []string
	w := newUnpackWriter(a.unpackLimit(), nil, func(what string) { skipped = append(skipped, what) })
	if err := a.unpack(context.Background(), root, func(e archiveMember) (string, bool) { return e.path, true }, w); err != nil {
		t.Fatalf("unpack with duplicates failed: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dest, "car", "data", "car.ini")); err != nil || string(b) != "first" {
		t.Errorf("car.ini = %q (%v), want %q", b, err, "first")
	}
	if b, err := os.ReadFile(filepath.Join(dest, "car", "Skin.dds")); err != nil || string(b) != "upper" {
		t.Errorf("Skin.dds = %q (%v), want %q", b, err, "upper")
	}
	if len(skipped) != 2 {
		t.Errorf("skipped = %v, want 2 duplicate warnings", skipped)
	}
}

func TestSolidRARReadHeadAndSpeedDreams(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "sd_solid.rar", solidRarOf(t,
		zipFile{name: "readme.txt", content: "speed dreams pack"},
		zipFile{name: "oval/oval.ac", content: "AC3Db"},
		zipFile{name: "oval/oval.xml", content: `<?xml version="1.0"?><params name="Oval" type="trackdef" mode="mw"></params>`},
		zipFile{name: "boxer/boxer.acc", content: "AC3Db"},
		zipFile{name: "boxer/boxer.xml", content: `<params name="Boxer"><section name="Car"><attnum name="mass" val="1100"/></section></params>`},
	))
	a := openTestArchive(t, dir, "sd_solid.rar")
	// Confirm random-access Open fails on the solid XML entry so the sequential fallback is truly exercised
	if rc, err := a.rar[2].Open(); err == nil {
		rc.Close()
		t.Fatalf("expected solid RAR entry 2 Open() to fail")
	}
	items, _ := findItems(newArchiveTree(a), "sd_solid")
	got := map[string]string{}
	for _, it := range items {
		got[it.Name] = it.Kind
	}
	if got["oval"] != kindSDTrack || got["boxer"] != kindSDCar {
		t.Errorf("solid RAR items = %+v, want oval=%s and boxer=%s", items, kindSDTrack, kindSDCar)
	}

	// Entry past maxSolidRARSniffEntries must not be scanned
	var many []zipFile
	for i := range maxSolidRARSniffEntries + 2 {
		many = append(many, zipFile{name: "pad/" + strings.Repeat("a", 1) + "_" + string(rune('a'+i%26)) + string(rune('0'+i/26)) + ".txt", content: "x"})
	}
	many = append(many, zipFile{name: "late/late.xml", content: `<params name="Late" type="trackdef"/>`})
	writeFile(t, dir, "late_solid.rar", solidRarOf(t, many...))
	late := openTestArchive(t, dir, "late_solid.rar")
	if head := late.readHead(late.entries[len(late.entries)-1], 1024); head != nil {
		t.Errorf("expected nil head past maxSolidRARSniffEntries, got %q", head)
	}
}
