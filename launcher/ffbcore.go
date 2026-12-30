package main

import (
	"bytes"
	"encoding/json"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The force-feedback bridge's rules, as `npm run ffb` has them (scripts/ffb-bridge/bridge-core.ts): which pages may
// connect, what a line from the wheel helper (FfbHelper.cs) means, the status the page is sent, and the page's
// messages as the helper's lines. ffbrelay.go runs on them. Both are tested on scripts/ffb-bridge/bridge-cases.json,
// so the two bridges answer alike.

// ffbPort is the port the game looks for the bridge on (src/lib/input/ffb-shaper.ts FFB_BRIDGE_PORT): 18500, or a test
// build's own (testbuild.go)
var ffbPort = thisEdition.ffbPort

const (
	// wheelBusyHR is HRESULT_FROM_WIN32(ERROR_BUSY): DirectInput's answer when another program holds the wheel
	wheelBusyHR = "0x800700AA"
	// otherAppHasWheel is DIERR_OTHERAPPHASPRIO, as the helper words it
	otherAppHasWheel = "another program has the wheel's force feedback"
	// wheelBusyMessage is the English line for a busy wheel, which older pages show as it is
	wheelBusyMessage = "The wheel is busy: another program holds its force feedback (another sim, the wheel's own software, or a browser " +
		"tab driving it under Force feedback → Connection → Browser connection). Close it; the bridge tries again by itself"
	telemetryOnlyMessage = "Telemetry only: no force feedback through the bridge"

	// After the helper failed, the next force opens the wheel again once this long has passed
	helperRetry = 10 * time.Second
	// No force from the page for this long and the helper is stopped, which lets go of the wheel
	helperIdle = 3 * time.Second
	// A direction test keeps the wheel open this long: the helper opens it first, then pulls for 2.3 s
	testHold = 8 * time.Second
)

// helperStatus is a STATUS line of the helper (`STATUS {json}`)
type helperStatus struct {
	OK     bool    `json:"ok"`
	Device *string `json:"device"`
	Axes   int     `json:"axes"`
	Error  *string `json:"error"`
}

// bridgeStatus is what the page is sent: the helper's status (English error for older pages), its code, and which
// bridge sent it
type bridgeStatus struct {
	Type   string  `json:"type"`
	Host   string  `json:"host"`
	OK     bool    `json:"ok"`
	Device *string `json:"device"`
	Axes   int     `json:"axes"`
	Error  *string `json:"error"`
	Code   string  `json:"code"`
}

// codeOfStatus is the code the game words a helper status by (setup.bridge in the game's messages)
func codeOfStatus(s helperStatus) string {
	if s.OK {
		return "driving"
	}
	e := ""
	if s.Error != nil {
		e = *s.Error
	}
	switch {
	case e == "":
		return "waiting"
	case strings.Contains(e, wheelBusyHR) || strings.Contains(e, otherAppHasWheel):
		return "busy"
	case e == "Opening the wheel":
		return "opening"
	case strings.HasPrefix(e, "No force-feedback wheel found") || strings.HasPrefix(e, "No force-feedback device matches"):
		return "noWheel"
	case strings.HasPrefix(e, "No device took a force-feedback effect"):
		return "refused"
	case strings.HasPrefix(e, "Lost the wheel"):
		return "lost"
	case strings.HasPrefix(e, "Telemetry only"):
		return "telemetryOnly"
	}
	return "stopped"
}

// statusForPage is the status the page is sent for a helper status: busy worded for older pages too
func statusForPage(s helperStatus) bridgeStatus {
	code := codeOfStatus(s)
	msg := s.Error
	if code == "busy" {
		busy := wheelBusyMessage
		msg = &busy
	}
	return bridgeStatus{Type: "status", Host: "launcher", OK: s.OK, Device: s.Device, Axes: s.Axes, Error: msg, Code: code}
}

// isOptionalPropertyNote reports a LOG line the helper writes when the wheel refuses an optional property (the
// centring spring, the device gain) and it carries on. Some drivers answer that with ERROR_BUSY although the wheel
// then takes force (a Simagic Alpha EVO's autocentre): a note in the log, never a busy wheel in the game.
func isOptionalPropertyNote(line string) bool {
	return strings.HasPrefix(line, "The wheel refused SetProperty(")
}

var hasScheme = regexp.MustCompile(`(?i)^[a-z][a-z0-9+.-]*://`)

// normaliseOrigin reads an origin as a browser sends it in its Origin header (scheme://host[:port], lower case,
// default port left out) from what a player may type: a trailing slash, a path, quotes, upper case, no scheme
// (https then). False when it can't be one.
func normaliseOrigin(raw string) (string, bool) {
	s := strings.TrimSpace(strings.Trim(strings.TrimSpace(raw), `"'`))
	if s == "" {
		return "", false
	}
	if !hasScheme.MatchString(s) {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return "", false
	}
	port := u.Port()
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" {
		return scheme + "://" + host + ":" + port, true
	}
	return scheme + "://" + host, true
}

var originSeparators = regexp.MustCompile(`[,;\s]+`)

// parseAllowedOrigins reads FFB_ALLOW_ORIGIN (commas, semicolons or spaces between origins): the origins, and what
// could not be read as one
func parseAllowedOrigins(raw string) (origins, rejected []string) {
	origins, rejected = []string{}, []string{}
	for _, part := range originSeparators.Split(raw, -1) {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if o, ok := normaliseOrigin(part); !ok {
			rejected = append(rejected, part)
		} else if !slices.Contains(origins, o) {
			origins = append(origins, o)
		}
	}
	return origins, rejected
}

