package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeFfbHelperEnv makes the test binary stand in for FfbHelper.exe (TestMain): "ok" opens a Simagic Alpha EVO that
// refuses its autocentre property with ERROR_BUSY and takes force, saying each line it gets; "busy" finds the wheel
// held by another program and quits
const fakeFfbHelperEnv = "LIBRECORSA_FAKE_FFB_HELPER"

func fakeFfbHelper(scenario string) int {
	switch scenario {
	case "busy":
		fmt.Println(`STATUS {"ok":false,"device":"X","axes":0,"error":"No device took a force-feedback effect (X: Acquire failed (0x800700AA))."}`)
		return 1
	case "ok":
		fmt.Println("LOG The wheel refused SetProperty(autocentre) (0x800700AA); carrying on. If the rim pulls to the centre by itself, turn the centring spring off in the wheel's own software")
		fmt.Println(`STATUS {"ok":true,"device":"SIMAGIC Alpha EVO Wheelbase","axes":1,"error":null}`)
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			fmt.Println("LOG got " + sc.Text())
			if sc.Text() == "Q" {
				return 0
			}
		}
		return 0
	case "slow":
		// Simulates a helper slow to open the wheel so stdin lines queue up before it starts reading
		fmt.Println(`STATUS {"ok":true,"device":"Slow Wheel","axes":1,"error":null}`)
		time.Sleep(150 * time.Millisecond)
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			fmt.Println("LOG got " + sc.Text())
			if sc.Text() == "Q" {
				return 0
			}
		}
		return 0
	}
	return 2
}

