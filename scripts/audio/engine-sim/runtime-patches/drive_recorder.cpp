// Local tool: drives an Engine Simulator preset through its own gearbox and records the synthesizer output.
// Usage:
//   DriveRecorder --preset X.mr --runtime-root DIR --out file.wav --csv drive.csv [--volume 0.42]
//   DriveRecorder --preset X.mr --runtime-root DIR --out file.wav --pull-gear 2 --pull-from 3000 [--volume 0.42]
//   DriveRecorder --preset X.mr --runtime-root DIR --out file.wav --csv drive.csv --hold [--cut-s 0.07]
//       [--blip 0.73,0.01,0.1,0.13] [--dt 0.005]
// --hold: the dynamometer holds the crank at the trace's rpm the whole way (both ways), out of gear: the engine is
// heard at exactly the game physics' revs, with the trace's pedal, an ignition cut of --cut-s on each up-shift (the
// pedal stays as it is) and on each down-shift the control unit's blip (level, rise, hold, end in s) over the pedal.
//   DriveRecorder --preset X.mr --runtime-root DIR --out file.wav --csv drive.csv --free [--cut-s 0.07]
//       [--blip 0.73,0.01] [--down-clutch 0.122,0.168] [--dt 0.002]
//   DriveRecorder --preset X.mr --runtime-root DIR --out file.wav --free-idle 12 [--idle-throttle 0]
// --free: the car and its engine through the trace's gears, the crank free through every shift: an up-shift cuts the
// ignition and opens the clutch for --cut-s; a down-shift opens the clutch, blips the throttle to the blip's level
// (reached in its rise) until the crank will turn as fast as the trace has it once the clutch is home, and brings the
// clutch home over --down-clutch (release, home: s after the paddle), as the game's physics does. The car's wheels
// turn at the trace's driveshaft speed (its sixth column) all the way: Engine Simulator has no brakes.
// --free-idle: the engine in neutral, nothing holding it, for that long at --idle-throttle over the preset's idle.
//   DriveRecorder --preset X.mr --runtime-root DIR --out file.wav --sweep 1900,8100,20,1 [--dt 0.001]
// --sweep FROM,TO,SECONDS,THROTTLE: the dynamometer takes the crank from FROM to TO rpm in a straight line over SECONDS
// at THROTTLE, in neutral: a rev sweep for a granular bank. With --free-idle and --sweep the trace also gives the crank's
// angle (degrees, cumulative) and the WAV's length in samples after each step (crank_deg, audio_n), which is where
// each engine cycle starts in the recording.
// CSV columns: t,rpm,throttle,gear,kmh (gear 1 = first). Writes a .rpm.csv trace beside the WAV.

#include "compiler.h"
#include "engine.h"
#include "exhaust_system.h"
#include "impulse_response.h"
#include "piston_engine_simulator.h"
#include "transmission.h"
#include "units.h"
#include "vehicle.h"
#include "wav_io.h"

#include <algorithm>
#ifndef _WIN32
#include <unistd.h>
#endif
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace fs = std::filesystem;

// One wrapper script per process, so several renders can run side by side in one runtime folder
static std::string wrapperName() {
#ifdef _WIN32
    return "engine_audio_main.mr";
#else
    return "engine_audio_main_" + std::to_string(getpid()) + ".mr";
#endif
}


struct Row { double t, rpm, throttle; int gear; double kmh; double shaftRadS = -1.0; };

// The car's rotating body (protected in Vehicle), reached through a member pointer taken in a derived class
struct VehicleBody : Vehicle {
    static atg_scs::RigidBody *Vehicle::*member() { return &VehicleBody::m_rotatingMass; }
};

static std::vector<Row> readCsv(const fs::path &path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("cannot open csv");
    std::string line;
    std::getline(in, line);
    std::vector<Row> rows;
    while (std::getline(in, line)) {
        if (line.empty()) continue;
        std::stringstream s(line);
        Row r{}; char c;
        s >> r.t >> c >> r.rpm >> c >> r.throttle >> c >> r.gear >> c >> r.kmh;
        // A sixth column, where the trace has one, is the driveshafts' speed (rad/s)
        if (s >> c >> r.shaftRadS) {} else r.shaftRadS = -1.0;
        rows.push_back(r);
    }
    return rows;
}

