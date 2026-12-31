//! V4's own values for a few cars, measured against real race stints, where the car's shared data (which the TS
//! physics also reads) would be wrong for V4. They apply to a car spawned on V4 only; on V3 every car keeps the
//! values the TS sim has.
//!
//! A car is known by its id: a built-in car's `model_id`, a registered car's envelope `carId`
//! ([`crate::SimWorld::register_car_config_json`]). A car without an id, or with one not listed here, gets nothing.
//!
//! **Curing** ([`cure_laws`]), over the default law (rate 2.7e8 /s, onset 85 °C, aged loss 0.05), on the compound the
//! stints ran; every other compound keeps the default:
//!
//! | Car | Compound | Rate (/s) | Onset (°C) | Aged loss |
//! |---|---|---|---|---|
//! | lc26 | F1 hard; medium and soft [analogue: the hard's law] | 1.9e8 | 105 | 0.03 |
//! | lc25 | F1 hard, F1 medium | 1.9e8 | 105 | 0.03 |
//! | amg-gt3 | GT3 medium | default | default | 0.04 |
//! | lc-lmdh | prototype medium | default | default | 0.015 |
//!
//! No stint identifies the LC26's medium and soft, so each runs whichever of the default and the hard's law is closer to
//! the public timing of the 2026 season's dry races (OpenF1, https://openf1.org: 247 soft and 414 medium stints, their
//! laps corrected for the fuel burnt): s/lap at a 66 s lap over stints of 8–12, 13–16 and 17–22 laps, and the distance
//! from the real ones weighed by their number:
//!
//! | Compound | Real | Default law | Hard's law |
//! |---|---|---|---|
//! | medium | 0.05, 0.05, 0.04 | 0.05, 0.12, 0.12 (0.05 off) | −0.04, 0.01, 0.04 (0.04 off) |
//! | soft | 0.06, 0.04, 0.04 | 0.03, 0.12, 0.13 (0.06 off) | −0.02, 0.01, 0.03 (0.05 off) |
//!
//! The same test leaves the default on the 2026 car's compounds, whose tyres run 5 °C cooler, and on the LC25's soft.
//!
//! **Fuel** ([`fuel_flow`]), in place of the profile's flow. Two cars measured on IMSA stints (real burn a lap: GT3s
//! 2.4–2.6 kg, LMP2s 2.1–2.35 kg) burn at a full-throttle flow:
//!
//! | Car | Flow | Profile's |
//! |---|---|---|
//! | amg-gt3 | 0.028 kg/s × throttle | 0.036 |
//! | oreca-07 | 0.005 l/s per 1000 rpm × throttle | 0.002 |
//!
//! The others burn what their engine's work takes: the crank's power over the engine's efficiency × the fuel's lower
//! heating value, and at least 0.7 g/s while it runs [estimate; under 2 % of any lap]. No car here publishes its own
//! consumption, so the efficiency is its engine's class's:
//!
//! | Cars | Efficiency × MJ/kg | From |
//! |---|---|---|
//! | lc26 | 50.6 % × 39.5 | the 2026 F1 rules' fuel energy flow, 3000 MJ/h (833.3 kW; C5.2.3, issue 17), at the car's own full 421.3 kW at the crank; the fuel between the rules' 38.0 and 41.0 MJ/kg (C16.2) |
//! | f12026-car | 51.2 % × 39.5 | the same at its 426.7 kW |
//! | lc-lmdh, audi-r8-hit | 37 % × 43.5 | the LMDh profile's own; the Audi [class analogue] |
//! | nissan-r32-jtcc, nissan-r33-jgtc, porsche-934-rsr | 27 % × 43 | [class analogue, ± 4 points] turbo race engines of their years: between a street-strip turbo's 0.60 lb/hp·h (23 %; https://help.summitracing.com/app/answers/detail/a_id/5134) and the 1988 Honda RA168E's 272 g/kWh (31.6 %; SAE 890877, as cited at https://en.wikipedia.org/wiki/Brake-specific_fuel_consumption) |
//! | every other fleet car but lc25 and ka100 | 30 % × 43 | [class analogue] naturally aspirated race engines and modern GT turbos, 0.44–0.48 lb/hp·h (28.7–31.3 %; https://epi-eng.com/piston_engine_technology/thermal_efficiency.htm). On the AMG and the Oreca it gives 2.41 and 2.20 kg a lap of Sebring, inside their stints' range. For the F1 2007's V8 it is the least sure; the Caterham, the Liana and the Scirocco take the race engines' figure for want of one of their own |
//!
//! The LC25 keeps the 0.0278 kg/s default: 100 kg/h, its rules' limit.
//!
//! **GT tyres** ([`gt_tyre`], applied by [`apply_grip_and_brakes`]). The seven GT cars' slicks are their source data's, whose
//! peak μ is the same across the tyre and along it, times one figure a class, on both axes and both axles. Whatever a
//! config has put on its data's tyre comes off first ([`gt_tyre_scale`]):
//!
//! | Class | Cars | Over the data | Range |
//! |---|---|---|---|
//! | GTE | porsche-911-rsr, ferrari-488-gte, aston-vantage-gte | ×1.18 [derived; analogue for the last two] | 1.14–1.26 |
//! | GT3 | amg-gt3 (the bmw-m4-gt3 too), lc-gt3, bmw-m6-gt3 | ×1.10 [derived] | 1.05–1.12 |
//!
//! - The figure is the rubber's friction, not the tyre's stiffness: the force still rises with the slip as the data's does, and
//!   peaks that much further out, across and along (**Grip and brakes**). In front the slicks peak at 6.7° on the AMG, 7.3° on
//!   the M6 and 7.4 to 7.7° on the GTEs; under braking at 9 to 11 % of slip, a point further than their data's.
//! - GTE: Porsche gives the 911 RSR's peaks in the Porsche Curves as 2.29 g at 189 km/h to 2.42 g at 228 (press release, 11
//!   Sept 2020,
//!   https://newsroom.porsche.com/dam/jcr:e5130f65-1e59-47c8-8db0-7734c202111e/PI20200911e_WEC_Le_Mans_911_RSR_Porsche_Curves.pdf).
//!   On its data's tyre and downforce, at its tyres' own pressure (**Cold pressures**), it holds 1.70 to 1.87. The tyre needs
//!   ×1.14 even with the downforce of a car at L/D 4.0, the most a Hypercar's rules allow, and 1090 kg of downforce at 200
//!   km/h, half as much again as that, still leaves the data's tyre at 2.13 to 2.37. ×1.18 with its V4 downforce
//!   ([`lift_scale`]) makes it 2.04 to 2.30 g. The 488 and the Vantage raced its class, years and tyre maker, and at equal
//!   load the three data sets' tyres are within 8 %.
//! - GT3: the two classes didn't race one tyre. In IMSA in 2019 the GTLM cars ran Michelin's confidential tyres, developed
//!   for each, and GTD the commercial one
//!   (https://www.imsa.com/news/2018/11/06/michelin-gearing-up-for-imsa-expansion-heading-toward-2019-season/). In that
//!   year's best sectors on four circuits (https://imsa.results.alkamelcloud.com) the 911 RSR was 2.4 to 5.4 % quicker than
//!   the AMG and the M6 GT3 in all twelve. Here that takes ×1.11 more tyre on average, ×1.00 to ×1.12 over the AMG's and ×1.12
//!   to ×1.25 over the M6's. GTD's drivers were partly amateurs, who make some of the gap, so ×1.10 is taken. No cornering
//!   figure of a GT3 car is published: this is the weaker one.
//! - No tyre test asks for as much: a published formula slick (Avon, 20 km/h on a cold drum, at 8°) has 1.67, 1.51 and 1.42 at
//!   2.9, 4.4 and 5.9 kN, the GT3 data's 1.65, 1.51 and 1.42.
//! - No lap time set either. The mean limit lap on Sebring, Watkins Glen, Road America and VIR comes out from 1.0 % under the
//!   real poles (bmw-m6-gt3) to 0.6 % over (amg-gt3); a change here needs new evidence of the tyre, not of a lap.
//! - Braking keeps what the data adds along the tyre under it (`brakeDxMod`): 9 % on the RSR and the Vantage, 4 % on the 488,
//!   4.5 % on the M6, none on the AMG and the LC-GT3. With it the GTEs reach 1.98 to 2.08 g at 100 km/h, and no figure of
//!   a real one's grip there is published to hold that against. What is published is a whole braking zone, from the first touch
//!   of the pedal into the corner, not a stop at the tyre's limit. At Le Mans in 2016 a GTE took 309 m and 5.4 s from 290 to
//!   97 km/h, and 310 m from 281 to 80 (Brembo, https://motorinolimits.com/2016/06/18/brembo-24-ore-di-frenate-a-le-mans/).
//!   That is a mean of 1.0 g, and every car here stops in under half of it, with that share and without. The peaks published
//!   are the GTD (GT3) cars', 2.0 g at Daytona and 2.3 g at Sebring (Brembo, https://www.brembo.com/en/motorsport/wec/imsa,
//!   https://www.brembo.com/en/motorsport/wec/brembo-brake-facts-sebring). From 260 km/h the GT3 cars here peak at 2.1 to
//!   2.2 g, the GTEs at 2.3 to 2.4.
//!
//! The AMG's and the LC-GT3's config is their data's 1.58, 1.56 and 1.54 (soft, medium, hard) raised to logs whose origin
//! isn't known, by 19 to 21 % across and 5 to 7 % along, and by 1.2 % more at the rear; the RSR's and the Vantage's hold the
//! class balance's ×1.13 and ×1.12. `ffbReferenceNm` follows the grip across of the compound the car starts on, so the wheel
//! weighs the same share of it.
//!
//! **Slick peaks** ([`slick_peaks`], applied by [`apply_grip_and_brakes`]). The AMG's and the LC-GT3's slicks have their data's
//! own peak slip angles, 6.12° in front and 6.06° behind, and its stiffness along the tyre, ×1.05 at both ends, before the
//! class's grip moves them out. Their config's 6.7° and 6.0°, ×1.15 and ×1.03 were moved to meet the steering angle of the
//! same logs, whose origin isn't known.
//!
//! **Camber grip** ([`gt_camber_grip`], applied by [`apply_grip_and_brakes`]). How a GT car's tyre holds sideways as the
//! wheel leans is one law for all seven, front and rear, `1 + 1.65 γ − 14 γ²`, γ the wheel's camber into the corner (rad):
//! best at 3.4°, +4.9 %, and −18 % leaning 4° out of it. It is what the RSR's, the 488's and the Vantage's data have.
//! [measured, on other sizes] Avon's own rig on four radial slicks 245 to 315 mm wide at 2.9 to 5.9 kN, slipping both ways
//! (its customer data files of 2001 to 2003, in the Internet Archive:
//! https://web.archive.org/web/20030409231517/http://www.avonracing.com:80/cust_data/datafiles/F3000int2002.exe,
//! https://web.archive.org/web/20010526224416/http://avonracing.com:80/cust_data/datafiles/F3Data.exe,
//! https://web.archive.org/web/20031005121627/http://www.avonracing.com:80/cust_data/datafiles/pro-radial2003.exe).
//! Those are 13-inch tyres on a steel wheel of 1.7 m at 20 km/h, up to 3.5 or 4° of camber; no measurement of an 18-inch GT
//! slick is public. Over their ten pairs of tyre and load from 3 to 6 kN:
//!
//! | Law | Mean miss, points of grip | Leaning 4° out of the corner |
//! |---|---|---|
//! | measured | | −19 % (−12 to −25) |
//! | best fit, 1.6 and −18 | 3.7 | −20 % |
//! | this one | 4.1 | −18 % |
//! | the AMG's and the LC-GT3's config, 0.802 and −4.595 in front, 0.688 and −3.942 behind | 6.3 | −8 %, −7 % |
//! | the bmw-m6-gt3's config, a table | 6.4 | −6.5 % |
//!
//! The last two lie outside all of it, and neither has a source. The rain tyres stand on the slick's carcass and take its law,
//! as they do on the cars that already had it.
//!
//! **Gears** ([`gear_ratios`], applied by [`apply_gear_ratios`]). The AMG GT3's gearbox is homologated, and a dealer lists its
//! ratios as "the homologized HLS transaxle for the Mercedes AMG-GT3", 2016 to current: 3.000, 2.125, 1.667, 1.381, 1.208 and
//! 1.083 on a 3.100 final
//! (https://www.my105.com/search/details/amg-gt3-hewland-hls-transaxle/81cd968f-84a7-4ea0-8e34-576ab2de0b6a), the same as the
//! config first had. Its 2nd to 5th were then set to the engine speed per wheel speed of logs whose origin isn't known. Those
//! step 1.282, 1.226 and 1.144 from 2nd to 5th, the homologated box 1.275, 1.207 and 1.143, whatever the tyre: they aren't this
//! gearbox's. Overall, against the config's:
//!
//! | Gear | 1 | 2 | 3 | 4 | 5 | 6 |
//! |---|---|---|---|---|---|---|
//! | homologated | 9.300 | 6.588 | 5.168 | 4.281 | 3.745 | 3.357 |
//! | config's | 8.571 | 6.689 | 5.215 | 4.256 | 3.719 | 3.291 |
//!
//! The 934 ran on the 911 Turbo's Group 4 form, FIA no. 645 (page 5, linked at
//! https://historicdb.fia.com/car/porsche-911-turbo-2993-1), which lists a road box, two further manual sets and final
//! drives of 9/36, 9/38, 8/37 and 8/41. Its config's four, 1.833, 1.208, 0.893 and 0.733 on the road car's 4.222, were the
//! first set's 1st, 2nd and 4th around the road box's 3rd. V4 runs the second set, 1.600, 1.120, 0.929 and 0.688, on 9/36
//! (4.000): the taller of the two sets and the tallest final drive on the form, for a fast circuit [this model's choice;
//! the form names no circuit]. Reverse is the form's, 2.4375.
//!
//! The LC-GT3 has the AMG's ratios on a final 8000/7450 as long, so both reach a gear's top speed at their own limiter
//! [design, as its config]. Each car's low-drag set keeps what its config has it at over the first set; no ratios of one are
//! listed.
//!
//! **Steering stiffness** ([`steer_compliance_deg_per_kn`], applied by [`apply_grip_and_brakes`]). The AMG's and the
//! LC-GT3's front wheels give way by 0.22° per kN of side force [analogue: the other GT cars; at least a stiff road car's].
//! No measurement of a race car's is published. About the kingpin, by its own trail and the tyre's, that is 231 to 271 N·m a
//! degree at each front wheel; road cars measure 62 to 250 (https://www.researchgate.net/publication/329552571), and a race
//! car's steering has no rubber in it. The config's 0.30, 164 to 199 N·m, rested on the steering angle in logs whose origin
//! isn't known, 1.4° of road wheel a g beyond the geometric one. The figure sets how far the driver turns the wheel in a
//! steady corner and how fast the car answers, not its grip: from 0.30 to none at all the LC-GT3's most grip moves by 0.4 %.
//!
//! **Grip and brakes** ([`grip_scale`], [`brake_torque_nm`], applied by [`apply_grip_and_brakes`]), over the config the
//! car is given.
//! The lateral scale goes on every dry compound's `Dy0` and `dyCurve` and on `ffbReferenceNm`, so the wheel weighs the
//! same share of the grip; the longitudinal one on `Dx0` and `dxCurve`; both front and rear override.
//!
//! Intermediates and wets take the change of the slick the car starts on: its friction over the config's, across and along,
//! front and rear, and its peak slip's. Their figures in a config are that slick's times a share, 0.90 and 0.82 of its grip, so
//! this keeps the water at which one beats the other where it was. It is no figure of a rain tyre's own.
//!
//! A scale is friction only: what it puts on the data's tyre moves the peak slip out by as much on its own axis, so the
//! stiffness at zero slip stays the data's (`TyreChange`). With the peak left in place a slick would be stiffer by its grip, and
//! a newton of load on the GT cars' fronts would turn as hard as on the stiffest race tyre with a published test, or harder.
//!
//! | Car | Lateral | Longitudinal | Brake torque (Nm) | Config's |
//! |---|---|---|---|---|
//! | amg-gt3, lc-gt3 | **GT tyres** | **GT tyres** | config's, its data's | 4850 |
//! | porsche-911-rsr | **GT tyres** | **GT tyres** | 4630 [derived] | 3900 |
//! | ferrari-488-gte | **GT tyres** | **GT tyres** | 5000 [derived] | 3800 |
//! | aston-vantage-gte | **GT tyres** | **GT tyres** | 4740 [derived] | 3750 |
//! | bmw-m6-gt3 | **GT tyres** | **GT tyres** | 4830 [derived] | 4046 |
//! | lc-lmdh | ×0.95 | ×1.00 | config's | 6400 |
//! | oreca-07 | config's | config's | 5500 | 3900 |
//! | f1-2007 | config's | config's | 5000 | 4200 |
//! | ligier-jsp4 | config's | config's | 4726 | 3045 |
//! | nissan-r32-jtcc | config's | config's | 4313 | 2800 |
//! | nissan-r33-jgtc | config's | config's | 6882 | 3500 |
//! | copa-montana | config's | config's | 4240 | 2221 |
//! | zonda-c12r | config's | config's | 6330 | 5000 |
//!
//! The LMDh's scale puts its limit lap 1.0 % under the real IMSA qualifying poles of its class, on the mean of Sebring,
//! Watkins Glen and Road America. The Oreca is fitted to its lap ratio to the AMG instead (below).
//!
//! **Tyre load curve** ([`tyre_load_curve`], applied by [`apply_grip_and_brakes`] before the grip scale): every dry
//! compound's `dyCurve` and `dxCurve`, front and rear override, past a knee load follow `μ(knee) · (Fz / knee)^p`:
//!
//! | Car | Knee (N) | Power p | Config's power, 6–10 kN | μ across at 4 / 6 / 10 kN with the grip scale (config's) |
//! |---|---|---|---|---|
//! | oreca-07 | 4000 | −0.07 | −0.39 | 1.68 / 1.64 / 1.58 (1.68 / 1.48 / 1.21) |
//!
//! The LMDh's and the AMG's tyres run −0.19 and −0.22 there, 1.52 and 1.55 at 10 kN; with the 3.5 % lateral scale
//! it had at 417 kW the Oreca's fit stayed under the LMDh's to about 9.9 kN; without it, 1.58 at 10 kN. Its power is flatter than either's: at −0.20 from 4 kN with
//! no lateral scale, Daytona and Sebring sit at 0.911, Watkins Glen and Road America 0.003 over their windows.
//!
//! **Mass** ([`chassis_mass_kg`], applied by [`apply_mass`]) with the driver and no fuel, in place of the config's; the
//! inertias scale with it:
//!
//! | Car | Mass (kg) | Config's |
//! |---|---|---|
//! | amg-gt3 | 1470 | 1365 |
//! | lc-gt3 | 1470 (parity with the AMG) | 1365 |
//! | ferrari-488-gte | 1335 | 1315 |
//! | aston-vantage-gte | 1330 | 1265 |
//! | bmw-m6-gt3 | 1405 | 1395 |
//! | f1-2007 | 605 | 680 |
//! | liana | 1130 | 1250 |
//! | vw-scirocco-gtx | 963 | 1020 |
//! | cat04 | 304 | 319 |
//! | porsche-934-rsr | 1195 | 1165 |
//! | legends-car | 558 | 590 |
//! | mx5-cup | 1122.6 (IMSA's 2,475 lb) | 1043 |
//!
//! The Porsche 911 RSR's 1325 kg is already its 2019 IMSA weight with the driver.
//!
//! **Unsprung mass** ([`unsprung_mass_kg`], applied by [`apply_mass`]), each front and each rear corner's, in place of
//! the config's; the car's whole mass stays:
//!
//! | Car | Front, rear (kg) | Config's | Source |
//! |---|---|---|---|
//! | vw-scirocco-gtx, liana | 36, 27 | 90, 85 | [analogue: CarSim's B-class hatchback, 10.31 + 25.39 kg a side in front and 27.25 kg behind; arXiv 2111.10832, Table II] |
//! | chaparral-2d, chaparral-2d-67 | 40, 47 | 65, 80 | [est]: the middle of a range from 34, 40 to 48, 54 kg for a 1966 sports-racer's magnesium wheel, tyre, disc and upright. No figure for the car or a named one is published, so this is the weaker of the two |
//!
//! The config's corners are 36 % of the Scirocco and 31 % of the Liana, against 13 and 11 % on the hatchback's; 34 and
//! 31 % of the two Chaparrals, now 21 and 19 %.
//!
//! **Fuel tank** ([`fuel_tank_ahead_m`], applied by [`apply_mass`]): the porsche-911-rsr's 1.35 m ahead of the centre of
//! gravity, in place of the config's 1.6, which puts it 0.25 m ahead of the front axle [analogue: its sister the 911 GT3
//! Cup, whose cell sits over the front axle].
//!
//! **What the balance and the inertias are of** ([`mass_figures`]). V4 carries the sprung mass, the hubs and the fuel
//! each where it is ([`lc_sim::v4::mass_v4`]), so it has to know which of them a config's figures count:
//! - `frontWeightFraction` and `cgHeight` are the sprung mass's by the config's own definition, and are read so for the
//!   LC25, LC26, F12026 and LC-LMDh, whose configs derive them that way, and for the AMG and the LC-GT3, whose two
//!   readings differ by under 0.3 %. **Whole car**, hubs on, for 17 cars whose source data labels them "Front Weight
//!   distribution" and "Actual CG height" of the "total vehicle weight … with driver and no fuel": aston-vantage-gte,
//!   nissan-gtr-gt1, audi-r8-hit, bmw-m6-gt3, mtr-496r, nissan-r32-jtcc, bmw-m1-procar, porsche-934-rsr,
//!   vw-scirocco-gtx, liana, chaparral-2d, chaparral-2d-67, ferrari-488-gte, oreca-07, porsche-911-rsr,
//!   euronascar, legends-car;
//! - `inertia` is the **body's** without its hubs, for a body of the car's whole mass. Read as the whole car's, the F1
//!   cars' would leave their bodies 3 to 17 kg m² in roll, which no body has (lc26, f12026-car, lc25). The Audi R8's is
//!   the body's too: read as the whole car's, its yaw radius squared is 0.40 of the axles' distances' product. The
//!   LC-LMDh's is the **whole car's**, as its config says (`LcLmdhConfig.ts`), and so are the Scirocco's and
//!   the M6's measured ones below; the KA100's config splits its own.
//!
//! The rest have the same fields in the same format with no label, so they are read the same way by **[analogy]**. What
//! it would cost if that is wrong: the balance, as the front axle's share of the weight in points and the load
//! transfer; the inertia, as the whole car's yaw inertia over what the other reading gives:
//!
//! | Car | Balance [analogy] | Front share, load transfer | Yaw inertia [analogy] |
//! |---|---|---|---|
//! | vanwall-680 | whole car (its height is labelled so, its split not) | +0.1, +6.0 % | +13 % |
//! | nissan-r33-jgtc | whole car | +0.3, −1.1 % | +2 % |
//! | mx5-gt4 | whole car | −0.3, −2.3 % | +5 % |
//! | copa-montana | whole car | +0.2, −1.7 % | +1 % |
//! | ligier-jsp4 | whole car | 0.0, +0.8 % | +4 % |
//! | zonda-c12r | whole car | 0.0, +0.4 % | +3 % |
//! | f1-2007 | whole car | −0.2, +4.7 % | +31 % |
//! | cat04 | whole car | +0.9, −0.2 % | +17 % |
//! | mclaren-mp4-13 | whole car | +0.5, +1.8 % | +12 % |
//! | fr35-2014 | whole car | +0.4, +1.5 % | +15 % |
//! | mx5-cup | whole car | −0.2, −3.2 % | +4 % |
//! | oreca-07, chaparral-2d, chaparral-2d-67, legends-car | labelled | - | +11, +14, +13, +11 % |
//! | porsche-911-rsr, amg-gt3, ferrari-488-gte, lc-gt3, aston-vantage-gte | - | - | +6 to +10 % |
//! | every other car | - | - | under +9 % |
//!
//! **Body boxes** ([`body_box_m`], applied by [`apply_mass`]). Three cars' configs give inertias no solid body can have: a
//! body's yaw inertia is at most its pitch and roll inertias together, and theirs is 1.8 to 2.7 times that, for yaw was
//! taken on the car's outside dimensions and pitch and roll on a smaller box. On V4 all three come from one box of the
//! car's mass, M/12 · (a² + b²), of its length, width and height:
//!
//! | Car | Length, width, height (m) | Source |
//! |---|---|---|
//! | zonda-c12r | 4.395, 2.055, 1.151 | the road car's, a C12 S 7.3 (https://auto-data.net/en/pagani-zonda-c12-s-7.3-v12-555hp-24005) |
//! | ligier-jsp4 | 4.680, 1.900, 1.180 | length and width the car's (https://www.quaife.co.uk/new-ligier-js-p4-prototype-uses-quaife-transmission/); its height is not published [analogue: the same maker's closed Ligier JS P325, 1.18 m] |
//! | copa-montana | 4.62, 1.83, 1.578 | length and width the config's own; no dimension of the race car is published [analogue for the height: the road Chevrolet Montana it is drawn as, second generation]. A race car sits lower: at 1.42 m roll would be 8 % less, pitch 2 % |
//!
//! **Measured inertias** ([`whole_car_inertia_kg_m2`], applied by [`apply_mass`]): the vw-scirocco-gtx's config turns
//! harder for its size than any of 86 passenger cars NHTSA measured (yaw 0.33 of mass × wheelbase², theirs 0.21 to 0.30;
//! SAE 1999-01-1336). On V4 its whole car has pitch 1393, roll 293 and yaw 1420 kg m² [class analogue: the 1986 Ford
//! Escort XR3i of that database, 1039 kg on a wheelbase within 1 cm of the Scirocco's, 1491, 337 and 1519 kg m², scaled to
//! the Scirocco's mass, wheelbase and track]. The config's: 1806, 386 and 1831.
//!
//! The bmw-m6-gt3's config takes all three from one box of its outside size (4.944 × 2.046 × 1 m), as if the weight were
//! spread evenly to its bumpers, and the wheels come on top: 3451 kg m² of yaw at its garage weight (1427 kg with 22 kg of
//! fuel). On V4 its whole car has what measured road cars of its size have [analogue: no GT car's inertia is published],
//! the middle of two sets, each a rule fitted to its cars:
//!
//! | kg m², 22 kg of fuel | NHTSA, 66 passenger cars | Milan, 41 cars | V4 | The config's |
//! |---|---|---|---|---|
//! | yaw | 0.0831 · M · L² = 2844 | 0.852 · M/12 · (L² + W²) = 2855 | 2850 | 3451 |
//! | pitch | 0.0799 · M · L² = 2734 | 0.823 · M/12 · (L² + H²) = 2507 | 2620 | 2997 |
//! | roll | 0.167 · M · track² = 723 | 0.757 · M/12 · (W² + H²) = 523 | 620 | 662 |
//!
//! NHTSA: SAE 1999-01-1336, the fits' own; eight cars in ten lie within −6 and +16 % in yaw. Milan: Previati, Mastinu and
//! Gobbi, World Electric Vehicle Journal 2024, 15, 266, eight in ten within 10 %. L is the body's 4.898 m without the
//! splitter, W 2.046, the track 1.74 and H 1.275 m [est: the road car's 1.37 m less what other GT cars' roofs come down; 0.06 m
//! either way is 0.3 % in pitch and 3 % in roll].
//!
//! **Differential** ([`diff_share`], [`lc_sim::vehicle::VehiclePhysics::set_v4_diff_share`]): the solve's locking is each
//! side's own, so while the differential slips its half-shafts differ by 2 · (preload + k · T). These cars' data gives
//! that difference itself, so on V4 they lock with half of the config's figure:
//!
//! | Car | Ramps | Preload | What its data gives |
//! |---|---|---|---|
//! | lc-lmdh | ×0.5 | ×0.5 | both are the LMDh rules' measure, the full difference between input and output torque (Art. 9.11: 30 % on drive, 65 % on coast, 90 N·m) |
//! | aston-vantage-gte, nissan-gtr-gt1, audi-r8-hit, bmw-m6-gt3, mtr-496r, nissan-r32-jtcc, nissan-r33-jgtc, bmw-m1-procar, porsche-934-rsr, vw-scirocco-gtx, liana, chaparral-2d, chaparral-2d-67, ferrari-488-gte, oreca-07, porsche-911-rsr, vanwall-680, legends-car | ×0.5 | the config's | the ramps' figure is labelled "1.0 = 100 % lock", and the solve locks fully at 0.5; their preload's label ("preload torque setting") doesn't say where it is measured, so it stays |
//! | f1-2007, mclaren-mp4-13, fr35-2014, euronascar, copa-montana, ligier-jsp4, zonda-c12r, lamborghini-diablo-se30-jota, mx5-gt4, mx5-cup, cat04 | ×0.5 | the config's | their data is written field for field as the cars' above, only without the label: a figure's measure is its format's, so 1.0 is a full lock in it too |
//! | amg-gt3 (the bmw-m4-gt3 too) | ×0.5 | the data's | the same |
//! | lc-gt3 | ×0.5 | the AMG's | its figures were set from the AMG's [design], so they're of what the AMG's are |
//! | f12026-car | ×0.5 | the config's | its data gives each step of its dials as a share of a full lock |
//! | lc25 | ×0.5 | the config's | its dials are the f12026-car's, step for step, so they're of what its are |
//!
//! The AMG's coast and preload are its data's own on V4, 0.45 and 98 N·m ([`diff_coast_preload`]). The config's 0.58
//! and 60 N·m were tuned while the solve locked twice as hard as the data says. The lc-gt3's 0.55 and 70 N·m were set
//! against those, so it follows the AMG; its power figure (0.32) stays its own.
//!
//! The aston-vantage-gte's preload is 100 N·m [class analogue: the porsche-911-rsr's, the ferrari-488-gte's and the
//! bmw-m6-gt3's, all three in their data]. Its own data says 8, with no preload among the garage's settings, and at 8 an
//! unloaded rear wheel is almost on its own: braking into a corner at 60 % of the pedal, a driver who holds the arc and
//! corrects 0.15 s late loses it (46°), and at 100 doesn't (5°). Its coast stays the config's 0.6.
//!
//! The rest keep the config's, as each side's: the lc26's was tuned in the car, and the ka100 has one solid axle.
//!
//! **Engine size** ([`engine_size_l`], [`lc_sim::v4::driveline_v4::open_throttle_drag_nm`]): what an engine drags with its
//! throttle open and its spark cut (an up-shift, the traction control, the limiter) is its closed-throttle drag, the
//! data's coast torque, less the pumping past a shut throttle: about one bar on its swept volume, 8 N·m a litre. Only a
//! car with a dog box drags so ([`lc_sim::vehicle::VehiclePhysics::v4_dog_box`]); the seamless boxes and the cars whose
//! driver lifts keep what they had. The size is the one the car's own data and card give:
//!
//! | L | Cars |
//! |---|---|
//! | 0.6 | cat04 |
//! | 1.6 | lc26, f12026-car and lc25 (their rules'), liana |
//! | 1.8 | vw-scirocco-gtx |
//! | 2.0 | mx5-gt4, mx5-cup |
//! | 2.1 | audi-r8-hit |
//! | 2.4 | f1-2007 |
//! | 2.6 | nissan-r32-jtcc |
//! | 3.0 | mclaren-mp4-13, porsche-934-rsr |
//! | 3.4 | fr35-2014 |
//! | 3.5 | bmw-m1-procar |
//! | 3.9 | ferrari-488-gte |
//! | 4.0 | porsche-911-rsr, mtr-496r |
//! | 4.4 | bmw-m6-gt3 |
//! | 4.6 | lc-lmdh |
//! | 5.4 | lc-gt3, chaparral-2d |
//! | 5.6 | nissan-gtr-gt1 |
//! | 5.7 | lamborghini-diablo-se30-jota |
//! | 6.2 | amg-gt3 |
//! | 7.0 | chaparral-2d-67 |
//!
//! The aston-vantage-gte, zonda-c12r, ligier-jsp4, oreca-07, vanwall-680, nissan-r33-jgtc, copa-montana, euronascar and
//! legends-car state none: 22 % of their closed-throttle drag is taken for pumping
//! ([`lc_sim::v4::driveline_v4::PUMPING_SHARE`]).
//!
//! **Up-shift clutch** ([`upshift_clutch_nm`], [`lc_sim::vehicle::VehiclePhysics::v4_upshift_clutch_nm`]): the
//! f1-2007's control unit slips the clutch on an up-shift at 400 N·m, from the paddle until the engine turns with the new
//! gear. Honda did this in races from 2005: "making the clutch slip" held the impact torque "in the vicinity of 400 Nm"
//! from 3rd to 4th, against peaks of 600 and more without it (Development of Gearbox Control during Honda Formula One
//! Third Era, Figures 8 and 9, https://global.honda/en/technical-review/PDF/F1-SP2/F1-SP_190e.pdf). [analogue: another
//! maker's car under the same rules; in every gear, where the paper shows one] When it lets go is this model's own
//! [est]: Honda stopped the slip at that same point. The data's 20 ms gap stays, though Honda's box had none by then. No
//! other car has it: nothing was found for the mclaren-mp4-13's year.
//!
//! **Up-shift clutch's times** ([`upshift_clutch_s`], [`lc_sim::vehicle::VehiclePhysics::v4_upshift_clutch_s`]): the
//! cat04's control unit works its clutch on every change: up, it is out until 130 ms after the paddle and home at 230
//! [spec AUTOCLUTCH USE_ON_CHANGES, UPSHIFT_PROFILE]. Its config says so and the TS sim leaves the clutch in, so this is
//! V4's own. The mx5-gt4, the other car whose data has it, carries it in its config.
//!
//! **Up-shift ramp** ([`upshift_ramp_s`], [`lc_sim::vehicle::VehiclePhysics::v4_upshift_ramp_s`]): a dog box's control
//! unit gives the drive back over [`lc_sim::v4::driveline_v4::UPSHIFT_RAMP_S`] once the cut is over, the same [est] for
//! every car. The f1-2007 does it in 20 ms, about as long as Honda took the engine's torque back in the same paper
//! [analogue].
//!
//! **Inerters** ([`inerters_banned`], [`lc_sim::vehicle::VehiclePhysics::ban_v4_inerters`]): V4 gives an axle with a
//! heave spring an inerter, and the garage can turn it up or down. These cars' rules ban them, so they have none and the
//! dial does nothing: lc26 and f12026-car (FIA F1 2026 Art. C10.2.6 a), lc25 (FIA F1 2025 Art. 10.2.6 a), oreca-07 (LMP2
//! Art. 12.7), lc-lmdh and vanwall-680 (LMDh and LMH Art. 10.1.7). The fr35-2014 has none either: it's one maker's car, and
//! its published specification lists none (Wikipedia, Dallara T12, https://en.wikipedia.org/wiki/Dallara_T12). The
//! f1-2007's season ran them; no rule was found for
//! the audi-r8-hit or the mtr-496r: these three keep theirs.
//!
//! **Dirty air** ([`dirty_air`], [`lc_sim::v4::wake_v4::DirtyAirV4`]): the share of its downforce a Formula 1 car loses
//! behind another, front axle to front axle, from the FIA's simulations as reported by The Race
//! (https://www.the-race.com/formula-1/exclusive-new-data-f1-aero-losses-ruining-close-racing). Every other class keeps
//! V4's one wake: no source was found for GT, LMDh, prototype or road cars.
//!
//! | Leader | 10 m behind | 20 m behind | Decay length |
//! |---|---|---|---|
//! | lc26, f12026-car | 20 % | 10 % | 14.4 m, through both |
//! | lc25 (the 2022 rules' cars as they had become) | 24 % | 20 % | V4's own 56 m; only the 20 m figure is published |
//! | f1-2007 | 45 % | 35 % | 39.8 m, through both [analogue: the 2019 car, the nearest one given; not the same rules] |
//! | mclaren-mp4-13 | 45 % | 35 % | as the f1-2007, by the same analogue |
//!
//! How the front and the rear share the loss isn't published: as in V4's one wake, 0.28 to 0.16.
//!
//! **Drag** ([`drag_scale`], applied by [`apply_grip_and_brakes`]) over the config's: the body's `drag` and every wing's
//! `lutAOA_CD`, so every aero package and wing click carries the same share. The lift (but for [`lift_scale`]), the
//! cooling openings' drag and the tow stay the config's:
//!
//! | Car | Drag | Low-drag package CdA (m², ρ 1.20, terminal) |
//! |---|---|---|
//! | lc-lmdh | ×0.88 | 0.874, config's 0.993 |
//! | amg-gt3 (and the BMW M4 GT3 on its physics), lc-gt3 | ×1.07 | 1.066, config's 0.997 (default package 1.156, 1.080) |
//! | liana | ×1.09 | 0.863 (the body; it has no wings), config's 0.792 |
//! | vw-scirocco-gtx | ×2.02 | 0.669 (body and its two small wings; the published 0.66–0.68), config's 0.331 |
//! | zonda-c12r | ×1.049 | 0.906 (its wings and floor; the class analogue's, the module's **Zonda aero**), config's 0.864 |
//! | legends-car | ×0.90 | 0.814 (the body; its two spoilers' drag is 0), config's 0.904 |
//! | mx5-cup | ×0.91 [derived] | 0.77 (its floor's three parts; the road car's coast-down), config's 0.845 |
//!
//! **Lift** ([`lift_scale`], applied by [`apply_grip_and_brakes`]) over the config's: the body's `front_lift` and
//! `rear_lift` and every wing's `lutAOA_CL`, so the balance between the axles stays the config's:
//!
//! | Car | Lift | ClA (m², ρ 1.225, 150 mph) |
//! |---|---|---|
//! | zonda-c12r | ×0.477 | 1.993, front 44.9 % (the config's share); config's 4.177 |
//! | porsche-911-rsr | ×1.20 [estimate] | 3.42 at 200 km/h (622 kg at ρ 1.16), front 47 % (the config's share); config's 2.85 (521 kg) |
//!
//! **Cold pressures** ([`cold_pressure_psi`], applied by [`apply_grip_and_brakes`] to the slicks). The hot pressure each GT
//! car's slick grips best at in its data, 26 to 27 psi, is a real one: the FIA's LMGT3 minimum on a car at temperature is
//! 1.80 bar at Qatar 2024 (Decisions 24 and 25) and 1.85 bar at Le Mans 2026 (Decision 15), its Hypercar minimum 1.8 bar at
//! Qatar 2024, 26.1 psi. No GTE's is published [analogue: those]. But the RSR's, the 488's, the Vantage's and the M6's data
//! fills them for a gas temperature V4's tyres don't settle at: the RSR and the Vantage, at 16 psi cold, settled at 24 in front
//! and 22.4 behind, a car the FIA's sheet would keep off the track. Here each axle starts at what brings it to its own
//! optimum when the gas has settled [derived: V4's own temperatures], the mean over four circuits (Road America, Sebring,
//! Watkins Glen and VIR), nine laps each at the AI's limit on 25 °C of air:
//!
//! | Car | Gas, front and rear | Hot, on the config's cold pressure | Optimum | Cold, front and rear | Config's |
//! |---|---|---|---|---|---|
//! | porsche-911-rsr | 109 and 90 °C | 24.1 and 22.4 | 26 | 17.5 and 19.0 | 16 |
//! | aston-vantage-gte | 107 and 90 °C | 23.8 and 22.4 | 26 | 18.0 and 19.0 | 16 |
//! | ferrari-488-gte | 103 and 96 °C | 29.4 and 28.6 | 26 | 18.0 and 18.5 | 21 |
//! | bmw-m6-gt3 | 113 and 92 °C | 28.2 and 26.0 | 27 | 18.0 and 20.0 | 19 |
//!
//! Set to the garage's half psi; from one circuit to another each moves by up to 0.3. The AMG's and the LC-GT3's 140 kPa
//! cold is their class's published figure and stays: in the same stints they settle 3.2 psi over their optimum in front and
//! 1.6 behind, 0.8 and 0.4 % of their grip. The game's garage has the same pressures on V4
//! (`src/lib/sim/v4-cold-pressure.ts`).
//!
//! **Downforce in a slide** ([`aero_yaw_gain`], applied by [`apply_grip_and_brakes`]). A GT car's data gives each element
//! of its aero one figure, the share of its lift that goes per radian of slide: `1 + gain × |yaw|`. On the RSR, the 488, the
//! Vantage and the M6 it is −0.05 to −0.18, and none on a few parts of the floor. The AMG's and the LC-GT3's data has none,
//! and their config holds an estimate instead, 9 % off the rear wing at 10° and 24 % at 20°, so in a slide they lost twice
//! the rear downforce of the others and their balance went forward. Here their splitter, floor and rear wing have −0.10
//! [analogue: the class's other GT3, whose wings and floor have it]: 1.7 % at 10°. The forward speed squared, which the lift
//! goes by, takes its share from every car alike. No measurement of a GT car against yaw is published.
//!
//! **Zonda aero** [analogue: McLaren F1 GTR, 1997 long-tail, high-downforce trim]. The Zonda's data makes ClA 4.18 m² at
//! CdA 0.86 (L/D 4.8), 12.3 kN at 250 km/h: about twice a GT1 car's. No downforce, drag or Cl/Cd of the Zonda GR (the
//! car's racing version, 2003-04) is published, and its top speed is given anywhere from 295 to 338 km/h, by fan and
//! game sites only. The class analogue, chosen as the closed GT1 coupé of its years with a published, measured pair:
//! the F1 GTR long-tail, 1234 lbf of downforce with 561 lbf of drag at 150 mph (L/D 2.2; Simon McBeath, *Competition Car
//! Downforce*, as collected at http://www.mulsannescorner.com/data.html), so ClA 1.993 and CdA 0.906 m² at ρ 1.225 (the
//! figures name no air; the standard sea-level air, which is also this sim's). The same page gives the range of the
//! class: the Panoz GTR-1 (1997) 1654 lbf, the Toyota GT-One (1999) 1980 lbf with 596 lbf of drag, all at 150 mph. Its
//! front share is not published, so the Zonda keeps its data's 44.9 %. Both scales are one figure each across every
//! element, the floor's included, so the data's balance, pitch response and wing clicks stay as they are.
//!
//! **Power and shift point** ([`crank_torque_data`], [`power_scale`] and [`torque_anchors`] on the engine's `powerCurve`
//! (the first two on its `outputPowerCap` curve too), [`redline_rpm`] on `gearbox.gears.redline_rpm`, [`upshift_rpm`] on
//! `gearbox.gears.upshift_rpm`, applied by [`apply_grip_and_brakes`]):
//!
//! | Car | Power | Peak (kW) | Upshift (rpm) | Config's |
//! |---|---|---|---|---|
//! | liana | crank torque data, ×0.92 | 76.0 | 6200 | 82.6 kW, 6500 rpm |
//! | vw-scirocco-gtx | crank torque data, ×0.92 | 105.2 | config's | 114.4 kW |
//! | bmw-m1-procar | ×1.046 | 345.8 (470 PS, the maker's) | config's | 330.6 kW |
//! | ligier-jsp4 | ×1.045 | 283.2 (385 hp, the maker's) | config's | 271.0 kW |
//! | ka100 | ×1.096 | 16.2 (22 hp, dealers and press) | config's | 14.8 kW |
//! | chaparral-2d | ×1.108 | 313.2 (420 hp, the car's museum) | config's | 282.7 kW |
//! | ferrari-488-gte | ×0.92 | 378.5 [derived: its class's straight-line speed, and the 911 RSR's power for its weight] | config's | 411.4 kW |
//! | oreca-07 | ×0.959 | 400.0 (the ACO and FIA's LMP2 limit since 2021) | config's | 417.0 kW |
//! | nissan-r32-jtcc | ×1.048 | 397.2 at 7600 (the maker's 405 kW at 7600 and 490 Nm at 6000 disagree; split) | config's | 379.0 kW at 7600 |
//! | mx5-cup | crank torque data, ×0.92 | 135.1 (Mazda's 181 hp at the crank is 135.0) | config's | 146.9 kW |
//! | mclaren-mp4-13 | ×1.046 | 567.0 (760 bhp, as published) | config's | 542.0 kW |
//! | fr35-2014 | ×0.976 | 404.7 (the published 395 kW and 450 Nm disagree with the curve; split) | config's | 414.6 kW |
//! | euronascar | ×1.064 | 298.5 (400 bhp, the series') | config's | 280.5 kW |
//! | legends-car | ×0.937 | 100.7 (135 hp, the maker's) | config's | 107.5 kW |
//! | porsche-934-rsr | 588 Nm at 5400, 487 Nm (357 kW) at 7000 ([`torque_anchors`]) | 357.0 | 6900 | 395.6 kW at 7000, 546 Nm at 5400, 7200 rpm |
//!
//! The Porsche 934 of 1976 made 485 PS (357 kW) at 7000 rpm (Porsche's press kit on its turbos,
//! https://newsroom.porsche.com/en/press-kits/50-years-porsche-turbo/Porsche-and-turbo-technology-in-motorsport--from-pioneer-to-world-champion.html;
//! the 7000 from Stuttcars, https://www.stuttcars.com/porsche-934/) and 588 Nm at 5400 rpm (Ultimate Car Page,
//! https://www.ultimatecarpage.com/spec/1663/Porsche-934.html, and Stuttcars). No one factor meets both on its curve
//! (×0.90 at 7000, ×1.08 at 5400), so the factor goes straight from one to the other between them and holds past
//! each: below 5400 and past 7000 the curve keeps its data's shape, and the turbo its data's onset.
//!
//! Its redline was set at 7000 rpm (Stuttcars, the same page; [`redline_rpm`]), against its data's 8400, so the limiter
//! cuts there, and the auto box shifts up at 6900 [derived: under that limiter, the power level from 6500], against its
//! data's 7200. The game's rev lights, shift beep and limiter sound follow (`src/lib/sim/v4-revs.ts`). V3 keeps 8400.
//!
//! The Suzuki Liana's is **this model's own fit** (17 Dec 2026) to its published figures, the 1.6 sedan of 2004–07
//! with the 5-speed manual: 78 kW, 0–100 km/h in 11.7 s, 175 km/h, kerb weight 1125 kg [cars-data.com, "Suzuki
//! Liana 1.6 Exclusive", a spec aggregator; no maker's sheet. The page's own performance table gives 170 km/h]. Its
//! gear ratios are the published Aerio's already. On its config it ran 11.75 s and 184.3 km/h at ρ 1.20 in 5th, on
//! the TS model the same. The fit takes power and drag together, with the weight and the shift:
//! - power: its curve's 144 Nm at 4000 rpm is the M16A's published crank torque, 144 Nm at 4000 (auto-data.net,
//!   https://auto-data.net/en/suzuki-liana-sedan-i-facelift-2004-1.6i-107hp-16511, an aggregator), entered as the
//!   torque after the driveline as the Scirocco's was ([`crank_torque_data`]). The driveline's loss off it gives
//!   76.0 kW at 5500 rpm, 2.6 % under the published 78 kW at 5500, left as the data has it;
//! - 1130 kg with the driver and no fuel. The source doesn't say whether its kerb weight counts a driver and fuel:
//!   with a 75 kg driver and no fuel it is 1090–1165 kg either way, and 1130 is inside (its config's 1250 is 120 kg
//!   over it);
//! - drag ×1.09 (CdA 0.863 m²): what 175 km/h in 5th takes at that power and the model's driveline and rolling
//!   losses. No Cd is published; on a frontal area of 2.1–2.2 m² it is a Cd of 0.39–0.41, high for its class;
//! - the upshift at 6200 rpm, from 6500: with that drag the car never reached 6500 in 4th and topped out there at
//!   170.3 km/h and 6393 rpm, 8 % under the power it makes in 5th at the same speed (5580 rpm, by the 5500 peak). At
//!   6200 it takes 5th, and the earlier shifts in the low gears cost 0.06 s to 100 km/h.
//!
//! It then runs 0–100 km/h in 12.15 s and 175.2 km/h in 5th at 5566 rpm (ρ 1.20), against the published 11.7 s (the
//! 2.6 % of power under the published) and 175 km/h in 5th. Before the crank torque (17 Dec), a fitted ×0.944 on the
//! power and ×1.13 on the drag gave 11.65 s and 175.7 km/h.
//!
//! **Engine braking** ([`coast_scale`] on `engine.coastCurve`, applied by [`apply_grip_and_brakes`]): the data's coast
//! curves have no source, and no motored torque is published for the engines here. Where a curve is above what a warm
//! petrol engine of its size is estimated to motor at, the whole curve is scaled down to meet that upper bound at 75 % of
//! the redline [derived]: 7.958 × L × (1.30 F + 1.05 bar, + 0.15 with a turbo) Nm, F = 0.40 + 0.25 q bar, q = rpm ×
//! stroke (mm) / 80 000. F is a 1.6 l petrol four's friction, 0.80 bar at 1800 rpm and 1.30 at 3600 (MIT 2.61, lecture 19,
//! Fig. 13-1,
//! https://ocw.mit.edu/courses/2-61-internal-combustion-engines-spring-2017/ad971a51c4a7f2db8a20f9570c870f0d_MIT2_61S17_lec19.pdf),
//! moved to other strokes by mean piston speed; 1.30 times it, 1.05 bar of pumping and the turbine's 0.15 bar are the
//! top of an allowance [guess]. It bounds the figure; it is not the engine's own.
//!
//! | Car | Engine | At | Data | Upper bound | Factor |
//! |---|---|---|---|---|---|
//! | mx5-cup | 2.0 l four, 91.2 mm stroke | 5625 rpm | 64.9 Nm | 58.2 Nm | 0.896 |
//! | porsche-934-rsr | 3.0 l turbo flat six, 70.4 mm stroke | 5250 rpm ([`redline_rpm`]) | 102.4 Nm | 76.9 Nm | 0.751 |
//!
//! **KA100** (ka100; [`power_scale`], [`rotating_inertia`]): against a real KA100's qualifying log (local only, not
//! in the repo), its data's kart had half the drive and 25–30 % less lateral grip. The data's part, fixed here: the
//! engine 10 % under its published 22 hp, and 60 kg of equivalent rotating mass on a 161 kg kart, from wheels of 0.15 /
//! 0.20 kg·m² and an engine of 0.0055. With 22 hp and the engine and wheels at their computed 0.003 and 0.019 / 0.042,
//! its drive at 14 / 17 / 20 / 23 / 26 m/s is 0.364 / 0.304 / 0.245 / 0.181 / 0.130 g (from 0.276 / 0.243 / 0.190 /
//! 0.137 / 0.094; the log's 0.35 / 0.37 / 0.37 / 0.23 / 0.18). Its lateral, 1.15–1.37 g against the log's 1.6 ± 0.1, is not
//! the data's: the locked axle costs it 20–25 % (1.45–1.52 g on an open differential) because V4's steer jacking
//! leaves the inside rear with about 30 % of the axle's load in a steady turn, where a kart lifts it; the tyres' window
//! is worth 1–3 %.
//!
//! Its tyres ([`tyre_size`], 18 Dec) are the Kenda K404s its wheel inertias were computed on, 0.1335 / 0.145 m from the
//! data's 0.130 / 0.136. On the data's 8.4 final drive the engine then turns 57.3–58.2 rad/s per m/s from 14 to 26 m/s
//! (61.0–62.1 on the data's), against the log's median of 58.9 (55.6–64.2, wheelspin included), and the kart tops out
//! at 106.0 km/h on the 16,000 rpm limit (99.7 on the data's) against the log's 107.7 km/h (99.5th percentile). Its
//! full-throttle drive from 8 m/s on flat ground at 14 / 17 / 20 / 23 / 26 m/s goes from 0.346 / 0.365 / 0.273 / 0.195 /
//! 0.134 g to 0.300 / 0.338 / 0.278 / 0.211 / 0.138 g (this measure, not the one above).
//!
//! **Aero kit** ([`aero_kit`], applied by [`apply_grip_and_brakes`]): one more element on the config's wings, which follows
//! the rear package and the rear wing clicks and adds a fixed lift and drag from the `balanced` package up; the `low`
//! package's 20° less rear wing turns it off, so a car spawned in `low` runs exactly the config's aero:
//!
//! | Car | ClA (m²) | CdA (m²) | Front share | `balanced` ClA, front, L/D (V4 map, static ride height) |
//! |---|---|---|---|---|
//! | oreca-07 | 2.0 | 0.18 | 36.99 % | 5.79 m², 36.7 %, 6.6 (config's 3.79 m², 36.5 %, 5.5) |
//! | f1-2007 | 1.5 | 0.12 | 42 % | 4.86 m², 42.1 %, 3.3 (config's 3.36 m², 42.2 %, 2.5) |
//!
//! The Oreca's is **this model's own fit** (16-17 Dec 2026): IMSA's mandatory sprint kit, which the config does not
//! carry (its `balanced` is the low-drag shape), with the 5500 Nm brakes and its tyre load curve (made with a 3.5 %
//! lateral scale at its data's 417 kW; at the class's 400 kW the scale is gone, below). Its limit lap over the AMG's in the same tool (Daytona: the file line, ρ 1.197; the others: verdict's
//! file-and-sim-path mean, ρ 1.16; 30 kg of fuel) against the real LMP2/GTD gap, each ±0.010:
//!
//! | | Daytona | Sebring | Watkins Glen | Road America |
//! |---|---|---|---|---|
//! | Real gap | 0.920 | 0.92 | 0.89 | 0.90 |
//! | Kit and brakes | 0.917 | 0.918 | 0.918 | 0.924 |
//! | With the tyre fit | 0.910 | 0.911 | 0.897 | 0.909 |
//!
//! The Daytona trap stays 293.8 km/h (real 295.2) and the `low` package's at Le Mans 317.6 (1.9 km from 160 km/h). The
//! fit sits at the edges: on a flat calculation Daytona, Sebring and Road America move together under every factor
//! tried (grip, lift, drag, mass, power, the load curve), so a 0.02 gap between Daytona and Road America is met only at
//! the window's edges. Known difference kept: the car runs its own data's rev limit and mass, not IMSA's
//! 8000 rpm in gears 1–5 (8500 in 6th) and 950 kg, which would cost it about 0.3 s at Daytona and 0.1–0.5 s at Sebring.
//!
//! **At the class's 400 kW** (×0.959, above; 17 Dec 2026) the 3.5 % lateral scale, which stood in for the extra power,
//! is taken out and nothing is fitted in its place. Its limit lap over the AMG's (each car's V4 plan on the circuit
//! file's GT3 line, power- and grip-limited, ρ 1.16, its g-g-v table's fuel; Daytona's file is not in this checkout):
//!
//! | | Sebring | Watkins Glen | Road America |
//! |---|---|---|---|
//! | Real gap | 0.92 | 0.89 | 0.90 |
//! | 400 kW with the 3.5 % scale | 0.919 | 0.913 | 0.915 |
//! | 400 kW, no scale | 0.909 | 0.902 | 0.906 |
//!
//! The mean is 0.003 slow of the real one's; Sebring sits 0.001 quick of its window and Watkins Glen 0.002 slow, which
//! no grip factor closes together, as before.
//!
//! Both tables were measured on the data's 0.355 m front tyre. The real 30/68-18's 0.340 m ([`tyre_size`], 18 Dec)
//! has not been re-run on them; on the same 5500 Nm it brakes the fronts 4 % harder.
//!
//! The F1 2007's is **this model's own fit** (17 Dec 2026) to two 2007 Q2 laps: Monaco 75.431 s, the session's best
//! (Alonso, McLaren), and Istanbul 86.936 s, which is Hamilton's McLaren and not the session's best (Alonso's 86.841 s;
//! the Ferraris' best, Räikkönen's, 86.902 s; formula1.com, 2007 Monaco and Turkish GP qualifying,
//! https://www.formula1.com/en/results/2007/races/812/monaco/qualifying and
//! https://www.formula1.com/en/results/2007/races/819/turkey/qualifying), on the supersoft with 15 kg of fuel at ρ
//! 1.16. On its config (680 kg, 4200 Nm) the limit lap is 4.5 % (Monaco) and
//! 6.6 % (Istanbul) slow of them, on the TS model about as much: the car's data, not V4's. The fit:
//! - its mass, 605 kg: the 2007 F1 minimum with the driver (FIA 2007 Formula One Technical Regulations, art. 4.1);
//! - a kit of ClA 1.5 m² at L/D 12.5, the efficient underbody load the config's wings and four floor elements do not
//!   carry, split 42 % front, the config's own balance at its static ride height;
//! - 5000 Nm of brake torque: with the kit's load the config's 4200 Nm stopped it on torque, not grip, from 250 km/h
//!   (4.72 g at full pedal); 5000 gives 4.92 g there, and more torque no more.
//!
//! The limit lap then runs 1.3 % under the Q2 lap at Monaco and 0.7 % over it at Istanbul; no grip scale is needed.
//! Monaco's lead over Istanbul is the circuit's, not the kit's: on its config it already sits 2.1 points quicker against
//! its Q2 lap than Istanbul, and 2.0–2.3 with every kit tried (ClA 2.0 / CdA 0.15: −2.3 % and −0.3 %; 2.5 / 0.20: −3.1
//! % and −0.9 %); the smallest kit that keeps Istanbul under +1 % keeps Monaco inside −1.5 %. The car at its ride height
//! at speed (11 and 29 mm): ClA 4.76 m², CdA 1.50 m², L/D 3.2 (config's 3.33, 1.39, 2.4); 4.35 g across at 281 km/h
//! (3.3 on its config); 295.8 km/h flat out at ρ 1.16 (304.5 on its config). Published figures for F1 cars of the period
//! (frontal area about 1.5 m², Cd 0.7–1.1, so CdA 1.05–1.65; 4–5 g in fast corners) bracket these; no 2007 car's own ClA
//! is published, so the kit is a plausible size, not a measured one.
//!
//! **TS parity, no factor** ([`ts_parity`]): the cars checked on V4 against the TS model (V3, bit for bit its port) with
//! nothing applied, because nothing is needed: on their default setup and gear set, the limit lap within ±1 % of the TS
//! model's on the same line and the top speed within 2 km/h, and the Rust AI driving 10 laps on each model within 1 %
//! (16-17 Dec 2026). None has a real reference on a circuit the game has: **TS parity, no real
//! reference**, this model's own check, not a fit to the car. Limit lap V4 over the TS model, mean of the class's
//! circuits (Sebring, Watkins Glen, Road America and VIR on the GT line `roGt3`, the prototype line `ro` for
//! prototypes; Spielberg, Monaco and Istanbul on `ro` for single-seaters; RISE short, VIR and Spielberg for the CAT04
//! and the kart), and the flat-out top speed at ρ 1.16:
//!
//! | Car | Lap V4/TS | Top speed V4, TS (km/h) | Real reference |
//! |---|---|---|---|
//! | mtr-496r | +0.43 % | 298.8, 298.8 | none |
//! | audi-r8-hit | +0.01 % | 314.9, 315.0 | none |
//!
//! The one with a reference, the Vanwall 680 (+0.49 %, 340.9 against 340.8 km/h), was checked the same way on steel
//! discs in both models and met it: at Sebring in 2023 WEC qualifying it ran 1.020 times the best Porsche 963's lap,
//! 1.031 the best LMDh's and 1.041 the pole (a Ferrari 499P); on V4, against the LC-LMDh in the same tool, it ran 1.038.
//! No factor. It is off the list now that V4 runs its carbon discs ([`brake_disc_material`]); re-checked on them in the
//! same tool (18 Dec 2026), it runs 1.037 (107.608 s against the LC-LMDh's 103.735 s), still inside the real 1.020–1.041.
//!
//! The R33 JGTC (+0.21 %, 272.9 against 273.0 km/h) was checked the same way and is off the list now: its brakes are V4's
//! own (**Grip and brakes**), the data's having stopped it on torque rather than grip. So are the Copa Montana (+0.13 %,
//! 243.7 against 243.6; its brakes, and its tyres' relaxation length, [`relaxation_length_y`]), the MX-5 GT4 (+0.20 %,
//! 258.2 against 258.2 km/h; its tyres' relaxation length), the GT-R GT1 (+0.41 %, 269.4 against 269.4 km/h, on its
//! config's wheelbase; V4's own is [`wheelbase_m`]) and the F12026 (+0.12 %, 301.2 against 301.4 km/h; its brake
//! bias, [`brake_front_share`]).
//!
//! **Scirocco** (vw-scirocco-gtx; [`crank_torque_data`], [`tyre_size`], [`chassis_mass_kg`], [`drag_scale`]): the
//! VW Scirocco 1.8 16V GTX of 08/85–12/88 at its maker's figures (ADAC Autokatalog,
//! https://www.adac.de/rund-ums-fahrzeug/autokatalog/marken-modelle/vw/scirocco/ii/251956): 102 kW (139 PS) at 6100
//! rpm, 168 Nm at 4600, 185/60 R14, 1000 kg EU kerb weight, 0–100 km/h in 8.3 s and 207 km/h. Its data matched the
//! top speed for the wrong reasons:
//! - its power curve is the crank's torque (168 Nm, the maker's) entered as the torque after the driveline, so the
//!   crank made 114.4 kW; the driveline's loss off it gives 105.2 kW, 3 % over the maker's peak at 6400 rpm, the
//!   curve's own shape (1 % over at the maker's 6100);
//! - its 195 tyre of 0.2475 m on a 0.19 m rim is no size the car had and 14 % small, so 207 km/h came at 7480 rpm on the
//!   rev limit's edge: on the maker's 185/60 R14 (0.289 m) it is 6460 rpm in 5th, past the power peak, as a top speed
//!   should be;
//! - 963 kg with the driver and no fuel (the kerb weight less 90 % of the 55 l tank), from the config's 1020;
//! - with those the data's drag (CdA 0.331 m², which its own config calls low) gives 232 km/h. The published figure is
//!   Cd 0.38–0.39 on 1.74 m², CdA 0.66–0.68 m² for the Scirocco GTX (J. Katz, *Race Car Aerodynamics*, Bentley 1995,
//!   its table of passenger cars after Hucho; quoted at
//!   https://www.buildyourownracecar.com/race-car-aerodynamics-basics-and-design/): ×2.02 puts the car on 0.669.
//!
//! It then runs 0–100 km/h in 8.10 s (the maker's 8.3) and 213.0 km/h in 5th at 6638 rpm (ρ 1.225), from 7.70 s and
//! 206.8 km/h at 7481 rpm on its config (the TS model 7.65 s and the same top speed).
//!
//! **Open: 2.9 % over the maker's 207 km/h.** No factor takes it up; the likely cause is a loss at speed the model
//! under-counts. The first lead is the tyres' rolling resistance at speed: the data's `0.01 + 9.9e-7·v²` (v in m/s) is
//! 0.0105 at 80 km/h, a road tyre's, but only 0.0133 at 207 km/h; an empirical law of the same form, `0.005 + (0.01 +
//! 0.0095·(v/100)²)/p` (v in km/h, p in bar; Engineering ToolBox, its constants unsourced, so not applied), is about
//! 0.030 there at 2 bar, enough to take most of the 2.9 %. The second is the driveline's fixed 0.92, which has no loss
//! growing with speed.
//!
//! **Tyre construction** ([`tyre_construction`]): how a car's tyres are built sets V4's belt mass where the tyre's own
//! mass is not known ([`tyre_mass_kg`]), at its type's mass per square metre of tread and sidewall
//! ([`lc_sim::v4::belt::TyreConstruction`]: radial slick 10.0, F1 slick 8.5, bias-ply 9.0, treaded 11.5 kg/m²). By
//! class and era: racing moved from bias-ply to radial from the late 1970s (F1 in the early 1980s, sports and touring
//! cars through the 1980s):
//!
//! | Construction | Cars |
//! |---|---|
//! | bias-ply slick | bmw-m1-procar (1979-80 Procar), porsche-934-rsr (1976 Group 4), chaparral-2d, chaparral-2d-67 (1966-67 racing cross-plies), ka100 (kart slicks; its own masses rule) |
//! | F1 slick | f1-2007, lc25, lc26, f12026-car, mclaren-mp4-13 |
//! | treaded | vw-scirocco-gtx (185/60 R14), liana (a road car), legends-car (205/60 R13, treaded) |
//! | radial slick | every other car (cat04: the 2011 car's 205/55 R13 radials), and a car not known |
//!
//! **Track** ([`track_widths_m`], applied by [`apply_track_widths`]) in place of the config's: the Porsche 934's 1481 and
//! 1506 mm (Ultimate Car Page, https://www.ultimatecarpage.com/spec/1663/Porsche-934.html), against its data's 1430 and
//! 1501 mm, whose front its data's own drawing stands 9 cm wider.
//!
//! **Wheelbase** ([`wheelbase_m`], applied by [`apply_wheelbase`]) in place of the config's: the Nissan GT-R GT1's is
//! 2.780 m on Nissan's 2010 GT1 sheet (length 4730 mm, width 2040, wheelbase 2780, tracks 1675 / 1710; reproduced at
//! https://motorward.com/?p=10262). The config has the sheet's width and tracks on a 2.590 m wheelbase, which passes 7 %
//! too much load between the axles. The weight share stays (54 % front), and each part keeps its distance to the axle it
//! belongs to: the splitter and the floor's front end move with the front axle, the rear wing, the floor's rear end and
//! the tank with the rear one. The body's and the diffuser's elements, which read the mean ride height, stay:
//!
//! | z from the centre of gravity (m) | Config, 2.590 | V4, 2.780 |
//! |---|---|---|
//! | Front axle | +1.191 | +1.279 |
//! | Rear axle | −1.399 | −1.501 |
//! | Splitter | +1.80 | +1.89 |
//! | Rear wing | −2.36 | −2.46 |
//! | Tank | −0.85 | −0.95 |
//! | Floor (plank) ends | +1.95, −1.75 | +2.04, −1.85 |
//!
//! The body's plan, taken off the drawn car (4.38 m, short by the same 7 %), stretches with the wheelbase to 4.70 m of
//! the sheet's 4.73, and the game draws the car stretched as much on V4. The body's inertia was taken over the real 4.73 m
//! already. The floor elements' tables lie on the body's whole pitch, rake at rest included, so they move by the change in
//! that rake (−0.05°) and give at rest what they gave. V3 keeps 2.590 m.
//!
//! The Porsche 934's is 2.270 m (Ultimate Car Page, https://www.ultimatecarpage.com/spec/1663/Porsche-934.html; the
//! German history gives 2.268, https://de.wikipedia.org/wiki/Porsche_934), against its data's 2.296, the same way: its
//! tank, in the nose, moves with the front axle, and the game draws the car 1.1 % shorter on V4. V3 keeps 2.296 m.
//!
//! **Static toe** ([`static_toe_deg`], onto the garage tables' `static_toe_deg` in [`crate::SimWorld::spawn_car`], so the
//! garage's toe changes add to it): how far each wheel is turned in with the steering straight, at the position the data
//! draws the suspension at (V4's links add what the wheel turns from there to the ride height: **Ride height**). The
//! configs' hardpoints leave it out, so without it these cars run none. Each car's own data has it as a length its tie rod
//! is made longer by; the upright is turned about its kingpin axis (its ball joints, a strut's top for the upper) until the
//! rod is that long, and the angle is the wheel's heading then (+ toe-in). Lengthening the rod turns the wheel out where
//! its outer joint is ahead of the axis, in where it is behind:
//!
//! | Car | Front rod (mm), joint ahead of the axis (mm), toe (°) | Rear rod, joint, toe |
//! |---|---|---|
//! | aston-vantage-gte | −0.10, 151, 0.04 | −0.10, 150, 0.04 |
//! | bmw-m1-procar | 0.20, 135, −0.09 | 0.15, −90, 0.10 |
//! | bmw-m6-gt3 | 0.10, 133, −0.04 | 0 |
//! | cat04 | −0.30, 38, 0.47 | 0 |
//! | chaparral-2d | 0.25, 138, −0.10 | 0.40, −202, 0.12 |
//! | chaparral-2d-67 | 0.25, 138, −0.10 | 0.70, −202, 0.21 |
//! | copa-montana | 1.18, 124, −0.53 | 0 |
//! | euronascar | 0.20, 120, −0.10 | 0 (solid axle) |
//! | f1-2007 | 0.30, 47, −0.36 | 0.50, −114, 0.25 |
//! | ferrari-488-gte, porsche-911-rsr | 0 | −0.10, 262, 0.02 |
//! | liana | 0.06, 135, −0.03 | Suzuki's 0.125 at rest, 0.03 (below) |
//! | ligier-jsp4 | 0.10, 99, −0.06 | 0.50, −86, 0.33 |
//! | mtr-496r | 0 | 0.70, −163, 0.25 |
//! | mx5-cup | 0.28, 125, −0.14; the guide's −0.08 (**Ride height**) | −0.26, 158, 0.10; the guide's 0.27 |
//! | mx5-gt4 | −0.20, 125, 0.10 | −0.30, 158, 0.11 |
//! | nissan-r32-jtcc | −0.40, −116, −0.20 | −0.20, −162, −0.06 |
//! | nissan-r33-jgtc | 0.50, −126, 0.23 | 0.50, −180, 0.16 |
//! | porsche-934-rsr | 0.55, 139, −0.25 | 0.10, −137, 0.04 |
//! | vw-scirocco-gtx | Volkswagen's −0.125 at rest, 0.075 (below) | 0.15, 393, 0.06 (−0.02, and its camber's 0.08: **Ride height**) |
//! | zonda-c12r | 0.50, 127, −0.23 | 0.50, −125, 0.22 |
//!
//! Seven cars' profiles give their toe themselves, in their registration's garage tables, which rule over this table: the
//! LMDh −0.12 / 0.12, the Audi −0.04 / 0.06, the Oreca 0 / 0.20, the Vanwall −0.08 / 0, the McLaren MP4-13 −0.07 / 0.10,
//! the FR3.5 −0.21 / 0.05 and the Legends car −0.40 / 0 (its data's rod, 0.70 mm on a joint 97 mm ahead, makes −0.42; a
//! Legends shop's baseline for an asphalt oval is 1/8 to 1/4 in out in all, 0.16 to 0.32° a wheel). They are here as well for a
//! registration without the tables (the g-g-v measurement's). The Nissan GT-R's data has none. The AMG GT3's second
//! reference set has 0.15 mm at both ends (−0.08 / 0.08), but its geometry and cambers are its own and its
//! calibration on real laps was made without toe, so it keeps none, as do the cars whose data gives none (lc-gt3, lc25,
//! lc26, f12026-car).
//!
//! The Liana's rear toe is Suzuki's own, for its data's lies outside Suzuki's tolerance: −0.15 mm on a rod 59 mm behind
//! the axis turns both rear wheels out, −0.15° each, 3.1 mm over the two. Suzuki sets them in by 2.6 ± 2 mm in all, on a
//! toe gauge at the tyre: 1.3 mm a wheel over the 185/65 R14's 596 mm, 0.125° (service bulletin TS 01 02033, the wheel
//! alignment table of the 2003 manual of the Aerio, as the Liana was sold in America; bulletin TS 05 11225 takes back the
//! 6.2 mm later manuals print, which wore the rear tyres, for the same 2.6). The rest of the data lies inside that table
//! and stays: front toe 0 ± 2 mm (−0.8 at the ride height), camber +0°10′ ± 1° (−0.42°) and +0°36′ ± 1° (+0.39°). That is
//! the first cars' table, this one's (2002); from 2004 the rear camber is −1°15′ ± 1°. That is each rear wheel's toe where
//! the car stands. The links turn it in 0.096° of that over the 22.5 mm from where they are drawn, so its static toe is
//! 0.03°.
//!
//! The Scirocco's front toe is Volkswagen's own, for its data's lies outside Volkswagen's tolerance: 0.65 mm on a rod
//! 124 mm ahead of the axis is −0.29° where the car is drawn and −0.69° a wheel where it stands. Volkswagen sets the two
//! wheels to −15′ +10′/−15′ in all, so −0.125° each (the Golf Mk1's workshop manual, "Checking wheel alignment",
//! https://workshop-manuals.com/volkswagen/golf-mk1/running_gear/wheels_tyres._axle_align/wheels_and_tyres/checking_wheel_alignment/).
//! That page covers the Mk1 Golf and Scirocco up to 81 kW; the same collection's Scirocco of 1978-92 agrees; neither lists
//! the 16V by itself. The links turn each wheel out 0.20° over the 27.9 mm, so its static toe is +0.075°. The
//! rest of the page bears the data out at rest (front camber +20′ ± 30′: 0.35°; rear −1°15′ ± 35′: −1.58°; rear toe +20′ ± 20′
//! in all: 0.09° a wheel), but for the caster, 1°50′ ± 30′ against the data's 4.0°, which stays the data's.
//!
//! **Ride height** ([`ride_offset_m`], onto [`lc_sim::vehicle::VehiclePhysics::set_v4_ride_offset_m`], and
//! [`rear_hardpoints`], both in [`crate::SimWorld::spawn_car`]): a ported car's data draws its suspension at one height
//! and its springs hold it at another, `d` further up (− down). The configs' hardpoints, the data's `STATIC_CAMBER` and
//! its tie rod's length all hold where it is drawn. V4 takes the links where the car stands, so the camber and toe the
//! wheels gain over `d` come out of the links, and so do the roll centre, the anti-dive, the camber gain and the rack's
//! ratio there. The garage goes on showing the data's own camber, and its changes add to it. Springs, bump and droop
//! stops, heave gaps and motion ratios don't move with `d`: the configs give them from the ride height already.
//!
//! `d` is from the car's own data: how far above its drawn height the hub is where the springs on their rod lengths carry
//! the static load (the configs' `modCornerStops`; the CAT04's, the MX-5's and the M6's springs stiffen, by
//! `F = kx + px²/2`). In mm, with the camber (°, + top out) drawn → at rest and the toe (°, + in) at rest:
//!
//! | Car | Front `d`, camber, toe | Rear |
//! |---|---|---|
//! | aston-vantage-gte | −8.4, −3.00 → −2.77, +0.10 | −4.9, −1.60 → −1.45, +0.04 |
//! | audi-r8-hit | −1.5, −3.10 → −3.07, −0.03 | −13.0, −2.60 → −2.40, +0.09 |
//! | bmw-m1-procar | −8.2, −1.60 → −1.62, −0.06 | −32.3, −0.60 → 0.24, +0.10 |
//! | bmw-m6-gt3 | 1.3, −3.50 → −3.50, −0.03 | 11.4, −2.70 → −3.15, +0.01 |
//! | cat04 | 21.5, 0.00 → −1.70, −0.03 | 2.5, −1.20 → −1.39, +0.08 |
//! | chaparral-2d | 0.4, −1.40 → −1.41, −0.10 | −6.5, −1.20 → −1.11, +0.10 |
//! | chaparral-2d-67 | −0.4, −1.40 → −1.39, −0.10 | 4.6, −1.20 → −1.27, +0.22 |
//! | copa-montana | 23.5, −2.50 → −3.05, −0.16 | 16.5, −2.10 → −2.64, −0.02 |
//! | euronascar | −2.9, −2.30 → −2.19, −0.09 | 0 (solid axle), 0 |
//! | f1-2007 | −4.7, −3.20 → −3.17, −0.36 | −8.6, −2.00 → −1.81, +0.25 |
//! | ferrari-488-gte | 21.2, −3.20 → −3.57, −0.03 | 45.3, −2.50 → −3.08, +0.04 |
//! | fr35-2014 | −2.3, −3.60 → −3.57, −0.20 | −8.3, −2.70 → −2.51, +0.05 |
//! | legends-car | 20.0, −2.00 → −2.22, −0.73 | 0 (solid axle), 0 |
//! | liana | −3.5, −0.50 → −0.42, −0.04 | 22.5, 1.30 → 0.38, +0.13 |
//! | ligier-jsp4 | 9.8, −3.00 → −3.07, −0.13 | 3.9, −2.10 → −2.17, +0.17 |
//! | mclaren-mp4-13 | −7.7, −3.40 → −3.29, −0.10 | −8.6, −1.30 → −1.10, +0.07 |
//! | mtr-496r | 1.6, −2.10 → −2.14, −0.01 | 11.1, −1.75 → −2.15, +0.25 |
//! | mx5-cup | 24.4, −2.80 → −3.07, −0.20 | 26.7, −3.00 → −4.01, −0.05 |
//! | mx5-gt4 | −33.1, −2.50 → −2.48, 0.00 | −27.5, −3.00 → −2.06, +0.08 |
//! | nissan-gtr-gt1 | −13.3, −2.80 → −2.35, −0.08 | 29.3, −1.40 → −2.76, −0.26 |
//! | nissan-r32-jtcc | −4.6, −3.00 → −2.88, −0.20 | −4.3, −2.00 → −1.80, −0.08 |
//! | nissan-r33-jgtc | 0.6, −3.70 → −3.70, +0.23 | 4.3, −3.20 → −3.13, +0.18 |
//! | oreca-07 | 2.5, −3.00 → −3.01, −0.03 | −6.8, −2.30 → −2.17, +0.18 |
//! | porsche-911-rsr | 21.4, −3.20 → −3.58, −0.03 | 45.5, −2.50 → −3.08, +0.04 |
//! | porsche-934-rsr | −18.1, −1.90 → −1.44, −0.15 | 28.7, −2.00 → −2.67, −0.01 |
//! | vanwall-680 | 1.8, −3.00 → −3.02, −0.09 | 13.2, −2.10 → −2.33, +0.01 |
//! | vw-scirocco-gtx | −27.9, −0.60 → 0.35, −0.12 | −36.7, −0.90 → −1.58, +0.09 |
//! | zonda-c12r | 6.7, −1.00 → −1.15, −0.23 | 5.0, −1.00 → −1.21, +0.22 |
//!
//! At rest V4's wheels stand as the data's own upright does within 0.05° and its roll centres within 2 mm (by how far the
//! contact patch moves out per unit of bump, which is what the body's jacking uses), but for these, where V4 is simpler
//! than the data or departs from it on purpose:
//!
//! - *Camber, 0.05-0.10° (the Copa Montana's front; the 2007 F1's, the JSP4's, the 496R's and the Oreca's rears).* The data
//!   lengthens the tie rod for its toe, which turns the upright about a leaning kingpin and moves the camber too. V4 adds
//!   the toe to the wheel outside the links.
//! - *Toe, 0.05-0.06° (the 488's and the 911's, both ends).* The upright leans fore and aft over `d`, and a cambered wheel
//!   turns with it. V4 adds the camber outside the links, so they don't turn it. The Scirocco's rear trailing arm does the
//!   most of this, 0.08° over the 37 mm its hub stands up; that is in its static toe.
//! - *The Zonda's front.* The data's tie rod turns each front wheel out 0.026° per mm of bump, and the config's rod, moved
//!   to where its arc meets the upright's [est], doesn't (`ZondaC12rConfig.ts`). V4 runs the corrected rod as V3 does, so
//!   that rod decides the front's toe: −0.23° at rest, the static toe alone, where the data's own rod would have −0.40°. Its
//!   roll centre there is 36 mm and the data's 6 mm for the same reason. The two Chaparrals' fronts have a corrected rod
//!   too, but hardly move from where they are drawn: their toe is the data's, their roll centres 61 and 63 mm for 51 and 52.
//! - *The Scirocco's front, 0.07° of camber and 6 mm of roll centre.* The data's strut runs through a point beside the
//!   lower ball joint, the config's through the joint. Its toe is Volkswagen's, as the Liana's at the rear is Suzuki's
//!   (above).
//!
//! The Scirocco's rear runs on the data's own points here ([`rear_hardpoints`]). They make a trailing arm: both of its
//! upper points lie on its lower ones. The config has two parallel arms on that axis in its place, which swing the hub on
//! the same line without tilting the upright, so its wheel gained no camber (−19°/m on the data's points), had no
//! anti-lift, and had its roll centre at the road instead of 35 mm above it. V4's wishbones close on the data's points as
//! they are; V3 keeps the config's. The car rests on its rear droop stops: `d` is where the springs alone would hold the
//! hub, 36.7 mm below its drawn height, and the stops lift it 73.5 mm from there on V4 itself.
//!
//! **Solid axle** ([`solid_rear_axle`]): the Legends car's rear wheels sit on one axle on trailing links and a Panhard rod
//! (its data's `TYPE=AXLE`; the series' rules hold the rear end locked and the Panhard bar to 23.5 in,
//! https://www.inexseries.com/documents/2023-inex-rulebook.pdf). The config stands arms in for it that run to a point 12 m
//! off and hold each wheel square to the *body*: at 1.13 g and 2.9° of roll the outer rear tyre stood 2.8° out at the top,
//! where a solid axle keeps it upright but for the tyres' own squash. V4 takes arms that meet on the car's centreline at the
//! Panhard rod's height, and runs their two wheels as one axle: no camber when both rise together, no lift off the outer
//! tyre's own arm, and the links' slope turns the axle as the body rolls. Its springs and dampers stand 0.61 of the way out
//! to the wheels (ATTACH_REL_POS), so as the body rolls they hold the axle with 0.37 of what they would at the wheels, where
//! the config has them. The Euro NASCAR's config has such arms already, one a wheel, so V4 takes those: as one axle its
//! wheels no longer lean in as both rise (2.3° at 30 mm), and its springs and dampers stand 0.80 of the way out
//! (ATTACH_REL_POS). At the wheels the springs held the body's roll 1.56 times as hard as the data's, and 30 % of
//! the brake at four fifths of its cornering swung it 14° at 140 km/h, now 3°. No figure for the real car's is published.
//!
//! The MX-5 Cup stands on its series' set-up guide in place of its data's upright (Flis Performance, "ND2 Mazda MX-5
//! Cup User Guide", 15 January 2026, section 14,
//! https://flisperformance.com/wp-content/uploads/2026/01/ND.2-Flis-Performance-Mazda-MX-5-User-Guide-2026-01-15.pdf):
//! its recommended toe, 1.5 mm out a front wheel and 1 mm in a rear one, and camber, −2.8° front and −3.0° rear, "a
//! very good starting point". The guide gives the toe in millimetres and not the diameter it is measured at; read here
//! at the tyre's 610 mm [guess], −0.141° and +0.094° (at its 17 in rim it would be −0.199° and +0.133°, 0.06° and
//! 0.04° more a wheel). The links give it −0.29° and −1.02° of camber and −0.06° and −0.18° of toe at its ride height,
//! so V4 adds +0.29° and +1.02° to the camber it is given ([`camber_trim_deg`]) and runs −0.08° and +0.27° of static
//! toe. The figures hold at rest, with the driver and the default fuel; the garage's changes go on top. On its data's
//! upright it stood at −3.07° and −4.01°, with 0.05° of rear toe-out.
//!
//! Two makers' figures bear the heights out: at rest the Liana's rear camber is 0.2° from Suzuki's +0.6° and the Scirocco's
//! front at Volkswagen's +0.33° within 0.02°, where the data's own figures are 0.7° and 0.9° out. The cars whose points are
//! no such data's (amg-gt3, bmw-m4-gt3, lc-gt3, lc-lmdh, lc25, lc26, f12026-car) have no `d`: theirs are drawn at the ride
//! height. The kart's axles don't travel.
//!
//! **Not at parity, held**: the Pagani Zonda C12R (zonda-c12r), 1.2-1.8 % slower than the TS model driven and 1.4 % on
//! the limit lap, because V4's auto shift goes from 3rd to 5th back to back near 172 km/h where the TS model holds 4th
//! to 214; and the Chaparral 2D 427 (chaparral-2d-67), whose AI on V4 leaves the road at a plan the TS model drives
//! cleanly (0.88 of its limits), and runs clean at 0.78. Neither is a factor's to fix; neither gets a factor for it.
//!
//! **Front caster** ([`front_hardpoints`], applied by [`apply_hardpoints`]). The AMG's and the LC-GT3's config leans the
//! front steering axis back by 5.3°, a figure without a source. On V4 it is 11.0° [analogue: the road car it is built on],
//! range 9 to 13°. No figure of the race car is published. An AMG GT S on its standard suspension stood at 11°10′ and 11°22′
//! on an alignment machine, the first inside the maker's range
//! (https://minkara.carview.co.jp/userid/3002638/car/3454608/7687971/note.aspx); the SLS AMG, whose front axle the GT's is
//! related to, has 11.6°, published by AMG and read in a copy
//! (https://emercedesbenz.com/autos/mercedes-benz/sls-amg/2011-mercedes-benz-sls-amg-gullwing-in-depth-chassis-and-braking-system).
//! GT3 rules leave the maker free to move it, so it is likely, not proven.
//!
//! Only the lean changes. The ball joints stay at their heights inside the 18 inch barrel, and the axis turns about the point
//! where it meets the ground, so the trail there stays 31 mm: it passes 35 mm behind the wheel's centre, as it does by 31 mm
//! on the M6's data and by 11 mm on the RSR's. Through the centre, as at 5.3°, the trail would be 65 mm. Each wishbone moves
//! back with its ball joint, 49 mm above and 21 mm below, its inner ends up to 2 mm in height; the steering arm goes back 25
//! mm and the rack 36. From the AMG's config to V4's points, solved at rest on the tyre's 0.340 m:
//!
//! | | Config | V4 |
//! |---|---|---|
//! | Caster | 5.3° | 11.0° |
//! | Kingpin inclination, scrub | 7.4°, 25.6 mm | the same |
//! | Trail | 31.1 mm | 31.0 mm |
//! | Roll centre, camber gain | 48.9 mm, −42.8°/m | 49.0 mm, −42.8°/m |
//! | Contact patch forward per metre of bump (anti-dive) | 67.8 mm | 67.9 mm |
//! | Toe in per metre of bump | 6.5° | the same |
//! | Wheels at 16° of steer, outer and inner | 17.6°, 15.3° | the same |
//! | Their camber out of the links there | −1.2°, +1.6° | −2.9°, +3.1° |
//!
//! The last row is what caster is for. The trail is held on the unloaded tyre; as the tyre gives, the larger angle shortens it
//! faster, to 29 mm at rest against 30. So the wheel weighs 6 to 7 % less in a corner, 399 Nm at the kingpins at 1.5 g and 200
//! km/h against 426 (the M6's 411, the Vantage's 402), and its reference (`ffbReferenceNm`) stays.
//!
//! **Brake discs** ([`disc_geometry`], applied by [`apply_grip_and_brakes`] on `brakes.discGeometry`, which only V4's
//! iron discs read): a car whose data has no `discGeometry` gets a GT3's (390 × 36 mm front, 355 × 32 mm rear,
//! vented). Each disc's source is the car's own record where there is one, else a **labelled analogue**, a named
//! real car of the class and era:
//!
//! | Car | Front | Rear | Solid / vented | Duct |
//! |---|---|---|---|---|
//! | chaparral-2d, chaparral-2d-67 | 304.8 × 15.9 mm | 302.3 × 15.9 mm | solid | ducted (the field's 1) |
//! | mx5-cup | 310 × 28 mm | 280 × 9.5 mm | vented, solid | the field's 1 |
//! | euronascar | 330 × 31.75 mm | 330 × 31.75 mm | vented | the field's 1 |
//! | legends-car | 254 × 9.5 mm | a drum, as 228.6 × 24 mm | solid | none (its rules ban them) |
//!
//! The last three's sources are with their values.
//!
//! The Chaparral 2D (1966; the 2D 427 of 1967 is the same car with the 427 engine): its own record is solid Girling
//! discs on 15" wheels (Petroleum Museum, which keeps the cars, https://petroleummuseum.org/chaparral-2d/), and no
//! size is published, so every size below is an analogue or derived from one, never the 2D's own. Each value takes
//! the closest analogue: the Lola T70 Mk II (1966, a Chevrolet V8 sports-racer on 15" wheels with solid Girling
//! discs), else the same builder's Chaparral 2E (1966):
//! - front 12 in × 5/8 in: `[analogue: Lola T70 Mk II]`, the Girling CR listing's "Applications include AC Cobra
//!   front, Ford GT40 Mk1 front and Lola T70 race cars, using a 5/8" x 12" diameter disc"
//!   (https://www.race-parts.com/girling-cr-alloy-racing-brake-calipers; the same words at
//!   https://www.circuitsupplies.com/racing-brake-calipers/girling-cr-alloy-racing-brake-caliper), with the T70
//!   Mk II's "12" solid discs with Girling two piston hydraulic callipers" (Broadley Automotive, who build it to the
//!   1966 spec from its period moulds, http://broadleyautomotive.co.uk/broadley-t70-mk2). Conflicting, for the
//!   GT40 Mk I (1964, Ford): 11.5 in across (a GT40 owners' thread,
//!   https://www.gt40s.com/threads/originals-brake-specification-and-development.50196/) and "solid 1/2" rotors"
//!   (RK Motors' history of GT40 P/1046, http://gt40.rkmotorscharlotte.com/car/);
//! - rear 11.9 in across: `[analogue: Chaparral 2E]`, the same builder's 1966 car
//!   (https://petroleummuseum.org/chaparral-2e/);
//! - rear 5/8 in thick: `[derived: the T70 analogue's disc thickness, same all round]`. No source names a car of the
//!   class and era with its rear disc's thickness (the listing's "For 3/8" thickness rear discs" is what the caliper
//!   fits, not what a car ran);
//! - the ducts: the T70 Mk II's ("Brake cooling ducts fitted", Broadley). How much air they bring is
//!   `[est, unsourced]`: the field's default, a lossless ram duct, so a check that turns on the discs' heat passes
//!   only on that value. The data's `ductShare` 0.4 stays as it is, `[est, basis was default disc; unsourced]`: V3's
//!   own fit, which V4's iron discs do not read.
//!
//! **Which car**: a car is known by its physics model ([`physics_model`]), so a car drawn as another but driven on that
//! car's physics gets the same values. What a car was given is in the coverage readout
//! ([`crate::SimWorld::v4_coverage_json`]'s `calibration`), which also shows a car registered without a `carId`: it is
//! not identified, and runs its config as given.

