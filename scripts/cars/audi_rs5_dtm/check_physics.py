"""Checks physics.toml and drives it through a small model of its own.

  python3 scripts/cars/audi_rs5_dtm/check_physics.py
  python3 scripts/cars/audi_rs5_dtm/check_physics.py --lap map.json     a lap of the Hockenheim GP circuit too; map.json
      is OpenStreetMap data (https://api.openstreetmap.org/api/0.6/map.json?bbox=8.555,49.322,8.600,49.336)

This is not the game's physics, neither v3 nor v4: a point-mass car on four tyres, enough to show that the numbers
belong together and give the pace the real car had. Needs numpy; the lap needs scipy as well.
"""
import argparse
import json
import math
import os
import sys
import tomllib

import numpy as np

G = 9.81
PS = 735.49875
HERE = os.path.dirname(os.path.abspath(__file__))
failures = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not ok:
        failures.append(name)


def within(name, value, lo, hi, unit=""):
    check(name, lo <= value <= hi, f"{value:.3g}{unit}, expected {lo:g} to {hi:g}")


def interp(x, table_x, table_y):
    return np.interp(x, table_x, table_y)


# ---- suspension points ---------------------------------------------------------------------------------------------
class Corner:
    """A double wishbone corner: moves the wheel by solving the links' lengths"""

    def __init__(self, s, tie_inner, tie_outer, radius):
        p = lambda k: np.array(s[k], float)
        self.inner = [p("upper_front_inner_m"), p("upper_rear_inner_m"), p("lower_front_inner_m"), p("lower_rear_inner_m"), p(tie_inner)]
        self.U, self.L, self.T = p("upper_ball_joint_m"), p("lower_ball_joint_m"), p(tie_outer)
        self.wc = p("wheel_centre_m")
        cam = math.radians(s["static_camber_deg"])
        axle = np.array([0.0, 1.0, -math.tan(cam)])
        axle /= np.linalg.norm(axle)
        F = self._frame(self.L, self.U, self.T)
        self.q0 = np.concatenate([self.L, self.U, self.T])
        self.len = self._lengths(self.q0)
        self.local_wc, self.local_axle, self.radius = F.T @ (self.wc - self.L), F.T @ axle, radius
        self.local_cp = F.T @ (self.wc + self._down(axle) * radius - self.L)

    @staticmethod
    def _down(axle):
        d = np.array([0, 0, -1.0]) + axle * axle[2]
        return d / np.linalg.norm(d)

    @staticmethod
    def _frame(L, U, T):
        a = U - L
        a /= np.linalg.norm(a)
        b = T - L
        b -= a * (a @ b)
        b /= np.linalg.norm(b)
        return np.stack([a, b, np.cross(a, b)], 1)

    def _lengths(self, q):
        L, U, T = q[:3], q[3:6], q[6:]
        uf, ur, lf, lr, t = self.inner
        d = np.linalg.norm
        return np.array([d(U - uf), d(U - ur), d(L - lf), d(L - lr), d(T - t), d(U - L), d(T - U), d(T - L)])

    def at(self, dz):
        def residual(q):
            c = q[:3] + self._frame(q[:3], q[3:6], q[6:]) @ self.local_wc
            return np.append(self._lengths(q) - self.len, c[2] - self.wc[2] - dz)
        q = self.q0 + np.tile([0, 0, dz], 3)
        for _ in range(12):
            r = residual(q)
            J = np.stack([(residual(q + e) - r) / 1e-7 for e in np.eye(9) * 1e-7], 1)
            q = q - np.linalg.solve(J, r)
        F = self._frame(q[:3], q[3:6], q[6:])
        axle = F @ self.local_axle
        c = q[:3] + F @ self.local_wc
        return dict(centre=c, contact=c + self._down(axle) * self.radius, braked=q[:3] + F @ self.local_cp,
                    camber=-math.degrees(math.asin(axle[2])), toe=math.degrees(math.atan2(axle[0], axle[1])))

    def properties(self, ride, wheelbase, cg, front, brake_share):
        up, down, now = self.at(0.002), self.at(-0.002), self.at(0.0)
        d = lambda k: (up[k] - down[k]) / 0.004
        v, m, c = d("contact"), d("braked"), d("centre")
        k = self.U - self.L
        ground = self.L - k * ((self.L[2] + ride) / k[2])
        out = dict(roll_centre_height_m=now["contact"][1] * v[1] / v[2], camber_deg_per_m=d("camber"), toe_deg_per_m=d("toe"),
                   caster_deg=math.degrees(math.atan2(self.L[0] - self.U[0], k[2])),
                   kingpin_inclination_deg=math.degrees(math.atan2(self.L[1] - self.U[1], k[2])),
                   scrub_radius_m=now["contact"][1] - ground[1], mechanical_trail_m=ground[0] - now["contact"][0])
        if front:
            out["anti_dive"] = m[0] / m[2] * wheelbase / cg * brake_share
        else:
            out["anti_lift"] = -m[0] / m[2] * wheelbase / cg * (1 - brake_share)
            out["anti_squat"] = -c[0] / c[2] * wheelbase / cg
        return out