class Rig {
public:
    Rig(Engine *engine, Vehicle *vehicle, Transmission *transmission, int sampleRate, double volume)
        : m_engine(engine), m_tx(transmission), m_vehicle(vehicle), m_sampleRate(sampleRate) {
        Simulator::Parameters p;
        p.systemType = Simulator::SystemType::NsvOptimized;
        p.audioSampleRate = sampleRate;
        p.audioBufferSize = 4096;
        p.synthesizerInputBufferSize = 16384;
        p.adaptiveAudioLatency = false;
        m_sim.initialize(p);
        m_sim.setSimulationFrequency(static_cast<int>(std::clamp(engine->getSimulationFrequency(), 5000.0, 24000.0)));
        m_sim.loadSimulation(engine, vehicle, transmission);
        m_sim.setFluidSimulationSteps(8);
        Synthesizer::AudioParameters a = m_sim.synthesizer().getAudioParameters();
        a.inputSampleNoise = static_cast<float>(engine->getInitialJitter());
        a.airNoise = static_cast<float>(engine->getInitialNoise());
        a.dF_F_mix = static_cast<float>(engine->getInitialHighFrequencyGain());
        a.levelerMaxGain = 1.0f;
        a.levelerMinGain = 1.0f;
        a.volume = static_cast<float>(volume);
        m_sim.synthesizer().setAudioParameters(a);
        for (int i = 0; i < engine->getExhaustSystemCount(); ++i) {
            ImpulseResponse *ir = engine->getExhaustSystem(i)->getImpulseResponse();
            const wav_io::Pcm16 imp = wav_io::readMono16(ir->getFilename());
            m_sim.synthesizer().initializeImpulseResponse(imp.samples.data(),
                static_cast<unsigned int>(imp.samples.size()), static_cast<float>(ir->getVolume()), i);
        }
        std::srand(1337);
        m_sim.startAudioRenderingThread();
        m_frame.resize(static_cast<size_t>(sampleRate / 10 + 64));
    }
    ~Rig() { m_sim.endAudioRenderingThread(); m_sim.destroy(); }

    // One step of dt seconds; appends audio when record is true.
    void step(double dt, bool record) {
        m_sim.startFrame(dt);
        while (m_sim.simulateStep()) { }
        m_sim.endFrame();
        m_sim.synthesizer().waitProcessed();
        const int read = m_sim.readAudioOutput(static_cast<int>(m_frame.size()), m_frame.data());
        if (record) audio.insert(audio.end(), m_frame.begin(), m_frame.begin() + read);
    }
    void throttle(double t) { m_engine->setSpeedControl(std::clamp(t, 0.0, 1.0)); }
    void ignition(bool on) { m_engine->getIgnitionModule()->m_enabled = on; }
    void starter(bool on) { m_sim.m_starterMotor.m_enabled = on; }
    void dyno(bool on, double rpm = 0.0) {
        m_sim.m_dyno.m_enabled = on;
        m_sim.m_dyno.m_hold = on;
        m_sim.m_dyno.m_rotationSpeed = units::rpm(std::max(0.0, rpm));
        m_sim.m_dyno.m_maxTorque = units::torque(50000, units::ft_lb);
    }
    void gear(int g) { m_tx->changeGear(g); }
    int gear() const { return m_tx->getGear(); }
    void clutch(double p) { m_tx->setClutchPressure(std::clamp(p, 0.0, 1.0)); }
    double rpm() const { return m_engine->getRpm(); }
    double dynoNm() { return m_sim.getFilteredDynoTorque(); }
    double kmh() const { return m_vehicle->getSpeed() * 3.6; }
    double crankDeg() const { return m_engine->getOutputCrankshaft()->getAngle() * 180.0 / 3.14159265358979323846; }
    // Sets the car rolling with its driven wheels at radS (in gear only: the body's inertia is the gear's)
    void wheels(double radS) {
        atg_scs::RigidBody *body = m_vehicle->*VehicleBody::member();
        if (m_tx->getGear() < 0 || body->I <= 0.0 || body->m <= 0.0) return;
        // Forwards is the crank's running direction, negative v_theta (a car left at rest may hold a tiny positive one)
        body->v_theta = -std::fabs(radS) * m_vehicle->getTireRadius() / std::sqrt(body->I / body->m);
    }

    std::vector<int16_t> audio;

private:
    Engine *m_engine;
    Transmission *m_tx;
    Vehicle *m_vehicle;
    int m_sampleRate;
    PistonEngineSimulator m_sim;
    std::vector<int16_t> m_frame;
};

