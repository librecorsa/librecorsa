package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
)

// The launcher's API for the Mods panel: the import folder's list, the first-use download of the converter's tools,
// a conversion's start, status and cancel, and an archive the panel puts in the import folder. Only the game's own page, in the window the launcher opened, may call
// it:
//
//   - the Host check every request passes (DNS rebinding);
//   - every call carries this run's session cookie (session.go), which only the window the launcher opened holds:
//     another user of the computer can reach 127.0.0.1 too;
//   - every call carries the header apiHeader, which a page of another site can only send after a CORS preflight that
//     is never answered, and a form or a link can't send at all;
//   - a call that changes something (POST) must also come from the launcher's own origin (`Origin`), and a fetch
//     the browser marks as from another site (`Sec-Fetch-Site`) is refused.

// apiHeader is the header every call to the API carries, with the value "1"
const apiHeader = "X-LibreCorsa-Launcher"

const (
	importsPath    = identityPath + "/imports"
	convertPath    = identityPath + "/convert"
	cancelPath     = identityPath + "/convert/cancel"
	toolchainPath  = identityPath + "/toolchain"
	uploadPath     = identityPath + "/import-file"
	testPath       = identityPath + "/test"
	inspectPath    = identityPath + "/inspect"
	updateModsPath = identityPath + "/convert/update"
)

// apiFeatures are what this launcher's API does beyond what the first ones did, as the imports list says: "items",
// each entry's circuits and cars, converted one at a time (`{ "folder", "item" }`); "upload", an archive put in the
// import folder (uploadPath); "lines", the racing-line mode a circuit's conversion runs (`{ "lines": "quick" |
// "good" | "best" }`); "test", an installed package driven by the mod tool's checks (testPath, `{ "package" }`);
// "options", a player's choices for an import (`{ "options" }`, options.go), the ones there are in the converter's
// `options`; "inspect", an item read as its import would and nothing converted (inspectPath, `{ "folder", "item",
// "options" }`); "update", the mods an older importer made listed (`older`) and converted again (updateModsPath,
// `{ "packages" }`). A page sends what a launcher without them would refuse only when it is listed.
var apiFeatures = []string{"items", "upload", "lines", "test", "options", "inspect", "update"}

// importsAPI answers the API's paths for one launcher
type importsAPI struct {
	importDir string
	modsDir   string
	jobs      *jobs
	// app is the API for the app around the game (appapi.go): folders, the window's calls, the update
	app *appAPI
	// uploading: an archive is being put in the import folder (one at a time)
	uploading sync.Mutex
}

// enableImports turns on the import folder and its API (a server without it answers those paths with 404)
func (s *server) enableImports(importDir string, js *jobs) {
	s.imports = &importsAPI{importDir: importDir, modsDir: js.modsDir, jobs: js}
}

// isAPIPath reports whether p is one of the API's paths
func isAPIPath(p string) bool {
	switch p {
	case importsPath, convertPath, cancelPath, toolchainPath, uploadPath, testPath, inspectPath, updateModsPath:
		return true
	}
	return isAppPath(p)
}

// checkAPICall returns why a call to the API is refused, and the code the panel tells it by ("" when it isn't). The
// Host is already checked.
func (s *server) checkAPICall(r *http.Request) (code, why string) {
	if r.Header.Get(apiHeader) != "1" {
		return "forbidden", "missing the " + apiHeader + " header"
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		return "forbidden", "not from the game's own page"
	}
	if r.Method == http.MethodPost {
		origin := r.Header.Get("Origin")
		if origin == "" || origin != "http://"+strings.ToLower(r.Host) {
			return "forbidden", "not from the game's own page (Origin)"
		}
	}
	if !s.session.valid(r) {
		return "session", "not from the window the launcher opened (no session)"
	}
	return "", ""
}