# ---- the car -------------------------------------------------------------------------------------------------------
class Car:
    def __init__(self, p):
        self.p = p
        self.g = [b / a for a, b in p["driveline"]["gearbox"]["gears_teeth"]]
        box = p["driveline"]["gearbox"]
        a, b = box["drop_gears_teeth"][box["drop_gear_default"]]
        c, d = box["final_drive_teeth"]
        self.after = b / a * d / c
        self.r = p["tyre"]["rear"]["rolling_radius_m"]
        self.L = p["dimensions"]["wheelbase_m"]
        self.h = p["mass"]["cg_height_road_m"]
        self.rho = p["aero"]["air_density_kg_per_m3"]
        self.tyres = 1.0
        self.fuel(20.0)
        self.aero(drs=False)

    def fuel(self, kg):
        self.m = self.p["mass"]["total_no_fuel_kg"] + kg
        front = self.p["mass"]["front_share"] * self.p["mass"]["total_no_fuel_kg"]
        self.front = (front + kg * (1 + self.p["mass"]["fuel"]["cg_m"][0] / self.L)) / self.m

    def aero(self, drs):
        """Downforce on each axle and drag, as coefficient times area, from the components"""
        wing = self.p["aero"]["wing"]
        self.drag = self.cla_f = self.cla_r = 0.0
        for c in self.p["aero"]["component"]:
            cla, cda = c["cla_m2"], c["cda_m2"]
            if drs and c["name"] == "rear wing":
                angle = max(wing["default_angle_deg"] - wing["drs_turns_deg"], wing["drs_min_angle_deg"])
                cla, cda = interp(angle, wing["angle_deg"], wing["cla_m2"]), interp(angle, wing["angle_deg"], wing["cda_m2"])
            x, z = c["at_m"][0], c["at_m"][2]
            front = cla * (1 + x / self.L) - cda * z / self.L
            self.cla_f += front
            self.cla_r += cla - front
            self.drag += cda

    def torque(self, rpm, flow):
        e = self.p["engine"]["full_load"]
        boost = interp(rpm, e["rpm"], e["torque_at_max_boost_nm"])
        fuel = flow * 1e6 / interp(rpm, e["rpm"], e["bsfc_g_per_kwh"]) / (rpm * math.pi / 30)
        return np.where(rpm > self.p["engine"]["max_rpm"], 0.0, np.minimum(boost, fuel))

    def rpm(self, gear, v):
        return v / self.r * self.g[gear] * self.after * 30 / math.pi

    def pull(self, v, flow):
        """Best force at the driven wheels over the gears"""
        eff = self.p["driveline"]["driveline_efficiency"]
        best = 0.0
        for gear in range(6):
            n = np.maximum(self.rpm(gear, v), 4500.0)                  # the clutch slips below
            best = np.maximum(best, self.torque(n, flow) * self.g[gear] * self.after * eff / self.r)
        return best

    def mu(self, end, fz, long):
        t = self.p["tyre"][end]
        a, b = ("pdx1", "pdx2") if long else ("pdy1", "pdy2")
        return self.tyres * (t[a] + t[b] * (fz - self.p["tyre"]["fz0_n"]) / self.p["tyre"]["fz0_n"])

    def axle_loads(self, v, ax=0.0):
        q = 0.5 * self.rho * v * v
        shift = self.m * ax * self.h / self.L
        return self.m * G * self.front + q * self.cla_f - shift, self.m * G * (1 - self.front) + q * self.cla_r + shift

    def resistance(self, v):
        q = 0.5 * self.rho * v * v
        return q * self.drag + self.p["tyre"]["rolling_resistance"] * (self.m * G + q * (self.cla_f + self.cla_r))

    def roll_split(self):
        """Front share of the lateral load transfer, and the roll angle per g"""
        s, d = self.p["suspension"], self.p["dimensions"]
        k, rc = {}, {}
        for end, track in (("front", d["track_front_m"]), ("rear", d["track_rear_m"])):
            wheel = s[end]["spring_n_per_m"] * s[end]["spring_motion_ratio"] ** 2
            k[end] = wheel * track ** 2 / 2 + s[end]["anti_roll_bar_nm_per_deg"] * 180 / math.pi
            rc[end] = s[end]["kinematics"]["roll_centre_height_m"]
        axis = rc["front"] * self.front + rc["rear"] * (1 - self.front)
        total = k["front"] + k["rear"]
        geo = {"front": self.front * rc["front"], "rear": (1 - self.front) * rc["rear"]}
        by_roll = (self.h - axis) / total
        front = by_roll * k["front"] + geo["front"]
        return front / (front + by_roll * k["rear"] + geo["rear"]), math.degrees(self.m * G * by_roll)

    def side(self, v, ax=0.0):
        """Largest lateral acceleration (g) each axle could hold by itself, load transfer counted"""
        split, _ = self.roll_split()
        d = self.p["dimensions"]
        loads = self.axle_loads(v, ax)
        out = []
        for end, fz, share, track, mass in (("front", loads[0], split, d["track_front_m"], self.front), ("rear", loads[1], 1 - split, d["track_rear_m"], 1 - self.front)):
            ay = 2.0
            for _ in range(60):
                dz = min(fz / 2, self.m * ay * G * self.h / track * share)
                ay = 0.5 * (ay + sum(self.mu(end, f, False) * f for f in (fz / 2 - dz, fz / 2 + dz)) / (self.m * mass * G))
            out.append(ay)
        return out

    def grip(self, v):
        """The car's lateral limit, g: its weaker axle"""
        return min(self.side(v))

    def brake(self, v):
        """Deceleration (g) at the point where the first axle locks, at the set balance"""
        share = self.p["brakes"]["front_share"]
        a = 1.5
        for _ in range(60):
            f, r = self.axle_loads(v, -a * G)
            tyres = min(self.mu("front", f / 2, True) * f / share, self.mu("rear", r / 2, True) * r / (1 - share))
            a = 0.5 * (a + (tyres + self.resistance(v)) / (self.m * G))
        return a

    def drive(self, v, flow, lateral=0.0):
        """Forward acceleration, m/s2; lateral: share of the grip already used"""
        inertia = self.p["driveline"]
        turning = 2 * (inertia["wheel_inertia_front_kg_m2"] + inertia["wheel_inertia_rear_kg_m2"]) / self.r ** 2
        a = 5.0
        for _ in range(40):
            _, r = self.axle_loads(v, a)
            hold = self.mu("rear", r / 2, True) * r * math.sqrt(max(0.0, 1 - lateral ** 2))
            a = 0.5 * (a + (min(float(self.pull(v, flow)), hold) - self.resistance(v)) / (self.m + turning))
        return a