use lc_sim::config::{BrakeDiscGeometry, BrakeDiscSize, CarPhysicsConfig, DiscMaterial, HeightRef, LutPoints, WingData, WingName, PhysicsTyreCompound, TyresCompoundData, TyresModelData, TyresModelDataPartial};
use lc_sim::vehicle::config_ext::DEFAULT_FRICTION_LIMIT_ANGLE_DEG;
use lc_sim::vehicle::{DEG2RAD, FFB_REFERENCE_NM};
use lc_sim::v4::mass_v4::{InertiaFigure, MassFigures};
use lc_sim::v4::thermal_v4::CureParams;
use lc_sim::v4::wake_v4::{DF_DECAY_M, DirtyAirV4};

use lc_math::det64;

use crate::fuel::FuelFlow;

/// The physics model car `car_id` runs: a car drawn as another but driven on that car's physics (the game's `physics` of a
/// car) gets that car's values. Every lookup here goes through it.
#[must_use]
pub fn physics_model(car_id: &str) -> &str {
    match car_id {
        // Drawn as the BMW M4 GT3 Evo, driven on the AMG GT3's physics: its weight, engine, wheelbase, suspension and front
        // caster are the AMG's, none of them BMW's
        "bmw-m4-gt3" => "amg-gt3",
        id => id,
    }
}

