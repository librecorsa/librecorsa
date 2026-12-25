//! Windows: one constant force through DirectInput 8, as `scripts/ffb-bridge/FfbHelper.cs` drives it (Microsoft's
//! FFConst sample, SDL's DirectInput haptics). Every force-feedback game controller is tried in turn, wheels first:
//! data format, exclusive background access on a hidden top-level window, centring spring off, acquire, reset,
//! actuators on, spring off again, full gain, one infinite constant force on the steering axis, started once; then
//! only the magnitude is updated, on change. A failed update loses the wheel and re-acquires every 500 ms.
//!
//! The device and its cooperative-level window belong to the thread that opens them: open through
//! [`crate::engine::Engine::spawn_opening`], so the 500 Hz thread that drives the wheel is the one that opened it (as
//! the helper does everything on one thread), pumps its messages and destroys the window at the end.
//!
//! The rules, constants and messages are in [`super::directinput`]; this file makes the COM calls.
//! Compile-checked only: not run on a Windows machine with a wheel.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;
use std::time::{Duration, Instant};

use windows::Win32::Devices::HumanInterfaceDevice::{
    DICONSTANTFORCE, DIDATAFORMAT, DIDEVICEINSTANCEW, DIDEVICEOBJECTINSTANCEW, DIEFFECT, DIOBJECTDATAFORMAT, DIPROPDWORD,
    DIPROPHEADER, DIRECTINPUT_VERSION, DirectInput8Create, GUID_ConstantForce, GUID_POV, GUID_RxAxis, GUID_RyAxis,
    GUID_RzAxis, GUID_Slider, GUID_XAxis, GUID_YAxis, GUID_ZAxis, IDirectInput8W, IDirectInputDevice8W, IDirectInputEffect,
};
use windows::Win32::Foundation::{HINSTANCE, HWND};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage, WINDOW_EX_STYLE, WS_POPUP,
};
use windows::core::{BOOL, GUID, Interface, w};

use super::directinput::{
    self as di, Candidate, DI_FFNOMINALMAX, DIDFT_AXIS, DIDOI_FFACTUATOR, DIEB_NOTRIGGER, DIEFF_CARTESIAN, DIEFF_OBJECTOFFSETS,
    DIEP_TYPESPECIFICPARAMS, DIERR_OTHERAPPHASPRIO, DIPROP_AUTOCENTER, DIPROP_FFGAIN, DISCL_BACKGROUND, DISCL_EXCLUSIVE,
    DISFFC_RESET, DISFFC_SETACTUATORSON, INFINITE, MagnitudeGate, Property, RETRY_MS,
};
use super::{BackendError, DeviceFilter, DeviceInfo, FfbBackend, FfbDevice, OpenOptions};
use crate::protocol::BridgeCode;

const DI8DEVCLASS_GAMECTRL: u32 = 4;
const DIEDFL_ATTACHEDONLY: u32 = 0x1;
const DIEDFL_FORCEFEEDBACK: u32 = 0x100;
const DIDFT_POV: u32 = 0x10;
const DIDFT_BUTTON: u32 = 0xc;
const DIDFT_ANYINSTANCE: u32 = 0x00ff_ff00;
const DIDFT_OPTIONAL: u32 = 0x8000_0000;
const DIDF_ABSAXIS: u32 = 0x1;
/// `sizeof(DIJOYSTATE)`
const DIJOYSTATE_BYTES: u32 = 80;

/// The axes in `c_dfDIJoystick` order (offset 4 · index); the first six can be force-feedback actuators.
static FORMAT_GUIDS: [GUID; 8] = [GUID_XAxis, GUID_YAxis, GUID_ZAxis, GUID_RxAxis, GUID_RyAxis, GUID_RzAxis, GUID_Slider, GUID_POV];

#[allow(clippy::cast_sign_loss)]
fn hr(e: &windows::core::Error) -> u32 {
    e.code().0 as u32
}

#[allow(clippy::cast_possible_truncation)]
const fn size32<T>() -> u32 {
    size_of::<T>() as u32
}

fn wide(s: &[u16]) -> String {
    String::from_utf16_lossy(&s[..s.iter().position(|&c| c == 0).unwrap_or(s.len())])
}