def magic(t, fz, fz0, s, long):
    d = (fz - fz0) / fz0
    if long:
        C, E, mu, K = t["pcx1"], t["pex1"], t["pdx1"] + t["pdx2"] * d, fz * (t["pkx1"] + t["pkx2"] * d) * math.exp(t["pkx3"] * d)
    else:
        C, E, mu, K = t["pcy1"], t["pey1"], t["pdy1"] + t["pdy2"] * d, t["pky1"] * fz0 * math.sin(2 * math.atan(fz / (t["pky2"] * fz0)))
    x = K / (C * mu * fz) * s
    return mu * fz * np.sin(C * np.arctan(x - E * (x - np.arctan(x)))), K


# ---- checks --------------------------------------------------------------------------------------------------------
def tables(node, path=""):
    """Every table in the file whose lists should be equally long, and rising in their first one"""
    if isinstance(node, dict):
        lists = {k: v for k, v in node.items() if isinstance(v, list) and v and all(isinstance(x, (int, float)) for x in v)}
        yield path, lists
        for k, v in node.items():
            yield from tables(v, f"{path}.{k}" if path else k)


def check_file(p):
    m = p["mass"]
    check("car and driver make the total weight", abs(m["car_dry_kg"] + m["driver_kg"] - m["total_no_fuel_kg"]) < 0.1)
    groups = [("engine.full_load", ["rpm", "torque_at_max_boost_nm", "bsfc_g_per_kwh"]), ("engine.coast", ["rpm", "torque_nm"]), ("engine.boost", ["full_load_rpm", "full_load_bar_abs"]),
              ("suspension.front.damper", ["speed_m_per_s", "bump_n", "rebound_n"]), ("suspension.rear.damper", ["speed_m_per_s", "bump_n", "rebound_n"]),
              ("aero.wing", ["angle_deg", "cla_m2", "cda_m2"]), ("aero.ride_height", ["height_m", "front_factor"]), ("aero.ride_height", ["mean_height_m", "mean_factor"]),
              ("aero.ride_height", ["rake_deg", "rake_factor"]), ("aero.yaw", ["angle_deg", "cla_factor", "cda_factor", "cya_m2"]),
              ("aero.wake", ["gap_m", "cda_factor", "cla_front_factor", "cla_rear_factor"]), ("tyre.grip", ["tread_c", "tread_factor"]),
              ("tyre.grip", ["pressure_bar", "pressure_factor"]), ("tyre.grip", ["wear", "wear_factor"]), ("brakes.thermal", ["disc_c", "friction_factor"])]
    bad = []
    found = dict(tables(p))
    for path, keys in groups:
        t = found[path]
        if len({len(t[k]) for k in keys}) != 1 or any(b <= a for a, b in zip(t[keys[0]], t[keys[0]][1:])):
            bad.append(f"{path}: {keys}")
    check("tables are complete and in order", not bad, "; ".join(bad))