func (a *importsAPI) serve(s *server, w http.ResponseWriter, r *http.Request, p string) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "sandbox; default-src 'none'")
	allow := map[string]string{importsPath: "GET", convertPath: "GET, POST", cancelPath: "POST", toolchainPath: "POST", uploadPath: "POST", testPath: "POST",
		inspectPath: "POST", updateModsPath: "POST"}[p]
	if allow == "" {
		if a.app == nil {
			writeAPIError(w, http.StatusNotFound, "not-found", "not here")
			return
		}
		allow = appMethods[p]
	}
	if !slices.Contains(strings.Split(allow, ", "), r.Method) {
		h.Set("Allow", allow)
		writeAPIError(w, http.StatusMethodNotAllowed, "method", "method not allowed")
		return
	}
	// A page's call that it is open needs no session (appapi.go)
	if code, why := s.checkAPICall(r); code != "" && !(code == "session" && p == alivePath) {
		writeAPIError(w, http.StatusForbidden, code, why)
		return
	}
	switch {
	case isAppPath(p):
		a.app.serve(w, r, p)
	case p == importsPath:
		a.serveImports(w)
	case p == convertPath && r.Method == http.MethodGet:
		writeAPI(w, http.StatusOK, map[string]any{"job": a.jobs.status(), "toolchain": a.jobs.tc.info(a.jobs.conv)})
	case p == convertPath:
		var body struct {
			Folder string `json:"folder"`
			// Item is one of the folder's items (its path); without it, all of them are converted
			Item *string `json:"item"`
			// Lines is the racing-line mode for its circuits ("quick", "good" or "best"; without it "good")
			Lines string `json:"lines"`
			// Options are the player's choices for an Assetto Corsa car
			Options importOptions `json:"options"`
		}
		if !decodeJSONBody(w, r, &body, false, maxOptionsBody) {
			return
		}
		item := ""
		if body.Item != nil {
			item = *body.Item
		}
		st, err := a.jobs.startConvert(body.Folder, item, body.Item != nil, body.Lines, body.Options)
		a.answerStart(w, st, err)
	case p == uploadPath:
		a.serveUpload(w, r)
	case p == testPath:
		var body struct {
			// Package is the id of a package in the mods folder
			Package string `json:"package"`
		}
		if !readJSONBody(w, r, &body) {
			return
		}
		st, err := a.jobs.startTest(body.Package)
		a.answerStart(w, st, err)
	case p == inspectPath:
		var body struct {
			Folder  string        `json:"folder"`
			Item    string        `json:"item"`
			Options importOptions `json:"options"`
		}
		if !decodeJSONBody(w, r, &body, false, maxOptionsBody) {
			return
		}
		st, err := a.jobs.startInspect(body.Folder, body.Item, body.Options)
		a.answerStart(w, st, err)
	case p == updateModsPath:
		var body struct {
			// Packages are the ids of the packages to convert again; without any, all that can be
			Packages []string `json:"packages"`
		}
		if !decodeJSONBody(w, r, &body, false, maxOptionsBody) {
			return
		}
		st, err := a.jobs.startUpdate(body.Packages)
		a.answerStart(w, st, err)
	case p == toolchainPath:
		var body struct {
			Repair bool `json:"repair"`
		}
		if !readOptionalJSONBody(w, r, &body) {
			return
		}
		st, err := a.jobs.startToolchain(body.Repair)
		a.answerStart(w, st, err)
	case p == cancelPath:
		if !readJSONBody(w, r, nil) {
			return
		}
		if !a.jobs.cancelRunning() {
			writeAPIError(w, http.StatusConflict, "idle", "nothing is running")
			return
		}
		writeAPI(w, http.StatusOK, map[string]any{"job": a.jobs.status()})
	}
}