/// The helper's joystick data format (`c_dfDIJoystick`'s layout: 6 axes, 2 sliders, 4 POVs, 32 buttons, 80 bytes).
/// Leaked: a device may refer to it for as long as the process runs.
fn joystick_format() -> *mut DIDATAFORMAT {
    let axis = DIDFT_OPTIONAL | DIDFT_AXIS | DIDFT_ANYINSTANCE;
    let obj = |guid: *const GUID, ofs: u32, kind: u32| DIOBJECTDATAFORMAT { pguid: guid, dwOfs: ofs, dwType: kind, dwFlags: 0 };
    let mut objs = Vec::with_capacity(44);
    for (a, ofs) in (0..6).zip((0..).step_by(4)) {
        objs.push(obj(&raw const FORMAT_GUIDS[a], ofs, axis));
    }
    for ofs in [24, 28] {
        objs.push(obj(&raw const FORMAT_GUIDS[6], ofs, axis));
    }
    for ofs in [32, 36, 40, 44] {
        objs.push(obj(&raw const FORMAT_GUIDS[7], ofs, DIDFT_OPTIONAL | DIDFT_POV | DIDFT_ANYINSTANCE));
    }
    for b in 0..32 {
        objs.push(obj(ptr::null(), 48 + b, DIDFT_OPTIONAL | DIDFT_BUTTON | DIDFT_ANYINSTANCE));
    }
    #[allow(clippy::cast_possible_truncation)]
    let n = objs.len() as u32;
    let objs = Box::leak(objs.into_boxed_slice());
    Box::leak(Box::new(DIDATAFORMAT {
        dwSize: size32::<DIDATAFORMAT>(),
        dwObjSize: size32::<DIOBJECTDATAFORMAT>(),
        dwFlags: DIDF_ABSAXIS,
        dwDataSize: DIJOYSTATE_BYTES,
        dwNumObjs: n,
        rgodf: objs.as_mut_ptr(),
    }))
}

unsafe extern "system" fn on_device(inst: *mut DIDEVICEINSTANCEW, ctx: *mut c_void) -> BOOL {
    // SAFETY: DirectInput passes a valid instance; `ctx` is the Vec handed to EnumDevices below, alive for the call
    unsafe { (*ctx.cast::<Vec<DIDEVICEINSTANCEW>>()).push(*inst) };
    BOOL(1)
}

unsafe extern "system" fn on_object(o: *mut DIDEVICEOBJECTINSTANCEW, ctx: *mut c_void) -> BOOL {
    // SAFETY: as above, with the offsets Vec handed to EnumObjects
    unsafe {
        let o = &*o;
        if o.dwType & DIDFT_AXIS != 0 && o.dwFlags & DIDOI_FFACTUATOR != 0 {
            if let Some(i) = FORMAT_GUIDS[..6].iter().position(|g| *g == o.guidType) {
                let list = &mut *ctx.cast::<Vec<u32>>();
                #[allow(clippy::cast_possible_truncation)]
                let ofs = 4 * i as u32;
                if !list.contains(&ofs) {
                    list.push(ofs);
                }
            }
        }
    }
    BOOL(1)
}

fn direct_input() -> Result<(IDirectInput8W, HINSTANCE), BackendError> {
    // SAFETY: plain Win32 calls; the out pointer receives an owned IDirectInput8W reference, taken by from_raw
    unsafe {
        let module = GetModuleHandleW(None).map_err(|e| BackendError::Other(di::di_error("GetModuleHandle", hr(&e))))?;
        let hinst = HINSTANCE(module.0);
        let mut out: *mut c_void = ptr::null_mut();
        DirectInput8Create(hinst, DIRECTINPUT_VERSION, &IDirectInput8W::IID, &raw mut out, None)
            .map_err(|e| BackendError::Other(di::di_error("DirectInput8Create", hr(&e))))?;
        Ok((IDirectInput8W::from_raw(out), hinst))
    }
}

fn ff_instances(dinput: &IDirectInput8W) -> Vec<DIDEVICEINSTANCEW> {
    let mut list: Vec<DIDEVICEINSTANCEW> = Vec::new();
    // SAFETY: the callback only pushes into `list`, which outlives the synchronous call
    let _ = unsafe {
        dinput.EnumDevices(DI8DEVCLASS_GAMECTRL, Some(on_device), (&raw mut list).cast(), DIEDFL_ATTACHEDONLY | DIEDFL_FORCEFEEDBACK)
    };
    list
}

fn info_of(inst: &DIDEVICEINSTANCEW) -> DeviceInfo {
    let ids = inst.guidProduct.data1;
    #[allow(clippy::cast_possible_truncation)]
    DeviceInfo {
        name: wide(&inst.tszInstanceName),
        vendor_id: (ids & 0xffff) as u16,
        product_id: (ids >> 16) as u16,
        axes: 1,
        backend: "directinput",
        path: format!("{:?}", inst.guidInstance),
    }
}