// originAllowed reports whether a page of origin may connect: one served from this PC, or one of allowed
func originAllowed(origin string, allowed []string) bool {
	if origin == "" {
		return false
	}
	o, ok := normaliseOrigin(origin)
	if !ok {
		return false
	}
	if slices.Contains(allowed, o) {
		return true
	}
	u, err := url.Parse(o)
	if err != nil {
		return false
	}
	switch u.Hostname() {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}

// describeAllowed names the pages the bridge takes, for its log
func describeAllowed(allowed []string) string {
	return strings.Join(append([]string{"pages on this PC (localhost, 127.0.0.1)"}, allowed...), ", ")
}

// fixed writes v with n decimals as JavaScript's toFixed does for the values the page sends (-0 as 0)
func fixed(v float64, n int) string {
	if v == 0 {
		v = 0
	}
	return strconv.FormatFloat(v, 'f', n, 64)
}

// helperLineOf turns one message from the page (JSON decoded loosely: a field of the wrong type reads as 0, as the
// Node bridge reads it) into a line for the helper; false when it isn't one for the helper
func helperLineOf(msg any) (string, bool) {
	m, ok := msg.(map[string]any)
	if !ok {
		return "", false
	}
	num := func(v any) float64 {
		f, ok := v.(float64)
		if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0
		}
		return f
	}
	switch m["t"] {
	case "f":
		var b strings.Builder
		b.WriteString("F " + fixed(num(m["f"]), 4) + " " + fixed(num(m["k"]), 3) + " " + fixed(num(m["a"]), 3))
		if s, ok := m["s"].([]any); ok {
			for i, v := range s {
				if i == 16 {
					break
				}
				b.WriteString(" " + fixed(num(v), 4))
			}
		}
		return b.String(), true
	case "test":
		if m["inv"] == true {
			return "T -1", true
		}
		return "T 1", true
	case "z":
		return "Z", true
	}
	return "", false
}

// mayStartHelper: a force waits helperRetry after a failure, so a busy wheel isn't hammered, but Test direction tries
// at once (the player has just closed the other program)
func mayStartHelper(now, failedAt time.Time, test bool) bool {
	return test || failedAt.IsZero() || now.Sub(failedAt) >= helperRetry
}

// shouldRelease: a running helper lets go of the wheel after helperIdle without force, unless a direction test holds it
func shouldRelease(now, lastForce, testHoldUntil time.Time) bool {
	return now.Sub(lastForce) >= helperIdle && !now.Before(testHoldUntil)
}

// ---- Shared relay contracts (port, telemetry host/payload, HTTP status)

const (
	telMaxBytes = 8 * 1024
	telRatePerS = 120
)

// bridgeHTTPStatus is the JSON body HTTP GET / returns: identical shape across the desktop relay and Node bridge
type bridgeHTTPStatus struct {
	Bridge string  `json:"bridge"`
	Host   string  `json:"host"`
	Port   int     `json:"port"`
	OK     bool    `json:"ok"`
	Device *string `json:"device"`
	Axes   int     `json:"axes"`
	Error  *string `json:"error"`
	Code   string  `json:"code"`
}

// httpStatusOf builds the unified HTTP GET / status payload for either relay
func httpStatusOf(host string, port int, s helperStatus) bridgeHTTPStatus {
	st := statusForPage(s)
	return bridgeHTTPStatus{
		Bridge: "librecorsa-ffb",
		Host:   host,
		Port:   port,
		OK:     st.OK,
		Device: st.Device,
		Axes:   st.Axes,
		Error:  st.Error,
		Code:   st.Code,
	}
}

// parseBridgePort reads FFB_PORT (strict decimal integer in 1..65535), falling back to ffbPort when unset or invalid
func parseBridgePort(raw string) int {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ffbPort
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return ffbPort
		}
	}
	p, err := strconv.Atoi(s)
	if err != nil || p < 1 || p > 65535 {
		return ffbPort
	}
	return p
}

var strictIPv4 = regexp.MustCompile(`^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$`)

// parseTelemetryHost parses FFB_TELEMETRY_HOST: 127.0.0.1 when empty, or a canonical private LAN IPv4 address
// (10.x, 127.x, 172.16-31.x, 192.168.x) without leading-zero octets; anything else is rejected and falls back to 127.0.0.1.
func parseTelemetryHost(raw string) (host string, rejected bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "127.0.0.1", false
	}
	if m := strictIPv4.FindStringSubmatch(s); m != nil {
		n := make([]int, 4)
		ok := true
		for i := range n {
			n[i], _ = strconv.Atoi(m[i+1])
			ok = ok && n[i] <= 255
		}
		a, b := n[0], n[1]
		if ok && (a == 10 || a == 127 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168)) {
			return s, false
		}
	}
	return "127.0.0.1", true
}

// validTelemetryPort reports whether port is a valid unprivileged UDP telemetry port (integer 1024..65535)
func validTelemetryPort(port any) (int, bool) {
	p, ok := port.(float64)
	if !ok || math.IsNaN(p) || math.IsInf(p, 0) || p < 1024 || p > 65535 || p != math.Trunc(p) {
		return 0, false
	}
	return int(p), true
}

// telemetryPayloadOf validates a telemetry message's destination port and JSON object payload within telMaxBytes
func telemetryPayloadOf(port any, d json.RawMessage) (int, []byte, bool) {
	p, ok := validTelemetryPort(port)
	if !ok {
		return 0, nil, false
	}
	body := bytes.TrimSpace(d)
	if len(body) == 0 || body[0] != '{' || len(body) > telMaxBytes || !json.Valid(body) {
		return 0, nil, false
	}
	return p, body, true
}