// serveImports lists the import folder, with the converter's and the toolchain's state and the running or last job
func (a *importsAPI) serveImports(w http.ResponseWriter) {
	var importers []string
	conv := map[string]any{"available": false}
	if c := a.jobs.conv; c != nil {
		importers = c.Importers
		conv = map[string]any{"available": true, "version": c.Version, "importers": c.Importers}
		if c.Options != nil {
			conv["options"] = c.Options
		}
	}
	folders := []importEntry{}
	if root, err := os.OpenRoot(a.importDir); err == nil {
		folders, err = listImports(root, importers, a.jobs.scanner, time.Now().Add(listWait))
		root.Close()
		if err != nil {
			folders = []importEntry{}
		}
	}
	writeAPI(w, http.StatusOK, map[string]any{
		"features":  apiFeatures,
		"importDir": a.importDir,
		"modsDir":   a.modsDir,
		"converter": conv,
		"toolchain": a.jobs.tc.info(a.jobs.conv),
		"folders":   folders,
		"job":       a.jobs.status(),
		"older":     a.jobs.older(folders),
	})
}

// listWait is how long the list waits for the archives in the import folder to be read: those that take longer are
// listed as still being read, and the panel asks again
const listWait = 2 * time.Second

// answerStart answers a request that started a job (202 with its status) or couldn't
func (a *importsAPI) answerStart(w http.ResponseWriter, st *jobStatus, err error) {
	switch {
	case err == nil:
		writeAPI(w, http.StatusAccepted, map[string]any{"job": st})
	case errors.Is(err, errBusy):
		writeAPIError(w, http.StatusConflict, "busy", err.Error())
	case errors.Is(err, errNotReady):
		writeAPIError(w, http.StatusConflict, "not-ready", err.Error())
	case errors.Is(err, errBadImportArg):
		writeAPIError(w, http.StatusBadRequest, "bad-folder", err.Error())
	case errors.Is(err, errNoItem):
		writeAPIError(w, http.StatusBadRequest, "no-item", err.Error())
	case errors.Is(err, errBadPackage):
		writeAPIError(w, http.StatusBadRequest, "bad-package", err.Error())
	case errors.Is(err, errBadLines):
		writeAPIError(w, http.StatusBadRequest, "bad-lines", err.Error())
	case errors.Is(err, errScanning):
		writeAPIError(w, http.StatusConflict, "scanning", err.Error())
	case errors.Is(err, errNoImporter):
		writeAPIError(w, http.StatusUnprocessableEntity, "no-importer", err.Error())
	case errors.Is(err, errLinkInImport):
		writeAPIError(w, http.StatusUnprocessableEntity, "link", err.Error())
	case errors.Is(err, errNoConverter):
		writeAPIError(w, http.StatusNotFound, "no-converter", err.Error())
	case errors.Is(err, errUnsupported):
		writeAPIError(w, http.StatusNotImplemented, "unsupported", err.Error())
	default:
		if code, ok := optionsError(err); ok {
			writeAPIError(w, http.StatusBadRequest, code, err.Error())
			return
		}
		writeAPIError(w, http.StatusUnprocessableEntity, "refused", err.Error())
	}
}

// readJSONBody reads a POST's body: JSON (as a form can't send), small, into v (nil: an empty object, or nothing)
func readJSONBody(w http.ResponseWriter, r *http.Request, v any) bool {
	return decodeJSONBody(w, r, v, v == nil, maxAPIBody)
}

// readOptionalJSONBody is like readJSONBody but also accepts an empty body when v is non-nil (for endpoints whose
// payload fields are all optional, keeping backward compatibility with older clients sending an empty body)
func readOptionalJSONBody(w http.ResponseWriter, r *http.Request, v any) bool {
	return decodeJSONBody(w, r, v, true, maxAPIBody)
}

// maxAPIBody bounds a call's body: a folder's name and a few words
const maxAPIBody = 4096