/// What V4 applied to a car at its spawn, for the coverage readout ([`crate::SimWorld::v4_coverage_json`]): the physics
/// model it knew the car by (`None`: the registration carried no `carId`, so nothing could be applied) and each value.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AppliedCalibration {
    /// The physics model the car was known by; `None` for a car V4 could not identify.
    pub physics_model: Option<String>,
    /// `chassis.wheelbase` (m; [`wheelbase_m`]).
    pub wheelbase_m: Option<f64>,
    /// `chassis.trackWidthFront`/`Rear` (m; [`track_widths_m`]).
    pub track_widths_m: Option<[f64; 2]>,
    /// `chassis.totalMassKg`, with the driver and no fuel (kg).
    pub mass_kg: Option<f64>,
    /// `chassis.unsprungMassFront` and `Rear` (kg; [`unsprung_mass_kg`]).
    pub unsprung_mass_kg: Option<[f64; 2]>,
    /// The body box its inertias come from (length, width, height, m; [`body_box_m`]).
    pub body_box_m: Option<[f64; 3]>,
    /// `chassis.inertia` as the whole car's pitch, yaw and roll (kg m²; [`whole_car_inertia_kg_m2`]).
    pub whole_car_inertia_kg_m2: Option<[f64; 3]>,
    /// `chassis.fuelTank.z` (m; [`fuel_tank_ahead_m`]).
    pub fuel_tank_ahead_m: Option<f64>,
    /// The class's own dirty air ([`dirty_air`]).
    pub dirty_air: Option<DirtyAirV4>,
    /// The car's rules ban inerters: it has none ([`inerters_banned`]).
    pub inerters_banned: bool,
    /// The differential's ramps' and preload's share of the config's ([`diff_share`]).
    pub diff_share: Option<[f64; 2]>,
    /// The engine's swept volume (L; [`engine_size_l`]). The size of the real engine, so it is no value applied.
    pub engine_size_l: Option<f64>,
    /// What the clutch passes on an up-shift until the engine meets the gear (N·m; [`upshift_clutch_nm`]).
    pub upshift_clutch_nm: Option<f64>,
    /// When the control unit starts letting the clutch out after an up-shift and when it is home (s; [`upshift_clutch_s`]).
    pub upshift_clutch_s: Option<[f64; 2]>,
    /// How long the drive takes to come back after an up-shift's cut, where it isn't the default (s; [`upshift_ramp_s`]).
    pub upshift_ramp_s: Option<f64>,
    /// `differential.settings.coast` and `.preload` ([`diff_coast_preload`]).
    pub diff_coast_preload: Option<[f64; 2]>,
    /// What the config's balance and inertias are of ([`mass_figures`]); every identified car has one, so it is no value
    /// applied.
    pub mass_figures: Option<MassFigures>,
    /// The friction scales over the config's dry compounds.
    pub grip: Option<GripScale>,
    /// The dry compounds' grip over the car's source data, a GT class's one figure ([`gt_tyre`]).
    pub gt_tyre: Option<f64>,
    /// The dry compounds' peak slip angles and stiffness along the tyre, front and rear, before their grip moves them
    /// ([`slick_peaks`]).
    pub slick_peaks: Option<[SlickPeak; 2]>,
    /// `camberData.dcamber0` and `dcamber1` at both ends, with no table ([`gt_camber_grip`]).
    pub gt_camber_grip: Option<[f64; 2]>,
    /// The dry compounds' peak friction past a load, in place of the config's curve there.
    pub load_curve: Option<LoadCurve>,
    /// `brakes.maxTorqueNm`.
    pub brake_torque_nm: Option<f64>,
    /// `brakes.discMaterial` ([`brake_disc_material`]).
    pub brake_disc_material: Option<DiscMaterial>,
    /// `brakes.discStartTempC` (°C; [`brake_disc_start_temp_c`]).
    pub brake_disc_start_temp_c: Option<f64>,
    /// `brakes.front_bias` ([`brake_front_share`]).
    pub brake_front_share: Option<f64>,
    /// The tyres' relaxation length, front and rear ([`relaxation_length_y`]).
    pub relaxation_length_y: Option<[f64; 2]>,
    /// The tyres' μ along the tyre is a class analogue's ([`tyre_dx_curve`]).
    pub tyre_dx_curve: bool,
    /// The compounds with their own curing law.
    pub cure_compounds: Vec<PhysicsTyreCompound>,
    /// The fuel flow in place of the profile's.
    ///
    /// By its engine's work at its class's efficiency it is no measurement of the car, and no value applied.
    pub fuel_flow: Option<FuelFlow>,
    /// The scale on the body's and the wings' lift ([`lift_scale`]).
    pub lift_scale: Option<f64>,
    /// The scale on the body's and the wings' drag.
    pub drag_scale: Option<f64>,
    /// The aero element added to the config's wings.
    pub aero_kit: Option<AeroKit>,
    /// The scale on the engine's power.
    pub power_scale: Option<f64>,
    /// The power curve was the crank's torque, and the driveline's loss came off it ([`crank_torque_data`]).
    pub crank_torque_data: bool,
    /// The tyre size, front and rear ([`tyre_size`]).
    pub tyre_size: Option<[TyreSize; 2]>,
    /// The wheels' and the engine's inertias ([`rotating_inertia`]).
    pub rotating_inertia: Option<RotatingInertia>,
    /// Each front and each rear tyre's own mass (kg), V4's belt its share ([`tyre_mass_kg`]).
    pub tyre_mass_kg: Option<[f64; 2]>,
    /// How its tyres are built ([`tyre_construction`]); every identified car has one, so it is no value applied.
    pub tyre_construction: Option<lc_sim::v4::belt::TyreConstruction>,
    /// The first gear set's ratios and final drive ([`gear_ratios`]).
    pub gear_ratios: Option<GearRatios>,
    /// The factor on `engine.coastCurve` ([`coast_scale`]).
    pub coast_scale: Option<f64>,
    /// `gearbox.gears.redline_rpm` ([`redline_rpm`]).
    pub redline_rpm: Option<f64>,
    /// `gearbox.gears.upshift_rpm`.
    pub upshift_rpm: Option<f64>,
    /// The torque the power curve passes through, (rpm, Nm) ([`torque_anchors`]).
    pub torque_anchors: Option<&'static [[f64; 2]]>,
    /// `engine.throttleResponseCurve` ([`throttle_map`]).
    pub throttle_map: Option<LutPoints>,
    /// `brakes.discGeometry` ([`disc_geometry`]).
    pub disc_geometry: Option<BrakeDiscGeometry>,
    /// `chassis.steerComplianceDegPerKN` ([`steer_compliance_deg_per_kn`]).
    pub steer_compliance_deg_per_kn: Option<f64>,
    /// Each slick's `pressureData.setPsi`, front and rear ([`cold_pressure_psi`]).
    pub cold_pressure_psi: Option<[f64; 2]>,
    /// `lutYaw_CL_mult` of every wing, as its gain per radian ([`aero_yaw_gain`]).
    pub aero_yaw_gain: Option<f64>,
    /// The static toe the config leaves out, front and rear (°, + in; [`static_toe_deg`]). The car's own data, so no
    /// value applied.
    pub static_toe_deg: Option<[f64; 2]>,
    /// How far above its drawn position each axle stands at static ride (m; [`ride_offset_m`]). The car's own data, so no
    /// value applied.
    pub ride_offset_m: Option<[f64; 2]>,
    /// Camber added at each axle, front and rear (°; [`camber_trim_deg`]).
    pub camber_trim_deg: Option<[f64; 2]>,
    /// Its splitter, sills and tail meet the road ([`crate::v4_underside`]). The car's own model, so no value applied.
    pub underside: bool,
    /// The front suspension's points in place of the config's ([`front_hardpoints`]).
    pub front_hardpoints: Option<[[f64; 3]; 8]>,
    /// The rear suspension's points in place of the config's ([`rear_hardpoints`]). The car's own data, so no value applied.
    pub rear_hardpoints: Option<[[f64; 3]; 8]>,
    /// The rear axle is solid ([`solid_rear_axle`]). The car's own data, so no value applied.
    pub solid_rear_axle: Option<SolidRearAxle>,
    /// The car was checked on V4 against the TS model and needs no factor ([`ts_parity`]).
    pub ts_parity: bool,
}

