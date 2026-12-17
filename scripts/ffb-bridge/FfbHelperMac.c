// FfbHelperMac: constant-force driver behind the sim's wheel force feedback on macOS (Logitech RS50 / G PRO).
//
// The macOS counterpart of FfbHelper.cs, with the same stdin / stdout protocol: scripts/ffb-bridge/ffb-bridge.ts
// receives the sim's steering torque over a localhost WebSocket and pipes it here. macOS has no DirectInput, and
// these direct-drive bases are not HID PID devices, so this program writes the base's own force stream: 64-byte
// report 0x01 packets of type 0x01 on its third HID interface (vendor usage page 0xFFFD, interrupt endpoint 0x03),
// bytes 6-7 the motor torque target as offset binary (0x0000 full left, 0x8000 none, 0xFFFF full right) and
// bytes 8-9 a copy of it, byte 5 a one-byte rolling sequence, the rest zero.
//
// That is the constant-force ("KF") path the Linux driver drives these bases with (mescon's
// logitech-trueforce-linux-driver: docs/PROTOCOL_SPECIFICATION.md section 4, hidpp_dd_ff_send_force): no session
// preamble, one packet a millisecond while force is wanted (the base unwinds a held force when the host goes
// quiet), and on the way out a 0x04 (stop / clear) then 0x03 (arm) packet, then silence, as every clean Windows
// session ends. Left out on purpose:
// - the TrueForce init (68 packets sent twice): plain force does not need it, and a TrueForce session that ends
//   without its teardown can leave the base needing a power cycle;
// - the operating range (type 0x0e): the base keeps the rotation set on it or in G HUB.
//
// Built by the bridge with the Xcode command line tools (xcode-select --install):
//   clang -O2 -Wall scripts/ffb-bridge/FfbHelperMac.c -o scripts/ffb-bridge/bin/FfbHelperMac \
//     -framework IOKit -framework CoreFoundation
//
// Usage:  FfbHelperMac [--max 0..1] [--rate <Hz>] [--dry-run]
//   --max      cap on the output, a fraction of the strength set on the base (default 0.25)
//   --rate     packets per second, 250..1000 (default 1000, what games and the Linux driver send)
//   --dry-run  no wheel: run the pipeline and log what would be sent
// Other FfbHelper.cs options (--device, --direction) are accepted and ignored.
//
// stdin (one line per sim frame, from the bridge):
//   F <force> <kerb> <abs> [subframes…]  force -1..1 (+ = turn the rim right), kerb / ABS vibration levels 0..1
//   T [sign]                             direction test: pulls right for a second, then left (sign -1: the other way)
//   Z                                    zero now (the sim paused, stopped, or disconnected)
//   Q                                    quit
// stdout:
//   STATUS {json}   {"ok":true,"device":"...","axes":1} / {"ok":false,"device":null,"axes":0,"error":"..."}
//   LOG <text>
//
// Polarity: + force is sent above 0x8000, which the Linux driver's spec calls "right". Unverified on a base from
// here: Settings → Force feedback → Test direction shows which way it pulls, and Invert turns it round.
//
// Safety: the force fades to zero when no F line arrives for WATCHDOG_MS (tab hidden, sim paused or crashed), is
// capped at --max and slew-limited. On Q, end of input (the bridge exited), Ctrl+C, SIGTERM or SIGHUP the base gets
// neutral force and the stop pair before the interface is closed.

#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/hid/IOHIDDevice.h>
#include <IOKit/hid/IOHIDKeys.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

// ---- Wire protocol (mescon PROTOCOL_SPECIFICATION.md section 4, TRUEFORCE_PROTOCOL.md)

#define LOGITECH_VID 0x046D
#define FORCE_USAGE_PAGE 0xFFFD
#define REPORT_ID 0x01
#define REPORT_LEN 64
#define CMD_STREAM 0x01
#define CMD_START 0x03
#define CMD_STOP 0x04
#define FORCE_NEUTRAL 0x8000