func decodeJSONBody(w http.ResponseWriter, r *http.Request, v any, allowEmpty bool, most int64) bool {
	if r.ContentLength != 0 || r.Header.Get("Content-Type") != "" {
		mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mt != "application/json" {
			writeAPIError(w, http.StatusUnsupportedMediaType, "content-type", "the body must be application/json")
			return false
		}
	}
	body := http.MaxBytesReader(w, r.Body, most)
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	var into any = v
	if v == nil {
		into = &struct{}{}
	}
	if err := dec.Decode(into); err != nil {
		if allowEmpty && errors.Is(err, io.EOF) {
			return true
		}
		writeAPIError(w, http.StatusBadRequest, "body", "the body isn't the JSON expected")
		return false
	}
	return true
}

func writeAPI(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	writeAPI(w, status, map[string]string{"code": code, "error": message})
}

// uploadNameHeader carries an uploaded archive's file name, URI-encoded (a header holds ASCII only)
const uploadNameHeader = "X-LibreCorsa-File"

// maxUploadBytes bounds an archive put in the import folder
const maxUploadBytes = 32 << 30

// serveUpload puts an archive the panel was given (an Assetto Corsa car zipped up, picked with "Import .zip") in the
// import folder, where it is listed and converted like one copied there. The body is the file itself. Only an archive
// the launcher reads is taken (by its first bytes), under its own name or, when that is taken, "<name> (2)". It is
// written under a hidden name first, so the list never shows half of it.
func (a *importsAPI) serveUpload(w http.ResponseWriter, r *http.Request) {
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/octet-stream" {
		writeAPIError(w, http.StatusUnsupportedMediaType, "content-type", "the body must be application/octet-stream")
		return
	}
	name, err := url.PathUnescape(r.Header.Get(uploadNameHeader))
	if err != nil || !validImportName(name) || strings.EqualFold(name, "README.txt") {
		writeAPIError(w, http.StatusBadRequest, "bad-name", "not a file name the import folder takes")
		return
	}
	if !a.uploading.TryLock() {
		writeAPIError(w, http.StatusConflict, "busy", "another archive is being put in the import folder")
		return
	}
	defer a.uploading.Unlock()
	if err := makeImportDir(a.importDir); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "write", err.Error())
		return
	}
	root, err := os.OpenRoot(a.importDir)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "write", err.Error())
		return
	}
	defer root.Close()
	body := http.MaxBytesReader(w, r.Body, maxUploadBytes)
	head := make([]byte, 8)
	if n, _ := io.ReadFull(body, head); sniffArchive(head[:n]) == "" {
		writeAPIError(w, http.StatusUnsupportedMediaType, "not-archive", "not a .zip, .7z or .rar archive")
		return
	}
	var rnd [8]byte
	rand.Read(rnd[:])
	tmp := ".upload-" + hex.EncodeToString(rnd[:]) + ".part"
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "write", err.Error())
		return
	}
	placed := false
	defer func() {
		if !placed {
			root.Remove(tmp)
		}
	}()
	_, err = f.Write(head)
	if err == nil {
		_, err = io.Copy(f, body)
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeAPIError(w, http.StatusRequestEntityTooLarge, "too-big", "the archive is larger than the launcher takes")
			return
		}
		writeAPIError(w, http.StatusBadRequest, "write", "the archive didn't arrive whole: "+err.Error())
		return
	}
	final := freeImportName(root, name)
	if final == "" {
		writeAPIError(w, http.StatusConflict, "exists", "the import folder already has files of that name")
		return
	}
	if err := root.Rename(tmp, final); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "write", err.Error())
		return
	}
	placed = true
	writeAPI(w, http.StatusCreated, map[string]string{"name": final})
}

// freeImportName is name, or "<name> (2)<ext>" and on, the first not in the import folder ("" past a hundred)
func freeImportName(root *os.Root, name string) string {
	ext := path.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 1; i <= 100; i++ {
		try := name
		if i > 1 {
			try = fmt.Sprintf("%s (%d)%s", stem, i, ext)
		}
		if _, err := root.Lstat(try); errors.Is(err, fs.ErrNotExist) && validImportName(try) {
			return try
		}
	}
	return ""
}