impl AppliedCalibration {
    /// What a car known as `car_id` gets on `model`: on V3 nothing is applied, though the car is still named.
    #[must_use]
    pub fn of(car_id: Option<&str>, model: lc_sim::PhysicsModel) -> Self {
        let physics_model = car_id.map(|id| physics_model(id).to_string());
        match (car_id, model) {
            (Some(id), lc_sim::PhysicsModel::V4) => Self {
                physics_model,
                wheelbase_m: wheelbase_m(id),
                track_widths_m: track_widths_m(id),
                mass_kg: chassis_mass_kg(id),
                unsprung_mass_kg: unsprung_mass_kg(id),
                body_box_m: body_box_m(id),
                whole_car_inertia_kg_m2: whole_car_inertia_kg_m2(id),
                fuel_tank_ahead_m: fuel_tank_ahead_m(id),
                dirty_air: dirty_air(id),
                inerters_banned: inerters_banned(id),
                diff_share: diff_share(id),
                engine_size_l: engine_size_l(id),
                upshift_clutch_nm: upshift_clutch_nm(id),
                upshift_clutch_s: upshift_clutch_s(id),
                upshift_ramp_s: upshift_ramp_s(id),
                diff_coast_preload: diff_coast_preload(id),
                mass_figures: Some(mass_figures(id)),
                grip: grip_scale(id),
                gt_tyre: gt_tyre(id),
                slick_peaks: slick_peaks(id),
                gt_camber_grip: gt_camber_grip(id),
                load_curve: tyre_load_curve(id),
                brake_torque_nm: brake_torque_nm(id),
                brake_disc_material: brake_disc_material(id),
                brake_disc_start_temp_c: brake_disc_start_temp_c(id),
                brake_front_share: brake_front_share(id),
                relaxation_length_y: relaxation_length_y(id),
                tyre_dx_curve: tyre_dx_curve(id).is_some(),
                cure_compounds: cure_laws(id).into_iter().map(|(c, _)| c).collect(),
                fuel_flow: fuel_flow(id),
                lift_scale: lift_scale(id),
                drag_scale: drag_scale(id),
                aero_kit: aero_kit(id),
                power_scale: power_scale(id),
                crank_torque_data: crank_torque_data(id),
                tyre_size: tyre_size(id),
                rotating_inertia: rotating_inertia(id),
                tyre_mass_kg: tyre_mass_kg(id),
                tyre_construction: Some(tyre_construction(id)),
                gear_ratios: gear_ratios(id),
                coast_scale: coast_scale(id),
                redline_rpm: redline_rpm(id),
                upshift_rpm: upshift_rpm(id),
                torque_anchors: torque_anchors(id),
                throttle_map: throttle_map(id),
                disc_geometry: disc_geometry(id),
                steer_compliance_deg_per_kn: steer_compliance_deg_per_kn(id),
                cold_pressure_psi: cold_pressure_psi(id),
                aero_yaw_gain: aero_yaw_gain(id),
                static_toe_deg: static_toe_deg(id),
                ride_offset_m: ride_offset_m(id),
                camber_trim_deg: camber_trim_deg(id),
                underside: crate::v4_underside::underside(id).is_some(),
                front_hardpoints: front_hardpoints(id),
                rear_hardpoints: rear_hardpoints(id),
                solid_rear_axle: solid_rear_axle(id),
                ts_parity: ts_parity(id),
            },
            _ => Self { physics_model, ..Self::default() },
        }
    }

    /// Any value was applied.
    #[must_use]
    pub fn any(&self) -> bool {
        self.wheelbase_m.is_some() || self.track_widths_m.is_some() || self.mass_kg.is_some() || self.grip.is_some() || self.gt_tyre.is_some() || self.slick_peaks.is_some() || self.gt_camber_grip.is_some() || self.load_curve.is_some() || self.brake_torque_nm.is_some() || self.brake_disc_material.is_some() || self.brake_disc_start_temp_c.is_some() || self.brake_front_share.is_some() || self.relaxation_length_y.is_some() || self.tyre_dx_curve || !self.cure_compounds.is_empty() || matches!(self.fuel_flow, Some(FuelFlow::Constant(_) | FuelFlow::PerRpm(_))) || self.lift_scale.is_some() || self.drag_scale.is_some()
            || self.aero_kit.is_some()
            || self.power_scale.is_some()
            || self.crank_torque_data
            || self.tyre_size.is_some()
            || self.rotating_inertia.is_some()
            || self.tyre_mass_kg.is_some()
            || self.unsprung_mass_kg.is_some()
            || self.body_box_m.is_some()
            || self.whole_car_inertia_kg_m2.is_some()
            || self.diff_share.is_some()
            || self.diff_coast_preload.is_some()
            || self.inerters_banned
            || self.dirty_air.is_some()
            || self.fuel_tank_ahead_m.is_some()
            || self.gear_ratios.is_some()
            || self.coast_scale.is_some()
            || self.redline_rpm.is_some()
            || self.upshift_rpm.is_some()
            || self.upshift_clutch_nm.is_some()
            || self.upshift_clutch_s.is_some()
            || self.upshift_ramp_s.is_some()
            || self.throttle_map.is_some()
            || self.disc_geometry.is_some()
            || self.steer_compliance_deg_per_kn.is_some()
            || self.cold_pressure_psi.is_some()
            || self.aero_yaw_gain.is_some()
            || self.front_hardpoints.is_some()
            || self.camber_trim_deg.is_some()
            || self.torque_anchors.is_some()
    }

    /// As JSON: `{physicsModel, identified, calibrated, wheelbaseM, massKg, unsprungMassKg: [front, rear], bodyBoxM: [length, width, height], wholeCarInertiaKgM2: [pitch, yaw, roll], fuelTankAheadM, diffShare: [ramps, preload], engineSizeL, inertersBanned, dirtyAir: {loss10m, decayM}, massFigures: {balance, inertia}, lateral, longitudinal, loadCurve: {kneeN, exponent},
    /// brakeTorqueNm, brakeDiscMaterial, brakeFrontShare, relaxationLengthY: [front, rear], tyreDxCurve, cureCompounds, fuelFlow, liftScale, dragScale, aeroKit: {clA, cdA, frontShare}, powerScale,
    /// crankTorqueData,
    /// tyreSize: [{width, radius, rimRadius}, …], rotatingInertia: {wheelFront, wheelRear, engine}, tyreMassKg: [front,
    /// rear], tyreConstruction, upshiftRpm, upshiftClutchNm, upshiftClutchS: [release,
    /// home], upshiftRampS, discGeometry: [{diameterMm, thicknessMm, vented, duct}, …],
    /// staticToeDeg: [front, rear], rideOffsetM: [front, rear], underside, frontHardpoints and rearHardpoints: [[x, y, z], …],
    /// tsParity}`, a value not
    /// applied as `null`, `solidRearAxle: {arms: [[x, y, z], …], springBase}` (arms `null`: its config's) on a car with one,
    /// `gtTyre`, `slickPeaks: [[degrees, stiffness along], …]`, `gtCamberGrip: [per rad, per rad²]`, `gearRatios: {ratios, finalDrive}`, `diffCoastPreload: [coast, N·m]`, `throttleMap: [[pedal, throttle], …]`, `steerComplianceDegPerKN`, `coldPressurePsi: [front, rear]`, `aeroYawGain`, `camberTrimDeg: [front, rear]`, `torqueAnchors: [[rpm, Nm], …]` and `trackWidthsM: [front, rear]` on a car with its own. `tsParity` is true for a
    /// car checked at the TS model's pace with nothing applied, so `calibrated: false` there is a result.
    #[must_use]
    pub fn to_json(&self) -> lc_sim::serde_json::Value {
        let flow = self.fuel_flow.as_ref().map(|f| match f {
            FuelFlow::Constant(kg_s) => format!("{kg_s} kg/s x throttle"),
            FuelFlow::PerRpm(l_s) => format!("{l_s} l/s per 1000 rpm x throttle"),
            FuelFlow::EngineWork { fuel_j_per_kg, idle_kg_s } => format!("{:.2} MJ/kg at the crank, idle {idle_kg_s} kg/s", fuel_j_per_kg / 1e6),
            FuelFlow::Curve(_) => "a curve x throttle".to_string(),
        });
        let mut json = lc_sim::serde_json::json!({
            "physicsModel": self.physics_model,
            "identified": self.physics_model.is_some(),
            "calibrated": self.any(),
            "wheelbaseM": self.wheelbase_m,
            "massKg": self.mass_kg,
            "unsprungMassKg": self.unsprung_mass_kg,
            "bodyBoxM": self.body_box_m,
            "wholeCarInertiaKgM2": self.whole_car_inertia_kg_m2,
            "fuelTankAheadM": self.fuel_tank_ahead_m,
            "diffShare": self.diff_share,
            "engineSizeL": self.engine_size_l,
            "inertersBanned": self.inerters_banned,
            "dirtyAir": self.dirty_air.map(|d| lc_sim::serde_json::json!({"loss10m": d.loss_10m, "decayM": d.decay_m})),
            "massFigures": self.mass_figures.map(|m| lc_sim::serde_json::json!({
                "balance": if m.whole_car_balance { "wholeCar" } else { "sprung" },
                "inertia": match m.inertia { InertiaFigure::Body => "body", InertiaFigure::WholeCar => "wholeCar", InertiaFigure::BodyWithHubYaw => "bodyWithHubYaw" },
            })),
            "lateral": self.grip.map(|g| g.lateral),
            "longitudinal": self.grip.map(|g| g.longitudinal),
            "loadCurve": self.load_curve.map(|c| lc_sim::serde_json::json!({"kneeN": c.knee_n, "exponent": c.exponent})),
            "brakeTorqueNm": self.brake_torque_nm,
            "brakeDiscMaterial": self.brake_disc_material.map(|m| format!("{m:?}")),
            "brakeFrontShare": self.brake_front_share,
            "relaxationLengthY": self.relaxation_length_y,
            "tyreDxCurve": self.tyre_dx_curve,
            "cureCompounds": self.cure_compounds.iter().map(|c| format!("{c:?}")).collect::<Vec<_>>(),
            "fuelFlow": flow,
            "liftScale": self.lift_scale,
            "dragScale": self.drag_scale,
            "aeroKit": self.aero_kit.map(|k| lc_sim::serde_json::json!({"clA": k.cl_a, "cdA": k.cd_a, "frontShare": k.front_share})),
            "powerScale": self.power_scale,
            "crankTorqueData": self.crank_torque_data,
            "tyreSize": self.tyre_size.map(|t| t.map(|s| lc_sim::serde_json::json!({"width": s.width, "radius": s.radius, "rimRadius": s.rim_radius}))),
            "rotatingInertia": self.rotating_inertia.map(|r| lc_sim::serde_json::json!({"wheelFront": r.wheel_front, "wheelRear": r.wheel_rear, "engine": r.engine})),
            "tyreMassKg": self.tyre_mass_kg,
            "tyreConstruction": self.tyre_construction.map(lc_sim::v4::belt::TyreConstruction::as_str),
            "upshiftRpm": self.upshift_rpm,
            "upshiftClutchNm": self.upshift_clutch_nm,
            "discGeometry": self.disc_geometry.as_ref().map(|g| [&g.front, &g.rear].map(|d| lc_sim::serde_json::json!({"diameterMm": d.diameter_mm, "thicknessMm": d.thickness_mm, "vented": d.vented, "duct": d.duct}))),
            "staticToeDeg": self.static_toe_deg,
            "rideOffsetM": self.ride_offset_m,
            "underside": self.underside,
            "rearHardpoints": self.rear_hardpoints,
            "tsParity": self.ts_parity,
        });
        // Set apart: one more key in the macro above passes its recursion limit
        json["upshiftClutchS"] = lc_sim::serde_json::json!(self.upshift_clutch_s);
        json["upshiftRampS"] = lc_sim::serde_json::json!(self.upshift_ramp_s);
        if let Some(k) = self.coast_scale {
            json["coastScale"] = lc_sim::serde_json::json!(k);
        }
        if let Some(rpm) = self.redline_rpm {
            json["redlineRpm"] = lc_sim::serde_json::json!(rpm);
        }
        if let Some(a) = self.solid_rear_axle {
            json["solidRearAxle"] = lc_sim::serde_json::json!({"arms": a.arms, "springBase": a.spring_base});
        }
        if let Some(k) = self.gt_tyre {
            json["gtTyre"] = lc_sim::serde_json::json!(k);
        }
        if let Some(g) = self.gear_ratios {
            json["gearRatios"] = lc_sim::serde_json::json!({"ratios": g.ratios, "finalDrive": g.final_drive});
        }
        if let Some(p) = self.slick_peaks {
            json["slickPeaks"] = lc_sim::serde_json::json!(p.map(|a| [a.angle_deg, a.long_stiffness]));
        }
        if let Some(c) = self.gt_camber_grip {
            json["gtCamberGrip"] = lc_sim::serde_json::json!(c);
        }
        if let Some(d) = self.diff_coast_preload {
            json["diffCoastPreload"] = lc_sim::serde_json::json!(d);
        }
        if let Some(m) = &self.throttle_map {
            json["throttleMap"] = lc_sim::serde_json::json!(m);
        }
        if let Some(c) = self.steer_compliance_deg_per_kn {
            json["steerComplianceDegPerKN"] = lc_sim::serde_json::json!(c);
        }
        if let Some(p) = self.front_hardpoints {
            json["frontHardpoints"] = lc_sim::serde_json::json!(p);
        }
        if let Some(p) = self.cold_pressure_psi {
            json["coldPressurePsi"] = lc_sim::serde_json::json!(p);
        }
        if let Some(g) = self.aero_yaw_gain {
            json["aeroYawGain"] = lc_sim::serde_json::json!(g);
        }
        if let Some(t) = self.track_widths_m {
            json["trackWidthsM"] = lc_sim::serde_json::json!(t);
        }
        if let Some(a) = self.torque_anchors {
            json["torqueAnchors"] = lc_sim::serde_json::json!(a);
        }
        if let Some(c) = self.camber_trim_deg {
            json["camberTrimDeg"] = lc_sim::serde_json::json!(c);
        }
        if let Some(t) = self.brake_disc_start_temp_c {
            json["brakeDiscStartTempC"] = lc_sim::serde_json::json!(t);
        }
        json
    }
}