/** The bases the Linux driver drives this way (HIDPP_QUIRK_DD_FFB), in the order they are looked for */
static const struct {
    int pid;
    const char *name;
} MODELS[] = {
    {0xC276, "Logitech RS50"},
    {0xC272, "Logitech G PRO (or an RS50 in compatibility mode)"},
    {0xC268, "Logitech G PRO for PlayStation"},
};
#define MODEL_COUNT ((int)(sizeof(MODELS) / sizeof(MODELS[0])))

// ---- Tuning (as FfbHelper.cs)

#define WATCHDOG_MS 150
/** Upsampling low-pass for the frame-rate force (s) */
#define SMOOTH_TAU_S 0.004
/** Output slew limit (full scale per second): fast enough for the kerb buzz, never an instant full-lock jolt */
#define SLEW_PER_S 85.0
#define KERB_HZ 36.0
#define KERB_AMPLITUDE 0.5
#define ABS_HZ 16.0
#define ABS_AMPLITUDE 0.4
/** Direction test: a held pull each way (s, s between, level before the --max cap) */
#define TEST_PULL_S 1.0
#define TEST_GAP_S 0.3
#define TEST_LEVEL 0.25
/** Writes failing for this long (s) mean the base is gone: the helper says so and exits; the bridge retries */
#define LOST_AFTER_S 0.25
#define MAX_SUBFRAMES 16
/** Neutral packets sent before the stop pair on the way out (one a millisecond) */
#define RELEASE_NEUTRAL_PACKETS 20

static volatile sig_atomic_t g_quit = 0;

static void on_signal(int sig) {
    (void)sig;
    g_quit = 1;
}

static double now_s(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static void sleep_s(double s) {
    if (s <= 0) return;
    struct timespec ts;
    ts.tv_sec = (time_t)s;
    ts.tv_nsec = (long)((s - (double)ts.tv_sec) * 1e9);
    while (nanosleep(&ts, &ts) != 0 && errno == EINTR && !g_quit) {
    }
}

static double clampd(double v, double lo, double hi) {
    if (!isfinite(v)) return 0;
    return v < lo ? lo : v > hi ? hi : v;
}

// ---- stdout

static void log_line(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    fputs("LOG ", stdout);
    vfprintf(stdout, fmt, ap);
    fputc('\n', stdout);
    va_end(ap);
    fflush(stdout);
}

static void json_string(const char *s) {
    if (!s) {
        fputs("null", stdout);
        return;
    }
    fputc('"', stdout);
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (*p == '"' || *p == '\\') fprintf(stdout, "\\%c", *p);
        else if (*p < 0x20) fprintf(stdout, "\\u%04x", *p);
        else fputc(*p, stdout);
    }
    fputc('"', stdout);
}

static void status(bool ok, const char *device, int axes, const char *error) {
    fputs("STATUS {\"ok\":", stdout);
    fputs(ok ? "true" : "false", stdout);
    fputs(",\"device\":", stdout);
    json_string(device);
    fprintf(stdout, ",\"axes\":%d", axes);
    if (!ok) {
        fputs(",\"error\":", stdout);
        json_string(error);
    }
    fputs("}\n", stdout);
    fflush(stdout);
}

// ---- The base

typedef struct {
    IOHIDDeviceRef dev;
    IOOptionBits openOptions;
    char name[160];
    uint8_t seq;
} Wheel;

static int int_prop(IOHIDDeviceRef d, CFStringRef key) {
    CFTypeRef ref = IOHIDDeviceGetProperty(d, key);
    int v = 0;
    if (ref && CFGetTypeID(ref) == CFNumberGetTypeID()) CFNumberGetValue((CFNumberRef)ref, kCFNumberIntType, &v);
    return v;
}