fn set_dword(dev: &IDirectInputDevice8W, prop: usize, value: u32) -> Result<(), u32> {
    let mut d = DIPROPDWORD {
        diph: DIPROPHEADER { dwSize: size32::<DIPROPDWORD>(), dwHeaderSize: size32::<DIPROPHEADER>(), dwObj: 0, dwHow: 0 },
        dwData: value,
    };
    // SAFETY: DIPROP_* are MAKEDIPROP ids (the integer itself is the GUID pointer, never dereferenced as a GUID);
    // `d` is a valid DIPROPDWORD for the call
    unsafe { dev.SetProperty(ptr::without_provenance(prop), &raw mut d.diph) }.map_err(|e| hr(&e))
}

/// The effect's parameters, at fixed heap addresses DirectInput reads on every SetParameters.
struct Params {
    axes: [u32; 1],
    direction: [i32; 1],
    constant: DICONSTANTFORCE,
    effect: DIEFFECT,
}

fn params(axis: u32, direction: i32) -> Box<Params> {
    let mut p = Box::new(Params {
        axes: [axis],
        direction: [direction],
        constant: DICONSTANTFORCE { lMagnitude: 0 },
        effect: DIEFFECT { dwSize: size32::<DIEFFECT>(), ..Default::default() },
    });
    let e = &mut p.effect;
    e.dwFlags = DIEFF_CARTESIAN | DIEFF_OBJECTOFFSETS;
    e.dwDuration = INFINITE;
    #[allow(clippy::cast_sign_loss)]
    let gain = DI_FFNOMINALMAX as u32;
    e.dwGain = gain;
    e.dwTriggerButton = DIEB_NOTRIGGER;
    e.cAxes = 1;
    e.rgdwAxes = p.axes.as_mut_ptr();
    e.rglDirection = p.direction.as_mut_ptr();
    e.cbTypeSpecificParams = size32::<DICONSTANTFORCE>();
    e.lpvTypeSpecificParams = (&raw mut p.constant).cast();
    p
}

/// What an open attempt created, released by Drop whatever step failed.
struct Opened {
    dev: IDirectInputDevice8W,
    effect: Option<IDirectInputEffect>,
}

impl Drop for Opened {
    fn drop(&mut self) {
        // SAFETY: live COM references owned here
        unsafe {
            if let Some(e) = self.effect.take() {
                let _ = e.Stop();
                let _ = e.Unload();
            }
            let _ = self.dev.Unacquire();
        }
    }
}

/// Opens one device for one constant force (the helper's `OpenConstantForce`). Errors carry the message and HRESULT.
fn open_constant_force(
    dinput: &IDirectInput8W,
    inst: &DIDEVICEINSTANCEW,
    hwnd: HWND,
    opts: &OpenOptions,
    notes: &mut Vec<String>,
) -> Result<(Opened, Box<Params>), (String, u32)> {
    let name = wide(&inst.tszInstanceName);
    let mut note = |p: Property, r: Result<(), u32>| {
        if let Err(code) = r {
            notes.push(di::property_note(p, code));
        }
    };
    // SAFETY: COM calls on references created here; out pointers are locals; the format is leaked (static lifetime)
    unsafe {
        let mut dev: Option<IDirectInputDevice8W> = None;
        dinput.CreateDevice(&inst.guidInstance, &raw mut dev, None).map_err(fail("CreateDevice"))?;
        let dev = dev.ok_or_else(|| ("CreateDevice returned nothing".to_owned(), 0))?;
        let mut opened = Opened { dev, effect: None };
        opened.dev.SetDataFormat(joystick_format()).map_err(fail("SetDataFormat"))?;
        opened.dev.SetCooperativeLevel(hwnd, DISCL_EXCLUSIVE | DISCL_BACKGROUND).map_err(fail("SetCooperativeLevel"))?;
        let mut axes: Vec<u32> = Vec::new();
        opened.dev.EnumObjects(Some(on_object), (&raw mut axes).cast(), DIDFT_AXIS).map_err(fail("EnumObjects"))?;
        let Some(axis) = di::pick_steering_axis(&axes) else { return Err((format!("{name} reports no force-feedback axis"), 0)) };

        if opts.disable_autocenter {
            note(Property::Autocentre, set_dword(&opened.dev, DIPROP_AUTOCENTER, 0));
        }
        if let Err(e) = opened.dev.Acquire() {
            return Err(if hr(&e) == DIERR_OTHERAPPHASPRIO { (di::OTHER_APP_MESSAGE.to_owned(), hr(&e)) } else { fail("Acquire")(e) });
        }
        let _ = opened.dev.SendForceFeedbackCommand(DISFFC_RESET);
        let _ = opened.dev.SendForceFeedbackCommand(DISFFC_SETACTUATORSON);
        // The reset restores the driver's defaults: the centring spring goes off again, full device gain
        if opts.disable_autocenter {
            note(Property::Autocentre, set_dword(&opened.dev, DIPROP_AUTOCENTER, 0));
        }
        note(Property::Gain, set_dword(&opened.dev, DIPROP_FFGAIN, opts.gain.min(10_000)));

        let mut p = params(axis, di::direction_arg(i64::from(opts.direction)));
        let mut effect: Option<IDirectInputEffect> = None;
        opened.dev.CreateEffect(&GUID_ConstantForce, &raw mut p.effect, &raw mut effect, None).map_err(fail("CreateEffect (constant force)"))?;
        let effect = effect.ok_or_else(|| ("CreateEffect returned nothing".to_owned(), 0))?;
        effect.Start(1, 0).map_err(fail("Start effect"))?;
        opened.effect = Some(effect);
        Ok((opened, p))
    }
}