/// The F1 hard compound's curing (lc25 and lc26 hard stints): slower, later and with less aged loss than the default.
fn f1_hard() -> CureParams {
    CureParams { pre_exp_per_s: 1.9e8, onset_c: 105.0, aged_loss: 0.03, ..CureParams::default() }
}

/// The compounds of car `car_id` that cure by their own law on V4.
#[must_use]
pub fn cure_laws(car_id: &str) -> Vec<(PhysicsTyreCompound, CureParams)> {
    match physics_model(car_id) {
        // The medium and the soft: the hard's law as an analogue (the module's **Curing**)
        "lc26" => [PhysicsTyreCompound::F1Hard, PhysicsTyreCompound::F1Medium, PhysicsTyreCompound::F1Soft].map(|c| (c, f1_hard())).to_vec(),
        // The medium's own fit is not identified (a stint in traffic); the hard's law matches it
        "lc25" => vec![(PhysicsTyreCompound::F1Hard, f1_hard()), (PhysicsTyreCompound::F1Medium, f1_hard())],
        "amg-gt3" => vec![(PhysicsTyreCompound::Gt3Medium, CureParams { aged_loss: 0.04, ..CureParams::default() })],
        "lc-lmdh" => vec![(PhysicsTyreCompound::ProtoMedium, CureParams { aged_loss: 0.015, ..CureParams::default() })],
        _ => Vec::new(),
    }
}

/// The fuel power a 2026 F1 engine may use (kW): 3000 MJ/h.
pub const F1_2026_FUEL_KW: f64 = 3.0e6 / 3600.0;

/// What an engine burns while it runs, at least (kg/s).
const IDLE_FUEL_KG_S: f64 = 0.0007;

/// Car `car_id`'s fuel flow on V4 in place of its profile's (the module's **Fuel**).
#[must_use]
pub fn fuel_flow(car_id: &str) -> Option<FuelFlow> {
    // The engine's efficiency and its fuel's lower heating value (MJ/kg)
    let by_work = |efficiency: f64, mj_per_kg: f64| Some(FuelFlow::EngineWork { fuel_j_per_kg: efficiency * mj_per_kg * 1e6, idle_kg_s: IDLE_FUEL_KG_S });
    match physics_model(car_id) {
        "amg-gt3" => Some(FuelFlow::Constant(0.028)),
        "oreca-07" => Some(FuelFlow::PerRpm(0.005)),
        // The efficiency the rules' limit gives at the car's own full power, so part throttle burns by the work done
        "lc26" => by_work(421.3 / F1_2026_FUEL_KW, 39.5),
        "f12026-car" => by_work(426.7 / F1_2026_FUEL_KW, 39.5),
        "lc-lmdh" | "audi-r8-hit" => by_work(0.37, 43.5),
        "nissan-r32-jtcc" | "nissan-r33-jgtc" | "porsche-934-rsr" => by_work(0.27, 43.0),
        "aston-vantage-gte" | "bmw-m1-procar" | "bmw-m6-gt3" | "cat04" | "chaparral-2d" | "chaparral-2d-67" | "copa-montana" | "f1-2007" | "ferrari-488-gte" | "lc-gt3" | "liana"
        | "ligier-jsp4" | "mtr-496r" | "mx5-gt4" | "nissan-gtr-gt1" | "porsche-911-rsr" | "vanwall-680" | "vw-scirocco-gtx" | "zonda-c12r" | "euronascar" | "fr35-2014" | "legends-car"
        | "mclaren-mp4-13" | "mx5-cup" => by_work(0.30, 43.0),
        _ => None,
    }
}

/// A car's V4 friction scales over its config's dry compounds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GripScale {
    /// Across: `Dy0`, `dyCurve` and the FFB reference.
    pub lateral: f64,
    /// Along: `Dx0` and `dxCurve`, braking and traction.
    pub longitudinal: f64,
}

/// A GTE's slick over its car's source data (the module's **GT tyres**). Still [derived], not a measured tyre: from the 911
/// RSR's cornering g in the Porsche Curves, as Porsche gave it, over what its data's tyre holds there with V4's downforce at
/// the tyre's own pressure.
const GTE_TYRE: f64 = 1.18;
/// A GT3's.
const GT3_TYRE: f64 = 1.10;

/// Car `car_id`'s dry grip on V4 over its source data's tyre, across and along alike: its GT class's one figure (the
/// module's **GT tyres**).
#[must_use]
pub fn gt_tyre(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "porsche-911-rsr" | "ferrari-488-gte" | "aston-vantage-gte" => Some(GTE_TYRE),
        "amg-gt3" | "lc-gt3" | "bmw-m6-gt3" => Some(GT3_TYRE),
        _ => None,
    }
}

/// The scales that put a GT car's config tyre on its class's grip ([`gt_tyre`]): `mu`, the peak μ across and along the
/// config's `compound` has at its reference load, front or rear. What the config added to the data's tyre comes off in it.
#[must_use]
pub fn gt_tyre_scale(car_id: &str, compound: PhysicsTyreCompound, mu: [f64; 2]) -> Option<GripScale> {
    use PhysicsTyreCompound as C;
    let class = gt_tyre(car_id)?;
    let over = |k: f64| GripScale { lateral: k, longitudinal: k };
    Some(match (physics_model(car_id), compound) {
        // Raised by compound, axle and axis: the data's own figures instead, one for both axles and both axes
        ("amg-gt3" | "lc-gt3", C::Gt3Soft | C::Gt3Medium | C::Gt3Hard) => {
            let data = match compound {
                C::Gt3Soft => 1.58,
                C::Gt3Medium => 1.56,
                _ => 1.54,
            };
            GripScale { lateral: class * data / mu[0], longitudinal: class * data / mu[1] }
        }
        // The class balance's grip (`GT_BOP`, src/lib/sim/gt3/gt-bop.ts)
        ("porsche-911-rsr", _) => over(class / 1.13),
        ("aston-vantage-gte", _) => over(class / 1.12),
        // The data's tyre as it is
        _ => over(class),
    })
}

/// Where a tyre's force peaks.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlickPeak {
    /// `friction_limit_angle` (°).
    pub angle_deg: f64,
    /// `longStiffnessMult`: the stiffness along the tyre over that across it.
    pub long_stiffness: f64,
}

/// Car `car_id`'s slicks' peaks in its data, front and rear, in place of its config's (the module's **Slick peaks**).
#[must_use]
pub fn slick_peaks(car_id: &str) -> Option<[SlickPeak; 2]> {
    match physics_model(car_id) {
        "amg-gt3" | "lc-gt3" => Some([6.12, 6.06].map(|angle_deg| SlickPeak { angle_deg, long_stiffness: 1.05 })),
        _ => None,
    }
}

/// A GT car's sideways grip against the wheel's camber into the corner, `1 + a γ + b γ²` (γ in rad): `a` and `b`, at both
/// ends and on every compound, in place of its config's figures and table (the module's **Camber grip**).
#[must_use]
pub fn gt_camber_grip(car_id: &str) -> Option<[f64; 2]> {
    gt_tyre(car_id).map(|_| [1.65, -14.0])
}

/// Car `car_id`'s camber grip on `config`'s tyres ([`gt_camber_grip`]). The rear's override gives way to the front's figures.
fn apply_gt_camber_grip(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some([a, b]) = gt_camber_grip(car_id) else { return };
    for data in config.tyre_compounds.values_mut() {
        let c = &mut data.camber_data;
        (c.dcamber0, c.dcamber1, c.dcamber_lut) = (a, b, None);
        if let Some(r) = data.rear_override.as_mut().and_then(|o| o.camber_data.as_mut()) {
            (r.dcamber0, r.dcamber1, r.dcamber_lut) = (None, None, None);
        }
    }
}

/// How far car `car_id`'s steering gives way at a front wheel on V4 (° per kN of side force), in place of its config's
/// (the module's **Steering stiffness**).
#[must_use]
pub fn steer_compliance_deg_per_kn(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "amg-gt3" | "lc-gt3" => Some(0.22),
        _ => None,
    }
}

/// The cold pressures (psi, at the config's 25 °C) car `car_id`'s slicks start at on V4, front and rear, in place of its
/// config's (the module's **Cold pressures**).
#[must_use]
pub fn cold_pressure_psi(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "porsche-911-rsr" => Some([17.5, 19.0]),
        "ferrari-488-gte" => Some([18.0, 18.5]),
        "aston-vantage-gte" => Some([18.0, 19.0]),
        "bmw-m6-gt3" => Some([18.0, 20.0]),
        _ => None,
    }
}

/// Car `car_id`'s cold pressures on `config`'s slicks ([`cold_pressure_psi`]), the rear's in its override.
fn apply_cold_pressure(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some([front, rear]) = cold_pressure_psi(car_id) else { return };
    for (compound, data) in &mut config.tyre_compounds {
        if is_wet_weather(*compound) {
            continue;
        }
        data.pressure_data.set_psi = Some(front);
        let o = data.rear_override.get_or_insert_with(|| lc_sim::serde_json::from_str("{}").expect("an empty rear override"));
        o.pressure_data.get_or_insert_with(|| lc_sim::serde_json::from_str("{}").expect("an empty pressure override")).set_psi = Some(rear);
    }
}

/// The share of its lift each of car `car_id`'s aero elements gains per radian of slide on V4 (a loss is negative), in place
/// of its config's `lutYaw_CL_mult` tables (the module's **Downforce in a slide**).
#[must_use]
pub fn aero_yaw_gain(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "amg-gt3" | "lc-gt3" => Some(-0.10),
        _ => None,
    }
}

/// Car `car_id`'s tyre friction scales on V4, over its config's dry compounds. The GT cars' are [`gt_tyre_scale`]'s.
#[must_use]
pub fn grip_scale(car_id: &str) -> Option<GripScale> {
    let (lateral, longitudinal) = match physics_model(car_id) {
        // A limit lap against the real GTP qualifying poles (IMSA 2023/24, dry; Sebring, Watkins Glen, Road America: VIR
        // has none), with its V4 drag ([`drag_scale`]): 5 % less across puts it about 1.0 % under them on the mean (1.4 /
        // 1.4 / 0.3 %), from 1.8 % at ×0.97. Daytona's infield (IMSA's S1) then runs within 1.2 % of the AMG's ratio to
        // the real cars in the 2026 Rolex 24 qualifying; S2 (the 1-2 banking and half the back straight) stays about
        // 2.4 % quick, which grip does not move. The longitudinal scale moved neither. This model's own fit
        "lc-lmdh" => (0.95, 1.00),
        _ => return None,
    };
    Some(GripScale { lateral, longitudinal })
}

/// A car's V4 tyre load sensitivity past a knee load, on its config's dry compounds: from the knee up, the peak friction
/// of every `dyCurve` and `dxCurve` follows `μ(knee) · (Fz / knee)^exponent`; below it the curve is the config's. A
/// compound without curves keeps its own law.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LoadCurve {
    /// The load (N) from which the curve is replaced.
    pub knee_n: f64,
    /// The power of the load the peak friction follows past the knee (negative: less friction a newton).
    pub exponent: f64,
}

/// Car `car_id`'s tyre load curve past its knee on V4 ([`LoadCurve`]), applied before its grip scale.
#[must_use]
pub fn tyre_load_curve(car_id: &str) -> Option<LoadCurve> {
    match physics_model(car_id) {
        // The config's prototype medium loses friction past 4 kN about twice as fast as the LMDh's and the AMG's tyres
        // (power −0.39 against −0.19 and −0.22 from 6 to 10 kN; 1.21 at 10 kN against their 1.52 and 1.55), so the car
        // gained nothing for its downforce in fast corners: with its kit and brakes its lap ratios to the AMG met the
        // real LMP2/GTD gap at Daytona and Sebring but ran 0.028 (Watkins Glen) and 0.024 (Road America) slow of it,
        // and no grip, lift, drag, mass or power factor moved those two apart from the others. Power −0.07 from 4 kN
        // (with the 3.5 % lateral scale, under the LMDh's tyre to about 9.9 kN) brings all four inside.
        // This model's own fit
        "oreca-07" => Some(LoadCurve { knee_n: 4000.0, exponent: -0.07 }),
        _ => None,
    }
}

/// `points` (load N, friction) past `c.knee_n` on `c`'s power law from the curve's own value at the knee (linear
/// between points, the last point's past the end, as the curve is read).
fn reshape_points(points: &mut Option<LutPoints>, c: LoadCurve) {
    let Some(p) = points.as_mut() else { return };
    let at_knee = match p.iter().position(|q| q[0] >= c.knee_n) {
        Some(0) => p[0][1],
        Some(i) => {
            let (a, b) = (p[i - 1], p[i]);
            a[1] + (b[1] - a[1]) * (c.knee_n - a[0]) / (b[0] - a[0])
        }
        None => return,
    };
    for q in p.iter_mut().filter(|q| q[0] > c.knee_n) {
        q[1] = at_knee * det64::powf(q[0] / c.knee_n, c.exponent);
    }
}

/// Car `car_id`'s tyre load curve ([`tyre_load_curve`]) on `config`'s dry compounds, front and rear override.
fn apply_load_curve(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some(c) = tyre_load_curve(car_id) else { return };
    for (compound, data) in &mut config.tyre_compounds {
        if is_wet_weather(*compound) {
            continue;
        }
        reshape_points(&mut data.model_data.dy_curve, c);
        reshape_points(&mut data.model_data.dx_curve, c);
        if let Some(m) = data.rear_override.as_mut().and_then(|r| r.model_data.as_mut()) {
            reshape_points(&mut m.dy_curve, c);
            reshape_points(&mut m.dx_curve, c);
        }
    }
}

/// Car `car_id`'s brake torque on V4 (`brakes.maxTorqueNm`), in place of its config's.
#[must_use]
pub fn brake_torque_nm(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // The AMG and the LC-GT3 run their data's 4850 Nm, which reaches the ABS up to about 190 km/h.
        //
        // [derived: the torque that just locks a wheel at 100 km/h, no more] for the GTEs and the M6. None publishes its
        // brakes' torque, and on its data's none of them ever locked a wheel. A race car without ABS can lock either axle at the
        // end of a stop. A driver's words to the tester of the real 911 RSR: "Be careful under braking, the car tends to lock up
        // at the rear!" Another, on its warning lights: purple is the fronts locking, yellow the rears, and about 65 bar on the
        // pedal keeps clear of both (Auto Hebdo, 16 Aug 2019,
        // https://www.autohebdof1.com/actualites/endurance/wec/essai-course-porsche-911-rsr-205318.html, translated). Read as a
        // stop, on the tyre of [`gt_tyre`] and its front share ([`brake_front_share`]): from 200 km/h with the full pedal down in
        // 0.2 s and no aid, the least torque that has a wheel past 30 % of slip before 100 km/h, rounded to 10 Nm. It is a front
        // one on all four; on the M6 the ABS works from there down
        "porsche-911-rsr" => Some(4630.0),
        "ferrari-488-gte" => Some(5000.0),
        "aston-vantage-gte" => Some(4740.0),
        "bmw-m6-gt3" => Some(4830.0),
        // With the aero kit's load ([`aero_kit`]) the config's 3900 Nm stopped it on torque, not grip, near 2.3 g from
        // the top of the Daytona straight; 5500 Nm lets the tyres set the stop there. Part of the kit's fit
        "oreca-07" => Some(5500.0),
        // With its kit's load the config's 4200 Nm stopped it on torque from 250 km/h (4.72 g at full pedal); 5000 Nm
        // gives 4.92 g there, and more torque no more. Part of its fit (the module's **Aero kit**)
        "f1-2007" => Some(5000.0),
        // [derived: brakes sized to the tyre limit] for the cars below, whose caliper bores, or the line pressure and
        // pad μ that make bores a torque, are not published. Each axle's brakes reach that axle's grip at full
        // pedal ("match the brake torque supplied by the system to the braking capacity of each axle", HP Academy,
        // Brake System Design and Optimization, "Calculating braking capacity",
        // https://hpacademy.com/courses/brake-system-design-and-optimization/calculating-braking-capacity; no margin
        // over the match is published, so none): at every 10 km/h to the car's top speed, the wheel loads with the
        // aero's, the load moved forward under braking m·a·h/L (the same course's brake-bias module), the tyre data's
        // peak μ along the tyre at each wheel's load, times the wheel's loaded radius, over the axle's share of the
        // torque; the largest over speeds and axles. The car's own data throughout, no table read.
        //
        // Ligier gives Brembo brakes, 355 × 32 mm discs and 6-piston LMP3 calipers front and rear (technical sheet,
        // https://ligierautomotive.com/en/vehicles/sports-prototypes/ligier-js-p4) but no caliper model or bores, and no
        // LMP3 of its era publishes them. At the config's 0.57 front share: 4726 Nm, set by the rear at 240 km/h
        "ligier-jsp4" => Some(4726.0),
        // The Group A hardware's bores and disc are published (FIA homologation 5405, Nissan Skyline GT-R BNR32,
        // extension 02/01 VO, art. 803: front pistons 44.5 × 2 and 41.3 × 2 mm on a 355.6 × 35.6 mm vented disc,
        // https://historicdb.fia.com/taxonomy/term/1282), but not the line pressure or the pad's μ that make them a
        // torque (AP Racing's caliper data sheets rate a maximum working pressure, 130–200 bar, not an operating one).
        // At the config's 0.70 front share: 4313 Nm, set by the rear at 280 km/h
        "nissan-r32-jtcc" => Some(4313.0),
        // No JGTC GT500 car of its time publishes its brakes (its data's 3500 Nm stopped it on torque, not grip, from
        // 100 km/h). At the config's 0.59 front share: 6882 Nm, set by the front at 260 km/h
        "nissan-r33-jgtc" => Some(6882.0),
        // No Copa Montana or Stock Car Brasil brake data is published. At its V4 front share ([`brake_front_share`]):
        // 4240 Nm, set by the rear at 220 km/h
        "copa-montana" => Some(4240.0),
        // Its data's 5000 Nm (brakes.ini MAX_TORQUE) is the mod's; Pagani publishes the discs and calipers, not the
        // pressure or the pads. At its V4 front share, tyre and aero ([`brake_front_share`], [`tyre_dx_curve`],
        // [`lift_scale`]): 6330 Nm, set by the rear at 300 km/h (2.75 g with the wings' load)
        "zonda-c12r" => Some(6330.0),
        // The Cup car's calipers and discs are named (Brembo's four-piston front on [`disc_geometry`]'s), its bores and pads
        // aren't. Its data's 2050 Nm never locked a front wheel on the dry road, and from 160 km/h the rears locked alone.
        // At its V4 front share: 2570 Nm, set by the rear at 220 km/h
        "mx5-cup" => Some(2570.0),
        // No figure is published for either single-seater's carbon brakes. At their V4 front shares: 4430 Nm, set by the rear
        // at 320 km/h for the McLaren and at 280 for the Formula Renault
        "mclaren-mp4-13" | "fr35-2014" => Some(4430.0),
        // The series publishes 330 mm vented discs and four-piston monobloc calipers, no bores (its data's 2600 Nm stopped it on
        // torque, not grip, from 60 km/h). At the config's 0.68 front share: 3680 Nm, set by the rear at 240 km/h
        "euronascar" => Some(3680.0),
        // INEX rule 8: the brakes "must be capable of locking up all four (4) wheels at all times" (the rulebook is linked at
        // [`chassis_mass_kg`]); its data's 895 Nm locked none of them. At its V4 front share: 1072 Nm, set by the front at 80
        // to 100 km/h, and that has to be there "at all times", so at the 0.89 its pads have at the 150 °C they start at: 1205 Nm
        "legends-car" => Some(1205.0),
        _ => None,
    }
}


/// Car `car_id`'s disc and pad material on V4 (`brakes.discMaterial`), in place of its config's, which the TS model reads.
#[must_use]
pub fn brake_disc_material(car_id: &str) -> Option<DiscMaterial> {
    match physics_model(car_id) {
        // Carbon discs and pads, AP's, behind Brembo calipers (Racer, the ORECA 07's 2017 tech profile; IDEC Sport's car
        // sheet, "carbon discs" of 15", https://www.idecsport.com/en/?p=6231). The config keeps the port's iron [est] for
        // the TS model
        "oreca-07" => Some(DiscMaterial::EnduranceCarbon),
        // Carbon discs, AP Racing's 380 mm front and 355 rear behind AP Monobloc 6-piston calipers (Wikipedia's Vanwall
        // Vandervell 680 page only: no team, AP Racing or press sheet found). The config keeps the port's steel [est]
        // for the TS model
        "vanwall-680" => Some(DiscMaterial::EnduranceCarbon),
        _ => None,
    }
}

/// Car `car_id`'s starting brake disc temperature on V4 (`brakes.discStartTempC`, °C), in place of its config's,
/// which the TS model reads.
#[must_use]
pub fn brake_disc_start_temp_c(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // [est, class analogue: lc25's 300 °C] LC26's config starts its carbon discs at 250 °C (pad μ 0.85), cold for
        // carbon-carbon brakes whose published F1 operating window is ~350–550 °C (Brembo), while every other carbon
        // open-wheeler / prototype in the fleet starts at 290–380 °C (lc25 300 °C, f12026-car/f1-2007/mclaren-mp4-13
        // 380 °C, lc-lmdh 290 °C). On V4 laps LC26's front discs brake at 291–404 °C (Spielberg 291 °C, RISE 359 °C,
        // skidpan ring 404 °C), so measuring the GGV table at 250 °C (μ 0.85) under-stated front torque vs lap
        // temperature (μ 1.00 at 400 °C) and caused low-speed front-lockup overshoot (-3.2 % at 15 m/s). Starting V4 at
        // 300 °C (μ 0.90) aligns the baseline with lc25 and the lower edge of LC26's lap braking window while keeping
        // the config's 250 °C untouched for V3 and TS parity.
        "lc26" => Some(300.0),
        _ => None,
    }
}

/// Car `car_id`'s front axle share of the brake torque on V4 (`brakes.front_bias`), in place of its config's, which the
/// TS model reads.
#[must_use]
pub fn brake_front_share(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // The data puts all of the torque on the rear wheels (brakes.ini FRONT_SHARE 0); the real car brakes on all
        // four: Brembo ventilated discs, 355 mm front and 335 mm rear, a four-piston caliper on each (Pagani's Zonda
        // C12-S data). Its bias isn't published, so [derived: ideal braking distribution], as the Copa's below: on its
        // V4 tyre ([`tyre_dx_curve`]), 67.3 % at 1.82 g. The config keeps the data's 0 for the TS model
        "zonda-c12r" => Some(0.673),
        // [derived: ideal braking distribution] Its data's 79 % comes from the mod's line pressure and pistons (no Copa
        // Montana brake data is published), and at 79 % the rears could reach their grip only with 7.4 kNm, the fronts
        // locked long before. The front axle's share of the grip when both axles brake at their peak: the car's static
        // axle loads, the load moved forward m·a·h/L (HP Academy, Brake System Design and Optimization, the brake-bias
        // module), and the tyre data's peak μ along the tyre at each wheel's load, solved for the deceleration they
        // give together: 63.5 % at 1.58 g
        "copa-montana" => Some(0.635),
        // [derived: the front axle has to lock first] The GTEs have no ABS, and no source gives a real one's share. In steps of
        // 0.5 %, each is the lowest at which the fronts lock first in a straight stop with the full pedal from every 30 km/h
        // between 100 and 280 km/h, the pedal down in 0.1, 0.2 or 1 s, on the brakes [`brake_torque_nm`] sizes. The engine
        // brakes the rears as well, in the automatic box's gears. On the shares in their data, 64 % on the RSR and 61 % on the
        // 488, the rears lock first from every one of those speeds. The Vantage's lowest is its config's 66 %, so it has no
        // entry; the M6, the AMG and the LC-GT3 have an ABS and keep their config's 66.1, 64 and 63.5 %. The data's bias
        // adjuster goes from 55 to 70 % on the RSR and from 50 to 80 % on the 488.
        //
        // It is the lowest step, not a safe one: one of the RSR's drivers describes a car that tends to lock up at the rear
        // ([`brake_torque_nm`]), so the margin is small on purpose. One point less, or a gear lower than the box's, and its rears
        // go first from some of those speeds.
        //
        // Neither leaves its ideal distribution, the front axle's share of the grip in a straight stop at 100 km/h: on the axle
        // loads V4's car has there (the static ones, the load moved forward m·a·h/L, the downforce) and its tyre's peak μ along
        // the tyre at each wheel's load, less what the engine takes at the rear, in the automatic box's gear and the one above.
        // From 1.5 g to the hardest stop each car reaches there:
        //
        //  | | porsche-911-rsr | aston-vantage-gte | ferrari-488-gte | bmw-m6-gt3 | amg-gt3 | lc-gt3 |
        //  |---|---|---|---|---|---|---|
        //  | hardest stop, g | 1.98 | 2.00 | 2.08 | 1.83 | 1.75 | 1.75 |
        //  | ideal front share, % | 64.3–69.8 | 62.8–67.8 | 60.2–66.6 | 63.6–67.6 | 63.5–66.4 | 62.8–65.6 |
        "porsche-911-rsr" => Some(0.69),
        "ferrari-488-gte" => Some(0.65),
        // [derived: the front axle has to lock first] The config's 55 % was the lowest that did so without the engine's
        // inertia in the rear brake-by-wire (`lc_sim::v4::brake_by_wire_v4`); with it the rears locked first at 46 and
        // 63 km/h. In steps of 0.5 %, 56.5 % is the lowest at which the fronts lock first at 60, 100, 160, 250 and
        // 300 km/h, on a half and a full battery, dry and on 1 mm of water
        "f12026-car" => Some(0.565),
        // [derived: the front axle has to lock first], in the same steps and with the brakes [`brake_torque_nm`] sizes. Each is
        // the lowest at which the fronts lock first from every 30 km/h between 100 km/h and the car's top speed; their data's
        // 55, 55 and 64 % locked the rears first from the highest of them
        "mclaren-mp4-13" => Some(0.565),
        "fr35-2014" => Some(0.57),
        "legends-car" => Some(0.655),
        // [derived: ideal braking distribution], as the Copa's: the front axle's share of the grip with both axles at their
        // peak is 74.4 % at 60 km/h falling to 71.3 % at 220, at 1.54 g. Its data's 64 % locked the rears first
        "mx5-cup" => Some(0.73),
        // [derived: corner-entry braking stability within the car's own 52–80 % cockpit adjuster (0.5 % steps); parity only,
        // no real baseline bias is published] At 140 km/h (top of 2nd gear, 5.265 overall ratio, ~5650 rpm), lifting and
        // applying 30 % brake adds ~285 N·m of V8 overrun braking onto the rear axle on top of the service brake, pushing
        // total rear retarding torque (~39.7 %) past the rear axle's vertical load share (~38.9 % under 0.45 g braking,
        // lighter still with the rear-mounted fuel tank near empty) and saturating the unloaded inside rear tyre in combined
        // slip (0.189 rad at 68 %, 0.220 rad at 4 kg fuel). In the adjuster's 0.5 % steps, 70.5 % is the lowest click that
        // keeps the 140 km/h light-brake swing below 0.14 rad across the full 4–74 kg fuel range (0.118 rad at 30 kg,
        // recovering to 0.096 rad by 1.5 s; 0.123 rad at 22 kg; 0.133 rad at 4 kg) while keeping fronts-first straight-line
        // locking and V3 at 68 %
        "euronascar" => Some(0.705),
        _ => None,
    }
}