/** Whether one of the interface's top-level collections is on the usage page (the primary one, or any pair) */
static bool has_usage_page(IOHIDDeviceRef d, int page) {
    if (int_prop(d, CFSTR(kIOHIDPrimaryUsagePageKey)) == page) return true;
    CFTypeRef pairs = IOHIDDeviceGetProperty(d, CFSTR(kIOHIDDeviceUsagePairsKey));
    if (!pairs || CFGetTypeID(pairs) != CFArrayGetTypeID()) return false;
    CFIndex n = CFArrayGetCount((CFArrayRef)pairs);
    for (CFIndex i = 0; i < n; i++) {
        CFTypeRef pair = CFArrayGetValueAtIndex((CFArrayRef)pairs, i);
        if (!pair || CFGetTypeID(pair) != CFDictionaryGetTypeID()) continue;
        CFTypeRef up = CFDictionaryGetValue((CFDictionaryRef)pair, CFSTR(kIOHIDDeviceUsagePageKey));
        int v = 0;
        if (up && CFGetTypeID(up) == CFNumberGetTypeID() && CFNumberGetValue((CFNumberRef)up, kCFNumberIntType, &v) && v == page) {
            return true;
        }
    }
    return false;
}

static void set_int(CFMutableDictionaryRef dict, CFStringRef key, int value) {
    CFNumberRef n = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &value);
    CFDictionarySetValue(dict, key, n);
    CFRelease(n);
}

/**
 * Opens the force interface of the first base found: exclusively when macOS allows it (the endpoint takes one
 * packet a millisecond in all, so a second writer would make the motor alternate between two targets), shared
 * otherwise. On failure writes the STATUS line and returns false.
 */
static bool open_wheel(Wheel *w) {
    bool found = false, busy = false;
    IOReturn lastErr = kIOReturnSuccess;
    for (int m = 0; m < MODEL_COUNT && !w->dev; m++) {
        CFMutableDictionaryRef match = IOServiceMatching(kIOHIDDeviceKey);
        if (!match) continue;
        set_int(match, CFSTR(kIOHIDVendorIDKey), LOGITECH_VID);
        set_int(match, CFSTR(kIOHIDProductIDKey), MODELS[m].pid);
        io_iterator_t it = IO_OBJECT_NULL;
        // 0 is the default main port (kIOMainPortDefault / kIOMasterPortDefault, by macOS version); takes `match`
        if (IOServiceGetMatchingServices(0, match, &it) != KERN_SUCCESS) continue;
        io_service_t svc;
        while (!w->dev && (svc = IOIteratorNext(it)) != IO_OBJECT_NULL) {
            IOHIDDeviceRef d = IOHIDDeviceCreate(kCFAllocatorDefault, svc);
            IOObjectRelease(svc);
            if (!d) continue;
            if (!has_usage_page(d, FORCE_USAGE_PAGE) || int_prop(d, CFSTR(kIOHIDMaxOutputReportSizeKey)) < REPORT_LEN) {
                CFRelease(d);
                continue;
            }
            found = true;
            IOOptionBits opts = kIOHIDOptionsTypeSeizeDevice;
            IOReturn r = IOHIDDeviceOpen(d, opts);
            IOReturn seizeErr = kIOReturnSuccess;
            if (r != kIOReturnSuccess) {
                seizeErr = r;
                opts = kIOHIDOptionsTypeNone;
                r = IOHIDDeviceOpen(d, opts);
            }
            if (r != kIOReturnSuccess) {
                if (r == kIOReturnExclusiveAccess) busy = true;
                lastErr = r;
                CFRelease(d);
                continue;
            }
            w->dev = d;
            w->openOptions = opts;
            snprintf(w->name, sizeof(w->name), "%s", MODELS[m].name);
            if (opts == kIOHIDOptionsTypeNone) {
                log_line("Warning: exclusive HID seize failed for %s (IOReturn 0x%08x); falling back to shared access (another program may contend with force feedback)",
                         w->name, (unsigned)seizeErr);
            }
        }
        IOObjectRelease(it);
    }
    if (w->dev) return true;

    char msg[400];
    if (!found) {
        snprintf(msg, sizeof(msg),
                 "No force-feedback wheel found (is it switched on and plugged in? On macOS the bridge drives a "
                 "Logitech RS50 or G PRO in PC mode)");
    } else if (busy) {
        snprintf(msg, sizeof(msg), "Opening the wheel failed: another program has the wheel's force feedback (IOReturn 0x%08x)",
                 (unsigned)lastErr);
    } else if (lastErr == kIOReturnNotPermitted || lastErr == kIOReturnNotPrivileged) {
        snprintf(msg, sizeof(msg),
                 "macOS refused to open the wheel's force interface (IOReturn 0x%08x): allow the terminal that runs the "
                 "bridge under System Settings > Privacy & Security > Input Monitoring, then restart the bridge",
                 (unsigned)lastErr);
    } else {
        snprintf(msg, sizeof(msg), "Opening the wheel's force interface failed (IOReturn 0x%08x)", (unsigned)lastErr);
    }
    status(false, NULL, 0, msg);
    return false;
}

