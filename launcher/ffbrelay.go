package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The desktop app's force-feedback bridge: the relay `npm run ffb` runs (scripts/ffb-bridge/ffb-bridge.ts), run by the
// app itself so a player needs neither Node nor a terminal. The page connects to ws://127.0.0.1:18500 as it does to
// the Node bridge, with the same messages both ways (the status says host "launcher"):
//
//	page → relay  {"t":"f","f":…,"k":…,"a":…,"s":[…]}   force, kerb, ABS, the 500 Hz samples → `F …` to the helper
//	              {"t":"test","inv":bool}                  direction test → `T ±1`
//	              {"t":"z"}                                zero cutoff → `Z`
//	              {"t":"tel","port":n,"d":{…}}             telemetry → one UDP datagram to 127.0.0.1:n
//	relay → page  {"type":"status","host":"launcher",ok,device,axes,error,code}   {"type":"replaced"}
//
// On Windows force goes to FfbHelper.exe (scripts/ffb-bridge/FfbHelper.cs, DirectInput), started with the first force
// or test and stopped a few seconds after the force stops, so the wheel is free for WebHID or another program. Elsewhere
// the relay passes telemetry only. ffbcore.go has the rules both bridges share.

// ffbRelay is the bridge's state: the page connected, the helper running, and when each happened
type ffbRelay struct {
	allowed []string
	// helperCmd makes the helper's command; nil: telemetry only (not Windows, or no helper to run)
	helperCmd func() (*exec.Cmd, error)
	// noHelper is the status while there is no helper to run (telemetry only, or why it is missing)
	noHelper  *helperStatus
	telHost   string
	telIP     net.IP
	now       func() time.Time
	logf      func(format string, args ...any)
	listenUDP func() (*net.UDPConn, error)

	mu       sync.Mutex
	port     int
	status   helperStatus
	client   *wsConn
	helper   *helperRun
	release  *helperRun // the helper being let go of because the page stopped sending force: its exit is no failure
	failedAt time.Time
	// lastForce is the page's last force; testUntil holds the wheel for a direction test, which comes with no force
	lastForce, testUntil time.Time
	// testAfterRelease is a direction test pressed while the helper was letting go: played by the next helper
	testAfterRelease string
	closed           bool

	tel               *net.UDPConn
	telTok            float64
	telLast           time.Time
	telPort           int
	telOpenErrLogged  bool
	telWriteErrLogged bool

	listening atomic.Bool
	ln        net.Listener
	srv       *http.Server
	stopTick  chan struct{}
}

// helperRun is one run of the helper
type helperRun struct {
	cmd  *exec.Cmd
	tree *procTree
	// lines go to its stdin from a goroutine of their own: it reads them only once the wheel is open, and a full pipe
	// must not hold up the page meanwhile (a force line that finds the queue full is dropped; the next one replaces it).
	// Priority control commands (Z, Q) bypass the data queue, drain stale lines, and are guaranteed to be delivered.
	lines chan string
	done  chan struct{}

	ctrlMu      sync.Mutex
	pendingZero bool
	pendingQuit bool
	ctrlNotify  chan struct{}
}

func (h *helperRun) drainForces() {
	for {
		select {
		case <-h.lines:
		default:
			return
		}
	}
}

// send queues a line for the helper without waiting; Z and Q use a priority control path that drains stale lines
func (h *helperRun) send(line string) {
	if line == "Q" {
		h.ctrlMu.Lock()
		h.pendingQuit = true
		h.pendingZero = false
		h.ctrlMu.Unlock()
		h.drainForces()
		select {
		case h.ctrlNotify <- struct{}{}:
		default:
		}
		return
	}
	if line == "Z" {
		h.drainForces()
		h.ctrlMu.Lock()
		if !h.pendingQuit {
			h.pendingZero = true
		}
		h.ctrlMu.Unlock()
		select {
		case h.ctrlNotify <- struct{}{}:
		default:
		}
		return
	}
	h.ctrlMu.Lock()
	quitting := h.pendingQuit
	h.ctrlMu.Unlock()
	if quitting {
		return
	}
	select {
	case h.lines <- line:
	default:
	}
}