// The cases the Node bridge is checked on too (scripts/verify/verify-ffb-bridge.ts)
func TestFfbSharedCases(t *testing.T) {
	b, err := os.ReadFile("../scripts/ffb-bridge/bridge-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Origins []struct {
			Raw  string  `json:"raw"`
			Want *string `json:"want"`
		} `json:"origins"`
		AllowList []struct {
			Raw      string   `json:"raw"`
			Origins  []string `json:"origins"`
			Rejected []string `json:"rejected"`
		} `json:"allowList"`
		Allowed []struct {
			Allow, Origin string
			Want          bool
		} `json:"allowed"`
		Codes []struct {
			Status      helperStatus `json:"status"`
			Code        string       `json:"code"`
			BusyWording bool         `json:"busyWording"`
		} `json:"codes"`
		Notes []struct {
			Line     string `json:"line"`
			Optional bool   `json:"optional"`
		} `json:"notes"`
		Lines []struct {
			Msg  any     `json:"msg"`
			Line *string `json:"line"`
		} `json:"lines"`
		TelemetryHosts []struct {
			Raw      string `json:"raw"`
			Host     string `json:"host"`
			Rejected bool   `json:"rejected"`
		} `json:"telemetryHosts"`
		BridgePorts []struct {
			Raw  string `json:"raw"`
			Want int    `json:"want"`
		} `json:"bridgePorts"`
		TelemetryPayloads []struct {
			Port  any             `json:"port"`
			D     json.RawMessage `json:"d"`
			Valid bool            `json:"valid"`
		} `json:"telemetryPayloads"`
		HTTPStatus []struct {
			Host   string           `json:"host"`
			Port   int              `json:"port"`
			Status helperStatus     `json:"status"`
			Want   bridgeHTTPStatus `json:"want"`
		} `json:"httpStatus"`
	}
	if err := json.Unmarshal(b, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases.Origins {
		got, ok := normaliseOrigin(c.Raw)
		if (c.Want == nil) == ok || (ok && got != *c.Want) {
			t.Errorf("normaliseOrigin(%q) = %q, %v", c.Raw, got, ok)
		}
	}
	for _, c := range cases.AllowList {
		o, r := parseAllowedOrigins(c.Raw)
		if fmt.Sprint(o) != fmt.Sprint(c.Origins) || fmt.Sprint(r) != fmt.Sprint(c.Rejected) {
			t.Errorf("parseAllowedOrigins(%q) = %v, %v", c.Raw, o, r)
		}
	}
	for _, c := range cases.Allowed {
		allowed, _ := parseAllowedOrigins(c.Allow)
		if originAllowed(c.Origin, allowed) != c.Want {
			t.Errorf("originAllowed(%q) with %q: want %v", c.Origin, c.Allow, c.Want)
		}
	}
	for _, c := range cases.Codes {
		s := statusForPage(c.Status)
		if s.Code != c.Code || s.Host != "launcher" || s.Type != "status" {
			t.Errorf("%v: %+v, want code %s", c.Status.Error, s, c.Code)
		}
		want := c.Status.Error
		if c.BusyWording {
			want = strPtr(wheelBusyMessage)
		}
		if (want == nil) != (s.Error == nil) || (want != nil && *want != *s.Error) {
			t.Errorf("%v: error sent %v", c.Status.Error, s.Error)
		}
	}
	for _, c := range cases.Notes {
		if isOptionalPropertyNote(c.Line) != c.Optional {
			t.Errorf("isOptionalPropertyNote(%q) != %v", c.Line, c.Optional)
		}
	}
	for _, c := range cases.Lines {
		got, ok := helperLineOf(c.Msg)
		if (c.Line == nil) == ok || (ok && got != *c.Line) {
			t.Errorf("helperLineOf(%v) = %q, %v", c.Msg, got, ok)
		}
	}
	for _, c := range cases.TelemetryHosts {
		host, rejected := parseTelemetryHost(c.Raw)
		if host != c.Host || rejected != c.Rejected {
			t.Errorf("parseTelemetryHost(%q) = (%q, %v), want (%q, %v)", c.Raw, host, rejected, c.Host, c.Rejected)
		}
	}
	for _, c := range cases.BridgePorts {
		if got := parseBridgePort(c.Raw); got != c.Want {
			t.Errorf("parseBridgePort(%q) = %d, want %d", c.Raw, got, c.Want)
		}
	}
	for _, c := range cases.TelemetryPayloads {
		_, _, ok := telemetryPayloadOf(c.Port, c.D)
		if ok != c.Valid {
			t.Errorf("telemetryPayloadOf(%v, %s) = %v, want %v", c.Port, string(c.D), ok, c.Valid)
		}
	}
	// Oversized payload (> 8 KiB) is rejected
	oversize := json.RawMessage(`{"pad":"` + strings.Repeat("x", telMaxBytes) + `"}`)
	if _, _, ok := telemetryPayloadOf(float64(20777), oversize); ok {
		t.Error("oversized telemetry payload should be rejected")
	}
	for _, c := range cases.HTTPStatus {
		got := httpStatusOf(c.Host, c.Port, c.Status)
		if !reflect.DeepEqual(got, c.Want) {
			t.Errorf("httpStatusOf(%q, %d, %+v) = %+v, want %+v", c.Host, c.Port, c.Status, got, c.Want)
		}
	}
}

// ---- The relay, served on a free port with a stand-in helper

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type logBook struct {
	mu    sync.Mutex
	lines []string
}

func (l *logBook) logf(format string, args ...any) {
	l.mu.Lock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
	l.mu.Unlock()
}

func (l *logBook) has(part string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, s := range l.lines {
		if strings.Contains(s, part) {
			return true
		}
	}
	return false
}

func (l *logBook) waitFor(t *testing.T, part string) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if l.has(part) {
			return
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	t.Fatalf("log never said %q:\n%s", part, strings.Join(l.lines, "\n"))
}

type relayRig struct {
	r      *ffbRelay
	addr   string
	log    *logBook
	clock  *fakeClock
	starts atomic.Int32
}