static uint16_t offset_binary(double f) {
    long v = lround(clampd(f, -1, 1) * 32767.0);
    return (uint16_t)(FORCE_NEUTRAL + v);
}

/** One 64-byte packet: the force stream (type 0x01, `force` offset binary) or a control packet (stop / arm) */
static IOReturn send_packet(Wheel *w, uint8_t cmd, uint16_t force) {
    uint8_t buf[REPORT_LEN];
    memset(buf, 0, sizeof(buf));
    buf[0] = REPORT_ID;
    buf[4] = cmd;
    buf[5] = w->seq++;
    if (cmd == CMD_STREAM) {
        buf[6] = buf[8] = (uint8_t)(force & 0xFF);
        buf[7] = buf[9] = (uint8_t)(force >> 8);
    }
    return IOHIDDeviceSetReport(w->dev, kIOHIDReportTypeOutput, REPORT_ID, buf, REPORT_LEN);
}

/** Neutral force, then stop / clear and arm, then silence: how a clean session leaves the base */
static void release_wheel(Wheel *w) {
    if (!w->dev) return;
    for (int i = 0; i < RELEASE_NEUTRAL_PACKETS; i++) {
        send_packet(w, CMD_STREAM, FORCE_NEUTRAL);
        sleep_s(0.001);
    }
    send_packet(w, CMD_STOP, 0);
    send_packet(w, CMD_START, 0);
    IOHIDDeviceClose(w->dev, w->openOptions);
    CFRelease(w->dev);
    w->dev = NULL;
}

// ---- Input from the bridge

static double in_force, in_kerb, in_abs, in_stamp = -1e9;
static double in_sub[MAX_SUBFRAMES];
static int in_sub_n, in_sub_i;
static bool test_requested;
static bool test_cancel;
static double test_sign = 1;
static long packets_in;

static void handle_line(char *line, double t) {
    if (line[0] == 'F') {
        double v[3 + MAX_SUBFRAMES];
        int n = 0;
        char *p = line + 1, *end;
        while (n < 3 + MAX_SUBFRAMES) {
            double x = strtod(p, &end);
            if (end == p) break;
            v[n++] = isfinite(x) ? x : 0;
            p = end;
        }
        in_force = n > 0 ? clampd(v[0], -1.5, 1.5) : 0;
        in_kerb = n > 1 ? clampd(v[1], 0, 1) : 0;
        in_abs = n > 2 ? clampd(v[2], 0, 1) : 0;
        in_sub_n = in_sub_i = 0;
        for (int i = 3; i < n; i++) in_sub[in_sub_n++] = clampd(v[i], -1.5, 1.5);
        in_stamp = t;
        packets_in++;
    } else if (line[0] == 'T') {
        char *end;
        double s = strtod(line + 1, &end);
        test_sign = (end != line + 1 && s < 0) ? -1 : 1;
        test_requested = true;
        test_cancel = false;
    } else if (line[0] == 'Z') {
        in_force = in_kerb = in_abs = 0;
        in_sub_n = in_sub_i = 0;
        in_stamp = -1e9;
        test_requested = false;
        test_cancel = true;
    } else if (line[0] == 'Q') {
        g_quit = 1;
    }
}