// newFfbRelay makes the relay; it serves once listen or serve is called
func newFfbRelay(allowRaw, telHostRaw string, helperCmd func() (*exec.Cmd, error), noHelper *helperStatus, logf func(string, ...any)) *ffbRelay {
	allowed, rejected := parseAllowedOrigins(allowRaw)
	for _, bad := range rejected {
		logf("FFB_ALLOW_ORIGIN: %q is not a web address (such as https://librecorsa.org); left out.", bad)
	}
	host := telemetryHost(telHostRaw, logf)
	r := &ffbRelay{
		allowed: allowed, helperCmd: helperCmd, noHelper: noHelper, now: time.Now, logf: logf,
		telHost: host, telIP: net.ParseIP(host), port: ffbPort, telTok: telRatePerS, stopTick: make(chan struct{}),
		listenUDP: func() (*net.UDPConn, error) { return net.ListenUDP("udp4", nil) },
	}
	r.status = r.idleStatus()
	return r
}

// idleStatus is the status with no helper running: waiting for force, or why there is none
func (r *ffbRelay) idleStatus() helperStatus {
	if r.noHelper != nil {
		return *r.noHelper
	}
	return helperStatus{}
}

// telemetryOnly reports whether the relay passes telemetry only
func (r *ffbRelay) telemetryOnly() bool { return r.helperCmd == nil }

// listen takes the bridge's port on 127.0.0.1, trying for a while (a launcher an update replaced may still hold it),
// and serves on it. It gives up, saying so, when another program keeps it: `npm run ffb`, which then serves the page.
func (r *ffbRelay) listen(addr string, tries int, gap time.Duration) {
	for i := 0; ; i++ {
		ln, err := net.Listen("tcp", addr)
		if err == nil {
			r.serve(ln)
			return
		}
		r.mu.Lock()
		closed := r.closed
		r.mu.Unlock()
		if closed {
			return
		}
		if i+1 >= tries {
			r.logf("The force feedback bridge's port %s is in use (is `npm run ffb` running?), so the app's own bridge stays off: %v", addr, err)
			return
		}
		time.Sleep(gap)
	}
}

// serve answers on ln until close
func (r *ffbRelay) serve(ln net.Listener) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		ln.Close()
		return
	}
	r.ln = ln
	if ta, ok := ln.Addr().(*net.TCPAddr); ok {
		r.port = ta.Port
	}
	r.srv = &http.Server{Handler: r, ReadHeaderTimeout: 10 * time.Second}
	srv := r.srv
	r.mu.Unlock()
	if r.telemetryOnly() {
		r.logf("Telemetry bridge on ws://%s (no force feedback through it here). Pages it takes: %s.", ln.Addr(), describeAllowed(r.allowed))
	} else {
		r.logf("Force feedback bridge on ws://%s: it opens the wheel when the game sends force through it, and lets it go when that stops. Pages it takes: %s.", ln.Addr(), describeAllowed(r.allowed))
		go r.tickLoop()
	}
	r.listening.Store(true)
	err := srv.Serve(ln)
	r.listening.Store(false)
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		r.logf("The force feedback bridge stopped: %v", err)
	}
}

// running reports whether the relay has the bridge's port (the launcher's identity says so to the page)
func (r *ffbRelay) running() bool { return r != nil && r.listening.Load() }

// close stops serving, lets go of the wheel and the page
func (r *ffbRelay) close() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	srv, client, h, tel := r.srv, r.client, r.helper, r.tel
	r.client = nil
	r.tel = nil
	close(r.stopTick)
	r.mu.Unlock()
	if srv != nil {
		srv.Close()
	}
	if client != nil {
		client.conn.Close()
	}
	if h != nil {
		r.stopHelper(h)
		select {
		case <-h.done:
		case <-time.After(2 * time.Second):
		}
	}
	if tel != nil {
		tel.Close()
	}
}

// ---- The page

