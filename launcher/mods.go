package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf16"
)

// packageIDPattern is a package's id, as src/lib/mods/mod-manifest.ts PACKAGE_ID checks it (`<author>.<name>`)
var packageIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,15}\.[a-z0-9][a-z0-9_-]{0,23}$`)

const (
	hashCacheFormat = 1
	// defaultHashWorkers caps concurrent file reads during background hashing so HDD I/O isn't saturated.
	defaultHashWorkers = 2
	// defaultIndexWaitBudget bounds how long serveIndex waits for in-flight hashing before returning packages without hashes.
	defaultIndexWaitBudget = 400 * time.Millisecond
	// defaultIndexListBudget bounds how long serveIndex looks through the packages' folders before that. Together they
	// stay well inside what the game waits for the list (src/lib/mods/mod-loader.ts FOLDER_INDEX_TIMEOUT_MS, 1.5 s):
	// past it the game starts with no mods at all.
	defaultIndexListBudget = 600 * time.Millisecond
	// listWorkers is how many packages' folders are looked through at once
	listWorkers = 8
)

// modsFolder serves the packages a player dropped beside the launcher: one folder per package, named by its id and
// holding a mod.json, and the list the game reads them from (`/mods/_index.json`, src/lib/mods/mod-loader.ts)
type modsFolder struct {
	root      *os.Root
	cachePath string

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	// Overridable in tests; zero/nil uses defaults.
	maxWorkers      int
	indexWaitBudget time.Duration
	indexListBudget time.Duration
	hashFileFn      func(*os.Root, string) (string, error)
	listFn          func(id string) ([]string, treeStamp, error)

	// listing holds a place for each package's folder being looked through
	listing chan struct{}
	// walks are those looked through now, or waiting for a place (guarded by mu)
	walks map[string]*packageWalk

	mu            sync.Mutex
	hashes        map[string]cachedHash
	inFlight      map[string]*inFlightHash
	queue         []hashJob
	activeWorkers int
	dirty         bool
	closed        bool

	saveMu sync.Mutex
}

// treeStamp sums up a package's files cheaply (no reads): every file's path, size and time, and every folder's time.
// When it is unchanged, so is the package's hash: an edit, a rename or a removal changes it, whatever times it keeps
type treeStamp [sha256.Size]byte

type cachedHash struct {
	stamp treeStamp
	hash  string
}

type inFlightHash struct {
	stamp treeStamp
	done  chan struct{}
}

type hashJob struct {
	id    string
	stamp treeStamp
	files []string
	inf   *inFlightHash
}

type diskHashCache struct {
	Format   int                       `json:"format"`
	Packages map[string]diskCachedHash `json:"packages"`
}

type diskCachedHash struct {
	Stamp string `json:"stamp"`
	Hash  string `json:"hash"`
}

func openModsFolder(dir, cachePath string) (*modsFolder, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	m := &modsFolder{
		root:            root,
		cachePath:       cachePath,
		ctx:             ctx,
		cancel:          cancel,
		maxWorkers:      defaultHashWorkers,
		indexWaitBudget: defaultIndexWaitBudget,
		indexListBudget: defaultIndexListBudget,
		hashFileFn:      hashFile,
		listing:         make(chan struct{}, listWorkers),
		walks:           map[string]*packageWalk{},
		hashes:          map[string]cachedHash{},
		inFlight:        map[string]*inFlightHash{},
	}
	m.loadCache()
	return m, nil
}

func (m *modsFolder) Close() error {
	m.mu.Lock()
	m.closed = true
	m.mu.Unlock()

	m.cancel()
	m.wg.Wait()

	m.mu.Lock()
	for id, inf := range m.inFlight {
		close(inf.done)
		delete(m.inFlight, id)
	}
	m.queue = nil
	dirty := m.dirty
	m.dirty = false
	m.mu.Unlock()

	if dirty {
		m.saveCache()
	}
	return m.root.Close()
}

func (m *modsFolder) workerLimit() int {
	if m.maxWorkers > 0 {
		return m.maxWorkers
	}
	return defaultHashWorkers
}

func (m *modsFolder) waitBudget() time.Duration {
	if m.indexWaitBudget > 0 {
		return m.indexWaitBudget
	}
	return defaultIndexWaitBudget
}

func isHexSHA256(s string) bool {
	if len(s) != sha256.Size*2 {
		return false
	}
	for i := range len(s) {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func (m *modsFolder) loadCache() {
	if m.cachePath == "" {
		return
	}
	b, err := os.ReadFile(m.cachePath)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			log.Printf("mods: ignoring unreadable hash cache %s: %v", m.cachePath, err)
		}
		return
	}
	var dc diskHashCache
	if err := json.Unmarshal(b, &dc); err != nil {
		log.Printf("mods: ignoring corrupt hash cache %s: %v", m.cachePath, err)
		return
	}
	if dc.Format != hashCacheFormat {
		log.Printf("mods: ignoring hash cache %s with unsupported format %d", m.cachePath, dc.Format)
		return
	}
	for id, entry := range dc.Packages {
		if !packageIDPattern.MatchString(id) || !isHexSHA256(entry.Stamp) || !isHexSHA256(entry.Hash) {
			continue
		}
		rawStamp, err := hex.DecodeString(entry.Stamp)
		if err != nil || len(rawStamp) != sha256.Size {
			continue
		}
		var stamp treeStamp
		copy(stamp[:], rawStamp)
		m.hashes[id] = cachedHash{stamp: stamp, hash: entry.Hash}
	}
}

func (m *modsFolder) saveCache() {
	if m.cachePath == "" {
		return
	}
	m.saveMu.Lock()
	defer m.saveMu.Unlock()

	m.mu.Lock()
	dc := diskHashCache{
		Format:   hashCacheFormat,
		Packages: make(map[string]diskCachedHash, len(m.hashes)),
	}
	for id, entry := range m.hashes {
		dc.Packages[id] = diskCachedHash{
			Stamp: hex.EncodeToString(entry.stamp[:]),
			Hash:  entry.hash,
		}
	}
	m.mu.Unlock()

	b, err := json.MarshalIndent(dc, "", "  ")
	if err != nil {
		log.Printf("mods: marshaling hash cache: %v", err)
		return
	}
	dir := filepath.Dir(m.cachePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("mods: creating hash cache folder %s: %v", dir, err)
		return
	}
	tmp, err := os.CreateTemp(dir, filepath.Base(m.cachePath)+".*")
	if err != nil {
		log.Printf("mods: creating temp hash cache: %v", err)
		return
	}
	_, err = tmp.Write(append(b, '\n'))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), m.cachePath)
	}
	if err != nil {
		os.Remove(tmp.Name())
		log.Printf("mods: saving hash cache %s: %v", m.cachePath, err)
	}
}

// startWarm begins background hashing of any missing or stale packages at startup.
func (m *modsFolder) startWarm() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.wg.Add(1)
	m.mu.Unlock()

	go func() {
		defer m.wg.Done()
		m.warm()
	}()
}

func (m *modsFolder) warm() {
	ids, err := m.packageIDs()
	if err != nil {
		if m.ctx.Err() == nil {
			log.Printf("mods: %v", err)
		}
		return
	}
	pruned := m.pruneRemoved(ids)
	for _, id := range ids {
		if m.ctx.Err() != nil {
			return
		}
		files, stamp, err := m.listPackageByID(id)
		if err != nil {
			continue
		}
		m.enqueueHash(id, stamp, files)
	}
	if pruned {
		m.flushIfIdle()
	}
}

func (m *modsFolder) pruneRemoved(ids []string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	pruned := false
	for id := range m.hashes {
		if !slices.Contains(ids, id) {
			delete(m.hashes, id)
			m.dirty = true
			pruned = true
		}
	}
	return pruned
}

func (m *modsFolder) flushIfIdle() {
	m.mu.Lock()
	shouldSave := m.dirty && len(m.queue) == 0 && len(m.inFlight) == 0 && m.ctx.Err() == nil
	if shouldSave {
		m.dirty = false
	}
	m.mu.Unlock()
	if shouldSave {
		m.saveCache()
	}
}

func (m *modsFolder) enqueueHash(id string, stamp treeStamp, files []string) *inFlightHash {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || m.ctx.Err() != nil {
		return nil
	}
	if cached, ok := m.hashes[id]; ok && cached.stamp == stamp {
		return nil
	}
	if inf, ok := m.inFlight[id]; ok {
		return inf
	}
	inf := &inFlightHash{stamp: stamp, done: make(chan struct{})}
	m.inFlight[id] = inf
	m.queue = append(m.queue, hashJob{id: id, stamp: stamp, files: files, inf: inf})
	if m.activeWorkers < m.workerLimit() {
		m.activeWorkers++
		m.wg.Add(1)
		go m.hashWorker()
	}
	return inf
}

func (m *modsFolder) hashWorker() {
	defer m.wg.Done()
	for {
		m.mu.Lock()
		if len(m.queue) == 0 || m.ctx.Err() != nil {
			m.activeWorkers--
			m.mu.Unlock()
			return
		}
		job := m.queue[0]
		m.queue = m.queue[1:]
		if cached, ok := m.hashes[job.id]; ok && cached.stamp == job.stamp {
			delete(m.inFlight, job.id)
			close(job.inf.done)
			m.mu.Unlock()
			continue
		}
		m.mu.Unlock()

		hash, err := m.computePackageHash(job.id, job.files)

		m.mu.Lock()
		if err == nil {
			m.hashes[job.id] = cachedHash{stamp: job.stamp, hash: hash}
			m.dirty = true
		} else if m.ctx.Err() == nil {
			log.Printf("mods: %s: %v", job.id, err)
		}
		delete(m.inFlight, job.id)
		close(job.inf.done)
		shouldSave := m.dirty && len(m.queue) == 0 && len(m.inFlight) == 0 && m.ctx.Err() == nil
		if shouldSave {
			m.dirty = false
		}
		m.mu.Unlock()

		if shouldSave {
			m.saveCache()
		}
	}
}

// packageIDs lists the folders that are packages: named by a valid id and holding a mod.json. Anything else in the
// folder (a README, a zip, a folder named otherwise) is left alone.
func (m *modsFolder) packageIDs() ([]string, error) {
	dir, err := m.root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, e := range entries {
		if !packageIDPattern.MatchString(e.Name()) {
			continue
		}
		// As serveFile finds it: inside the package's own folder (a mod.json linked from another package doesn't count)
		if m.hasManifest(e.Name()) {
			ids = append(ids, e.Name())
		}
	}
	slices.Sort(ids)
	return ids, nil
}

func (m *modsFolder) hasManifest(id string) bool {
	pkg, err := m.root.OpenRoot(id)
	if err != nil {
		return false
	}
	defer pkg.Close()
	info, err := pkg.Stat("mod.json")
	return err == nil && info.Mode().IsRegular()
}

type indexEntry struct {
	ID   string `json:"id"`
	Hash string `json:"hash,omitempty"`
}

// packageWalk is a package's folder being looked through. Once done closes: its stamp, and its hash being worked out
// (nil when it is known); ok is false when it couldn't be read.
type packageWalk struct {
	done  chan struct{}
	ok    bool
	stamp treeStamp
	inf   *inFlightHash
}

// walkPackage starts looking through the folder of the package id, or gives the walk already under way: asking over
// and over on a slow disk mustn't pile up the same work. nil once the folder is closed.
func (m *modsFolder) walkPackage(id string) *packageWalk {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil
	}
	if walk, ok := m.walks[id]; ok {
		return walk
	}
	walk := &packageWalk{done: make(chan struct{})}
	m.walks[id] = walk
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer func() {
			m.mu.Lock()
			delete(m.walks, id)
			m.mu.Unlock()
			close(walk.done)
		}()
		select {
		case m.listing <- struct{}{}:
			defer func() { <-m.listing }()
		case <-m.ctx.Done():
			return
		}
		list := m.listFn
		if list == nil {
			list = m.listPackageByID
		}
		files, stamp, err := list(id)
		if err != nil {
			if m.ctx.Err() == nil {
				log.Printf("mods: %s: %v", id, err)
			}
			return
		}
		walk.ok, walk.stamp, walk.inf = true, stamp, m.enqueueHash(id, stamp, files)
	}()
	return walk
}

// walkAll looks through the folders of the packages ids, several at once, and gives those read within the list budget.
// The rest go on in the background, their hashes too, for the next time the list is asked for: hundreds of packages, or
// a disk busy with a conversion, must not keep the game from the list of what is installed.
func (m *modsFolder) walkAll(ctx context.Context, ids []string) map[string]*packageWalk {
	walks := make(map[string]*packageWalk, len(ids))
	for _, id := range ids {
		if walk := m.walkPackage(id); walk != nil {
			walks[id] = walk
		}
	}
	timer := time.NewTimer(m.indexListBudget)
	defer timer.Stop()
	late := false
	for id, walk := range walks {
		if !late {
			select {
			case <-walk.done:
			case <-timer.C:
				late = true
			case <-ctx.Done():
				late = true
			case <-m.ctx.Done():
				late = true
			}
		}
		select {
		case <-walk.done:
			if !walk.ok {
				delete(walks, id)
			}
		default:
			delete(walks, id)
		}
	}
	return walks
}

// serveIndex answers `/mods/_index.json`, made from the folder as it is now: `{ "format": 1, "packages": [{ "id",
// "hash" }] }`. A package whose files can't all be read, or whose folder or hash is still being worked out in the
// background past its budget, is listed without a hash.
func (m *modsFolder) serveIndex(w http.ResponseWriter, r *http.Request) {
	ids, err := m.packageIDs()
	if err != nil {
		log.Printf("mods: %v", err)
	}
	// A package taken out of the folder takes its remembered hash with it
	pruned := m.pruneRemoved(ids)

	stamps := make(map[string]treeStamp, len(ids))
	var pending []<-chan struct{}
	for id, walk := range m.walkAll(r.Context(), ids) {
		stamps[id] = walk.stamp
		if walk.inf != nil {
			pending = append(pending, walk.inf.done)
		}
	}

	if len(pending) > 0 {
		timer := time.NewTimer(m.waitBudget())
		defer timer.Stop()
		reqCtx := r.Context()
	waitLoop:
		for _, ch := range pending {
			select {
			case <-ch:
			case <-timer.C:
				break waitLoop
			case <-reqCtx.Done():
				break waitLoop
			case <-m.ctx.Done():
				break waitLoop
			}
		}
	}
	if pruned {
		m.flushIfIdle()
	}

	packages := make([]indexEntry, 0, len(ids))
	m.mu.Lock()
	for _, id := range ids {
		var hash string
		if stamp, ok := stamps[id]; ok {
			if cached, hit := m.hashes[id]; hit && cached.stamp == stamp {
				hash = cached.hash
			}
		}
		packages = append(packages, indexEntry{ID: id, Hash: hash})
	}
	m.mu.Unlock()

	body, _ := json.Marshal(map[string]any{"format": 1, "packages": packages})
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-cache")
	h.Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Write(body)
}

// serveFile answers `/mods/<packageId>/<path>` from that package's folder, which nothing in the request can leave
func (m *modsFolder) serveFile(w http.ResponseWriter, r *http.Request, rest string) {
	id, rel, ok := strings.Cut(rest, "/")
	if !ok || !packageIDPattern.MatchString(id) || !isSafeModPath(rel) {
		http.NotFound(w, r)
		return
	}
	pkg, err := m.root.OpenRoot(id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer pkg.Close()
	if info, err := pkg.Stat("mod.json"); err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	f, err := pkg.Open(rel)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	ct, allowed := modContentTypes[strings.ToLower(path.Ext(rel))]
	if !allowed {
		// Only what a package may carry (src/lib/mods/mod-store.ts): never a page, script or SVG, which would run on
		// the game's origin, next to the player's driver key and saves
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	// A modder edits files in place, so the browser asks again each time
	h.Set("Cache-Control", "no-cache")
	// Even a file a browser would render on its own (an image opened as a page) runs nothing
	h.Set("Content-Security-Policy", "sandbox; default-src 'none'")
	h.Set("Content-Type", ct)
	h.Set("ETag", fmt.Sprintf(`"%x-%x"`, info.Size(), info.ModTime().UnixNano()))
	http.ServeContent(w, r, rel, info.ModTime(), f)
}

// modContentTypes is every file type a mod package may carry, with the type it is served as: the browser importer's
// list (src/lib/mods/mod-store.ts CONTENT_TYPES), so a package behaves the same imported or in the folder
var modContentTypes = map[string]string{
	".glb":  "model/gltf-binary",
	".gltf": "model/gltf+json",
	".bin":  "application/octet-stream",
	".json": "application/json",
	".webp": "image/webp",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".ktx2": "image/ktx2",
	".ogg":  "audio/ogg",
	".wav":  "audio/wav",
	".mp3":  "audio/mpeg",
	".txt":  "text/plain; charset=utf-8",
	".md":   "text/markdown; charset=utf-8",
}

// isSafeModPath is src/lib/mods/mod-manifest.ts isSafeModPath: relative, forward slashes, no `.`/`..` or empty
// segment, no scheme, query, fragment or control character
func isSafeModPath(p string) bool {
	if p == "" || len(p) > 240 || strings.HasPrefix(p, "/") || strings.ContainsAny(p, "\\:?#") {
		return false
	}
	if strings.ContainsFunc(p, func(r rune) bool { return r < 0x20 || r == 0x7f || unicode.IsControl(r) }) {
		return false
	}
	for seg := range strings.SplitSeq(p, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

// isArchiveJunk is src/lib/mods/zip-reader.ts isArchiveJunk: what an archiver or a file manager adds that no package
// means to carry, left out of a package's hash
func isArchiveJunk(p string) bool {
	base := path.Base(p)
	return strings.HasPrefix(p, "__MACOSX/") || strings.Contains(p, "/__MACOSX/") || base == ".DS_Store" || strings.EqualFold(base, "Thumbs.db")
}

func (m *modsFolder) listPackageByID(id string) ([]string, treeStamp, error) {
	pkg, err := m.root.OpenRoot(id)
	if err != nil {
		return nil, treeStamp{}, err
	}
	defer pkg.Close()
	return listPackage(pkg)
}

func (m *modsFolder) computePackageHash(id string, files []string) (string, error) {
	pkg, err := m.root.OpenRoot(id)
	if err != nil {
		return "", err
	}
	defer pkg.Close()
	hashFn := m.hashFileFn
	if hashFn == nil {
		hashFn = hashFile
	}
	fileHashes := make(map[string]string, len(files))
	for _, name := range files {
		if err := m.ctx.Err(); err != nil {
			return "", err
		}
		sum, err := hashFn(pkg, name)
		if err != nil {
			return "", err
		}
		fileHashes[name] = sum
	}
	return hashPackage(fileHashes), nil
}

// packageHash is a package's content hash, computed like src/lib/mods/mod-manifest.ts packageHash, and kept while the
// folder's files keep their names, sizes and times
func (m *modsFolder) packageHash(id string) (string, error) {
	files, stamp, err := m.listPackageByID(id)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	if cached, ok := m.hashes[id]; ok && cached.stamp == stamp {
		m.mu.Unlock()
		return cached.hash, nil
	}
	inf := m.inFlight[id]
	m.mu.Unlock()

	if inf != nil && inf.stamp == stamp {
		select {
		case <-inf.done:
		case <-m.ctx.Done():
			return "", m.ctx.Err()
		}
		m.mu.Lock()
		cached, ok := m.hashes[id]
		m.mu.Unlock()
		if ok && cached.stamp == stamp {
			return cached.hash, nil
		}
	}

	hash, err := m.computePackageHash(id, files)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	m.hashes[id] = cachedHash{stamp: stamp, hash: hash}
	m.dirty = true
	m.mu.Unlock()
	m.flushIfIdle()
	return hash, nil
}

// listPackage lists a package's files (forward-slash paths relative to its folder, junk left out) and stamps the tree
// with every file's path, size and time and every folder's time. A symbolic link counts when it leads to a file inside
// the package.
func listPackage(pkg *os.Root) ([]string, treeStamp, error) {
	var files []string
	sum := sha256.New()
	fsys := pkg.FS()
	note := func(p string, info fs.FileInfo) {
		fmt.Fprintf(sum, "%s\t%d\t%d\n", p, info.Size(), info.ModTime().UnixNano())
	}
	err := fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "__MACOSX" {
				return fs.SkipDir
			}
			// Stat afresh, as for a file: on Windows the listing's time is the copy NTFS keeps in the parent folder,
			// which it brings up to date lazily, so it could differ between two walks with nothing changed
			if info, err := fs.Stat(fsys, p); err == nil {
				note(p+"/", info)
			}
			return nil
		}
		if isArchiveJunk(p) {
			return nil
		}
		info, err := fs.Stat(fsys, p)
		if err != nil {
			if d.Type()&fs.ModeSymlink != 0 {
				// A link that leads out of the package (or nowhere) can't be served, so it isn't part of it
				return nil
			}
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		if d.Type()&fs.ModeSymlink != 0 {
			if linkInfo, err := d.Info(); err == nil {
				note(p+"@", linkInfo)
			}
		}
		note(p, info)
		files = append(files, p)
		return nil
	})
	var stamp treeStamp
	copy(stamp[:], sum.Sum(nil))
	return files, stamp, err
}

func hashFile(pkg *os.Root, name string) (string, error) {
	f, err := pkg.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", errors.Join(errors.New(name), err)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// hashPackage is the SHA-256 (hex) of `<path>\t<file sha256 hex>\n` for each file, sorted by path as JavaScript's
// default sort orders strings (by UTF-16 code unit)
func hashPackage(fileHashes map[string]string) string {
	paths := make([]string, 0, len(fileHashes))
	for p := range fileHashes {
		paths = append(paths, p)
	}
	slices.SortFunc(paths, compareUTF16)
	h := sha256.New()
	for _, p := range paths {
		io.WriteString(h, p+"\t"+fileHashes[p]+"\n")
	}
	return hex.EncodeToString(h.Sum(nil))
}

func compareUTF16(a, b string) int {
	return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
}