int main(int argc, char **argv) {
    try {
        fs::path preset, runtime, out, csv;
        double volume = 0.42; int pullGear = 0; double pullFrom = 3000;
        bool hold = false, freeShifts = false; double cutS = 0.07, holdDt = 0.005, stepDt = -1.0;
        double blipLevel = 0.73, blipRise = 0.01, blipHold = 0.1, blipEnd = 0.13;
        double clutchRelease = 0.122, clutchHome = 0.168, freeIdleS = 0.0, idleThrottle = 0.0;
        double testRpm = 0.0, testLevel = 0.0, testS = 0.0; int testGear = -1;
        double sweepFrom = 0.0, sweepTo = 0.0, sweepS = 0.0, sweepThrottle = 0.0;
        for (int i = 1; i < argc; ++i) {
            const std::string a = argv[i];
            auto next = [&]() { if (i + 1 >= argc) throw std::runtime_error("missing value"); return std::string(argv[++i]); };
            if (a == "--preset") preset = next();
            else if (a == "--runtime-root") runtime = next();
            else if (a == "--out") out = next();
            else if (a == "--csv") csv = next();
            else if (a == "--volume") volume = std::atof(next().c_str());
            else if (a == "--pull-gear") pullGear = std::atoi(next().c_str());
            else if (a == "--pull-from") pullFrom = std::atof(next().c_str());
            else if (a == "--hold") hold = true;
            else if (a == "--cut-s") cutS = std::atof(next().c_str());
            else if (a == "--dt") holdDt = stepDt = std::atof(next().c_str());
            else if (a == "--free") freeShifts = true;
            else if (a == "--blip-test") {
                const std::string v = next();
                if (std::sscanf(v.c_str(), "%lf,%lf,%lf,%d", &testRpm, &testLevel, &testS, &testGear) < 3)
                    throw std::runtime_error("--blip-test rpm,level,seconds[,gear]");
            }
            else if (a == "--free-idle") freeIdleS = std::atof(next().c_str());
            else if (a == "--sweep") {
                const std::string v = next();
                if (std::sscanf(v.c_str(), "%lf,%lf,%lf,%lf", &sweepFrom, &sweepTo, &sweepS, &sweepThrottle) != 4)
                    throw std::runtime_error("--sweep from,to,seconds,throttle");
            }
            else if (a == "--idle-throttle") idleThrottle = std::atof(next().c_str());
            else if (a == "--down-clutch") {
                const std::string v = next();
                if (std::sscanf(v.c_str(), "%lf,%lf", &clutchRelease, &clutchHome) != 2)
                    throw std::runtime_error("--down-clutch release,home");
            }
            else if (a == "--blip") {
                // level,rise,hold,end for --hold; level,rise for --free (the crank's speed ends the blip there)
                const std::string v = next();
                const int n = std::sscanf(v.c_str(), "%lf,%lf,%lf,%lf", &blipLevel, &blipRise, &blipHold, &blipEnd);
                if (n != 4 && n != 2) throw std::runtime_error("--blip level,rise[,hold,end]");
            }
        }
        preset = fs::absolute(preset); runtime = fs::absolute(runtime); out = fs::absolute(out);
        if (!csv.empty()) csv = fs::absolute(csv);
        fs::current_path(runtime);
        const fs::path wrapper = runtime / wrapperName();
        {
            std::ofstream w(wrapper, std::ios::trunc);
            w << "import \"engine_sim.mr\"\nimport \"" << preset.generic_string() << "\"\nmain()\n";
        }
        es_script::Compiler compiler;
        compiler.initialize();
        if (!compiler.compile(wrapper.string())) throw std::runtime_error("preset compile failed");
        const es_script::Compiler::Output o = compiler.execute();
        compiler.destroy();
        std::error_code removeError;
        fs::remove(wrapper, removeError);
        if (!o.engine || !o.vehicle || !o.transmission) throw std::runtime_error("preset must set engine, vehicle and transmission");
        o.engine->calculateDisplacement();
        Rig rig(o.engine, o.vehicle, o.transmission, 48000, volume);
        const double redline = units::toRpm(o.engine->getRedline());

        // Start the engine in neutral (not recorded).
        const double dt = 0.01;
        // Same sequence as the bank generator: the starter turns the crank the right way (negative v_theta);
        // the dyno only ever holds the direction the crank already turns, so it must not start the engine.
        const double sdt = 0.02;
        rig.gear(-1); rig.clutch(0.0); rig.dyno(false);
        rig.throttle(0.0); rig.ignition(false); rig.starter(true);
        for (int i = 0; i < 28; ++i) rig.step(sdt, false);
        rig.throttle(0.08); rig.ignition(true);
        for (int i = 0; i < 73; ++i) rig.step(sdt, false);
        rig.starter(false); rig.throttle(0.0);
        for (int i = 0; i < 225; ++i) { rig.step(sdt, false); if (i % 50 == 0) std::cout << "  settle t=" << i * sdt << " rpm=" << rig.rpm() << "\n"; }
        std::cout << "IDLE_RPM=" << rig.rpm() << "\n";

        std::ofstream trace(fs::path(out).replace_extension(".rpm.csv"));
        // In --hold and --sweep the car stands still on the dynamometer: the fifth column is the dynamometer's torque
        const bool crankCols = freeIdleS > 0.0 || sweepS > 0.0;
        trace << (hold || sweepS > 0.0 ? "t,csv_rpm,sim_rpm,csv_kmh,dyno_nm,gear,throttle" : "t,csv_rpm,sim_rpm,csv_kmh,sim_kmh,gear,throttle")
              << (crankCols ? ",crank_deg,audio_n\n" : "\n");

        if (testRpm > 0.0) {
            // Overrun held at testRpm in neutral, then the crank let go with the throttle at testLevel for testS
            const double fdt = 0.002;
            rig.gear(testGear - 1); rig.clutch(0.0); rig.throttle(0.0);
            for (int i = 0; i < 500; ++i) { rig.dyno(true, testRpm); rig.step(fdt, i >= 400); }
            rig.dyno(false);
            for (double t = 0.0; t < 0.5; t += fdt) {
                rig.throttle(t < testS ? testLevel : 0.0);
                rig.step(fdt, true);
                trace << t << ",," << rig.rpm() << ",,,0," << (t < testS ? testLevel : 0.0) << "\n";
            }
        } else if (freeIdleS > 0.0) {
            rig.gear(-1); rig.clutch(0.0); rig.dyno(false); rig.throttle(idleThrottle);
            const double fdt = stepDt > 0.0 ? stepDt : 0.005;
            for (int i = 0; i < 200; ++i) rig.step(fdt, false);
            double sum = 0, lo = 1e9, hi = 0; int n = 0;
            for (double t = 0.0; t < freeIdleS; t += fdt) {
                rig.step(fdt, true);
                const double r = rig.rpm();
                sum += r; lo = std::min(lo, r); hi = std::max(hi, r); ++n;
                trace << t << ",," << r << ",,,0," << idleThrottle << "," << rig.crankDeg() << "," << rig.audio.size() << "\n";
            }
            std::cout << "FREE_IDLE mean=" << sum / std::max(1, n) << " min=" << lo << " max=" << hi << "\n";
        } else if (sweepS > 0.0) {
            rig.gear(-1); rig.clutch(0.0); rig.throttle(sweepThrottle);
            const double fdt = stepDt > 0.0 ? stepDt : 0.001;
            for (double t = 0.0; t < 1.0; t += fdt) { rig.dyno(true, sweepFrom); rig.step(fdt, false); }
            for (double t = 0.0; t < sweepS; t += fdt) {
                const double target = sweepFrom + (sweepTo - sweepFrom) * std::min(1.0, t / sweepS);
                rig.dyno(true, target);
                rig.step(fdt, true);
                trace << t << "," << target << "," << rig.rpm() << ",," << rig.dynoNm() << ",0," << sweepThrottle << ","
                      << rig.crankDeg() << "," << rig.audio.size() << "\n";
            }
            std::cout << "SWEEP from=" << sweepFrom << " to=" << sweepTo << " end_rpm=" << rig.rpm() << "\n";
        } else if (!csv.empty() && freeShifts) {
            const std::vector<Row> rows = readCsv(csv);
            const double fdt = stepDt > 0.0 ? stepDt : 0.002;
            const double total = rows.back().t;
            // The trace's rpm at time t (interpolated)
            auto at = [&](double t, double Row::*field) {
                size_t j = 0;
                while (j + 1 < rows.size() && rows[j + 1].t <= t) ++j;
                const Row &a = rows[j];
                const Row &b = rows[std::min(j + 1, rows.size() - 1)];
                const double f = b.t > a.t ? std::clamp((t - a.t) / (b.t - a.t), 0.0, 1.0) : 0.0;
                return a.*field + (b.*field - a.*field) * f;
            };
            auto rpmAt = [&](double t) { return at(t, &Row::rpm); };
            if (rows.front().shaftRadS < 0.0) throw std::runtime_error("--free needs the trace's driveshaft speed (6th column)");
            int simGear = -1;
            bool launched = false;
            double launchT = 0.0, cutEnd = -1.0, downT = -1.0, wanted = 0.0, prevRpm = rig.rpm();
            bool blipOn = false;
            size_t k = 0;
            for (double t = 0.0; t <= total; t += fdt) {
                while (k + 1 < rows.size() && rows[k + 1].t <= t) ++k;
                const Row &r = rows[k];
                const int want = r.gear - 1;
                if (!launched) {
                    if (r.kmh > 0.5) { launched = true; launchT = t; simGear = want; rig.gear(simGear); }
                } else if (want != simGear) {
                    const bool up = want > simGear;
                    simGear = want; rig.gear(simGear);
                    if (up) { cutEnd = t + cutS; downT = -1.0; }
                    else { downT = t; cutEnd = -1.0; wanted = rpmAt(t + clutchHome); blipOn = true; }
                }
                double clutch = 1.0, blip = 0.0;
                if (!launched) clutch = 0.0;
                else if (t - launchT < 0.5) clutch = (t - launchT) / 0.5;
                if (t < cutEnd) clutch = 0.0;
                const double u = downT >= 0.0 ? t - downT : -1.0;
                if (u >= 0.0 && u < clutchHome) {
                    clutch = u < clutchRelease ? 0.0 : (u - clutchRelease) / std::max(1e-6, clutchHome - clutchRelease);
                    // Held until the crank, with what it still gains as the runners empty (about a turn), will
                    // turn as fast as the trace has it once the clutch is home
                    const double rate = (rig.rpm() - prevRpm) / fdt;
                    const double stillGains = std::max(0.0, rate) * (60.0 / std::max(rig.rpm(), 1000.0) + 0.01);
                    if (blipOn && (u >= clutchRelease || rig.rpm() + stillGains >= wanted)) blipOn = false;
                    if (blipOn) blip = blipLevel * std::min(1.0, u / std::max(1e-6, blipRise));
                } else if (u >= clutchHome) {
                    downT = -1.0;
                }
                prevRpm = rig.rpm();
                rig.clutch(clutch);
                rig.ignition(!(t < cutEnd));
                rig.throttle(std::max(r.throttle, blip));
                // The car rolls as the game's does: its wheels at the trace's driveshaft speed, whatever the engine does
                if (launched) rig.wheels(at(t, &Row::shaftRadS));
                rig.step(fdt, true);
                trace << t << "," << r.rpm << "," << rig.rpm() << "," << r.kmh << "," << rig.kmh() << "," << r.gear << ","
                      << std::max(r.throttle, blip) << "\n";
            }
            rig.dyno(false);
        } else if (!csv.empty() && hold) {
            const std::vector<Row> rows = readCsv(csv);
            const double dt = holdDt;
            rig.gear(-1); rig.clutch(0.0);
            // Onto the trace's first rpm before recording
            for (int i = 0; i < 100; ++i) { rig.dyno(true, rows.front().rpm); rig.throttle(rows.front().throttle); rig.step(0.01, false); }
            const double total = rows.back().t;
            double cutEnd = -1.0, blipStart = -1.0;
            int prevGear = rows.front().gear;
            size_t k = 0;
            for (double t = 0.0; t <= total; t += dt) {
                while (k + 1 < rows.size() && rows[k + 1].t <= t) ++k;
                const Row &a = rows[k];
                const Row &b = rows[std::min(k + 1, rows.size() - 1)];
                const double f = b.t > a.t ? std::clamp((t - a.t) / (b.t - a.t), 0.0, 1.0) : 0.0;
                const double rpm = a.rpm + (b.rpm - a.rpm) * f;
                if (a.gear != prevGear && prevGear >= 1 && a.gear >= 1) {
                    if (a.gear > prevGear) cutEnd = t + cutS;
                    else blipStart = t;
                }
                prevGear = a.gear;
                double blip = 0.0;
                if (blipStart >= 0.0) {
                    const double u = t - blipStart;
                    if (u < blipRise) blip = blipLevel * u / std::max(1e-6, blipRise);
                    else if (u < blipHold) blip = blipLevel;
                    else if (u < blipEnd) blip = blipLevel * (1.0 - (u - blipHold) / std::max(1e-6, blipEnd - blipHold));
                    else blipStart = -1.0;
                }
                rig.ignition(!(t < cutEnd));
                rig.throttle(std::max(a.throttle, blip));
                rig.dyno(true, rpm);
                rig.step(dt, true);
                trace << t << "," << rpm << "," << rig.rpm() << "," << a.kmh << "," << rig.dynoNm() << "," << a.gear << "," << std::max(a.throttle, blip) << "\n";
            }
            rig.dyno(false);
        } else if (!csv.empty()) {
            const std::vector<Row> rows = readCsv(csv);
            int simGear = -1;            // engine-sim index; -1 neutral
            bool launched = false;
            double launchT = 0.0, shiftEnd = -1.0, cutEnd = -1.0;
            double maxSim = 0, maxCsv = 0;
            const double total = rows.back().t;
            size_t k = 0;
            for (double t = 0.0; t <= total; t += dt) {
                while (k + 1 < rows.size() && rows[k + 1].t <= t) ++k;
                const Row &r = rows[k];
                const int wanted = r.gear - 1;
                if (!launched) {
                    if (r.kmh > 0.5) { launched = true; launchT = t; simGear = wanted; rig.gear(simGear); }
                } else if (wanted != simGear) {
                    const bool up = wanted > simGear;
                    simGear = wanted; rig.gear(simGear);
                    shiftEnd = t + 0.06;
                    if (up) cutEnd = t + 0.06;
                }
                double clutch = 1.0;
                if (!launched) clutch = 0.0;
                else if (t - launchT < 0.5) clutch = (t - launchT) / 0.5;
                if (t < shiftEnd) clutch = 0.0;
                rig.clutch(clutch);
                rig.ignition(!(t < cutEnd));
                rig.throttle(r.throttle);
                // No brakes in Engine Simulator, and its car is lighter than the game's: whenever the sim
                // runs above the CSV rpm, the dyno holds the crank at the CSV rpm (it only ever brakes here),
                // so the car slows through the drivetrain the way the physics trace does. Off during shift dips.
                const bool brake = t >= shiftEnd && rig.rpm() > r.rpm + 150;
                rig.dyno(brake, r.rpm);
                rig.step(dt, true);
                maxSim = std::max(maxSim, rig.rpm()); maxCsv = std::max(maxCsv, r.rpm);
                trace << t << "," << r.rpm << "," << rig.rpm() << "," << r.kmh << "," << rig.kmh() << "," << r.gear << "," << r.throttle << "\n";
            }
            rig.dyno(false);
            std::cout << "MAX_RPM sim=" << maxSim << " csv=" << maxCsv << "\n";
        } else {
            // Pull: spin the car up in the requested gear to pullFrom with the dyno, then floor it.
            rig.gear(pullGear - 1); rig.clutch(1.0); rig.throttle(0.1);
            for (int i = 0; i < 600 && std::abs(rig.rpm() - pullFrom) > 30; ++i) { rig.dyno(true, pullFrom); rig.step(dt, false); }
            for (int i = 0; i < 50; ++i) { rig.dyno(true, pullFrom); rig.step(dt, false); }
            rig.dyno(false);
            std::cout << "PULL_START_RPM=" << rig.rpm() << " KMH=" << rig.kmh() << "\n";
            rig.throttle(1.0);
            double t = 0, limiterT = -1, maxSim = 0;
            while (t < 30.0) {
                rig.step(dt, true);
                maxSim = std::max(maxSim, rig.rpm());
                trace << t << ",," << rig.rpm() << ",," << rig.kmh() << "," << pullGear << ",1\n";
                if (limiterT < 0 && rig.rpm() >= redline + 100) limiterT = t;
                t += dt;
                if (limiterT >= 0 && t - limiterT >= 1.0) break;
            }
            std::cout << "PULL_MAX_RPM=" << maxSim << " limiter_at=" << limiterT << "s length=" << t << "s\n";
        }

        int peak = 0; size_t clipped = 0;
        for (int16_t s : rig.audio) { const int v = std::abs(static_cast<int>(s)); peak = std::max(peak, v); if (v >= 32767) ++clipped; }
        wav_io::writeMono16(out, 48000, rig.audio);
        std::cout << "WROTE=" << out.string() << " seconds=" << rig.audio.size() / 48000.0
                  << " peak_dbfs=" << 20 * std::log10(std::max(1, peak) / 32767.0) << " clipped=" << clipped << "\n";
        return 0;
    } catch (const std::exception &e) {
        std::cerr << "ERROR: " << e.what() << "\n";
        return 1;
    }
}