func (r *ffbRelay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if !strings.EqualFold(req.Header.Get("Upgrade"), "websocket") {
		r.mu.Lock()
		body := httpStatusOf("launcher", r.port, r.status)
		r.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(body)
		return
	}
	origin := req.Header.Get("Origin")
	key := req.Header.Get("Sec-WebSocket-Key")
	if key == "" || !originAllowed(origin, r.allowed) {
		said := origin
		if said == "" {
			said = "a page that gave no origin"
		}
		line := fmt.Sprintf("Refused a connection from %s: the bridge takes %s.", said, describeAllowed(r.allowed))
		if o, ok := normaliseOrigin(origin); ok {
			line += fmt.Sprintf(" To allow it, set FFB_ALLOW_ORIGIN=%s before starting the app.", o)
		}
		r.logf("%s", line)
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "no websocket here", http.StatusInternalServerError)
		return
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return
	}
	sum := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	c := &wsConn{conn: conn, in: rw.Reader}
	if _, err := conn.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n")); err != nil {
		conn.Close()
		return
	}

	// One sim at a time: a new tab takes over, and the old one is told so it does not reconnect and take it back
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		conn.Close()
		return
	}
	old := r.client
	r.client = c
	if old != nil {
		r.testUntil = time.Time{}
		r.testAfterRelease = ""
		r.toHelperLocked("Z")
	}
	first := statusForPage(r.status)
	r.mu.Unlock()
	if old != nil {
		old.writeText([]byte(`{"type":"replaced"}`))
		old.writeFrame(0x8, nil)
		old.conn.Close()
	}
	r.logf("Sim connected (%s).", origin)
	if b, err := json.Marshal(first); err == nil {
		c.writeText(b)
	}
	r.readPage(c)
}

// readPage reads the page's frames until it goes
func (r *ffbRelay) readPage(c *wsConn) {
	defer func() {
		c.conn.Close()
		r.mu.Lock()
		gone := r.client == c
		if gone {
			r.client = nil
			r.testUntil = time.Time{}
			r.testAfterRelease = ""
			r.toHelperLocked("Z")
		}
		r.mu.Unlock()
		if gone {
			r.logf("Sim disconnected.")
		}
	}()
	for {
		op, payload, err := c.readFrame()
		if err != nil {
			return
		}
		switch op {
		case 0x1:
			if !r.onMessage(c, payload) {
				return
			}
		case 0x9:
			r.mu.Lock()
			active := r.client == c
			r.mu.Unlock()
			if !active {
				return
			}
			c.writeFrame(0xA, payload)
		case 0x8:
			c.writeFrame(0x8, nil)
			return
		}
	}
}

// pageMessage is the part of a page message telemetry needs, its packet kept as the page wrote it
type pageMessage struct {
	T    string          `json:"t"`
	Port any             `json:"port"`
	D    json.RawMessage `json:"d"`
}

// onMessage turns one message of the page into a line for the helper, or a telemetry datagram.
// Returns false if c is no longer the active client.
func (r *ffbRelay) onMessage(c *wsConn, text []byte) bool {
	r.mu.Lock()
	if r.client != c {
		r.mu.Unlock()
		return false
	}
	r.mu.Unlock()

	var loose any
	if json.Unmarshal(text, &loose) != nil {
		return true
	}
	line, forHelper := helperLineOf(loose)
	if !forHelper {
		var m pageMessage
		if json.Unmarshal(text, &m) == nil && m.T == "tel" {
			r.sendTelemetry(c, m.Port, m.D)
		}
		return true
	}
	test := strings.HasPrefix(line, "T")
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.client != c {
		return false
	}
	if line == "Z" {
		r.testUntil = time.Time{}
		r.testAfterRelease = ""
		r.toHelperLocked("Z")
		return true
	}
	now := r.now()
	if test {
		r.testUntil = now.Add(testHold)
	} else {
		r.lastForce = now
	}
	if test && r.helper != nil && r.release == r.helper {
		r.testAfterRelease = line
		return true
	}
	r.startHelperLocked(test)
	r.toHelperLocked(line)
	return true
}