/// The AMG GT3's soft slick's peak μ along the tyre against load (N, μ), front and rear (`dxCurve`, AmgGt3Config.ts:
/// D_REF 1.69 at FZ0 3787 N, LS_EXPX 0.8017; the rear's 1.2 % more at 3910 N, 0.8144).
const AMG_GT3_SOFT_DX_FRONT: [[f64; 2]; 16] = [[0.0, 2.3745], [500.0, 2.3745], [1000.0, 2.2007], [1500.0, 2.0307], [2000.0, 1.9181], [2500.0, 1.8351], [3000.0, 1.7699], [3500.0, 1.7166], [4000.0, 1.6718], [4500.0, 1.6332], [5000.0, 1.5994], [6000.0, 1.5426], [7500.0, 1.4731], [9000.0, 1.4144], [11000.0, 1.3487], [14000.0, 1.2675]];
const AMG_GT3_SOFT_DX_REAR: [[f64; 2]; 16] = [[0.0, 2.3512], [500.0, 2.3512], [1000.0, 2.2028], [1500.0, 2.0431], [2000.0, 1.9369], [2500.0, 1.8583], [3000.0, 1.7965], [3500.0, 1.7458], [4000.0, 1.7031], [4500.0, 1.6663], [5000.0, 1.634], [6000.0, 1.5796], [7500.0, 1.5127], [9000.0, 1.4558], [11000.0, 1.3917], [14000.0, 1.3119]];

/// Car `car_id`'s tyres' peak μ along the tyre against load on V4, front and rear (`dxCurve`), in place of its data's,
/// with no extra grip under braking (`brakeDxMod` 0): a labelled class analogue where the car's own longitudinal data is
/// not a real tyre's. The dry compound takes the curve as it is; a wet one keeps its data's ratio to the dry one.
///
/// **Zonda C12R** [analogue: the AMG GT3's soft slick, μ along the tyre and its load law]. Its data's "Gripcade Slick"
/// peaks at μ 4.0 along the tyre at FZ0 and rises with load (LS_EXPX 1.2), with 7 % more under braking: 4.1-5.1 at
/// 3-8 kN. Every published tyre measurement has the longitudinal μ of the same order as the lateral and falling with
/// load (H. B. Pacejka, Tyre and Vehicle Dynamics, 2nd ed., 2006, ch. 4; W. F. and D. L. Milliken, Race Car Vehicle
/// Dynamics, 1995, ch. 2), and no braking figure is published for the race car, so it runs the class slick its config
/// already borrows from (its thermal constants are the AMG's): 1.77 at 3 kN falling to 1.45 at 8 kN. Sideways its
/// data (μ 2.0 at FZ0, LS_EXPY 0.6) stays: 1.82-1.90 at 3 kN and 1.38-1.44 at 6 kN, inside the fleet's GT and
/// prototype slicks (1.64-2.04 at 3 kN, 1.43-1.78 at 6 kN; the rear 3.6 % under the lowest at 6 kN). The TS model keeps
/// the data's
#[must_use]
pub fn tyre_dx_curve(car_id: &str) -> Option<[&'static [[f64; 2]]; 2]> {
    match physics_model(car_id) {
        "zonda-c12r" => Some([&AMG_GT3_SOFT_DX_FRONT, &AMG_GT3_SOFT_DX_REAR]),
        _ => None,
    }
}

/// [`tyre_dx_curve`] on every compound of `config`, the rear's through its rear override.
fn apply_dx_curve(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some([front, rear]) = tyre_dx_curve(car_id) else { return };
    let Some(dx_dry) = config.tyre_compounds.iter().find(|(c, _)| !is_wet_weather(**c)).map(|(_, d)| d.model_data.dx0) else {
        return;
    };
    for data in config.tyre_compounds.values_mut() {
        let k = data.model_data.dx0 / dx_dry;
        let scaled = |c: &[[f64; 2]]| c.iter().map(|p| [p[0], p[1] * k]).collect::<LutPoints>();
        data.model_data.dx_curve = Some(scaled(front));
        data.model_data.brake_dx_mod = Some(0.0);
        let o = data.rear_override.get_or_insert_with(|| lc_sim::serde_json::from_str("{}").expect("an empty rear override"));
        o.model_data.get_or_insert_with(|| lc_sim::serde_json::from_str("{}").expect("an empty model override")).dx_curve = Some(scaled(rear));
    }
}

/// Car `car_id`'s tyre relaxation length on V4 (`relaxationLengthY`, the brush model's length at its reference load;
/// front, rear), in place of its config's, which the TS model reads.
///
/// [derived: σ ≈ r, Pacejka 2006 p.22] Where no relaxation length is published for the tyre, "at nominal vertical load
/// the relaxation length is of the order of magnitude of the wheel radius" (H. B. Pacejka, Tyre and Vehicle Dynamics,
/// 2nd ed., SAE 2006, p. 22). Each axle's length is set so the brush model's length at the car's static wheel load
/// (`brush_relaxation_length` at zero slip, `2 L (1 + 0.3 (Fz / 2000 − 1))`) is that axle's own loaded tyre radius
/// there, both read from the car itself on V4 (the car check's relaxation rig at 1× load). The values are the dry
/// compound's; the wet ones keep their data's ratio to it. For the cars below, whose data's lengths have no source: the
/// first three's made 527–758 mm at that load, 1.7–2.5 times the wheel radius, the last three's 96–111 mm, a third of it
/// (car check 6 holds them to 100–700 mm):
///
/// | Car | Static wheel load F / R (N) | Loaded radius F / R (mm) | Data's L F / R (m), its length there (mm) | L here F / R (m) |
/// |---|---|---|---|---|
/// | ligier-jsp4 | 2254 / 2804 | 316.4 / 334.2 | 0.327 / 0.338, 679 / 758 | 0.15239 / 0.14912 |
/// | mx5-gt4 | 3038 / 3013 | 305.7 / 313.3 | 0.327 / 0.2288, 756 / 527 | 0.13226 / 0.13599 |
/// | copa-montana | 3276 / 3254 | 311.2 / 311.3 | 0.2862 / 0.2862, 682 / 680 | 0.13060 / 0.13102 |
/// | mclaren-mp4-13 | 1324 / 1766 | 324.5 / 324.3 | 0.05323 / 0.05556, 96 / 107 | 0.18059 / 0.16801 |
/// | fr35-2014 | 1534 / 1997 | 313.8 / 323.9 | 0.05323 / 0.05556, 99 / 111 | 0.16867 / 0.16203 |
/// | mx5-cup | 2750 / 2513 | 293.6 / 294.6 | 0.045 / 0.045, 100 / 97 | 0.13198 / 0.13678 |
#[must_use]
pub fn relaxation_length_y(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "ligier-jsp4" => Some([0.15239, 0.14912]),
        "mx5-gt4" => Some([0.13226, 0.13599]),
        "copa-montana" => Some([0.13060, 0.13102]),
        "mclaren-mp4-13" => Some([0.18059, 0.16801]),
        "fr35-2014" => Some([0.16867, 0.16203]),
        "mx5-cup" => Some([0.13198, 0.13678]),
        _ => None,
    }
}

/// [`relaxation_length_y`] on `config`'s dry compound, front and rear (the rear through its rear override); each
/// other compound keeps its data's ratio to the dry one's length.
fn apply_relaxation(car_id: &str, config: &mut CarPhysicsConfig) {
    fn rear_of(d: &TyresCompoundData) -> f64 {
        d.rear_override.as_ref().and_then(|r| r.model_data.as_ref()).and_then(|m| m.relaxation_length_y).unwrap_or(d.model_data.relaxation_length_y)
    }
    let Some([front, rear]) = relaxation_length_y(car_id) else { return };
    let Some((f0, r0)) = config.tyre_compounds.iter().find(|(c, _)| !is_wet_weather(**c)).map(|(_, d)| (d.model_data.relaxation_length_y, rear_of(d))) else {
        return;
    };
    for data in config.tyre_compounds.values_mut() {
        let r = front * (data.model_data.relaxation_length_y / f0);
        let rr = rear * (rear_of(data) / r0);
        data.model_data.relaxation_length_y = r;
        let o = data.rear_override.get_or_insert_with(|| lc_sim::serde_json::from_str("{}").expect("an empty rear override"));
        o.model_data.get_or_insert_with(|| lc_sim::serde_json::from_str("{}").expect("an empty model override")).relaxation_length_y = Some(rr);
    }
}

/// Car `car_id`'s mass on V4 with the driver and no fuel (kg; `chassis.totalMassKg`), in place of its config's. The fuel
/// load's mass goes on top at run time, as for every car.
#[must_use]
pub fn chassis_mass_kg(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // IMSA's GTD and GTD Pro balance-of-performance weight for the car, 1390 kg without the driver and fuel
        // (2024; 1375 at Daytona), and 80 kg for the driver in race kit, as the LMDh's data allows
        "amg-gt3" => Some(1390.0 + 80.0),
        // [parity with the AMG, not evidence: no real car] Its config runs "the endurance balance-of-performance weight the
        // other GT3s run", 1365 kg, which the others left for their real ones. No GT3 raced that light at Le Mans in 2025:
        // the lightest 1315 kg without the driver (FIA decision D30, 3 June 2025,
        // https://www.fia.com/sites/default/files/wec_2025_d30_lmgt3_bop_03062025.pdf), so 1395 with the same 80 kg
        "lc-gt3" => Some(1390.0 + 80.0),
        // IMSA's GTLM weight for the car at Sebring 2019, 1255 kg without the driver and fuel, and the same 80 kg
        "ferrari-488-gte" => Some(1255.0 + 80.0),
        // The WEC's LMGTE Pro weight for the Vantage AMR in 2019–20, 1246–1257 kg without the driver and fuel (the ACO's
        // weighing), and the same 80 kg
        "aston-vantage-gte" => Some(1250.0 + 80.0),
        // IMSA's GTD weight for the car in 2017 and 2018, 1325 kg without the driver and fuel (TB 17-19, 17-38, 18-10),
        // and the same 80 kg
        "bmw-m6-gt3" => Some(1325.0 + 80.0),
        // The 2007 F1 minimum with the driver (FIA 2007 Formula One Technical Regulations, art. 4.1), in place of its
        // config's 680; part of the F1 2007's fit to two 2007 Q2 laps (the module's **Aero kit**)
        "f1-2007" => Some(605.0),
        // With a driver and no fuel, inside the 1090–1165 kg its published 1125 kg kerb weight (the sedan's) gives
        // whether or not that counts a driver and fuel; part of its fit to its published figures (the module's **Power
        // and shift point**)
        "liana" => Some(1130.0),
        // The maker's EU kerb weight, 1000 kg with a 75 kg driver and the 55 l tank 90 % full (ADAC Autokatalog, VW
        // Scirocco 1.8 16V GTX 08/85–12/88, https://www.adac.de/rund-ums-fahrzeug/autokatalog/marken-modelle/vw/scirocco/ii/251956),
        // less that fuel at 0.745 kg/l: 963 kg; the config's 1020 is 57 kg over it
        "vw-scirocco-gtx" => Some(963.0),
        // ETSEIB Motorsport's 2011 CAT04 weighed 297 kg with a 68 kg driver (Formula Student Germany, team page, the
        // 2011 table, https://www.formulastudent.de/teams/fsc/details/tid/158), so 229 kg, and a 75 kg driver
        "cat04" => Some(229.0 + 75.0),
        // Group 4's minimum for the 934, 1120 kg (Porsche Newsroom, "Porsche and turbo technology in motorsport",
        // https://newsroom.porsche.com/en/press-kits/50-years-porsche-turbo/Porsche-and-turbo-technology-in-motorsport--from-pioneer-to-world-champion.html),
        // and a 75 kg driver; the config's 1165 is 30 kg under it
        "porsche-934-rsr" => Some(1120.0 + 75.0),
        // INEX's minimum for the car with the FZ09 engine on asphalt tyres, 1230 lb "with the driver in the car, as raced"
        // (2023 rulebook, Legend Cars rule 73, https://www.inexseries.com/documents/2023-inex-rulebook.pdf); the config's
        // 590 is the 1300 lb of the older 1200 and 1250 engines on dirt tyres
        "legends-car" => Some(558.0),
        // IMSA's minimum for the car with its driver and no fuel or ballast, 2,475 lb (Whelen Mazda MX-5 Cup technical
        // regulations, §3.13.1, 2026, https://www.imsa.com/wp-content/uploads/sites/32/2026/01/14/TR-MX5-2026-Technical-Regulations-Redline-011426.pdf,
        // and the same in 2022's; read as a search engine quotes them, the documents themselves not opened). The series'
        // set-up guide prints "2450 lbs. or 1095 kg", which don't agree, and refers to the series' regulations. The
        // config's 1043 is 80 kg under it
        "mx5-cup" => Some(2475.0 * 0.453_592_37),
        _ => None,
    }
}

/// Car `car_id`'s track widths on V4, front and rear (m), in place of its config's (the module's **Track**).
#[must_use]
pub fn track_widths_m(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "porsche-934-rsr" => Some([1.481, 1.506]),
        _ => None,
    }
}

/// Car `car_id`'s V4 track widths on `config` ([`track_widths_m`]).
pub fn apply_track_widths(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some([front, rear]) = track_widths_m(car_id) {
        (config.chassis.track_width_front, config.chassis.track_width_rear) = (front, rear);
    }
}

/// Car `car_id`'s wheelbase on V4 (m), in place of its config's (the module's **Wheelbase**).
#[must_use]
pub fn wheelbase_m(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "nissan-gtr-gt1" => Some(2.78),
        "porsche-934-rsr" => Some(2.27),
        _ => None,
    }
}

/// Car `car_id`'s V4 wheelbase on `config` ([`wheelbase_m`]), and what moves with it (the module's **Wheelbase**): each
/// wing with the axle whose ride height it reads, the plank's ends and the tank with theirs, the body's plan with the
/// wheelbase, and the floor elements' tables with the body's rake at rest.
pub fn apply_wheelbase(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some(l) = wheelbase_m(car_id) else { return };
    let ch = &mut config.chassis;
    let was = ch.wheelbase;
    let front = (l - was) * (1.0 - ch.front_weight_fraction);
    let rear = -(l - was) * ch.front_weight_fraction;
    ch.wheelbase = l;
    // The tank with the axle it lies toward (the GT-R's behind, the 934's in its nose); one at the centre of gravity stays
    if let Some(tank) = ch.fuel_tank.as_mut() {
        tank.z += match tank.z {
            z if z > 0.0 => front,
            z if z < 0.0 => rear,
            _ => 0.0,
        };
    }
    for p in ch.body_plan.iter_mut().flatten() {
        p[1] *= l / was;
    }
    let aero = &mut config.aero;
    if let Some(p) = aero.plank.as_mut() {
        p.front_z += front;
        p.rear_z += rear;
    }
    let rake = aero.rear_target_height - aero.front_target_height;
    let rake_deg = |wheelbase: f64| det64::asin(rake / wheelbase) * (180.0 / core::f64::consts::PI);
    let lean = rake_deg(l) - rake_deg(was);
    for w in &mut aero.wings {
        w.position_z += match w.height_ref {
            HeightRef::Front => front,
            HeightRef::Rear => rear,
            HeightRef::Mean => 0.0,
        };
        if w.name == WingName::VenturiFloor {
            for p in w.lut_aoa_cl.iter_mut().chain(&mut w.lut_aoa_cd) {
                p[0] += lean;
            }
        }
    }
}

/// Car `car_id`'s V4 masses on `config`: the car's ([`chassis_mass_kg`]), its inertias scaled with it or from its own
/// box ([`body_box_m`]) or measured ([`whole_car_inertia_kg_m2`]), its hubs' ([`unsprung_mass_kg`]) and where its fuel
/// is ([`fuel_tank_ahead_m`]); the centre of gravity's height and the weight distribution stay the config's.
pub fn apply_mass(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some([length, width, height]) = body_box_m(car_id) {
        let ch = &mut config.chassis;
        let of = |a: f64, b: f64| ch.total_mass_kg / 12.0 * (a * a + b * b);
        let (pitch, yaw, roll) = (of(length, height), of(length, width), of(width, height));
        (ch.inertia.pitch, ch.inertia.yaw, ch.inertia.roll) = (pitch, yaw, roll);
    }
    if let Some([pitch, yaw, roll]) = whole_car_inertia_kg_m2(car_id) {
        let i = &mut config.chassis.inertia;
        (i.pitch, i.yaw, i.roll) = (pitch, yaw, roll);
    }
    if let Some([front, rear]) = unsprung_mass_kg(car_id) {
        (config.chassis.unsprung_mass_front, config.chassis.unsprung_mass_rear) = (front, rear);
    }
    if let (Some(z), Some(tank)) = (fuel_tank_ahead_m(car_id), config.chassis.fuel_tank.as_mut()) {
        tank.z = z;
    }
    if let Some(m) = chassis_mass_kg(car_id) {
        let ch = &mut config.chassis;
        let k = m / ch.total_mass_kg;
        ch.total_mass_kg = m;
        ch.inertia.pitch *= k;
        ch.inertia.roll *= k;
        ch.inertia.yaw *= k;
    }
}

/// Car `car_id`'s unsprung mass on V4, each front and each rear corner's (kg; see the module's table).
#[must_use]
pub fn unsprung_mass_kg(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "vw-scirocco-gtx" | "liana" => Some([36.0, 27.0]),
        "chaparral-2d" | "chaparral-2d-67" => Some([40.0, 47.0]),
        _ => None,
    }
}

/// Car `car_id`'s body box on V4, its length, width and height (m; see the module's table).
#[must_use]
pub fn body_box_m(car_id: &str) -> Option<[f64; 3]> {
    match physics_model(car_id) {
        "zonda-c12r" => Some([4.395, 2.055, 1.151]),
        "ligier-jsp4" => Some([4.680, 1.900, 1.180]),
        "copa-montana" => Some([4.62, 1.83, 1.578]),
        _ => None,
    }
}

/// Car `car_id`'s whole inertia on V4, hubs and all: pitch, yaw and roll (kg m²; see the module's text).
#[must_use]
pub fn whole_car_inertia_kg_m2(car_id: &str) -> Option<[f64; 3]> {
    match physics_model(car_id) {
        "vw-scirocco-gtx" => Some([1393.0, 1420.0, 293.0]),
        // The table's less the fuel's 16 and 16, at the config's 1395 kg, which `apply_mass` scales to V4's 1405
        "bmw-m6-gt3" => Some([2585.0, 2814.0, 615.0]),
        _ => None,
    }
}

/// The dirty air car `car_id`'s class leaves the car behind on V4 (see the module's table).
#[must_use]
pub fn dirty_air(car_id: &str) -> Option<DirtyAirV4> {
    // Through the shares lost at 10 and 20 m
    let through = |at_10: f64, at_20: f64| DirtyAirV4 { loss_10m: at_10, decay_m: 10.0 / det64::ln(at_10 / at_20) };
    match physics_model(car_id) {
        "lc26" | "f12026-car" => Some(through(0.20, 0.10)),
        "lc25" => Some(DirtyAirV4 { loss_10m: 0.20 * det64::exp(10.0 / DF_DECAY_M), decay_m: DF_DECAY_M }),
        "f1-2007" | "mclaren-mp4-13" => Some(through(0.45, 0.35)),
        _ => None,
    }
}

/// Car `car_id`'s rules ban inerters, so on V4 it has none (see the module's note).
#[must_use]
pub fn inerters_banned(car_id: &str) -> bool {
    matches!(physics_model(car_id), "lc26" | "f12026-car" | "lc25" | "lc-lmdh" | "oreca-07" | "vanwall-680" | "fr35-2014")
}

/// The shares of its config's ramps and preload car `car_id`'s differential locks with on V4 (see the module's table).
#[must_use]
pub fn diff_share(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "lc-lmdh" => Some([0.5, 0.5]),
        "aston-vantage-gte" | "nissan-gtr-gt1" | "audi-r8-hit" | "bmw-m6-gt3" | "mtr-496r" | "nissan-r32-jtcc" | "nissan-r33-jgtc"
        | "bmw-m1-procar" | "porsche-934-rsr" | "vw-scirocco-gtx" | "liana" | "chaparral-2d" | "chaparral-2d-67" | "ferrari-488-gte"
        | "oreca-07" | "porsche-911-rsr" | "vanwall-680" | "legends-car" | "amg-gt3" | "lc-gt3" | "f1-2007" | "mclaren-mp4-13"
        | "fr35-2014" | "euronascar" | "copa-montana" | "ligier-jsp4" | "zonda-c12r" | "lamborghini-diablo-se30-jota" | "mx5-gt4"
        | "mx5-cup" | "cat04" | "f12026-car" | "lc25" => Some([0.5, 1.0]),
        _ => None,
    }
}

/// Car `car_id`'s own coast ramp and preload (N·m) on V4, in place of its config's and in the config's measure, before
/// [`diff_share`] (see the module's note).
#[must_use]
pub fn diff_coast_preload(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "amg-gt3" | "lc-gt3" => Some([0.45, 98.0]),
        "aston-vantage-gte" => Some([0.6, 100.0]),
        _ => None,
    }
}

/// Car `car_id`'s engine's swept volume (L), where its data gives one (see the module's table).
#[must_use]
pub fn engine_size_l(car_id: &str) -> Option<f64> {
    Some(match physics_model(car_id) {
        "cat04" => 0.6,
        "lc26" | "f12026-car" | "lc25" | "liana" => 1.6,
        "vw-scirocco-gtx" => 1.8,
        "mx5-gt4" | "mx5-cup" => 2.0,
        "audi-r8-hit" => 2.1,
        "f1-2007" => 2.4,
        "nissan-r32-jtcc" => 2.6,
        "mclaren-mp4-13" | "porsche-934-rsr" => 3.0,
        "fr35-2014" => 3.4,
        "bmw-m1-procar" => 3.5,
        "ferrari-488-gte" => 3.9,
        "porsche-911-rsr" | "mtr-496r" => 4.0,
        "bmw-m6-gt3" => 4.4,
        "lc-lmdh" => 4.6,
        "lc-gt3" | "chaparral-2d" => 5.4,
        "nissan-gtr-gt1" => 5.6,
        "lamborghini-diablo-se30-jota" => 5.7,
        "amg-gt3" => 6.2,
        "chaparral-2d-67" => 7.0,
        _ => return None,
    })
}

/// What car `car_id`'s control unit lets the clutch pass on an up-shift until the engine turns with the new gear (N·m;
/// see the module's text).
#[must_use]
pub fn upshift_clutch_nm(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "f1-2007" => Some(400.0),
        _ => None,
    }
}

/// When car `car_id`'s control unit starts letting its clutch out after an up-shift on V4 and when it is home (s after
/// the paddle; see the module's text); `None`: the config's `upshiftClutch`.
#[must_use]
pub fn upshift_clutch_s(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "cat04" => Some([0.13, 0.23]),
        _ => None,
    }
}

/// How long car `car_id`'s control unit takes to give the drive back after an up-shift's cut (s; see the module's text);
/// `None`: [`lc_sim::v4::driveline_v4::UPSHIFT_RAMP_S`].
#[must_use]
pub fn upshift_ramp_s(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "f1-2007" => Some(0.02),
        _ => None,
    }
}

/// How far ahead of the centre of gravity car `car_id`'s fuel tank is on V4 (m; see the module's text).
#[must_use]
pub fn fuel_tank_ahead_m(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "porsche-911-rsr" => Some(1.35),
        _ => None,
    }
}

/// What car `car_id`'s config figures are of (see the module's table). A car not listed is read as the config defines
/// its balance, the sprung mass's, and its inertias as the body's.
#[must_use]
pub fn mass_figures(car_id: &str) -> MassFigures {
    let id = physics_model(car_id);
    let whole_car_balance = matches!(
        id,
        // Labelled in the source data
        "aston-vantage-gte" | "nissan-gtr-gt1" | "audi-r8-hit" | "bmw-m6-gt3" | "mtr-496r" | "nissan-r32-jtcc" | "bmw-m1-procar"
            | "porsche-934-rsr" | "vw-scirocco-gtx" | "liana" | "chaparral-2d" | "chaparral-2d-67" | "ferrari-488-gte" | "oreca-07"
            | "porsche-911-rsr" | "euronascar" | "legends-car"
            // [analogy]
            | "vanwall-680" | "nissan-r33-jgtc" | "mx5-gt4" | "copa-montana" | "ligier-jsp4" | "zonda-c12r" | "f1-2007" | "cat04" | "mclaren-mp4-13" | "fr35-2014" | "mx5-cup"
    );
    let inertia = match id {
        "lc-lmdh" | "vw-scirocco-gtx" | "bmw-m6-gt3" => InertiaFigure::WholeCar,
        "ka100" => InertiaFigure::BodyWithHubYaw,
        _ => InertiaFigure::Body,
    };
    MassFigures { whole_car_balance, inertia }
}

/// An intermediate or a wet, which takes the starting slick's change ([`apply_grip_and_brakes`]).
fn is_wet_weather(c: PhysicsTyreCompound) -> bool {
    use PhysicsTyreCompound as C;
    matches!(c, C::F1Intermediate | C::F1Wet | C::Gt3Intermediate | C::Gt3Wet | C::ProtoIntermediate | C::ProtoWet)
}