static char line_buf[4096];
static size_t line_len;
static bool line_overflow;

/** Reads what stdin has without blocking; end of input (the bridge is gone) quits */
static void read_input(double t) {
    char buf[1024];
    for (;;) {
        ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
        if (n == 0) {
            g_quit = 1;
            return;
        }
        if (n < 0) {
            if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) g_quit = 1;
            return;
        }
        for (ssize_t i = 0; i < n; i++) {
            char c = buf[i];
            if (c == '\n') {
                if (!line_overflow) {
                    if (line_len > 0 && line_buf[line_len - 1] == '\r') line_len--;
                    line_buf[line_len] = '\0';
                    if (line_len > 0) handle_line(line_buf, t);
                }
                line_len = 0;
                line_overflow = false;
            } else if (line_len + 1 < sizeof(line_buf)) {
                line_buf[line_len++] = c;
            } else {
                line_overflow = true; // not a line of ours: dropped whole
            }
        }
    }
}

// ---- Force shaping (FfbHelper.cs ForceShaper)

typedef struct {
    double dt, max, smooth_k, smoothed, output, test_start, sign, test_peak;
} Shaper;

static double smoothstep(double e0, double e1, double x) {
    double k = clampd((x - e0) / (e1 - e0), 0, 1);
    return k * k * (3 - 2 * k);
}

/** 0 → 1 → 0 over x = 0..1 with a held top: eased in and out, never a jolt */
static double pull(double x) {
    return smoothstep(0, 0.2, x) * (1 - smoothstep(0.8, 1, x));
}

static double shaper_next(Shaper *s, double t) {
    double target = in_sub_i < in_sub_n ? in_sub[in_sub_i++] : in_force;
    double kerb = in_kerb, abs_v = in_abs;
    if ((t - in_stamp) * 1000.0 > WATCHDOG_MS) target = kerb = abs_v = 0;
    if (test_cancel) {
        test_cancel = false;
        s->test_start = -1;
        s->test_peak = 0;
        s->smoothed = 0;
        s->output = 0;
    }
    if (test_requested) {
        test_requested = false;
        s->sign = test_sign;
        s->test_start = t;
        s->test_peak = 0;
        log_line(s->sign > 0 ? "Direction test: pulling right, then left" : "Direction test (inverted): pulling left, then right");
    }

    s->smoothed += (target - s->smoothed) * s->smooth_k;
    double f = s->smoothed;
    if (kerb > 0) f += kerb * KERB_AMPLITUDE * sin(2 * M_PI * KERB_HZ * t);
    if (abs_v > 0) f += abs_v * ABS_AMPLITUDE * (sin(2 * M_PI * ABS_HZ * t) >= 0 ? 1 : -1);
    if (s->test_start >= 0) {
        double u = t - s->test_start;
        double second = TEST_PULL_S + TEST_GAP_S;
        if (u < TEST_PULL_S) f = s->sign * TEST_LEVEL * pull(u / TEST_PULL_S);
        else if (u < second) f = 0;
        else if (u < second + TEST_PULL_S) f = -s->sign * TEST_LEVEL * pull((u - second) / TEST_PULL_S);
        else {
            s->test_start = -1;
            log_line("Direction test done: sent up to %.0f%% force to the wheel", s->test_peak * 100);
        }
    }
    f = clampd(f, -s->max, s->max);
    double step = SLEW_PER_S * s->dt;
    s->output += clampd(f - s->output, -step, step);
    if (s->test_start >= 0 && fabs(s->output) > s->test_peak) s->test_peak = fabs(s->output);
    return s->output;
}

// ---- Main