def check_engine(p, car):
    e = p["engine"]
    rpm = np.array(e["full_load"]["rpm"], float)
    grid = np.arange(4000, e["max_rpm"] + 1, 10.0)
    print("\n  crank power, PS      " + "".join(f"{int(n):>6}" for n in rpm[4:]))
    for name, published in (("season_2019", "power_ps_2019"), ("season_2020", "power_ps_2020"), ("push_to_pass", "power_ps_push_2020")):
        flow = e["fuel_flow_kg_per_h"][name]
        worst = np.abs(car.torque(rpm, flow) - np.array(e["full_load"]["torque_nm"][name])).max()
        power = car.torque(grid, flow) * grid * math.pi / 30 / PS
        print(f"  {name:<13}{flow:>5.0f} kg/h" + "".join(f"{v:6.0f}" for v in np.interp(rpm[4:], grid, power)))
        check(f"{name}: the torque curve is what boost and fuel allow", worst < 1.0, f"off by {worst:.2f} Nm at most")
        within(f"{name}: peak power", power.max(), e["published"][published] * 0.985, e["published"][published] * 1.025, " PS")
    within("peak torque", max(e["full_load"]["torque_nm"]["season_2019"]), e["published"]["torque_nm"], e["published"]["torque_nm"] * 1.05, " Nm")
    swept = e["displacement_m3"]
    bmep = 662 * 4 * math.pi / swept / 1e5
    within("mean effective pressure at peak torque", bmep, 35, 45, " bar")
    print("\n  best upshift, rpm (the shift that loses no force at the wheels)")
    for name in ("season_2019", "season_2020"):
        flow, best = e["fuel_flow_kg_per_h"][name], []
        for i in range(5):
            now, after = car.torque(grid, flow) * car.g[i], car.torque(grid * car.g[i + 1] / car.g[i], flow) * car.g[i + 1]
            better = grid[(after >= now) & (grid > 6000)]
            best.append(int(better[0]) if len(better) else e["max_rpm"])
        print(f"  {name:<13}", best)
        given = p["driveline"]["gearbox"]["upshift_rpm"]
        loss = max(1 - float(car.torque(n, flow)) * n / max(car.torque(grid, flow) * grid) for n in given)
        check(f"{name}: the set shift points stay near peak power", loss < 0.05, f"{100 * loss:.1f} % under it at most")