/// A failed call as the helper reports it: "{what} failed (0x…)" and the HRESULT.
fn fail(what: &'static str) -> impl Fn(windows::core::Error) -> (String, u32) {
    move |e| (di::di_error(what, hr(&e)), hr(&e))
}

fn pump_messages() {
    let mut msg = MSG::default();
    // SAFETY: standard message pump for this thread's windows
    unsafe {
        while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&raw const msg);
            DispatchMessageW(&raw const msg);
        }
    }
}

/// A wheel driven through DirectInput.
pub struct DiWheel {
    opened: Opened,
    params: Box<Params>,
    _dinput: IDirectInput8W,
    hwnd: HWND,
    gate: MagnitudeGate,
    lost: bool,
    retry_at: Instant,
    info: DeviceInfo,
    notes: Vec<String>,
    released: bool,
}

// SAFETY: DirectInput 8 objects are not bound to a COM apartment, and this one is owned by a single value, never shared.
// `FfbDevice` requires Send; opened through `Engine::spawn_opening` it never actually leaves the thread that made it.
unsafe impl Send for DiWheel {}

impl DiWheel {
    fn effect(&self) -> Option<&IDirectInputEffect> {
        self.opened.effect.as_ref()
    }

    fn set_magnitude(&mut self, m: i32) -> Result<(), u32> {
        self.params.constant.lMagnitude = m;
        let Some(e) = self.opened.effect.as_ref() else { return Ok(()) };
        // SAFETY: the effect is live and `params` (which DIEFFECT points into) is boxed and alive
        unsafe { e.SetParameters(&raw mut self.params.effect, DIEP_TYPESPECIFICPARAMS) }.map_err(|e| hr(&e))
    }
}

impl FfbDevice for DiWheel {
    fn write_force(&mut self, force: f32) -> Result<(), BackendError> {
        if self.released {
            return Ok(());
        }
        pump_messages();
        let now = Instant::now();
        if self.lost {
            if now < self.retry_at {
                return Ok(());
            }
            self.retry_at = now + Duration::from_millis(RETRY_MS);
            // SAFETY: live COM references
            let back = unsafe { self.opened.dev.Acquire().is_ok() && self.effect().is_some_and(|e| e.Start(1, 0).is_ok()) };
            if !back {
                return Ok(());
            }
            self.lost = false;
            self.gate.reset();
            self.notes.push(format!("Driving {} again", self.info.name));
        }
        // SAFETY: live COM reference; Poll's result does not matter for force-only devices
        let _ = unsafe { self.opened.dev.Poll() };
        let Some(m) = self.gate.next(di::magnitude(f64::from(force))) else { return Ok(()) };
        if self.set_magnitude(m).is_err() {
            self.lost = true;
            self.gate.reset();
            self.retry_at = now + Duration::from_millis(RETRY_MS);
            self.notes.push(di::LOST_RETRYING_MESSAGE.to_owned());
        }
        Ok(())
    }

    fn set_rev_leds(&mut self, _leds: u16) -> Result<(), BackendError> {
        Ok(())
    }

    fn stop_and_zero(&mut self) -> Result<(), BackendError> {
        if std::mem::replace(&mut self.released, true) {
            return Ok(());
        }
        let _ = self.set_magnitude(0);
        Ok(())
    }

    fn info(&self) -> &DeviceInfo {
        &self.info
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }
}