// setStatusLocked keeps the helper's status and sends it to the page
func (r *ffbRelay) setStatusLocked(s helperStatus) {
	r.status = s
	if r.client == nil {
		return
	}
	if b, err := json.Marshal(statusForPage(s)); err == nil {
		r.client.writeText(b)
	}
}

// ---- The helper

func strPtr(s string) *string { return &s }

// startHelperLocked opens the wheel: the helper starts with the first force or direction test, never before
func (r *ffbRelay) startHelperLocked(test bool) {
	if r.helper != nil || r.helperCmd == nil || r.closed || !mayStartHelper(r.now(), r.failedAt, test) {
		return
	}
	cmd, err := r.helperCmd()
	if err != nil {
		r.failedAt = r.now()
		r.logf("The force feedback helper can't start: %v", err)
		r.setStatusLocked(helperStatus{Error: strPtr("The bridge's wheel helper stopped: " + err.Error())})
		return
	}
	stdin, err1 := cmd.StdinPipe()
	stdout, err2 := cmd.StdoutPipe()
	if err := errors.Join(err1, err2); err != nil {
		r.failedAt = r.now()
		r.logf("The force feedback helper can't start: %v", err)
		return
	}
	cmd.Stderr = logWriter{r.logf}
	tree, err := startTree(cmd)
	if err != nil {
		r.failedAt = r.now()
		r.logf("The force feedback helper can't start: %v", err)
		r.setStatusLocked(helperStatus{Error: strPtr("The bridge's wheel helper stopped: " + err.Error())})
		return
	}
	h := &helperRun{cmd: cmd, tree: tree, lines: make(chan string, 256), done: make(chan struct{}), ctrlNotify: make(chan struct{}, 1)}
	r.helper = h
	r.setStatusLocked(helperStatus{Error: strPtr("Opening the wheel")})
	go func() {
		defer stdin.Close()
		writeLine := func(line string) bool {
			_, err := io.WriteString(stdin, line+"\n")
			return err == nil
		}
		for {
			h.ctrlMu.Lock()
			if h.pendingQuit {
				h.pendingQuit = false
				h.ctrlMu.Unlock()
				h.drainForces()
				writeLine("Q")
				return
			}
			if h.pendingZero {
				h.pendingZero = false
				h.ctrlMu.Unlock()
				if !writeLine("Z") {
					return
				}
				continue
			}
			h.ctrlMu.Unlock()

			select {
			case <-h.ctrlNotify:
				continue
			case <-h.done:
				return
			case line := <-h.lines:
				h.ctrlMu.Lock()
				hasCtrl := h.pendingQuit || h.pendingZero
				h.ctrlMu.Unlock()
				if hasCtrl && strings.HasPrefix(line, "F ") {
					continue
				}
				if !writeLine(line) {
					return
				}
			}
		}
	}()
	read := make(chan struct{})
	go func() {
		r.readHelper(h, stdout)
		close(read)
	}()
	go func() {
		// Wait closes the pipes: only once all the helper wrote has been read
		<-read
		err := cmd.Wait()
		close(h.done)
		tree.release()
		why := "exited (0)"
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			why = fmt.Sprintf("exited (%d)", exit.ExitCode())
		} else if err != nil {
			why = "stopped (" + err.Error() + ")"
		}
		r.helperExited(h, why)
	}()
}

// readHelper reads the helper's STATUS and LOG lines
func (r *ffbRelay) readHelper(h *helperRun, out io.Reader) {
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case strings.HasPrefix(line, "STATUS "):
			var s helperStatus
			if json.Unmarshal([]byte(line[7:]), &s) != nil {
				continue
			}
			r.mu.Lock()
			if r.helper == h {
				r.setStatusLocked(s)
			}
			r.mu.Unlock()
			if s.OK && s.Device != nil {
				r.logf("Wheel: %s", *s.Device)
			} else if s.Error != nil {
				r.logf("Wheel: %s", *s.Error)
			}
		case strings.HasPrefix(line, "LOG "):
			msg := line[4:]
			// An optional property the wheel refused (its centring spring, its gain): the wheel still takes force
			if isOptionalPropertyNote(msg) {
				r.logf("Note: %s", msg)
			} else {
				r.logf("%s", msg)
			}
		case line != "":
			r.logf("%s", line)
		}
	}
}

