--[[
  Writes scripts/verify/fixtures/camtool/golden.json: what CamTool 3's own code answers, for verify-camtool.ts to hold
  src/lib/replay/camtool against. Every camera here is made up for the purpose; nobody's camera set is in it.

  Usage, with a clone of https://github.com/tmeedend/camtool (GPL v3):
      cd <clone>/apps/lua/CamTool3
      luajit <LibreCorsa>/scripts/camtool/gen_golden.lua <LibreCorsa>/scripts/verify/fixtures/camtool/golden.json

  Lua 5.3 and later have no math.atan2; the lines below put it back. Copyright (C) 2026 Alp Yalay. This script only runs
  with CamTool 3's code and is licensed as that is, under the GNU General Public License v3.0.
]]

math.atan2 = math.atan2 or function(y, x) return math.atan(y, x) end
unpack = unpack or table.unpack
package.path = './?.lua;' .. package.path

local interpolation = require('core/interpolation')
local playback = require('core/playback')
local pitlane = require('core/pitlane')
local cutfade = require('core/cutfade')
local data = require('core/data')
local fov = require('core/fov')

-- Park and Miller's generator: the same numbers in every Lua
local seed = 20261225
local function rnd(lo, hi)
  seed = (seed * 16807) % 2147483647
  return lo + (hi - lo) * (seed / 2147483647)
end

--------------------------------------------------------------------------------
-- Curves
--------------------------------------------------------------------------------