// newRelayRig serves a relay with the stand-in helper in `scenario` ("" for none: telemetry only)
func newRelayRig(t *testing.T, allow, scenario string) *relayRig {
	rig := &relayRig{log: &logBook{}, clock: &fakeClock{t: time.Unix(5000, 0)}}
	var cmd func() (*exec.Cmd, error)
	var none *helperStatus
	if scenario == "" {
		none = &helperStatus{Error: strPtr(telemetryOnlyMessage)}
	} else {
		cmd = func() (*exec.Cmd, error) {
			rig.starts.Add(1)
			c := exec.Command(os.Args[0])
			c.Env = append(os.Environ(), fakeFfbHelperEnv+"="+scenario)
			return c, nil
		}
	}
	rig.r = newFfbRelay(allow, "", cmd, none, rig.log.logf)
	rig.r.now = rig.clock.now
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	rig.addr = ln.Addr().String()
	go rig.r.serve(ln)
	t.Cleanup(rig.r.close)
	for !rig.r.running() {
		time.Sleep(5 * time.Millisecond)
	}
	return rig
}

// testPage is the game's side of the socket
type testPage struct {
	conn net.Conn
	in   *bufio.Reader
}

// maskedFrame is a text frame as a browser sends it
func maskedFrame(text string) []byte {
	p := []byte(text)
	head := []byte{0x81}
	if len(p) < 126 {
		head = append(head, 0x80|byte(len(p)))
	} else {
		head = append(head, 0x80|126, byte(len(p)>>8), byte(len(p)))
	}
	mask := []byte{1, 2, 3, 4}
	out := append(head, mask...)
	for i, b := range p {
		out = append(out, b^mask[i&3])
	}
	return out
}

// openPage connects from origin; extra goes out in the same write as the handshake
func openPage(t *testing.T, addr, origin string, extra []byte) (*testPage, int) {
	t.Helper()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	req := "GET / HTTP/1.1\r\nHost: " + addr + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
	if origin != "" {
		req += "Origin: " + origin + "\r\n"
	}
	if _, err := conn.Write(append([]byte(req+"\r\n"), extra...)); err != nil {
		t.Fatal(err)
	}
	in := bufio.NewReader(conn)
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	res, err := http.ReadResponse(in, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusSwitchingProtocols {
		res.Body.Close()
		return nil, res.StatusCode
	}
	if res.Header.Get("Sec-WebSocket-Accept") != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Errorf("accept = %q", res.Header.Get("Sec-WebSocket-Accept"))
	}
	return &testPage{conn: conn, in: in}, res.StatusCode
}

func (p *testPage) send(t *testing.T, text string) {
	t.Helper()
	if _, err := p.conn.Write(maskedFrame(text)); err != nil {
		t.Fatal(err)
	}
}