// helperExited lets go of the wheel after an idle stop, or waits to try again after a failure
func (r *ffbRelay) helperExited(h *helperRun, why string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.helper != h {
		return
	}
	r.helper = nil
	if r.closed {
		return
	}
	if r.release == h {
		r.release = nil
		r.setStatusLocked(r.idleStatus())
		r.logf("Let go of the wheel: no force from the page. It opens again with the next one.")
		if line := r.testAfterRelease; line != "" {
			r.testAfterRelease = ""
			r.startHelperLocked(true)
			r.toHelperLocked(line)
		}
		return
	}
	r.failedAt = r.now()
	code := codeOfStatus(r.status)
	if r.status.OK || r.status.Error == nil || *r.status.Error == "" || code == "opening" {
		r.setStatusLocked(helperStatus{Error: strPtr("The bridge's wheel helper stopped")})
	}
	r.logf("Force feedback helper %s: no force feedback for now. Telemetry still goes out; the wheel is tried again %d s from now if the game still sends force.", why, int(helperRetry/time.Second))
}

// toHelperLocked writes one line to the running helper
func (r *ffbRelay) toHelperLocked(line string) {
	if r.helper == nil {
		return
	}
	r.helper.send(line)
}

// stopHelper asks the helper to quit (it lets go of the wheel), and ends it if it hasn't a second later
func (r *ffbRelay) stopHelper(h *helperRun) {
	h.send("Q")
	go func() {
		select {
		case <-h.done:
		case <-time.After(time.Second):
			h.tree.stop(h.done)
		}
	}()
}

// tickLoop lets go of the wheel once the page has sent no force for a while
func (r *ffbRelay) tickLoop() {
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-r.stopTick:
			return
		case <-t.C:
			r.tick()
		}
	}
}

func (r *ffbRelay) tick() {
	r.mu.Lock()
	defer r.mu.Unlock()
	h := r.helper
	if h == nil || r.release == h || !shouldRelease(r.now(), r.lastForce, r.testUntil) {
		return
	}
	r.release = h
	r.stopHelper(h)
}

// logWriter passes what the helper writes to stderr to the log
type logWriter struct{ logf func(string, ...any) }

func (w logWriter) Write(p []byte) (int, error) {
	if s := strings.TrimSpace(string(p)); s != "" {
		w.logf("%s", s)
	}
	return len(p), nil
}

// ---- Telemetry out: one page packet → one UDP datagram

// telemetryHost is where telemetry goes: 127.0.0.1, or a private LAN IPv4 from FFB_TELEMETRY_HOST
func telemetryHost(raw string, logf func(string, ...any)) string {
	host, rejected := parseTelemetryHost(raw)
	if rejected {
		logf("FFB_TELEMETRY_HOST=%s is not a private LAN IPv4 address (10.x, 172.16-31.x, 192.168.x); telemetry stays on 127.0.0.1.", strings.TrimSpace(raw))
	}
	return host
}

func (r *ffbRelay) sendTelemetry(c *wsConn, port any, d json.RawMessage) {
	p, body, ok := telemetryPayloadOf(port, d)
	if !ok {
		return
	}
	r.mu.Lock()
	if r.closed || r.client != c {
		r.mu.Unlock()
		return
	}
	now := r.now()
	if !r.telLast.IsZero() {
		r.telTok = min(telRatePerS, r.telTok+now.Sub(r.telLast).Seconds()*telRatePerS)
	}
	r.telLast = now
	if r.telTok < 1 {
		r.mu.Unlock()
		return
	}
	r.telTok--
	if r.tel == nil {
		conn, err := r.listenUDP()
		if err != nil {
			logErr := !r.telOpenErrLogged
			r.telOpenErrLogged = true
			r.mu.Unlock()
			if logErr {
				r.logf("Telemetry socket: %v", err)
			}
			return
		}
		r.tel = conn
		r.telOpenErrLogged = false
	}
	conn := r.tel
	portChanged := r.telPort != p
	if portChanged {
		r.telPort = p
	}
	ip := r.telIP
	host := r.telHost
	r.mu.Unlock()
	if portChanged {
		r.logf("Telemetry → udp://%s:%d", host, p)
	}
	if _, err := conn.WriteToUDP(body, &net.UDPAddr{IP: ip, Port: p}); err != nil {
		r.mu.Lock()
		logErr := !r.closed && !r.telWriteErrLogged
		if logErr {
			r.telWriteErrLogged = true
		}
		r.mu.Unlock()
		if logErr {
			r.logf("Telemetry send to udp://%s:%d failed: %v", host, p, err)
		}
	}
}