local curves = {}
local function curve(name, x, y, times)
  local rows = {}
  for i = 1, #times do
    local t = times[i]
    local function ask(fn, ...)
      local ok, value = pcall(fn, t, x, y, ...)
      if not ok or value == nil or value ~= value then return false end
      return value
    end
    rows[i] = { t, ask(interpolation.interpolate), ask(interpolation.interpolate_sin),
      ask(interpolation.interpolate_spline), ask(interpolation.interpolate_spline, true) }
  end
  curves[#curves + 1] = { name = name, x = x, y = y, rows = rows }
end

local function sweep(from, to, n)
  local out = {}
  for i = 0, n do out[#out + 1] = from + (to - from) * i / n end
  return out
end

curve('one keyframe', { 0.5 }, { 42 }, sweep(0, 1, 4))
curve('two', { 0, 1 }, { 0, 10 }, sweep(-0.2, 1.2, 28))
curve('three', { 0.1, 0.4, 0.9 }, { 3, -8, 5 }, sweep(0, 1, 30))
curve('two at one place', { 0.2, 0.5, 0.5, 0.8 }, { 1, 2, 7, 3 }, sweep(0, 1, 30))
for k = 1, 8 do
  local x, y, at = {}, {}, rnd(0, 0.1)
  for i = 1, 3 + k do
    at = at + rnd(0.01, 0.2)
    x[i], y[i] = at, rnd(-200, 200)
  end
  curve('random ' .. k, x, y, sweep(x[1] - 0.05, x[#x] + 0.05, 40))
end

local cubics = {}
local function cubic(a, b, c, d)
  local t = interpolation._solveCubic(a, b, c, d)
  if t == nil or t ~= t then t = false end
  cubics[#cubics + 1] = { a, b, c, d, t }
end
cubic(0, 0, 0, 5) cubic(0, 0, 2, 4) cubic(0, 1, -1, 0.25) cubic(0, 1, 0, 1) cubic(1, 0, 0, 0)
cubic(1, 0, 0, -0.125) cubic(1, 0, -0.1875, -0.03125) cubic(1, 0, -3, -2) cubic(1, -1.5, 0.5, -0.02) cubic(1, 3, -4, -12)
for _ = 1, 40 do cubic(rnd(-3, 3), rnd(-3, 3), rnd(-3, 3), rnd(-1, 1)) end

--------------------------------------------------------------------------------
-- A made-up camera file, saved the way CamTool 2 does: no version, the lens as 1 / (fov + 15)
--------------------------------------------------------------------------------

local function kf(at, values)
  if values.camera_fov then values.camera_fov = fov.encode(values.camera_fov) end
  return { keyframe = at, interpolation = values }
end

---A path flown past the start line or not: positions, places, and angles
local function path(from, to, n, cx, cy)
  local s = { the_x = {}, loc_x = {}, loc_y = {}, loc_z = {}, rot_x = {}, rot_y = {}, rot_z = {} }
  for i = 0, n do
    local u = i / n
    s.the_x[i + 1] = from + (to - from) * u
    s.loc_x[i + 1] = cx + 60 * u + 3 * math.sin(u * 9)
    s.loc_y[i + 1] = cy - 40 * u + 2 * math.cos(u * 7)
    s.loc_z[i + 1] = 6 + 4 * math.sin(u * 5)
    s.rot_x[i + 1] = -0.1 + 0.05 * math.sin(u * 6)
    s.rot_y[i + 1] = 0.02 * u
    s.rot_z[i + 1] = 0.4 + 1.5 * u
  end
  return s
end

local file = {
  pos = {
    -- A tripod: follows the car, zooming out as it nears
    { camera_in = 0.03, camera_use_tracking_point = 1, tracking_offset = -0.1, tracking_strength_heading = 1,
      tracking_strength_pitch = 1, camera_offset_shake_strength = 0.3, keyframes = {
        kf(0.03, { loc_x = 430, loc_y = 60, loc_z = 14, camera_fov = 9, camera_shake_strength = 0.4 }),
        kf(0.07, { camera_fov = 24 }), kf(0.12, { camera_fov = 7.5 }) } },
    -- A crane: moves and tilts, half its aim from its keyframes
    { camera_in = 0.13, camera_use_tracking_point = 1, keyframes = {
        kf(0.13, { loc_x = 240, loc_y = 330, loc_z = 8, rot_x = -0.02, rot_y = 0, rot_z = 0.7, camera_fov = 30,
          tracking_strength_heading = 0.2, tracking_strength_pitch = 0, tracking_offset = 0.4 }),
        kf(0.17, { loc_x = 250, loc_y = 322, loc_z = 16, rot_x = -0.12, rot_y = 0.06, rot_z = 1.1 }),
        kf(0.22, { loc_x = 262, loc_y = 310, loc_z = 21, rot_x = -0.2, rot_y = -0.05, rot_z = 1.6, camera_fov = 17,
          tracking_strength_heading = 0.8, tracking_strength_pitch = 0.6, tracking_offset = -0.3,
          tracking_offset_heading = 0.03, tracking_offset_pitch = -0.01 }) } },
    -- Follows a recorded path, faster than the car
    { camera_in = 0.25, spline = path(0.25, 0.4, 24, -20, 300), spline_affect_heading = 0.6, spline_affect_pitch = 0.4,
      camera_use_tracking_point = 0, tracking_strength_heading = 1, tracking_strength_pitch = 1, keyframes = {
        kf(0.25, { spline_speed = 1.3, spline_affect_loc_xy = 1, spline_affect_loc_z = 1, spline_offset_loc_x = 0,
          spline_offset_loc_z = 1, spline_offset_heading = 0.1, spline_offset_pitch = 0.02, spline_offset_spline = 0,
          camera_focus_point = 60, camera_fov = 40 }),
        kf(0.38, { spline_speed = 0.9, spline_offset_loc_x = 4, spline_offset_spline = 0.02, camera_focus_point = 25,
          camera_fov = 21 }) } },
    -- Two cars: the aim swings from the followed one to the other
    { camera_in = 0.42, camera_use_tracking_point = 1, camera_shake_strength = 1, tracking_strength_heading = 1,
      tracking_strength_pitch = 1, tracking_offset = -0.1, keyframes = {
        kf(0.42, { loc_x = -330, loc_y = 140, loc_z = 20, camera_fov = 12, tracking_mix = 0 }),
        kf(0.5, { tracking_mix = 1, camera_fov = 14, transform_rot_strength = 0.5, rot_z = 2.2, rot_x = 0 }),
        kf(0.55, { tracking_mix = 0.4 }) } },
    -- Hands over to one of the game's own cameras, and says nothing else
    { camera_in = 0.58, camera_use_specific_cam = 3, keyframes = {} },
    -- The pit lane's
    { camera_in = 0.6, camera_pit = true, camera_use_tracking_point = 1, tracking_strength_heading = 1,
      tracking_strength_pitch = 1, keyframes = { kf(0.6, { loc_x = 100, loc_y = -500, loc_z = 5, camera_fov = 33 }) } },
    { camera_in = 0.66, camera_use_tracking_point = 1, tracking_offset = -1.4, keyframes = {
        kf(0.66, { loc_x = 40, loc_y = -430, loc_z = 11, camera_fov = 20, rot_z = 4, rot_x = -0.1,
          tracking_strength_heading = 0, tracking_strength_pitch = 0 }),
        kf(0.8, { camera_fov = 20, tracking_strength_heading = 1, tracking_strength_pitch = 1 }) } },
    -- The last one: runs on across the start line, its keyframes stored without the wrap
    { camera_in = 0.9, camera_use_tracking_point = 1, tracking_strength_heading = 1, tracking_strength_pitch = 1,
      keyframes = { kf(0.92, { loc_x = 415, loc_y = -90, loc_z = 9, camera_fov = 11 }),
        kf(0.97, { loc_x = 418, loc_y = -80, loc_z = 10, camera_fov = 26 }) } },
  },
  time = {
    { camera_in = 0, camera_use_tracking_point = 1, tracking_strength_heading = 1, tracking_strength_pitch = 1,
      keyframes = { kf(0, { loc_x = 420, loc_y = 40, loc_z = 12, camera_fov = 14 }),
        kf(200, { loc_x = 424, loc_y = 60, loc_z = 13, camera_fov = 28 }) } },
    { camera_in = 260, spline = path(260, 520, 20, 100, 380), spline_affect_heading = 1, spline_affect_pitch = 1,
      spline_affect_loc_xy = 1, spline_affect_loc_z = 1, spline_offset_spline = 0.5, keyframes = {
        kf(300, { camera_fov = 45, camera_focus_point = 0.05 }) } },
  },
}
-- The lap and the pit lane as recorded, for pit-lane.ts
file.track_spline = { the_x = {}, loc_x = {}, loc_y = {}, loc_z = {}, rot_x = {}, rot_y = {}, rot_z = {} }
file.pit_spline = { the_x = {}, loc_x = {}, loc_y = {}, loc_z = {}, rot_x = {}, rot_y = {}, rot_z = {} }
for i = 0, 39 do
  local p = i / 40
  local t = file.track_spline
  t.the_x[i + 1], t.loc_x[i + 1], t.loc_y[i + 1] = p, math.cos(p * 2 * math.pi) * 400, math.sin(p * 2 * math.pi) * 400
end
for i = 0, 10 do
  local p = 0.9 + 0.02 * i
  local t = file.pit_spline
  t.the_x[i + 1], t.loc_x[i + 1], t.loc_y[i + 1] = p, math.cos(p * 2 * math.pi) * 380, math.sin(p * 2 * math.pi) * 380
end

--------------------------------------------------------------------------------
-- Laps
--------------------------------------------------------------------------------

---The car on its lap: a tilted circle (verify-camtool.ts drives the same one)
local function carAt(p)
  local a = p * 2 * math.pi
  return math.cos(a) * 400, math.sin(a) * 400, 10 + math.sin(a * 3) * 15
end

local FRAMES, STEP = 900, 6
local scenarios = {}
local function scenario(s)
  local doc = data.load(file)
  local state = playback.new()
  playback.applyMode(state, s.mode or doc.interpolation_mode)
  state.options.listName = s.list or 'pos'
  state.options.legacyZeroFill = s.zeroFill or false
  playback.resetHistory(state)
  local rows = {}
  local rate = s.rate or 1
  for i = 1, FRAMES do
    -- One lap, jumping ahead at the frame the scenario says
    local p = (i - 1) / (FRAMES - 1)
    if s.jumpAt and i >= s.jumpAt then p = (p + 0.31) % 1 end
    if s.jumpAt == i then playback.jumped(state) end
    local input = {
      trackPos = p, replayPos = i * rate, frameMs = 1000 / 60, inPitlane = s.pit == true and p > 0.55 and p < 0.95,
      replayRate = rate, clock = i * rate / 60, seedHeading = 1.2, seedPitch = -0.05, seedFocus = 80,
    }
    input.carX, input.carY, input.carZ = carAt(p)
    if s.extra then
      input.extraCar = i < 500 and 7 or 8
      input.extraX, input.extraY, input.extraZ = carAt((p + (i < 500 and 0.02 or 0.05)) % 1)
    end
    local out = playback.frame(state, doc, input)
    if i % STEP == 0 then
      rows[#rows + 1] = { i, (out.activeCam or 0) - 1, out.x or false, out.y or false, out.z or false,
        out.heading or false, out.pitch or false, out.lookX or false, out.lookY or false, out.lookZ or false,
        out.upX or false, out.upY or false, out.upZ or false, out.fov or false, out.dofDistance or false,
        out.dofFactor or false }
    end
  end
  s.rows = rows
  scenarios[#scenarios + 1] = s
end

scenario({ name = 'a CamTool 2 file, two cars', extra = true })
scenario({ name = "CamTool 3's maths, through the pits", mode = 'fixed', pit = true })
scenario({ name = 'slow motion, a jump', rate = 0.25, jumpAt = 300, extra = true })
scenario({ name = 'the aim from the origin', zeroFill = true })
scenario({ name = 'laid out along the replay', list = 'time' })

local pits = {}
local loaded = data.load(file)
for i = 0, 60 do
  local p = i / 60
  local a = p * 2 * math.pi
  local r = i % 2 == 0 and 398 or 384
  pits[#pits + 1] = { p, math.cos(a) * r, math.sin(a) * r, pitlane.isCarInPitlane(loaded, p, math.cos(a) * r, math.sin(a) * r, false) }
end

local fades, fade = {}, cutfade.new()
for i = 1, 120 do
  local camera, car = i < 20 and 1 or (i < 40 and 2 or 3), i < 90 and 0 or 4
  fades[#fades + 1] = { camera, car, cutfade.update(fade, 1 / 60, camera, car) }
end

--------------------------------------------------------------------------------
-- Out
--------------------------------------------------------------------------------

local LISTS = { pos = true, time = true, keyframes = true }
local function write(value, key, out)
  local kind = type(value)
  if kind == 'number' then
    assert(value == value and value - value == 0, 'not a finite number')
    out[#out + 1] = string.format('%.17g', value)
  elseif kind == 'boolean' then out[#out + 1] = tostring(value)
  elseif kind == 'string' then out[#out + 1] = '"' .. value .. '"'
  elseif #value > 0 or LISTS[key] or (key ~= nil and tostring(key):match('^loc_') or tostring(key):match('^rot_')) then
    out[#out + 1] = '['
    for i = 1, #value do
      if i > 1 then out[#out + 1] = ',' end
      if type(value[i]) == 'table' and key == 'rows' then out[#out + 1] = '\n' end
      write(value[i], nil, out)
    end
    out[#out + 1] = ']'
  else
    local keys = {}
    for k in pairs(value) do keys[#keys + 1] = k end
    table.sort(keys)
    out[#out + 1] = '{'
    for i, k in ipairs(keys) do
      out[#out + 1] = (i > 1 and ',' or '') .. '"' .. k .. '":'
      write(value[k], k, out)
    end
    out[#out + 1] = '}'
  end
end

local out = {}
write({ curves = curves, cubics = cubics, file = file, frames = FRAMES, scenarios = scenarios, pits = pits, fades = fades }, nil, out)
local handle = assert(io.open(assert(arg[1], 'where to write golden.json'), 'wb'))
handle:write(table.concat(out), '\n')
handle:close()
print('wrote ' .. arg[1])