// next reads the relay's next text frame as JSON
func (p *testPage) next(t *testing.T) map[string]any {
	t.Helper()
	for {
		p.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		var head [2]byte
		if _, err := ioReadFull(p.in, head[:]); err != nil {
			t.Fatalf("reading the relay: %v", err)
		}
		n := int(head[1] & 0x7f)
		if n == 126 {
			var ext [2]byte
			ioReadFull(p.in, ext[:])
			n = int(binary.BigEndian.Uint16(ext[:]))
		}
		payload := make([]byte, n)
		ioReadFull(p.in, payload)
		if head[0]&0x0f != 0x1 {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal(payload, &m); err != nil {
			t.Fatalf("frame %q: %v", payload, err)
		}
		return m
	}
}

// waitCode reads statuses until one has code
func (p *testPage) waitCode(t *testing.T, code string) map[string]any {
	t.Helper()
	for {
		m := p.next(t)
		if m["type"] == "status" && m["code"] == code {
			return m
		}
	}
}

func ioReadFull(r *bufio.Reader, b []byte) (int, error) {
	n := 0
	for n < len(b) {
		k, err := r.Read(b[n:])
		n += k
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

func TestFfbRelayOrigins(t *testing.T) {
	rig := newRelayRig(t, "https://librecorsa.org/", "")
	if !rig.log.has("Pages it takes: pages on this PC (localhost, 127.0.0.1), https://librecorsa.org.") {
		t.Errorf("start log: %v", rig.log.lines)
	}
	if _, status := openPage(t, rig.addr, "https://evil.example", nil); status != http.StatusForbidden {
		t.Errorf("another site: %d", status)
	}
	rig.log.waitFor(t, "FFB_ALLOW_ORIGIN=https://evil.example")
	if _, status := openPage(t, rig.addr, "", nil); status != http.StatusForbidden {
		t.Errorf("no origin: %d", status)
	}
	for _, origin := range []string{"https://librecorsa.org", "http://127.0.0.1:47826"} {
		page, status := openPage(t, rig.addr, origin, nil)
		if status != http.StatusSwitchingProtocols {
			t.Fatalf("%s: %d", origin, status)
		}
		first := page.next(t)
		if first["type"] != "status" || first["host"] != "launcher" || first["code"] != "telemetryOnly" {
			t.Errorf("%s: first frame %v", origin, first)
		}
	}
}

// A Simagic Alpha EVO refuses its autocentre property with ERROR_BUSY and still takes force: the page sees it driven,
// never busy, and ABS reaches the helper
func TestFfbRelayDrivesWheel(t *testing.T) {
	rig := newRelayRig(t, "", "ok")
	page, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", nil)
	if m := page.next(t); m["code"] != "waiting" || m["error"] != nil {
		t.Fatalf("before force: %v", m)
	}
	page.send(t, `{"t":"f","f":0.5,"k":0,"a":0.4,"s":[0.25,-0.5]}`)
	page.waitCode(t, "opening")
	m := page.waitCode(t, "driving")
	if m["device"] != "SIMAGIC Alpha EVO Wheelbase" || m["error"] != nil {
		t.Errorf("driving: %v", m)
	}
	rig.log.waitFor(t, "Note: The wheel refused SetProperty(autocentre) (0x800700AA)")
	rig.log.waitFor(t, "got F 0.5000 0.000 0.400 0.2500 -0.5000")
	page.send(t, `{"t":"test","inv":true}`)
	rig.log.waitFor(t, "got T -1")
	if rig.log.has(wheelBusyMessage) {
		t.Error("the autocentre note was taken for a busy wheel")
	}
	// The page goes: the helper is told to zero the force
	page.conn.Close()
	rig.log.waitFor(t, "got Z")
}

// Another program holds the wheel: busy, worded with the real menu path; a force waits out the retry, a test doesn't
func TestFfbRelayBusyWheel(t *testing.T) {
	rig := newRelayRig(t, "", "busy")
	page, _ := openPage(t, rig.addr, "http://localhost:3000", nil)
	page.next(t)
	page.send(t, `{"t":"f","f":0.1}`)
	m := page.waitCode(t, "busy")
	if m["error"] != wheelBusyMessage || strings.Contains(wheelBusyMessage, "--telemetry-only") {
		t.Errorf("busy: %v", m)
	}
	rig.log.waitFor(t, "Force feedback helper exited (1)")
	page.send(t, `{"t":"f","f":0.1}`)
	time.Sleep(100 * time.Millisecond)
	if n := rig.starts.Load(); n != 1 {
		t.Errorf("a force right after the failure started the helper again (%d starts)", n)
	}
	page.send(t, `{"t":"test"}`)
	page.waitCode(t, "opening")
	if n := rig.starts.Load(); n != 2 {
		t.Errorf("Test direction didn't try again (%d starts)", n)
	}
}

// No force for helperIdle: the wheel is let go, unless a direction test holds it
func TestFfbRelayLetsGo(t *testing.T) {
	rig := newRelayRig(t, "", "ok")
	page, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", nil)
	page.next(t)
	page.send(t, `{"t":"test"}`)
	page.waitCode(t, "driving")
	rig.clock.add(helperIdle + time.Second)
	rig.r.tick()
	time.Sleep(100 * time.Millisecond)
	if rig.log.has("got Q") {
		t.Fatal("let go of the wheel mid-test")
	}
	rig.clock.add(testHold)
	rig.r.tick()
	rig.log.waitFor(t, "got Q")
	page.waitCode(t, "waiting")
	rig.log.waitFor(t, "Let go of the wheel")
	// The next force opens it again
	page.send(t, `{"t":"f","f":0.2}`)
	page.waitCode(t, "driving")
	if n := rig.starts.Load(); n != 2 {
		t.Errorf("%d starts", n)
	}
}

// One sim at a time: a new tab takes over, zeroes the wheel immediately, tells the old tab, and drops stale frames
func TestFfbRelayReplaced(t *testing.T) {
	rig := newRelayRig(t, "", "ok")
	first, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", nil)
	first.next(t)
	first.send(t, `{"t":"f","f":0.4}`)
	first.waitCode(t, "driving")
	rig.log.waitFor(t, "got F 0.4000")

	second, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", nil)
	second.next(t)
	if m := first.next(t); m["type"] != "replaced" {
		t.Errorf("first tab got %v", m)
	}
	// Takeover immediately zeroes the wheel
	rig.log.waitFor(t, "got Z")
	// Any late frame sent on the replaced connection must not reach the helper
	_, _ = first.conn.Write(maskedFrame(`{"t":"f","f":0.99}`))
	time.Sleep(80 * time.Millisecond)
	if rig.log.has("got F 0.9900") {
		t.Fatal("stale frame from replaced tab reached the helper")
	}
}

// Explicit { t: "z" } forwards Z to a running helper without starting a new one or resetting lastForce
func TestFfbRelayZeroCutoff(t *testing.T) {
	rig := newRelayRig(t, "", "ok")
	page, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", nil)
	page.next(t)
	// Sending { t: "z" } while idle must not start the helper
	page.send(t, `{"t":"z"}`)
	time.Sleep(80 * time.Millisecond)
	if n := rig.starts.Load(); n != 0 {
		t.Fatalf("zero cutoff started helper when idle (%d starts)", n)
	}
	// Start driving, then pause with { t: "z" }: Z is forwarded and wheel releases after helperIdle
	page.send(t, `{"t":"f","f":0.5}`)
	page.waitCode(t, "driving")
	rig.log.waitFor(t, "got F 0.5000")
	rig.clock.add(helperIdle - 500*time.Millisecond)
	page.send(t, `{"t":"z"}`)
	rig.log.waitFor(t, "got Z")
	// Advancing the remaining 500ms must release the wheel (lastForce was NOT reset by { t: "z" })
	rig.clock.add(500 * time.Millisecond)
	rig.r.tick()
	rig.log.waitFor(t, "got Q")
	page.waitCode(t, "waiting")
}

// Filling the 256-slot lines channel still delivers priority Z and Q without silent drops
func TestFfbRelayPriorityControlUnderBackpressure(t *testing.T) {
	rig := newRelayRig(t, "", "slow")
	page, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", nil)
	page.next(t)
	// Trigger helper start, then flood >256 force lines directly onto the helper queue while it is sleeping
	page.send(t, `{"t":"f","f":0.1}`)
	page.waitCode(t, "driving")
	rig.r.mu.Lock()
	h := rig.r.helper
	rig.r.mu.Unlock()
	if h == nil {
		t.Fatal("helper not running")
	}
	for i := 0; i < 400; i++ {
		h.send("F 0.5000 0.000 0.000")
	}
	h.send("Z")
	rig.log.waitFor(t, "got Z")
	for i := 0; i < 400; i++ {
		h.send("F 0.6000 0.000 0.000")
	}
	rig.r.stopHelper(h)
	rig.log.waitFor(t, "got Q")
	select {
	case <-h.done:
	case <-time.After(3 * time.Second):
		t.Fatal("helper did not exit after Q under backpressure")
	}
}

// Telemetry goes out as the page wrote it, even when its first packet comes in the handshake's own packet
func TestFfbRelayTelemetry(t *testing.T) {
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	port := udp.LocalAddr().(*net.UDPAddr).Port
	if port < 1024 {
		t.Skip("no unprivileged UDP port")
	}
	rig := newRelayRig(t, "", "")
	packet := `{"speed":51.5,"gear":3,"abs":true}`
	page, _ := openPage(t, rig.addr, "http://127.0.0.1:47826", maskedFrame(fmt.Sprintf(`{"t":"tel","port":%d,"d":%s}`, port, packet)))
	page.next(t)
	udp.SetReadDeadline(time.Now().Add(5 * time.Second))
	buf := make([]byte, 2048)
	n, _, err := udp.ReadFromUDP(buf)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(buf[:n], []byte(packet)) {
		t.Errorf("datagram %q, want %q", buf[:n], packet)
	}
	// A privileged port, or a packet that isn't an object, goes nowhere
	page.send(t, `{"t":"tel","port":80,"d":{}}`)
	page.send(t, fmt.Sprintf(`{"t":"tel","port":%d,"d":[1]}`, port))
	udp.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if n, _, err := udp.ReadFromUDP(buf); err == nil {
		t.Errorf("unexpected datagram %q", buf[:n])
	}
}

func TestTelemetryHost(t *testing.T) {
	quiet := func(string, ...any) {}
	for raw, want := range map[string]string{
		"":                "127.0.0.1",
		"192.168.1.30":    "192.168.1.30",
		"10.0.0.2":        "10.0.0.2",
		"172.20.0.1":      "172.20.0.1",
		"192.168.001.010": "127.0.0.1",
		"10.00.0.1":       "127.0.0.1",
		"8.8.8.8":         "127.0.0.1",
		"example.com":     "127.0.0.1",
		"192.168.1.300":   "127.0.0.1",
	} {
		if got := telemetryHost(raw, quiet); got != want {
			t.Errorf("telemetryHost(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestFfbRelayTelemetryCloseRace(t *testing.T) {
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	port := float64(udp.LocalAddr().(*net.UDPAddr).Port)
	if port < 1024 {
		t.Skip("no unprivileged UDP port")
	}
	log := &logBook{}
	r := newFfbRelay("", "", nil, &helperStatus{Error: strPtr(telemetryOnlyMessage)}, log.logf)
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 100 {
				r.sendTelemetry(nil, port, json.RawMessage(`{"v":1,"speedKmh":120}`))
			}
		}()
	}
	time.Sleep(time.Millisecond)
	r.close()
	wg.Wait()
	// Sending after close must be a safe no-op and must not reopen r.tel
	r.sendTelemetry(nil, port, json.RawMessage(`{"v":1,"speedKmh":130}`))
	r.mu.Lock()
	tel := r.tel
	r.mu.Unlock()
	if tel != nil {
		t.Error("sendTelemetry reopened UDP socket after close")
	}
}

func TestFfbRelayTelemetryErrorsAndPortLog(t *testing.T) {
	// 1. ListenUDP failure logged once (not flooded)
	log := &logBook{}
	r := newFfbRelay("", "192.168.001.010", nil, nil, log.logf)
	if r.telHost != "127.0.0.1" || r.telIP == nil || !r.telIP.Equal(net.IPv4(127, 0, 0, 1)) {
		t.Fatalf("pre-parsed telIP = %v (%q), want 127.0.0.1", r.telIP, r.telHost)
	}
	r.listenUDP = func() (*net.UDPConn, error) {
		return nil, errors.New("udp open failed")
	}
	for range 5 {
		r.sendTelemetry(nil, float64(20777), json.RawMessage(`{"v":1}`))
	}
	openErrs := 0
	log.mu.Lock()
	for _, l := range log.lines {
		if strings.Contains(l, "Telemetry socket: udp open failed") {
			openErrs++
		}
	}
	log.mu.Unlock()
	if openErrs != 1 {
		t.Errorf("open errors logged %d times, want 1", openErrs)
	}

	// 2. Port change logged on initial send and each port change; WriteToUDP failure logged once
	log2 := &logBook{}
	r2 := newFfbRelay("", "", nil, nil, log2.logf)
	defer r2.close()
	r2.sendTelemetry(nil, float64(20777), json.RawMessage(`{"v":1}`))
	r2.sendTelemetry(nil, float64(20777), json.RawMessage(`{"v":1}`))
	r2.sendTelemetry(nil, float64(20778), json.RawMessage(`{"v":1}`))
	r2.sendTelemetry(nil, float64(20778), json.RawMessage(`{"v":1}`))
	p1Count, p2Count := 0, 0
	log2.mu.Lock()
	for _, l := range log2.lines {
		if strings.Contains(l, "Telemetry → udp://127.0.0.1:20777") {
			p1Count++
		}
		if strings.Contains(l, "Telemetry → udp://127.0.0.1:20778") {
			p2Count++
		}
	}
	log2.mu.Unlock()
	if p1Count != 1 || p2Count != 1 {
		t.Errorf("port logs: 20777=%d, 20778=%d, want 1 each", p1Count, p2Count)
	}

	// Close underlying UDPConn without closing relay to trigger WriteToUDP failure
	r2.mu.Lock()
	r2.tel.Close()
	r2.mu.Unlock()
	for range 5 {
		r2.sendTelemetry(nil, float64(20778), json.RawMessage(`{"v":1}`))
	}
	writeErrs := 0
	log2.mu.Lock()
	for _, l := range log2.lines {
		if strings.Contains(l, "Telemetry send to udp://127.0.0.1:20778 failed:") {
			writeErrs++
		}
	}
	log2.mu.Unlock()
	if writeErrs != 1 {
		t.Errorf("write errors logged %d times, want 1", writeErrs)
	}
}

func TestFfbRelayHTTPStatusAndPort(t *testing.T) {
	rig := newRelayRig(t, "", "")
	res, err := http.Get("http://" + rig.addr + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var got bridgeHTTPStatus
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	_, portStr, _ := net.SplitHostPort(rig.addr)
	var wantPort int
	fmt.Sscanf(portStr, "%d", &wantPort)
	if got.Bridge != "librecorsa-ffb" || got.Host != "launcher" || got.Port != wantPort || got.Code != "telemetryOnly" || got.OK {
		t.Errorf("HTTP GET / = %+v, want bridge=librecorsa-ffb host=launcher port=%d code=telemetryOnly", got, wantPort)
	}

	// Honor FFB_PORT when valid, fall back to 18500 when invalid
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	freePort := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	t.Setenv("FFB_PORT", fmt.Sprintf("%d", freePort))
	r := startFfbRelay(t.TempDir(), false)
	defer r.close()
	for deadline := time.Now().Add(3 * time.Second); !r.running() && time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
	}
	if !r.running() {
		t.Fatalf("startFfbRelay did not bind FFB_PORT=%d", freePort)
	}
	res2, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/", freePort))
	if err != nil {
		t.Fatal(err)
	}
	defer res2.Body.Close()
	var got2 bridgeHTTPStatus
	if err := json.NewDecoder(res2.Body).Decode(&got2); err != nil {
		t.Fatal(err)
	}
	if got2.Port != freePort || got2.Host != "launcher" || got2.Bridge != "librecorsa-ffb" {
		t.Errorf("FFB_PORT HTTP status = %+v, want port %d", got2, freePort)
	}
}

// A release's built helper first, else its source; in a clone the repository's source
func TestFfbHelperFiles(t *testing.T) {
	dir := t.TempDir()
	if exe, src := ffbHelperFiles(dir, false); exe != "" || src != "" {
		t.Errorf("empty release: %q %q", exe, src)
	}
	os.Mkdir(dir+"/ffb", 0o755)
	os.WriteFile(dir+"/ffb/FfbHelper.cs", []byte("class P {}"), 0o644)
	if exe, src := ffbHelperFiles(dir, false); exe != "" || !strings.HasSuffix(src, "FfbHelper.cs") {
		t.Errorf("source only: %q %q", exe, src)
	}
	os.WriteFile(dir+"/ffb/FfbHelper.exe", []byte("MZ"), 0o644)
	if exe, _ := ffbHelperFiles(dir, false); !strings.HasSuffix(exe, "FfbHelper.exe") {
		t.Errorf("built: %q", exe)
	}
	if _, src := ffbHelperFiles("", true); !strings.HasSuffix(src, "scripts/ffb-bridge/FfbHelper.cs") && !strings.HasSuffix(src, `scripts\ffb-bridge\FfbHelper.cs`) {
		t.Errorf("clone: %q", src)
	}
	if findCsc(dir) != "" {
		t.Error("csc found in an empty folder")
	}
}