impl Drop for DiWheel {
    fn drop(&mut self) {
        let _ = self.stop_and_zero();
        // `opened` stops, unloads and unacquires as it drops; the window goes when its thread can destroy it
        // SAFETY: a window this value created; fails harmlessly on another thread
        let _ = unsafe { DestroyWindow(self.hwnd) };
    }
}

/// The Windows backend. `rate_hz` and `max` feed the start log line only.
#[derive(Clone, Copy, Debug)]
pub struct DirectInputBackend {
    pub rate_hz: u32,
    pub max: f64,
}

impl Default for DirectInputBackend {
    fn default() -> Self {
        Self { rate_hz: 500, max: 1.0 }
    }
}

impl FfbBackend for DirectInputBackend {
    fn enumerate(&self) -> Vec<DeviceInfo> {
        direct_input().map(|(d, _)| ff_instances(&d).iter().map(info_of).collect()).unwrap_or_default()
    }

    fn open(&self, filter: &DeviceFilter, opts: &OpenOptions) -> Result<Box<dyn FfbDevice>, BackendError> {
        let (dinput, hinst) = direct_input()?;
        let all: Vec<DIDEVICEINSTANCEW> =
            ff_instances(&dinput).into_iter().filter(|i| DeviceFilter { name_part: None, ..filter.clone() }.matches(&info_of(i))).collect();
        let cands: Vec<Candidate> = all
            .iter()
            .map(|i| Candidate { name: wide(&i.tszInstanceName), product: wide(&i.tszProductName), dev_type: i.dwDevType })
            .collect();
        let order = di::candidates(&cands, filter.name_part.as_deref());
        if order.is_empty() {
            return Err(BackendError::NotFound(di::no_device_message(filter.name_part.as_deref())));
        }
        // Top-level WS_POPUP window (never HWND_MESSAGE, which DirectInput force-feedback drivers reject)
        // SAFETY: creates a hidden window of the predefined STATIC class
        let hwnd = unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("lc-input"), WS_POPUP, 0, 0, 1, 1, None, None, Some(hinst), None) }
            .map_err(|e| BackendError::Other(di::di_error("CreateWindowEx", hr(&e))))?;
        let mut notes = Vec::new();
        let (mut refusals, mut busy) = (Vec::new(), None);
        for (k, &i) in order.iter().enumerate() {
            let label = di::candidate_label(&cands[i].name, k, order.len());
            match open_constant_force(&dinput, &all[i], hwnd, opts, &mut notes) {
                Ok((opened, params)) => {
                    let info = info_of(&all[i]);
                    notes.push(di::driving_log(&info.name, self.rate_hz, self.max));
                    return Ok(Box::new(DiWheel {
                        opened,
                        params,
                        _dinput: dinput,
                        hwnd,
                        gate: MagnitudeGate::default(),
                        lost: false,
                        retry_at: Instant::now(),
                        info,
                        notes,
                        released: false,
                    }));
                }
                Err((message, code)) => {
                    if di::bridge_code_for_hresult(code) == Some(BridgeCode::Busy) {
                        busy = Some(code);
                    }
                    if k + 1 < order.len() {
                        notes.push(di::trying_next_message(&label, &message));
                    }
                    refusals.push(format!("{label}: {message}"));
                }
            }
        }
        // SAFETY: the window created above, on this thread
        let _ = unsafe { DestroyWindow(hwnd) };
        let message = di::no_effect_message(&refusals);
        Err(match busy {
            Some(code) => BackendError::Busy { code, message },
            None => BackendError::Refused(message),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Drives a connected wheel for two seconds: `cargo test -p lc-input -- --ignored real_wheel`.
    #[test]
    #[ignore = "needs a wheel"]
    fn real_wheel() {
        let mut w = DirectInputBackend::default().open(&DeviceFilter::default(), &OpenOptions::default()).expect("a wheel");
        let notes = w.take_notes();
        eprintln!("{:?} {notes:?}", w.info());
        for i in 0..1000 {
            let f = 0.1 * f32::from(u8::from(i / 250 % 2 == 0)) - 0.05;
            w.write_force(f).expect("write");
            std::thread::sleep(Duration::from_millis(2));
        }
        w.stop_and_zero().expect("stop");
    }

    #[test]
    fn format_matches_the_helpers() {
        // SAFETY: reads the leaked format just built
        let f = unsafe { &*joystick_format() };
        assert_eq!((f.dwNumObjs, f.dwDataSize, f.dwFlags), (44, 80, DIDF_ABSAXIS));
        assert_eq!((size32::<DIDATAFORMAT>(), size32::<DIOBJECTDATAFORMAT>()), (32, 24));
    }
}