def check_suspension(p):
    print()
    d, share = p["dimensions"], p["brakes"]["front_share"]
    for end, ti, to in (("front", "rack_end_m", "steering_arm_m"), ("rear", "toe_link_inner_m", "toe_link_outer_m")):
        s = p["suspension"][end]
        radius, ride = p["tyre"][end]["loaded_radius_m"], s["points_ride_height_m"]
        check(f"{end} ride height, wheel centre and tyre agree", abs(s["wheel_centre_m"][2] + ride - radius) < 1e-4)
        got = Corner(s, ti, to, radius).properties(ride, d["wheelbase_m"], p["mass"]["cg_height_road_m"], end == "front", share)
        said = s["kinematics"]
        slack = dict(roll_centre_height_m=0.006, camber_deg_per_m=2.5, toe_deg_per_m=1.0, caster_deg=0.3, kingpin_inclination_deg=0.3, scrub_radius_m=0.004, mechanical_trail_m=0.004, anti_dive=0.05, anti_lift=0.05, anti_squat=0.03)
        for k, v in said.items():
            check(f"{end} {k}", abs(got[k] - v) <= slack[k], f"{got[k]:.3f}, file says {v:g}")
        track = d[f"track_{end}_m"]
        check(f"{end} track", abs(2 * s["wheel_centre_m"][1] - track) < 1e-6)


def check_tyres(p):
    print()
    fz0 = p["tyre"]["fz0_n"]
    a = np.radians(np.linspace(0.05, 20, 4000))
    k = np.linspace(0.0005, 0.4, 4000)
    for end in ("front", "rear"):
        t = p["tyre"][end]
        for fz in (2000, 4000, 7000):
            fy, ky = magic(t, fz, fz0, a, False)
            fx, _ = magic(t, fz, fz0, k, True)
            print(f"  {end:<5} {fz} N: side {fy.max() / fz:.2f} at {math.degrees(a[fy.argmax()]):.1f} deg, {ky * math.pi / 180:.0f} N/deg; length {fx.max() / fz:.2f} at {100 * k[fx.argmax()]:.0f} %")
            if fz == fz0:
                within(f"{end} tyre: slip angle at the peak", math.degrees(a[fy.argmax()]), 4.5, 7.5, " deg")
                within(f"{end} tyre: slip at the peak", k[fx.argmax()], 0.07, 0.13)