fn scale_points(points: &mut Option<LutPoints>, k: f64) {
    for p in points.iter_mut().flatten() {
        p[1] *= k;
    }
}

fn scale_model(m: &mut TyresModelData, k: GripScale) {
    m.dy0 *= k.lateral;
    m.dx0 *= k.longitudinal;
    scale_points(&mut m.dy_curve, k.lateral);
    scale_points(&mut m.dx_curve, k.longitudinal);
}

fn scale_partial(m: &mut TyresModelDataPartial, k: GripScale) {
    if let Some(d) = m.dy0.as_mut() {
        *d *= k.lateral;
    }
    if let Some(d) = m.dx0.as_mut() {
        *d *= k.longitudinal;
    }
    scale_points(&mut m.dy_curve, k.lateral);
    scale_points(&mut m.dx_curve, k.longitudinal);
}

/// What V4 makes of an axle's tyre in one compound, over what its config has.
#[derive(Debug, Clone, Copy)]
struct TyreChange {
    /// Its peak friction.
    mu: GripScale,
    /// The tangent of its peak slip angle.
    tan_peak: f64,
    /// Its stiffness along over that across.
    long_stiffness: f64,
}

impl TyreChange {
    /// Car `car_id`'s for a dry `compound` with friction `mu` (across and along) and a peak at `peak` in its config, `axle` 0
    /// in front and 1 behind; `None`: the config's as it is.
    ///
    /// The stiffness at zero slip is `3 μ / tan(peak)` across, and `longStiffnessMult` times that along. Friction put on the
    /// data's tyre leaves it alone by moving the peak out as much, on each axis by its own.
    fn dry(car_id: &str, compound: PhysicsTyreCompound, axle: usize, mu: [f64; 2], peak: SlickPeak) -> Option<Self> {
        let scale = grip_scale(car_id);
        let mu = scale.or_else(|| gt_tyre_scale(car_id, compound, mu))?;
        // Over the data, not the config: a class balance raised the config's friction and left its peak where the data has it
        let over = scale.or_else(|| gt_tyre(car_id).map(|k| GripScale { lateral: k, longitudinal: k }))?;
        let data = slick_peaks(car_id).map_or(peak, |p| p[axle]);
        Some(Self {
            mu,
            tan_peak: over.lateral * det64::tan(data.angle_deg * DEG2RAD) / det64::tan(peak.angle_deg * DEG2RAD),
            long_stiffness: data.long_stiffness / peak.long_stiffness * over.lateral / over.longitudinal,
        })
    }

    /// Where a tyre that peaks at `p` in its config peaks after it.
    fn peak(&self, p: SlickPeak) -> SlickPeak {
        SlickPeak {
            angle_deg: det64::atan(det64::tan(p.angle_deg * DEG2RAD) * self.tan_peak) / DEG2RAD,
            long_stiffness: p.long_stiffness * self.long_stiffness,
        }
    }
}

/// Where `data`'s tyres peak and their friction across and along at the reference load, front and rear: the rear's own
/// figures, else the front's.
fn axle_tyres(data: &TyresCompoundData) -> [([f64; 2], SlickPeak); 2] {
    let m = &data.model_data;
    let angle_deg = m.friction_limit_angle.filter(|a| *a > 0.0).unwrap_or(DEFAULT_FRICTION_LIMIT_ANGLE_DEG);
    let long_stiffness = m.long_stiffness_mult.unwrap_or_else(|| det64::tan(angle_deg * DEG2RAD) / m.slip_ratio_limit);
    let front = ([m.dy0, m.dx0], SlickPeak { angle_deg, long_stiffness });
    let rear = data.rear_override.as_ref().and_then(|r| r.model_data.as_ref()).map_or(front, |r| {
        let peak = SlickPeak { angle_deg: r.friction_limit_angle.unwrap_or(angle_deg), long_stiffness: r.long_stiffness_mult.unwrap_or(long_stiffness) };
        ([r.dy0.unwrap_or(m.dy0), r.dx0.unwrap_or(m.dx0)], peak)
    });
    [front, rear]
}

/// Puts each axle's change on `data`.
fn change_tyres(data: &mut TyresCompoundData, change: [TyreChange; 2]) {
    let [front, rear] = axle_tyres(data).map(|(_, p)| p);
    let m = &mut data.model_data;
    scale_model(m, change[0].mu);
    let p = change[0].peak(front);
    (m.friction_limit_angle, m.long_stiffness_mult) = (Some(p.angle_deg), Some(p.long_stiffness));
    if let Some(m) = data.rear_override.as_mut().and_then(|r| r.model_data.as_mut()) {
        scale_partial(m, change[1].mu);
        let p = change[1].peak(rear);
        (m.friction_limit_angle, m.long_stiffness_mult) = (Some(p.angle_deg), Some(p.long_stiffness));
    }
}

/// Car `car_id`'s drag scale on V4, over its config's body and wing drag.
#[must_use]
pub fn drag_scale(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // Its trap speeds on two real circuits, in its own package for each, at the air of the session:
        //  - Le Mans, low-drag package, Long set, 1.9 km after the corner onto the straight (the 2023 map's trap): 324.4
        //    km/h against the Porsche 963's 333.9-341.3 in 2024-25 qualifying (class median 336.0-338.1); ×0.88: 335.0.
        //  - Daytona, the default package, Long set (the FIA's Le Mans and Daytona set), IMSA's trap on the tri-oval:
        //    311.9 km/h against the 963's 322.7 (GTP 323.5) in the 2026 Rolex 24 qualifying at ρ 1.197; ×0.88: 321.6.
        //    At the December test's ρ 1.234: 309.3 against 315.7; ×0.88: 319.1.
        // The fast sector there was 1.7-3.0 points slow against the slow ones, and gearing changes neither. The factor
        // is this model's own fit between the circuits (×0.86 lands Daytona qualifying, ×0.90 the test), not a figure
        // the car's makers publish
        "lc-lmdh" => Some(0.88),
        // [derived] No drag of the car is published, and its config's is this model's own estimate (C_D ≈ 0.45 for the body),
        // on which its limit lap ran 5 to 7 km/h over the real car at IMSA's speed traps: 257 km/h against 250 and 251 at
        // Sebring (qualifying, 2019 and 2026), 265 against 260 at Watkins Glen (2019), 264 against 257 at VIR (2026;
        // https://imsa.results.alkamelcloud.com). ×1.07 gives 254, 261 and 261; ×1.10 would meet them, but where the traps
        // stand isn't published, so the smaller step
        "amg-gt3" => Some(1.07),
        // The AMG's, whose body drag and wings its config has [parity]
        "lc-gt3" => Some(1.07),
        // 175 km/h in 5th, its published top speed, at its crank torque's power ([`crank_torque_data`]); no Cd is
        // published. Part of its fit (the module's **Power and shift point**); this model's own
        "liana" => Some(1.09),
        // [derived] CdA 0.77 m², from the road car's own coast-down: the Cup is its body with no splitter, spoiler or wing
        // added (the Cup's homologation, Flis Performance, 2025,
        // https://flisperformance.com/wp-content/uploads/2025/01/2025-ND.2-Mazda-MX-5-Cup-Homologation-Document-Version-18.pdf).
        // Mazda's road load for the 2.0 manual ND (EPA test car list, 2019, vehicle 9EBPEPU31-018,
        // https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy): 31.795 lbf +
        // 0.23925 lbf/mph + 0.017549 lbf/mph², 625 N at 115 km/h, the top of a coast-down's speeds, in ρ 1.197 air. The
        // config's 0.845 made 672 N there on this model's rolling resistance; ×0.91 makes it 625. No Cd or frontal area
        // is published, and what the cage, ducting and ride height change isn't known
        "mx5-cup" => Some(0.91),
        // 207 km/h, the maker's top speed (ADAC Autokatalog, VW Scirocco 1.8 16V GTX 08/85–12/88,
        // https://www.adac.de/rund-ums-fahrzeug/autokatalog/marken-modelle/vw/scirocco/ii/251956), in 5th at its real power,
        // weight and tyre size, would take CdA 0.76; the published 0.66–0.68 (Katz, *Race Car Aerodynamics*, the module's
        // **Scirocco**) is used instead, 0.669 here, and the 213 km/h it gives is left open
        "vw-scirocco-gtx" => Some(2.02),
        // CdA 0.906 m², the McLaren F1 GTR long-tail's, over its data's 0.864 (the module's **Zonda aero**)
        "zonda-c12r" => Some(1.049),
        // 123 mph (198 km/h), the maker's top speed for the FZ09 car (linked at [`power_scale`]), at its 135 hp. No Cd is
        // published
        "legends-car" => Some(0.90),
        _ => None,
    }
}

/// Car `car_id`'s V4 scale on its config's body and wing lift.
#[must_use]
pub fn lift_scale(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // ClA 1.993 m², the McLaren F1 GTR long-tail's, over its data's 4.177 (the module's **Zonda aero**)
        "zonda-c12r" => Some(0.477),
        // [estimate] No downforce of the car is published. Its data makes 521 kg at 200 km/h, what a 911 GT3 R is given as (520
        // kg, a magazine's figure read in a forum's translation, so a weak one,
        // https://rennlist.com/forums/992-gt3-and-gt2rs-forum/1407919-the-992-gt3-rs-sport-auto-test-translated-to-english.html),
        // and a GTE makes more than a GT3 (IMSA's technical director, https://racer.com/2022/01/28/insight-converting-the-corvette).
        // The upper bound is a Hypercar's lift over drag of about 4
        // (https://www.motorsportmagazine.com/articles/sports-cars/le-mans-hypercar-latest-entries-rules-and-specs-for-the-new-sports-car-category),
        // ×1.38 at its data's drag, which IMSA's speed traps fit. ×1.20, 622 kg and 3.5, is between the two; the tyre takes the
        // rest of what the Porsche Curves ask for ([`gt_tyre`])
        "porsche-911-rsr" => Some(1.20),
        _ => None,
    }
}

/// Car `car_id`'s V4 scale on its engine's power: the `powerCurve` and the `outputPowerCap` curve.
#[must_use]
pub fn power_scale(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // 470 hp at 9000 rpm, the maker's figure for the M1 Procar's M88 (BMW Group PressClub,
        // https://www.press.bmwgroup.com/united-kingdom/article/attachment/T0261151EN_GB/362381; BMW's "hp" is the PS,
        // as its 277 hp for the road M1's 277 PS), so 345.7 kW, against its data's 330.6 kW peak at 9250 rpm. Its torque
        // then 381 Nm at 7000 against the 390 Nm others give (Wikipedia, BMW M88)
        "bmw-m1-procar" => Some(1.046),
        // 385 hp with 7000 rpm the most, the maker's figure for the current JS P4 (Ligier Automotive, technical sheet,
        // https://ligierautomotive.com/en/vehicles/sports-prototypes/ligier-js-p4; the car the data names, 385 hp), taken
        // as PS (283.2 kW), against its data's 271.0 kW peak; its weight, 920 kg, is the config's 995 with a driver
        "ligier-jsp4" => Some(1.045),
        // 22 hp at 10,250 rpm and 15 Nm at 9750, the unrestricted KA100's as its dealers and the karting press give it
        // (KartSportNews, "IAME KA100 Reedjet Engine Specs", https://kartsportnews.com/content2014/news_141206-8.html;
        // IAME's own homologation form gives no power), taken as CV (16.18 kW) against its data's 14.77 kW at 10,166
        // rpm; its torque then 15.2 Nm at 10,055
        "ka100" => Some(1.096),
        // 420 hp at 6500 rpm, the 1966 car's 327 cu in small block with its two-speed box (Permian Basin Petroleum
        // Museum, whose Chaparral Gallery keeps the car, https://petroleummuseum.org/?p=788; Wikipedia's 420 hp at
        // 6800 agrees), so 313.2 kW, against its data's 282.7 kW peak at 6750 (278.9 at 6500)
        "chaparral-2d" => Some(1.108),
        // [derived] Its data's 411.4 kW peak at 6500 rpm is 10 % more for its weight than the 911 RSR's 373 kW, in a class
        // balanced to one pace, and its limit lap is faster than the whole real GTLM field at IMSA's speed traps: 268 km/h
        // against 259–260 at Sebring and 277 against 268–273 at Watkins Glen (2019 qualifying,
        // https://imsa.results.alkamelcloud.com). ×0.92, 378.5 kW, is the 911 RSR's power for its weight, and gives 260 and
        // 269 km/h. The traps fix power over drag, not which of the two is off; no power under the balance of performance is
        // published. At Le Mans the real two were level (299.7 and 300.1 km/h, 2023 qualifying, the FIA WEC's timing); these
        // are too, 286 and 284 at 2 km in their low-drag package, both held short by their gears
        "ferrari-488-gte" => Some(0.92),
        // 400 kW, the LMP2 class's Gibson GK428 since 2021, down from 450 kW (FIA, "WEC: LMP2 performance level
        // refined", https://www.fia.com/news/wec-lmp2-performance-level-refined; ACO, the same statement,
        // https://lemans.org/en/news/aco/lmp2-performance-level-refined-54970), against its data's 417.0 kW peak at
        // 8500 rpm, so 399.9 kW. Its lap fit (the module's **Oreca**) was made at the data's 417 kW
        "oreca-07" => Some(0.959),
        // The Group A car's 550 PS (405 kW) at 7600 rpm and 50 kgm (490 Nm) at 6000, Nissan's own figures for the No. 12
        // Calsonic car of 1990 (Nissan Heritage Collection No. 249,
        // https://www.nissan-global.com/EN/HERITAGE_COLLECTION/249_skyline_gt-r.html; No. 327, the 1991 Spa car, gives
        // the same). They contradict each other (405 kW at 7600 rpm is 509 Nm, over the 490 Nm maximum), so no one
        // scale meets both on its data's 379.0 kW at 7600 and 477 Nm at 6000: ×1.048 splits the gap, 397 kW (−2 %)
        // and 500 Nm (+2 %)
        "nissan-r32-jtcc" => Some(1.048),
        // 760 bhp at 17,000 rpm, the Mercedes FO110G's as published (Wikipedia, McLaren MP4/13,
        // https://en.wikipedia.org/wiki/McLaren_MP4/13; no maker's sheet), so 566.7 kW, against its data's 542.0 kW peak
        "mclaren-mp4-13" => Some(1.046),
        // 530 hp (395 kW) and 450 Nm, the Zytek 3.4 V8's (Wikipedia, Dallara T12, after the series' technical
        // specification, https://en.wikipedia.org/wiki/Dallara_T12), against its data's 414.6 kW at 9500 rpm and 449.7 Nm at
        // 7500. The data has the published torque and 5 % too much power on top of it, so no one scale meets both: ×0.976
        // splits the gap, 404.7 kW (+2.4 %) and 438.9 Nm (−2.5 %)
        "fr35-2014" => Some(0.976),
        // 400 bhp (298 kW), the series' own figure for its one car (the 2024 NASCAR Whelen Euro Series digital presentation,
        // as set out at https://worldofeuronascar.com/nascar-euro-series/the-cars/), against its data's 280.5 kW peak at 5500 rpm
        "euronascar" => Some(1.064),
        // 135 hp (100.7 kW), the maker's sealed FZ09 (https://www.uslegendcars.com/start-racing/legend-cars/), against its
        // data's 107.5 kW peak at 11,220 rpm, which the data itself calls provisional. Its torque then 108.6 Nm at 8360
        // rpm against the maker's 72 lb·ft (97.6 Nm): the data's curve is that much more peaked
        "legends-car" => Some(0.937),
        _ => None,
    }
}

/// Car `car_id`'s full-throttle crank torque at some engine speeds, (rpm, Nm), from its figures: V4 runs its power curve
/// through them ([`apply_torque_anchors`]).
#[must_use]
pub fn torque_anchors(car_id: &str) -> Option<&'static [[f64; 2]]> {
    match physics_model(car_id) {
        // 588 Nm at 5400 rpm, and 357 kW (485 PS) at 7000 rpm, 487 Nm (the module's **Power and shift point**)
        "porsche-934-rsr" => Some(&[[5400.0, 588.0], [7000.0, 357_000.0 * 30.0 / (core::f64::consts::PI * 7000.0)]]),
        _ => None,
    }
}

/// `points`' value at `x`, straight between points and held past either end.
fn value_at(points: &[[f64; 2]], x: f64) -> f64 {
    let i = points.partition_point(|p| p[0] < x);
    match (i.checked_sub(1).map(|j| points[j]), points.get(i)) {
        (Some([x0, y0]), Some(&[x1, y1])) => y0 + (y1 - y0) * (x - x0) / (x1 - x0),
        (Some([_, y]), None) | (None, Some(&[_, y])) => y,
        (None, None) => 0.0,
    }
}

/// Car `car_id`'s V4 power curve through its [`torque_anchors`]: each point, and one at each anchor's rpm, times a factor
/// that is the anchor's over the curve's own at each anchor, straight between them and held past the first and the last.
fn apply_torque_anchors(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some(anchors) = torque_anchors(car_id) else { return };
    let curve = &config.engine.power_curve;
    let factors: Vec<[f64; 2]> = anchors.iter().map(|&[rpm, nm]| [rpm, nm * rpm * core::f64::consts::PI / 30_000.0 / value_at(curve, rpm)]).collect();
    let mut points = curve.clone();
    points.extend(anchors.iter().filter(|a| !curve.iter().any(|p| p[0] == a[0])).map(|a| [a[0], value_at(curve, a[0])]));
    points.sort_by(|a, b| a[0].total_cmp(&b[0]));
    for p in &mut points {
        p[1] *= value_at(&factors, p[0]);
    }
    config.engine.power_curve = points;
}

/// Car `car_id`'s brake discs on V4 (`brakes.discGeometry`, which V3 and the TS physics do not read), where its data
/// has none (see the module's **Brake discs**).
#[must_use]
pub fn disc_geometry(car_id: &str) -> Option<BrakeDiscGeometry> {
    match physics_model(car_id) {
        // Solid (the car's own record): 12 in front [analogue: Lola T70 Mk II], 11.9 in rear [analogue: Chaparral 2E],
        // 5/8 in thick [analogue: Lola T70 Mk II] (the rear's [derived: the T70 analogue's disc thickness, same all
        // round]); ducted, the duct's air [est, unsourced]
        "chaparral-2d" | "chaparral-2d-67" => {
            let disc = |diameter_in: f64| BrakeDiscSize { diameter_mm: diameter_in * 25.4, thickness_mm: 5.0 / 8.0 * 25.4, vented: false, duct: None };
            Some(BrakeDiscGeometry { front: disc(12.0), rear: disc(11.9) })
        }
        // The Cup car's two-piece front disc as its data names it, behind Brembo's four-piston caliper, and the road ND's
        // rear disc, which the Cup car keeps (Brembo's catalogue, MX-5 IV 2.0,
        // https://www.bremboparts.com/europe/en/catalogue/mazda-mx-5-iv-nd-2-0/000117572-1)
        "mx5-cup" => Some(BrakeDiscGeometry {
            front: BrakeDiscSize { diameter_mm: 310.0, thickness_mm: 28.0, vented: true, duct: None },
            rear: BrakeDiscSize { diameter_mm: 280.0, thickness_mm: 9.5, vented: false, duct: None },
        }),
        // 330 mm vented discs all round (the series' figure, linked at [`power_scale`]), 1.25 in thick [analogue: the
        // short-track stock car's curved-vane rotor, Wilwood's 11.75 × 1.25 in]
        "euronascar" => {
            let disc = BrakeDiscSize { diameter_mm: 330.0, thickness_mm: 31.75, vented: true, duct: None };
            Some(BrakeDiscGeometry { front: disc.clone(), rear: disc })
        }
        // No duct (INEX rule 8 bans them; the rulebook is linked at [`chassis_mass_kg`]). Rule 8 asks for
        // solid steel discs of at least 8 mm in front and steel drums of at least 10 lb behind; no size is published. The disc
        // is taken as 3/8 in thick and 10 in across, what fits a 13 in wheel [est], the drum as 9 in across [est], a solid disc
        // of that size and 10 lb
        "legends-car" => Some(BrakeDiscGeometry {
            front: BrakeDiscSize { diameter_mm: 254.0, thickness_mm: 9.5, vented: false, duct: Some(0.0) },
            rear: BrakeDiscSize { diameter_mm: 228.6, thickness_mm: 24.0, vented: false, duct: Some(0.0) },
        }),
        _ => None,
    }
}

/// A gearbox's forward ratios and its final drive.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GearRatios {
    pub ratios: &'static [f64],
    pub final_drive: f64,
    /// Reverse's ratio in this gearbox; `None` keeps the config's overall ratio.
    pub reverse: Option<f64>,
}

/// Car `car_id`'s gears on V4, its first gear set's, in place of its config's (the module's **Gears**).
#[must_use]
pub fn gear_ratios(car_id: &str) -> Option<GearRatios> {
    let on = |final_drive: f64| Some(GearRatios { ratios: &[3.0, 2.125, 1.667, 1.381, 1.208, 1.083], final_drive, reverse: None });
    match physics_model(car_id) {
        "amg-gt3" => on(3.1),
        "lc-gt3" => on(3.1 * 8000.0 / 7450.0),
        "porsche-934-rsr" => Some(GearRatios { ratios: &[1.6, 1.12, 0.929, 0.688], final_drive: 4.0, reverse: Some(2.4375) }),
        _ => None,
    }
}

/// Car `car_id`'s V4 gears on `config` ([`gear_ratios`]): its gearbox, and every set the garage picks from at what the config
/// has it at over the gearbox. Reverse keeps its overall ratio where the gearbox's own isn't known.
fn apply_gear_ratios(car_id: &str, config: &mut CarPhysicsConfig) {
    let Some(own) = gear_ratios(car_id) else { return };
    let was = (config.gearbox.ratios.clone(), config.gearbox.reverse, config.gearbox.final_drive);
    let regear = |ratios: &mut Vec<f64>, reverse: &mut f64, final_drive: &mut f64| {
        for ((r, w), o) in ratios.iter_mut().zip(&was.0).zip(own.ratios) {
            *r = o * (*r / w);
        }
        *reverse = own.reverse.map_or(*reverse * (was.2 / own.final_drive), |o| o * (*reverse / was.1));
        *final_drive = own.final_drive * (*final_drive / was.2);
    };
    let g = &mut config.gearbox;
    regear(&mut g.ratios, &mut g.reverse, &mut g.final_drive);
    for set in config.gear_sets.iter_mut().flatten() {
        regear(&mut set.ratios, &mut set.reverse, &mut set.final_drive);
    }
}

/// The factor on car `car_id`'s V4 engine braking (`engine.coastCurve`; the module's **Engine braking**).
#[must_use]
pub fn coast_scale(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "mx5-cup" => Some(0.896),
        "porsche-934-rsr" => Some(0.751),
        _ => None,
    }
}

/// Car `car_id`'s V4 rev limiter (rpm; `gearbox.gears.redline_rpm`), in place of its config's. The page shows the same
/// figure (`src/lib/sim/v4-revs.ts`).
#[must_use]
pub fn redline_rpm(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "porsche-934-rsr" => Some(7000.0),
        _ => None,
    }
}

/// Car `car_id`'s V4 auto upshift point (rpm; `gearbox.gears.upshift_rpm`), in place of its config's.
#[must_use]
pub fn upshift_rpm(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        // From 6500: at its fitted drag the car never reached 6500 in 4th and topped out there, 8 % under the power 5th
        // gives at the same speed. This model's own fit (the module's **Power and shift point**)
        "liana" => Some(6200.0),
        // Under its 7000 rpm limiter ([`redline_rpm`]; the module's **Power and shift point**)
        "porsche-934-rsr" => Some(6900.0),
        _ => None,
    }
}

/// Car `car_id`'s throttle over its pedal on V4 (`engine.throttleResponseCurve`), in place of its config's, which the TS
/// model reads.
#[must_use]
pub fn throttle_map(car_id: &str) -> Option<LutPoints> {
    match physics_model(car_id) {
        // Straight [no figure of the real car's found]. Its config's, point for point its source data's, opens 20 % of the
        // throttle at 40 % of the pedal and 60 % at 60 %, so 40 points of throttle come in 20 of pedal. The data gives no
        // source for it, and its author's 488 GTE and Vantage GTE, the car's rivals, have it straight
        "porsche-911-rsr" => Some(vec![[0.0, 0.0], [1.0, 1.0]]),
        _ => None,
    }
}

/// Car `car_id`'s `powerCurve` is its engine's crank torque entered where the data means the torque after the
/// driveline (as Assetto Corsa's `power.lut` does, which the ports follow): V4 takes the driveline's loss off it once
/// more (× the config's `gearbox.efficiency`), so the crank makes the published torque and the wheels that less the
/// driveline's loss. The test: the curve's peak is the maker's published crank torque.
#[must_use]
pub fn crank_torque_data(car_id: &str) -> bool {
    matches!(
        physics_model(car_id),
        // 168 Nm at 4600–4800 rpm, the maker's 168 Nm at 4600 (ADAC Autokatalog, VW Scirocco 1.8 16V GTX 08/85–12/88,
        // https://www.adac.de/rund-ums-fahrzeug/autokatalog/marken-modelle/vw/scirocco/ii/251956)
        "vw-scirocco-gtx"
        // 144 Nm at 4000 rpm, the published 144 Nm at 4000 of the M16A 1.6 (auto-data.net, "Suzuki Liana Sedan I
        // (facelift 2004) 1.6i (107 Hp)", https://auto-data.net/en/suzuki-liana-sedan-i-facelift-2004-1.6i-107hp-16511,
        // a spec aggregator; no maker's sheet)
            | "liana"
        // 205 Nm at 4000 rpm and 135 kW at 7000, Mazda's own 151 lb·ft at 4000 and 181 hp at 7000 for the 2019 MX-5's
        // 2.0, which the Cup car runs sealed (Mazda USA, 20 June 2018,
        // https://news.mazdausa.com/2018-06-20-2019-mazda-mx-5-miata-packs-more-punch-features)
            | "mx5-cup"
    )
}

/// A tyre's size: section width, unloaded radius and rim radius (m), as `TyreGeometry` has them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TyreSize {
    /// Section width (m).
    pub width: f64,
    /// Unloaded radius (m).
    pub radius: f64,
    /// Rim radius (m).
    pub rim_radius: f64,
}

impl TyreSize {
    /// A tyre `width_mm`/`aspect` R`rim_in`, as its sidewall marking reads.
    #[must_use]
    pub fn marked(width_mm: f64, aspect: f64, rim_in: f64) -> Self {
        let rim_radius = rim_in * 0.0254 / 2.0;
        Self { width: width_mm / 1000.0, radius: rim_radius + width_mm / 1000.0 * aspect / 100.0, rim_radius }
    }
}