int main(int argc, char **argv) {
    double max = 0.25;
    int rate = 1000;
    bool dry = false;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--max") == 0 && i + 1 < argc) max = clampd(atof(argv[++i]), 0, 1);
        else if (strcmp(argv[i], "--rate") == 0 && i + 1 < argc) rate = (int)clampd(atof(argv[++i]), 250, 1000);
        else if (strcmp(argv[i], "--dry-run") == 0) dry = true;
        else if ((strcmp(argv[i], "--device") == 0 || strcmp(argv[i], "--direction") == 0) && i + 1 < argc) i++;
    }
    if (rate < 250) rate = 1000;

    setvbuf(stdout, NULL, _IOLBF, 0);
    signal(SIGPIPE, SIG_IGN);
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);
    int fl = fcntl(STDIN_FILENO, F_GETFL, 0);
    if (fl >= 0) fcntl(STDIN_FILENO, F_SETFL, fl | O_NONBLOCK);

    Wheel w;
    memset(&w, 0, sizeof(w));
    w.seq = 1;
    if (dry) {
        status(true, "Dry run (no wheel)", 1, NULL);
        log_line("Dry run: %d Hz, max %.0f%%; nothing is sent to a wheel", rate, max * 100);
    } else {
        if (!open_wheel(&w)) return 1;
        IOReturn r = send_packet(&w, CMD_STREAM, FORCE_NEUTRAL);
        if (r != kIOReturnSuccess) {
            char msg[200];
            snprintf(msg, sizeof(msg), "No device took a force-feedback effect: the %s refused the first force packet (IOReturn 0x%08x)",
                     w.name, (unsigned)r);
            status(false, w.name, 0, msg);
            IOHIDDeviceClose(w.dev, w.openOptions);
            CFRelease(w.dev);
            return 1;
        }
        status(true, w.name, 1, NULL);
        log_line("Driving the %s on its force interface (usage page 0xFFFD, %s), %d Hz, max %.0f%% of the strength set on the base",
                 w.name, w.openOptions == kIOHIDOptionsTypeSeizeDevice ? "exclusive" : "shared", rate, max * 100);
    }

    const double period = 1.0 / rate;
    Shaper sh;
    memset(&sh, 0, sizeof(sh));
    sh.dt = period;
    sh.max = max;
    sh.smooth_k = 1 - exp(-period / SMOOTH_TAU_S);
    sh.test_start = -1;
    sh.sign = 1;

    const double t0 = now_s();
    double next = 0, firstFailAt = -1, nextLog = 1, peak = 0; // seconds since t0, as t
    long sent = 0, lastPackets = 0;
    int exitCode = 0;
    while (!g_quit) {
        double t = now_s() - t0;
        read_input(t);
        if (g_quit) break;
        double f = shaper_next(&sh, t);
        if (dry) {
            sent++;
            if (fabs(f) > peak) peak = fabs(f);
            if (t >= nextLog) {
                nextLog = t + 1;
                log_line("%ld packets/s in, %ld out, force %+.3f, peak %.3f", packets_in - lastPackets, sent, f, peak);
                lastPackets = packets_in;
                sent = 0;
                peak = 0;
            }
        } else {
            IOReturn r = send_packet(&w, CMD_STREAM, offset_binary(f));
            if (r == kIOReturnSuccess) {
                firstFailAt = -1;
            } else if (firstFailAt < 0) {
                firstFailAt = t;
                log_line("A force packet failed (IOReturn 0x%08x)", (unsigned)r);
            } else if (t - firstFailAt > LOST_AFTER_S) {
                char msg[200];
                snprintf(msg, sizeof(msg), "Lost the wheel (unplugged, switched off or taken; IOReturn 0x%08x)", (unsigned)r);
                status(false, w.name, 0, msg);
                exitCode = 1;
                break;
            }
        }
        next += period;
        double now = now_s() - t0;
        if (now - next > period * 10) next = now; // stalled (sleep, debugger): no catching up in a burst
        sleep_s(next - now);
    }

    release_wheel(&w);
    return exitCode;
}