def check_car(p, car):
    print()
    total, given = car.cla_f + car.cla_r, p["aero"]["total"]
    check("components add up to the totals", abs(total - given["cla_m2"]) < 0.01 and abs(car.drag - given["cda_m2"]) < 0.01, f"cla {total:.2f}, cda {car.drag:.2f}")
    share = car.cla_f / total
    check("aero balance", abs(share - given["front_share"]) < 0.01, f"{100 * share:.1f} % front")
    wing = p["aero"]["wing"]
    c = next(c for c in p["aero"]["component"] if c["name"] == "rear wing")
    w = [interp(wing["default_angle_deg"], wing["angle_deg"], wing[k]) for k in ("cla_m2", "cda_m2")]
    check("the wing's table meets its component", abs(w[0] - c["cla_m2"]) < 0.03 and abs(w[1] - c["cda_m2"]) < 0.01, f"{w[0]:.2f}, {w[1]:.3f}")
    car.aero(drs=True)
    check("and the DRS totals", abs(car.drag - given["cda_drs_open_m2"]) < 0.015 and abs(car.cla_f + car.cla_r - given["cla_drs_open_m2"]) < 0.05, f"cla {car.cla_f + car.cla_r:.2f}, cda {car.drag:.2f}")
    car.aero(drs=False)
    split, roll = car.roll_split()
    print(f"  front share of the load transfer {100 * split:.1f} %, roll {roll:.2f} deg/g")
    print("\n  km/h   downforce kg   corner g front/rear   brake g   drive g")
    for kmh in (80, 120, 160, 200, 250):
        v = kmh / 3.6
        f, r = car.side(v)
        down = 0.5 * car.rho * v * v * total / G
        print(f"  {kmh:>4}   {down:>10.0f}   {f:>10.2f} / {r:.2f}   {car.brake(v):>9.2f}   {car.drive(v, 95) / G:>7.2f}")
    f, r = car.side(45.0)
    check("steady cornering leans to understeer", 0.0 < (r - f) / f < 0.08, f"rear axle holds {100 * (r - f) / f:.1f} % more")
    for kmh in (200, 270):
        v = kmh / 3.6
        q, clear = 0.5 * car.rho * v * v, []
        for end, cla in (("front", car.cla_f), ("rear", car.cla_r)):
            s = p["suspension"][end]
            wheel = s["spring_n_per_m"] * s["spring_motion_ratio"] ** 2
            clear.append(s["static_ride_height_m"] - q * cla / 2 * (1 / wheel + 1 / p["tyre"][end]["vertical_stiffness_n_per_m"]))
        skid = clear[0] - p["dimensions"]["skid_below_reference_m"]
        check(f"the skid clears a flat road at {kmh} km/h", skid > 0, f"ride heights {1e3 * clear[0]:.0f} / {1e3 * clear[1]:.0f} mm, skid {1e3 * skid:.0f} mm up at the front")
    front, rear = car.axle_loads(70.0, -2.6 * G)
    b = p["brakes"]
    need = 2.6 * G * car.m * b["front_share"] * p["tyre"]["front"]["loaded_radius_m"] / 2 / b["torque_per_bar_front_nm"]
    within("line pressure for 2.6 g", need, 40, b["max_pressure_bar"] * 0.8, " bar")
    sharing = b["torque_per_bar_front_nm"] / (b["torque_per_bar_front_nm"] + b["torque_per_bar_rear_nm"])
    check("brake torques meet the balance", abs(sharing - b["front_share"]) < 0.01, f"{sharing:.3f}")
    slope = front * car.mu("front", front / 2, True) / (front * car.mu("front", front / 2, True) + rear * car.mu("rear", rear / 2, True))
    check("the front wheels lock first at 250 km/h", b["front_share"] > slope - 0.05, f"ideal balance {100 * slope:.1f} %")


def straight(p, car):
    print()
    shift = p["driveline"]["gearbox"]["upshift_s"]
    points = p["driveline"]["gearbox"]["upshift_rpm"] + [p["engine"]["max_rpm"]]
    for name, drs in (("season_2019", False), ("season_2020", False), ("push_to_pass", True)):
        flow = p["engine"]["fuel_flow_kg_per_h"][name]
        car.aero(drs)
        v, t, x, gear, cut, dt, marks = 0.5, 0.0, 0.0, 0, 0.0, 0.002, {}
        while t < 60:
            if gear < 5 and car.rpm(gear, v) >= points[gear]:
                gear, cut = gear + 1, shift
            loads = car.axle_loads(v, 9.0 if v < 40 else 3.0)
            n = max(car.rpm(gear, v), 5000.0)
            drive = float(car.torque(n, flow)) * car.g[gear] * car.after * p["driveline"]["driveline_efficiency"] / car.r
            drive = 0.0 if cut > 0 else min(drive, car.mu("rear", loads[1] / 2, True) * loads[1])
            crank = p["engine"]["inertia_kg_m2"] * (car.g[gear] * car.after / car.r) ** 2
            wheels = 2 * (p["driveline"]["wheel_inertia_front_kg_m2"] + p["driveline"]["wheel_inertia_rear_kg_m2"]) / car.r ** 2
            a = (drive - car.resistance(v)) / (car.m + wheels + crank)
            v, x, t, cut = v + a * dt, x + v * dt, t + dt, cut - dt
            for kmh in (100, 200, 250):
                if v * 3.6 >= kmh:
                    marks.setdefault(kmh, t)
        limit = p["engine"]["max_rpm"] / car.rpm(5, 1.0) * 3.6
        print(f"  {name:<13}{'DRS open' if drs else '':<9} 0-100 {marks[100]:.2f} s, 0-200 {marks[200]:.2f} s, 0-250 {marks[250]:.2f} s, top {v * 3.6:.0f} km/h (9500 rpm in sixth: {limit:.0f})")
        if name == "season_2019":
            within("0-100 km/h (published 2.8 s)", marks[100], 2.5, 3.1, " s")
            top = v * 3.6
        if drs:
            within("top speed (published 300 km/h) lies between DRS shut and open", 300, top, v * 3.6, " km/h")
    car.aero(False)