/// Car `car_id`'s tyre size on V4, front and rear, on every compound, in place of its config's.
#[must_use]
pub fn tyre_size(car_id: &str) -> Option<[TyreSize; 2]> {
    match physics_model(car_id) {
        // 185/60 R14 at both ends, the maker's size for the GTX 16V (ADAC Autokatalog, VW Scirocco 1.8 16V GTX
        // 08/85–12/88, https://www.adac.de/rund-ums-fahrzeug/autokatalog/marken-modelle/vw/scirocco/ii/251956); the
        // data's 195 tyre of 0.2475 m on a 0.19 m rim is no size the car had, and 14 % small
        "vw-scirocco-gtx" => Some([TyreSize::marked(185.0, 60.0, 14.0); 2]),
        // 265/700-18 on 10J × 18 at both ends, the Group A car's (Nissan Heritage Collection No. 249 and No. 327):
        // 0.350 m on a 0.2286 m rim, from the data's 0.342 m on a 19" rim, so its gearing is 2.3 % longer
        "nissan-r32-jtcc" => Some([TyreSize { width: 0.265, radius: 0.350, rim_radius: 0.2286 }; 2]),
        // Pirelli 205×55 R13 at both ends, the 2011 car's (Formula Student Germany, team page, the 2011 table,
        // https://www.formulastudent.de/teams/fsc/details/tid/158), from the data's 20.5×7.0-13 bias slick on a 15" rim
        "cat04" => Some([TyreSize::marked(205.0, 55.0, 13.0); 2]),
        // 30/68-18 front on 12.5 × 18 and 31/71-18 rear on 13 × 18, the LMP2 car's (TDS Racing, the team's car page,
        // https://www.tdsracing.fr/en/voitures; Ultimate Car Page, https://www.ultimatecarpage.com/spec/7290/Oreca-07-Gibson.html):
        // 0.340 / 0.355 m on a 0.2286 m rim, from the data's 0.355 m both ends on a 20" rim; the 3D model's front is
        // 0.342 m, so the data had the rear's size at the front
        "oreca-07" => Some([
            TyreSize { width: 0.30, radius: 0.340, rim_radius: 0.2286 },
            TyreSize { width: 0.31, radius: 0.355, rim_radius: 0.2286 },
        ]),
        // Kenda K404 10x4.50-5 front and 11x7.10-5 rear, 267 and 290 mm across on 5" rims (Bohnenkamp, the
        // distributor, linked at [`rotating_inertia`], whose wheel inertias are computed on these): 0.1335 / 0.145 m,
        // from the data's 0.130 / 0.136 m. The data's tread widths, 0.13 / 0.20 m, are kept
        "ka100" => Some([
            TyreSize { width: 0.13, radius: 0.1335, rim_radius: 0.0635 },
            TyreSize { width: 0.20, radius: 0.145, rim_radius: 0.0635 },
        ]),
        // 330/700 R15 at both ends on 10.5 × 15 wheels, the series' figure (linked at [`power_scale`]); the data's tyre on a
        // 16" rim
        "euronascar" => Some([TyreSize { width: 0.33, radius: 0.35, rim_radius: 0.1905 }; 2]),
        // 20/61-17 at both ends, the Michelin its series requires (Flis Performance, technical service bulletin
        // 2024-01-15, https://flisperformance.com/wp-content/uploads/2024/10/ND2-TSB-2024-01-15-Michelin-Pilot-Sport-Competition-Tire-Required.pdf):
        // 610 mm across, as the data's, on a 17" rim (0.2159 m) where the data has an 18"; its tread width stays
        "mx5-cup" => Some([TyreSize { width: 0.215, radius: 0.305, rim_radius: 0.2159 }; 2]),
        // 10.5 × 16 front and 12.5 × 16 rear wheels (Ultimate Car Page, linked at [`torque_anchors`]'s section), 0.2032 m
        // of rim radius against the data's 0.24 (18.9 in); the data's tyre widths and radii stay
        "porsche-934-rsr" => Some([
            TyreSize { width: 0.275, radius: 0.299, rim_radius: 0.2032 },
            TyreSize { width: 0.38, radius: 0.31, rim_radius: 0.2032 },
        ]),
        _ => None,
    }
}

/// A car's rotating inertias (kg·m²): each front and each rear wheel with what turns with it, and the engine's.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RotatingInertia {
    /// Each front wheel (`chassis.wheelInertiaFront`).
    pub wheel_front: f64,
    /// Each rear wheel (`chassis.wheelInertiaRear`).
    pub wheel_rear: f64,
    /// The engine (`engine.inertia`); `None` keeps the config's.
    pub engine: Option<f64>,
}

/// Car `car_id`'s rotating inertias on V4, in place of its config's.
#[must_use]
pub fn rotating_inertia(car_id: &str) -> Option<RotatingInertia> {
    match physics_model(car_id) {
        // The KA100's (the module's **KA100**). The engine's from the masses IAME's homologation form sets (Fiche
        // moteur KA100 n° 401/E, 15/12/25, https://www.iame-motorsport.com/files/noticeboard/401E%20-%20Fiche%20moteur%20KA100%202026_11022026103808.pdf):
        // a 1820 g crankshaft and the clutch's 300 + 225 g on it, with the drum that turns with it locked up, about
        // 0.003; the data's 0.0055 is near twice that. The wheels, each computed from its parts' masses (kg·m²):
        // - the tyre: Kenda K404 10x4.50-5, 1.23 kg, 267 mm across, and 11x7.10-5, 2.04 kg, 290 mm (Bohnenkamp, the
        //   distributor: https://onlineshop.bohnenkamp.de/en/tyre-kenda-k404-gx-10-x-4-50-5-19211101,
        //   https://onlineshop.bohnenkamp-benelux.com/en/tyre-kenda-k404-11-x-7-10-5-19211107), 55 % of it a tread band
        //   5 mm in from its outside and 45 % two sidewalls (flat annuli) down to the 5" rim's 63.5 mm: 0.0172 / 0.0335
        //   (0.013-0.022 / 0.026-0.043 from all annulus to all tread);
        // - the rim: an OTK MXC 130 / 210 magnesium set of four, 2.18 kg (kartshop.com,
        //   https://kartshop.com/shop/set-of-mxc-33154p.html), split by width (0.42 / 0.67 kg), 0.85 of its mass at the
        //   63.5 mm barrel: 0.0014 / 0.0023;
        // - the hub: 0.0002 front, 0.0005 rear (an aluminium 50 mm hub of about 0.35 kg, an estimate);
        // - the rear's share of what turns with the axle: a 50 x 1040 x 2 mm steel axle, 2.46 kg, 0.0014; the OTK 206 x
        //   16 mm disc and carrier, 1.50 kg (as weighed on a KartPulse forum post,
        //   https://forums.kartpulse.com/t/otk-401-s-rear-brake-disc-size-is-bigger-better/5608), 0.0091; an aluminium
        //   219 sprocket and carrier, 0.0014 (an estimate): half each, 0.0060.
        // So 0.019 front and 0.042 rear; the data's 0.15 / 0.20 are 8× and 5× that. V4 holds them (it broke at 0.015 /
        // 0.025, lighter still)
        "ka100" => Some(RotatingInertia { wheel_front: 0.019, wheel_rear: 0.042, engine: Some(0.003) }),
        // The 2026 car's wheels, from the parts the FIA F1 2026 Technical Regulations size (Section C, Issue 21, 19 October
        // 2026, https://www.fia.com/regulation/category/110), each part's mass times its radius of gyration squared:
        //
        // | Part | Front | Rear | kg m² |
        // |---|---|---|---|
        // | Tyre, 280/705 and 375/710 on 18" rims: 65 % a tread band 10 mm in from its outside, 35 % two flat sidewalls down to the rim | 10.2 kg | 12.3 kg | 1.090 / 1.338 |
        // | Rim, AZ80 magnesium (1800 kg/m³), 334 / 420.3 mm wide, 496 mm over its lips (Art. C10.7.2): a 3 mm barrel and a 5.5 mm face | 5.5 kg | 6.2 kg | 0.220 / 0.254 |
        // | Carbon disc (1750 kg/m³), 345 / 280 mm, 34 mm thick (Art. C11.3), on a 210 / 170 mm bore, 75 % full | 2.6 kg | 1.7 kg | 0.054 / 0.023 |
        // | Wheel cover and hub | | | 0.013 / 0.018 |
        //
        // So 1.38 front and 1.63 rear. Two inputs are estimates, no published figure having been found:
        // - ESTIMATE, the rim's thickness: Art. C10.7.2 f sets 2.5 mm at least; 3 mm and 5.5 mm are assumed;
        // - ESTIMATE, the split of the mass: the four tyres' 44-46 kg is the usually quoted 768-770 kg car less the 724 kg
        //   Art. C4.1 sets without them, shared over the tyres by their area (9.5 kg/m²), 65 % of each in its tread.
        // The two together leave 1.29-1.52 front and 1.54-1.81 rear. The data's 1.802 / 2.063 lie outside that: they need
        // another 3.6 kg at each tyre's tread. The engine's inertia stays the data's
        "f12026-car" => Some(RotatingInertia { wheel_front: 1.38, wheel_rear: 1.63, engine: None }),
        _ => None,
    }
}

/// Car `car_id`'s tyres' own masses (kg), each front and each rear, on every compound: V4's belt is its share of the
/// tyre, out of the wheel's spin inertia, in place of its construction's mass for the tyre's area ([`tyre_construction`]).
#[must_use]
pub fn tyre_mass_kg(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        // The KA100's Kenda K404 10x4.50-5 and 11x7.10-5, 1.23 and 2.04 kg (the distributor's, linked at
        // [`rotating_inertia`]); a bias-ply slick's 9.0 kg/m² would make them 1.7 and 2.3 kg
        "ka100" => Some([1.23, 2.04]),
        _ => None,
    }
}

/// How car `car_id`'s tyres are built (see the module's table): a radial slick unless listed.
#[must_use]
pub fn tyre_construction(car_id: &str) -> lc_sim::v4::belt::TyreConstruction {
    use lc_sim::v4::belt::TyreConstruction;
    match physics_model(car_id) {
        "bmw-m1-procar" | "porsche-934-rsr" | "chaparral-2d" | "chaparral-2d-67" | "ka100" => TyreConstruction::BiasSlick,
        "f1-2007" | "lc25" | "lc26" | "f12026-car" | "mclaren-mp4-13" => TyreConstruction::F1Slick,
        "vw-scirocco-gtx" | "liana" | "legends-car" => TyreConstruction::Treaded,
        _ => TyreConstruction::RadialSlick,
    }
}

/// An aero element V4 adds to a car's wings: its lift and drag areas from the `balanced` package up, and the share of
/// its lift on the front axle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AeroKit {
    /// Lift area (m², + down).
    pub cl_a: f64,
    /// Drag area (m²).
    pub cd_a: f64,
    /// Share of the lift on the front axle (0..1).
    pub front_share: f64,
}

/// The rear wing angle (°) the kit is set at: the config's rear wing's on the Oreca, so the package's rear trim moves both.
const KIT_ANGLE_DEG: f64 = 80.0;
/// The kit is off up to this angle (°): the `low` package's 20° less rear wing (60°) and its pitch stay under it.
const KIT_OFF_BELOW_DEG: f64 = 70.0;

/// Car `car_id`'s V4 aero kit, the element added to its config's wings.
#[must_use]
pub fn aero_kit(car_id: &str) -> Option<AeroKit> {
    match physics_model(car_id) {
        // IMSA's sprint kit on the Oreca: this model's own fit (the module's **Aero kit**)
        "oreca-07" => Some(AeroKit { cl_a: 2.0, cd_a: 0.18, front_share: 0.3699 }),
        // The underbody load the F1 2007's config does not carry, fitted to two 2007 Q2 laps: this model's own fit (the
        // module's **Aero kit**)
        "f1-2007" => Some(AeroKit { cl_a: 1.5, cd_a: 0.12, front_share: 0.42 }),
        _ => None,
    }
}

/// How much of the grip share it is given (the race's, the circuit's) the AI plans car `car_id` on, on V4: `None` for
/// all of it. The MP4-13 and the FR3.5 run out of grip at the rear first, as their data has them on either physics, so
/// the limit their tables measure ends in a slide the AI's driver doesn't hold. The player's car is not touched.
#[must_use]
pub fn ai_plan_share(car_id: &str) -> Option<f64> {
    match physics_model(car_id) {
        "mclaren-mp4-13" | "fr35-2014" => Some(0.93),
        _ => None,
    }
}

/// Car `car_id`'s static toe at its front and rear wheels (°, + in), from its own data, the Liana's rear from its
/// maker's setting (the module's **Static toe**);
/// `None` for a car with none.
#[must_use]
pub fn static_toe_deg(car_id: &str) -> Option<[f64; 2]> {
    Some(match physics_model(car_id) {
        "aston-vantage-gte" => [0.04, 0.04],
        "bmw-m1-procar" => [-0.09, 0.10],
        "bmw-m6-gt3" => [-0.04, 0.0],
        "cat04" => [0.47, 0.0],
        "chaparral-2d" => [-0.10, 0.12],
        "chaparral-2d-67" => [-0.10, 0.21],
        "copa-montana" => [-0.53, 0.0],
        "f1-2007" => [-0.36, 0.25],
        "ferrari-488-gte" | "porsche-911-rsr" => [0.0, 0.02],
        // With what the links add, the rear stands at Suzuki's, in 2.6 mm over both wheels
        "liana" => [-0.03, 0.03],
        "ligier-jsp4" => [-0.06, 0.33],
        "mtr-496r" => [0.0, 0.25],
        "mx5-gt4" => [0.10, 0.11],
        "nissan-r32-jtcc" => [-0.20, -0.06],
        "nissan-r33-jgtc" => [0.23, 0.16],
        "porsche-934-rsr" => [-0.25, 0.04],
        // With what the links add, the front stands at Volkswagen's, out 15′ over both wheels
        "vw-scirocco-gtx" => [0.075, 0.06],
        "zonda-c12r" => [-0.23, 0.22],
        // The series' set-up guide's, at rest, with what the links add there (the module's **Ride height**)
        "mx5-cup" => [-0.077, 0.271],
        "euronascar" => [-0.10, 0.0],
        // Their profiles' own
        "audi-r8-hit" => [-0.04, 0.06],
        "lc-lmdh" => [-0.12, 0.12],
        "oreca-07" => [0.0, 0.2],
        "vanwall-680" => [-0.08, 0.0],
        "mclaren-mp4-13" => [-0.07, 0.10],
        "fr35-2014" => [-0.21, 0.05],
        "legends-car" => [-0.4, 0.0],
        _ => return None,
    })
}

/// How far above where its data draws the suspension each of car `car_id`'s axles holds its wheels at static ride (m,
/// front and rear, + compressed; the module's **Ride height**); `None` for a car drawn at its ride height.
#[must_use]
pub fn ride_offset_m(car_id: &str) -> Option<[f64; 2]> {
    Some(match physics_model(car_id) {
        "aston-vantage-gte" => [-0.0084, -0.0049],
        "audi-r8-hit" => [-0.0015, -0.013],
        "bmw-m1-procar" => [-0.0082, -0.0323],
        "bmw-m6-gt3" => [0.0013, 0.0114],
        "cat04" => [0.0215, 0.0025],
        "chaparral-2d" => [0.0004, -0.0065],
        "chaparral-2d-67" => [-0.0004, 0.0046],
        "copa-montana" => [0.0235, 0.0165],
        "f1-2007" => [-0.0047, -0.0086],
        "ferrari-488-gte" => [0.0212, 0.0453],
        "liana" => [-0.0035, 0.0225],
        "ligier-jsp4" => [0.0098, 0.0039],
        "mtr-496r" => [0.0016, 0.0111],
        "mx5-gt4" => [-0.0331, -0.0275],
        "nissan-gtr-gt1" => [-0.0133, 0.0293],
        "nissan-r32-jtcc" => [-0.0046, -0.0043],
        "nissan-r33-jgtc" => [0.0006, 0.0043],
        "oreca-07" => [0.0025, -0.0068],
        "porsche-911-rsr" => [0.0214, 0.0455],
        "porsche-934-rsr" => [-0.0181, 0.0287],
        "vanwall-680" => [0.0018, 0.0132],
        "vw-scirocco-gtx" => [-0.0279, -0.0367],
        "zonda-c12r" => [0.0067, 0.005],
        "mclaren-mp4-13" => [-0.0077, -0.0086],
        "fr35-2014" => [-0.0023, -0.0083],
        "mx5-cup" => [0.0244, 0.0267],
        // Their rear axles are solid: the wheels keep the camber they are drawn at whatever the ride height, and the virtual
        // arms that stand in for the axle are placed there
        "euronascar" => [-0.0029, 0.0],
        "legends-car" => [0.0200, 0.0],
        _ => return None,
    })
}

/// Car `car_id`'s front suspension on V4 in place of its config's, in the config's order (m; the module's **Front
/// caster**).
#[must_use]
pub fn front_hardpoints(car_id: &str) -> Option<[[f64; 3]; 8]> {
    match physics_model(car_id) {
        "amg-gt3" | "lc-gt3" => Some([
            [0.440, 0.0796, 0.1484],
            [0.440, -0.0082, -0.1936],
            [0.487, -0.1667, 0.1944],
            [0.487, -0.1899, -0.1756],
            [0.088, 0.142, -0.0626],
            [0.052, -0.136, -0.0086],
            [0.447, -0.1560, 0.1243],
            [0.097, -0.112, 0.1151],
        ]),
        _ => None,
    }
}

/// Camber added to what car `car_id`'s wheels are given on V4, front and rear (°, + top out), so that it stands at a
/// document's camber rather than its data's (the module's **Ride height**); `None` for a car that stands at its data's.
#[must_use]
pub fn camber_trim_deg(car_id: &str) -> Option<[f64; 2]> {
    match physics_model(car_id) {
        "mx5-cup" => Some([0.293, 1.017]),
        _ => None,
    }
}

/// Car `car_id`'s rear suspension on V4 in place of its config's, its data's own points in the config's order (m; the
/// module's **Ride height**).
#[must_use]
pub fn rear_hardpoints(car_id: &str) -> Option<[[f64; 3]; 8]> {
    match physics_model(car_id) {
        // WBCAR_TOP_FRONT, _REAR, WBCAR_BOTTOM_FRONT, _REAR (the same line), WBTYRE_TOP, _BOTTOM, WBCAR_STEER, WBTYRE_STEER
        "vw-scirocco-gtx" => {
            let axis = [[0.1, -0.09, 0.393], [0.8, -0.09, 0.303]];
            Some([axis[0], axis[1], axis[0], axis[1], [0.06, 0.0, 0.0], [0.06, -0.14, 0.0], axis[1], [0.06, -0.07, -0.1]])
        }
        _ => None,
    }
}

/// A solid rear axle as V4 runs it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SolidRearAxle {
    /// The arms that stand in for its links, in the config's order (m); `None`: the config's own do already.
    pub arms: Option<[[f64; 3]; 8]>,
    /// How far out its springs and dampers stand, over half the track.
    pub spring_base: f64,
}

/// Car `car_id`'s solid rear axle, on a car whose rear wheels V4 runs as one
/// ([`lc_sim::vehicle::VehiclePhysics::set_v4_solid_rear_axle`]; the module's **Solid axle**).
#[must_use]
pub fn solid_rear_axle(car_id: &str) -> Option<SolidRearAxle> {
    match physics_model(car_id) {
        // They meet on the centreline (0.651 m in) at the Panhard rod's middle, 41.5 mm under the wheel centre (AXLE J3_CAR,
        // J3_AXLE), and rise to the front as the config's do
        "legends-car" => Some(SolidRearAxle {
            arms: Some([
                [0.45, -0.0044, 0.1],
                [0.45, -0.0174, -0.1],
                [0.45, -0.0378, 0.1],
                [0.45, -0.0508, -0.1],
                [0.05, 0.05, 0.0],
                [0.05, -0.05, 0.0],
                [0.45, -0.0341, -0.1],
                [0.05, 0.0, -0.1],
            ]),
            spring_base: 0.61,
        }),
        "euronascar" => Some(SolidRearAxle { arms: None, spring_base: 0.8 }),
        _ => None,
    }
}

/// Car `car_id`'s V4 suspension points on `config` ([`front_hardpoints`], [`rear_hardpoints`], [`solid_rear_axle`]).
pub fn apply_hardpoints(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some(points) = front_hardpoints(car_id) {
        config.suspensions.front.hardpoints = Some(points.to_vec());
    }
    if let Some(points) = rear_hardpoints(car_id).or_else(|| solid_rear_axle(car_id).and_then(|a| a.arms)) {
        config.suspensions.rear.hardpoints = Some(points.to_vec());
    }
}

/// Car `car_id` was checked on V4 against the TS model and needs no factor: the module's **TS parity, no factor**. This
/// is the record that it was looked at; what its figures are of ([`diff_share`], [`mass_figures`]) is set apart from it.
#[must_use]
pub fn ts_parity(car_id: &str) -> bool {
    matches!(
        physics_model(car_id),
        // TS parity, no real reference: this model's own check against the TS model, not a fit to the car
        "mtr-496r"
            | "audi-r8-hit"
    )
}

/// Car `car_id`'s V4 aero kit on `config` ([`aero_kit`]): a rear-wing element of unit area at [`KIT_ANGLE_DEG`], placed
/// along the car so its lift splits `front_share` onto the front axle (the V4 aero map splits an element's lift by its
/// place between the axles, `(z + b) / l`), with no lift or drag up to [`KIT_OFF_BELOW_DEG`] and its full lift and drag
/// from the kit's angle up, at any ride height.
fn apply_aero_kit(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some(k) = aero_kit(car_id) {
        let l = config.chassis.wheelbase;
        let b = l * config.chassis.front_weight_fraction;
        let flat = vec![[0.0, 1.0], [1.0, 1.0]];
        let lut = |v: f64| vec![[-2.0, 0.0], [KIT_OFF_BELOW_DEG, 0.0], [KIT_ANGLE_DEG, v], [101.0, v]];
        config.aero.wings.push(WingData {
            name: WingName::RearWing,
            area: 1.0,
            position_z: k.front_share * l - b,
            angle_deg: KIT_ANGLE_DEG,
            height_ref: HeightRef::Mean,
            lut_aoa_cl: lut(k.cl_a),
            lut_aoa_cd: lut(k.cd_a),
            lut_gh_cl_mult: flat.clone(),
            lut_gh_cd_mult: flat,
            drs: None,
            lut_yaw_cl_mult: None,
            lut_yaw_cd_mult: None,
            drag_y: Some(0.2),
        });
    }
}

/// Car `car_id`'s V4 lift on `config` ([`lift_scale`]): the body's lift at each axle and every wing's lift table.
fn apply_lift(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some(k) = lift_scale(car_id) {
        config.aero.front_lift *= k;
        config.aero.rear_lift *= k;
        for w in &mut config.aero.wings {
            for p in &mut w.lut_aoa_cl {
                p[1] *= k;
            }
        }
    }
}

/// Car `car_id`'s loss of downforce with yaw on `config` ([`aero_yaw_gain`]): the same straight line on every element, at the
/// slide angles (°) the other GT cars' tables have.
fn apply_aero_yaw(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some(gain) = aero_yaw_gain(car_id) {
        for w in &mut config.aero.wings {
            w.lut_yaw_cl_mult = Some([0.0, 2.0, 5.0, 10.0, 20.0, 30.0].map(|deg| [deg, 1.0 + gain * deg * DEG2RAD]).to_vec());
        }
    }
}

/// Car `car_id`'s V4 drag on `config` ([`drag_scale`]): the body's drag and every wing's drag table.
fn apply_drag(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some(k) = drag_scale(car_id) {
        config.aero.drag *= k;
        for w in &mut config.aero.wings {
            for p in &mut w.lut_aoa_cd {
                p[1] *= k;
            }
        }
    }
}

/// Car `car_id`'s V4 tyre load curve, grip scales, brake torque, differential, lift, drag, aero kit, power and upshift
/// point on `config`: every dry compound's curve past its knee ([`tyre_load_curve`]), each compound's friction across and
/// along and the peak slip that goes with it (front, and the rear override's own; the rain tyres' as the starting slick's),
/// the slicks' cold pressures ([`cold_pressure_psi`]), the FFB reference with the lateral, the lift ([`lift_scale`]), its loss
/// with yaw ([`aero_yaw_gain`]), the drag ([`drag_scale`]), the kit ([`aero_kit`]), the power ([`power_scale`] and
/// [`torque_anchors`]), the gears ([`gear_ratios`]), the limiter ([`redline_rpm`]), the upshift ([`upshift_rpm`]), the pedal's
/// map ([`throttle_map`]) and the steering's stiffness ([`steer_compliance_deg_per_kn`]). A car not listed is left as it is.
pub fn apply_grip_and_brakes(car_id: &str, config: &mut CarPhysicsConfig) {
    apply_load_curve(car_id, config);
    apply_relaxation(car_id, config);
    apply_dx_curve(car_id, config);
    apply_cold_pressure(car_id, config);
    apply_gt_camber_grip(car_id, config);
    let change = |compound: PhysicsTyreCompound, data: &TyresCompoundData| -> Option<[TyreChange; 2]> {
        let [(mu_f, peak_f), (mu_r, peak_r)] = axle_tyres(data);
        Some([TyreChange::dry(car_id, compound, 0, mu_f, peak_f)?, TyreChange::dry(car_id, compound, 1, mu_r, peak_r)?])
    };
    let start = config.compound_for_slot(config.v4_start_slot());
    let start = config.compound_data(start).and_then(|t| change(start, t));
    for (compound, data) in &mut config.tyre_compounds {
        // A rain tyre's figures are its config's slick's times a share: it takes what the slick took
        let c = if is_wet_weather(*compound) { start } else { change(*compound, data) };
        if let Some(c) = c {
            change_tyres(data, c);
        }
    }
    if let Some([front, _]) = start {
        config.chassis.ffb_reference_nm = Some(config.chassis.ffb_reference_nm.unwrap_or(FFB_REFERENCE_NM) * front.mu.lateral);
    }
    if let Some(nm) = brake_torque_nm(car_id) {
        config.brakes.max_torque_nm = nm;
    }
    if let Some(m) = brake_disc_material(car_id) {
        config.brakes.disc_material = Some(m);
    }
    if let Some(t) = brake_disc_start_temp_c(car_id) {
        config.brakes.disc_start_temp_c = Some(t);
    }
    if let Some(share) = brake_front_share(car_id) {
        config.brakes.front_bias = share;
    }
    if let Some([coast, preload]) = diff_coast_preload(car_id) {
        (config.differential.settings.coast, config.differential.settings.preload) = (coast, preload);
    }
    apply_lift(car_id, config);
    apply_aero_yaw(car_id, config);
    apply_drag(car_id, config);
    apply_aero_kit(car_id, config);
    if crank_torque_data(car_id) {
        let k = config.gearbox.efficiency;
        let e = &mut config.engine;
        for p in e.power_curve.iter_mut().chain(e.output_power_cap.iter_mut().flat_map(|c| c.curve.iter_mut())) {
            p[1] *= k;
        }
    }
    if let Some(sizes) = tyre_size(car_id) {
        for data in config.tyre_compounds.values_mut() {
            for (g, t) in [&mut data.front, &mut data.rear].into_iter().zip(sizes) {
                (g.width, g.radius, g.rim_radius) = (t.width, t.radius, t.rim_radius);
            }
        }
    }
    if let Some(r) = rotating_inertia(car_id) {
        (config.chassis.wheel_inertia_front, config.chassis.wheel_inertia_rear) = (r.wheel_front, r.wheel_rear);
        config.engine.inertia = r.engine.unwrap_or(config.engine.inertia);
    }
    if let Some(k) = power_scale(car_id) {
        let e = &mut config.engine;
        for p in e.power_curve.iter_mut().chain(e.output_power_cap.iter_mut().flat_map(|c| c.curve.iter_mut())) {
            p[1] *= k;
        }
    }
    apply_torque_anchors(car_id, config);
    if let Some(k) = coast_scale(car_id) {
        for p in &mut config.engine.coast_curve {
            p[1] *= k;
        }
    }
    apply_gear_ratios(car_id, config);
    if let Some(rpm) = redline_rpm(car_id) {
        config.gearbox.gears.redline_rpm = rpm;
    }
    if let Some(rpm) = upshift_rpm(car_id) {
        config.gearbox.gears.upshift_rpm = rpm;
    }
    if let Some(map) = throttle_map(car_id) {
        config.engine.throttle_response_curve = map;
    }
    if let Some(g) = disc_geometry(car_id) {
        config.brakes.disc_geometry = Some(g);
    }
    if let Some(c) = steer_compliance_deg_per_kn(car_id) {
        config.chassis.steer_compliance_deg_per_kn = Some(c);
    }
}