// ---- A minimal WebSocket connection (RFC 6455): text frames in, text frames out

type wsConn struct {
	conn net.Conn
	// in is the reader the handshake left: a frame the page sent right after it may already be in it
	in *bufio.Reader
	wm sync.Mutex
}

// readFrame reads one frame from the page, which must mask it and keep it under 64 KiB
func (c *wsConn) readFrame() (byte, []byte, error) {
	var head [2]byte
	if _, err := io.ReadFull(c.in, head[:]); err != nil {
		return 0, nil, err
	}
	op := head[0] & 0x0f
	masked := head[1]&0x80 != 0
	n := uint64(head[1] & 0x7f)
	switch n {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(c.in, ext[:]); err != nil {
			return 0, nil, err
		}
		n = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(c.in, ext[:]); err != nil {
			return 0, nil, err
		}
		n = binary.BigEndian.Uint64(ext[:])
	}
	if !masked || n > 65536 {
		return 0, nil, errors.New("not a frame from a page")
	}
	var mask [4]byte
	if _, err := io.ReadFull(c.in, mask[:]); err != nil {
		return 0, nil, err
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(c.in, payload); err != nil {
		return 0, nil, err
	}
	for i := range payload {
		payload[i] ^= mask[i&3]
	}
	return op, payload, nil
}

func (c *wsConn) writeText(b []byte) error { return c.writeFrame(0x1, b) }

// writeFrame writes one unmasked frame (the server's frames are never masked)
func (c *wsConn) writeFrame(op byte, payload []byte) error {
	c.wm.Lock()
	defer c.wm.Unlock()
	head := []byte{0x80 | op}
	switch n := len(payload); {
	case n < 126:
		head = append(head, byte(n))
	case n <= 0xffff:
		head = append(head, 126, byte(n>>8), byte(n))
	default:
		return errors.New("frame too long")
	}
	c.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_, err := c.conn.Write(append(head, payload...))
	return err
}

// ---- In the app

// appAllowedOrigins are the pages the app's relay takes on top of this PC's own: the website, so someone playing on
// librecorsa.org in their usual browser gets force feedback from the app running beside it, with no setting
const appAllowedOrigins = "https://librecorsa.org,https://www.librecorsa.org"

// startFfbRelay runs the relay for the app: force feedback on Windows (helper from ffbhelper.go), telemetry
// elsewhere. FFB_ALLOW_ORIGIN and FFB_TELEMETRY_HOST work as they do for `npm run ffb`; FFB_ALLOW_ORIGIN adds to
// appAllowedOrigins.
func startFfbRelay(exeDir string, clone bool) *ffbRelay {
	logf := func(format string, args ...any) { fmt.Printf("ffb: "+format+"\n", args...) }
	helperCmd, noHelper := ffbHelperFor(exeDir, clone, logf)
	port := parseBridgePort(os.Getenv("FFB_PORT"))
	r := newFfbRelay(appAllowedOrigins+","+os.Getenv("FFB_ALLOW_ORIGIN"), os.Getenv("FFB_TELEMETRY_HOST"), helperCmd, noHelper, logf)
	r.port = port
	go r.listen(fmt.Sprintf("127.0.0.1:%d", port), 10, time.Second)
	return r
}