# ---- a lap ---------------------------------------------------------------------------------------------------------
HOCKENHEIM_GP = (117568833, 117568830, 1386056979, 117568831, 117570493, 446193573, 117570506, 117570503, 117570502, 117570507, 15444543, 117570511, 117570513, 117570496, 117570499, 117568832)
GP_LENGTH_M = 4574.0


def centre_line(path):
    data = json.load(open(path, encoding="utf-8"))["elements"]
    node = {e["id"]: (e["lat"], e["lon"]) for e in data if e["type"] == "node"}
    way = {e["id"]: e["nodes"] for e in data if e["type"] == "way"}
    ids = []
    for w in HOCKENHEIM_GP:
        ids += [n for n in way[w] if not ids or n != ids[-1]]
    lat0, lon0 = 49.3278, 8.5658
    P = np.array([((node[n][1] - lon0) * 111320 * math.cos(math.radians(lat0)), (node[n][0] - lat0) * 110574) for n in ids])
    if np.allclose(P[0], P[-1]):
        P = P[:-1]
    return P


def curvature(L):
    """Signed curvature at each point of a closed line"""
    a, c = np.roll(L, 1, 0), np.roll(L, -1, 0)
    cross = (L[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (L[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    return 2 * cross / (np.hypot(*(L - a).T) * np.hypot(*(c - L).T) * np.hypot(*(c - a).T))


def racing_line(P, half_width, step=6.0):
    """The least bent line within half_width of the centre line: the offsets that make the sum of squared curvature
    smallest, by Gauss-Newton steps"""
    from scipy.interpolate import CubicSpline
    from scipy.optimize import lsq_linear
    from scipy.sparse import csr_matrix
    Q = np.vstack([P, P[:1]])
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(Q, axis=0).T))]
    n = 3 * int(s[-1] / step / 3)                                       # by three, for the Jacobian's three passes
    # mapped points a metre or two apart wobble: a light smoothing over about 12 m before the line is laid
    fine = np.stack([np.interp(np.arange(n) * s[-1] / n, s, CubicSpline(s, Q, bc_type="periodic")(s)[:, k], period=s[-1]) for k in (0, 1)], 1)
    for _ in range(2):
        fine = (np.roll(fine, 1, 0) + 2 * fine + np.roll(fine, -1, 0)) / 4
    t = np.roll(fine, -1, 0) - np.roll(fine, 1, 0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    normal = np.stack([-t[:, 1], t[:, 0]], 1)
    line = lambda o: fine + normal * o[:, None]
    offset, rows, eps = np.zeros(n), np.arange(n), 1e-4
    for _ in range(15):
        k = curvature(line(offset))
        r, c, v = [], [], []
        for j in range(3):
            moved = offset.copy()
            moved[j::3] += eps
            dk = (curvature(line(moved)) - k) / eps
            near = rows + (j - rows + 1) % 3 - 1                        # which of i-1, i, i+1 was moved
            r.append(rows), c.append(near % n), v.append(dk)
        J = csr_matrix((np.concatenate(v), (np.concatenate(r), np.concatenate(c))), shape=(n, n))
        move = lsq_linear(J.toarray(), -k, (np.maximum(-half_width - offset, -1.5) - 1e-9, np.minimum(half_width - offset, 1.5) + 1e-9), tol=1e-8).x
        offset += move
        if np.abs(move).max() < 0.05:
            break
    return line(offset)


def lap(p, car, path, half_width):
    L = racing_line(centre_line(path), half_width)
    ds = np.hypot(*(np.roll(L, -1, 0) - L).T)
    k = np.abs(curvature(L))
    speeds = np.arange(5.0, 96.0, 1.0)
    print()
    grip = p["tyre"]["grip"]
    worn = float(interp(0.3, grip["wear"], grip["wear_factor"]) * interp(110, grip["tread_c"], grip["tread_factor"]))
    laps = (("season_2020", "qualifying, fresh tyres, DRS", 8.0, 1.0, True, 88.405, "Rast's pole, November 2020"),
            ("season_2019", "race, used tyres, no DRS", 45.0, worn, False, 90.927, "fastest race lap, October 2019"))
    for name, how, fuel, tyres, drs, real, whose in laps:
        flow = p["engine"]["fuel_flow_kg_per_h"][name]
        car.fuel(fuel)
        car.tyres = tyres
        side = np.array([car.grip(v) for v in speeds]) * G
        stop = np.array([car.brake(v) for v in speeds]) * G
        push = {}
        for u in (0.0, 0.3, 0.5, 0.8, 0.95):                            # the wing only opens where the car runs straight
            car.aero(drs and u < 0.4)
            push[u] = np.array([car.drive(v, flow, u) for v in speeds])
        car.aero(False)
        shares = np.array(sorted(push))
        grid = np.stack([push[u] for u in shares])
        v = np.full(len(k), 95.0)
        for i, ki in enumerate(k):
            ok = speeds ** 2 * ki <= side
            v[i] = speeds[ok].max() if ok.any() else speeds[0]
            if ok.all():
                v[i] = speeds[-1]
        used = lambda i, u: min(1.0, u * u * k[i] / interp(u, speeds, side))
        n = len(v)
        for i in range(2 * n - 1, -1, -1):
            j = (i + 1) % n
            decel = interp(v[j], speeds, stop) * math.sqrt(max(0.0, 1 - used(j, v[j]) ** 2))
            v[i % n] = min(v[i % n], math.sqrt(v[j] ** 2 + 2 * ds[i % n] * decel))
        for i in range(2 * n):
            i %= n
            row = [interp(v[i], speeds, g) for g in grid]
            accel = interp(used(i, v[i]), np.r_[shares, 1.0], np.r_[row, -car.resistance(v[i]) / car.m])
            j = (i + 1) % n
            v[j] = min(v[j], math.sqrt(max(25.0, v[i] ** 2 + 2 * ds[i] * accel)))
        time = float(np.sum(2 * ds / (v + np.roll(v, -1)))) * GP_LENGTH_M / float(centre_length(path))
        text = lambda s: f"{int(s // 60)}:{s % 60:06.3f}"
        print(f"  Hockenheim GP, {name}, {how}: {text(time)}, {v.min() * 3.6:.0f} to {v.max() * 3.6:.0f} km/h   ({whose}: {text(real)})")
        check(f"{name} lap within 2.5 % of the real one", abs(time / real - 1) < 0.025, f"{100 * (time / real - 1):+.1f} %")
    car.tyres = 1.0


def centre_length(path):
    P = centre_line(path)
    return np.hypot(*(np.roll(P, -1, 0) - P).T).sum()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lap", metavar="MAP_JSON", help="OpenStreetMap data of the Hockenheimring")
    ap.add_argument("--half-width", type=float, default=5.0, help="how far the racing line may leave the centre line, m")
    a = ap.parse_args()
    with open(os.path.join(HERE, "physics.toml"), "rb") as f:
        p = tomllib.load(f)
    car = Car(p)
    check_file(p)
    check_engine(p, car)
    check_suspension(p)
    check_tyres(p)
    check_car(p, car)
    straight(p, car)
    if a.lap:
        lap(p, car, a.lap, a.half_width)
    print(f"\n{len(failures)} failed: {', '.join(failures)}" if failures else "\nAll physics checks passed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
