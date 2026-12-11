# Triple screens

LibreCorsa can render three side-by-side monitors as three separate views, one per screen. Each side monitor gets its own angled view matching its physical position, so lines run straight across the seams and cars alongside you look the right size and speed. A single wide view stretched across angled monitors cannot do this. Menus and the HUD stay on the centre screen.

Set it up under **Settings > Display > Screens**.

## Getting the game across three screens

LibreCorsa draws into its browser window, so that window must span all three monitors.

- **NVIDIA Surround or AMD Eyefinity (recommended):** the driver joins the three monitors into one wide display (for example, `5760 x 1080`). Put the browser in full screen (`F11` or the browser's full-screen toggle) to fill all three.
- **Without Surround or Eyefinity:** browser full screen covers only one monitor. Drag and resize the window across all three monitors manually (the window title bar stays visible). On macOS, first turn off **Displays have separate Spaces** (**System Settings > Desktop & Dock**), or windows cannot span across monitors.

If the window has triple-screen proportions while set to one view, the title screen offers to set up triple screens once. If **Three** is selected on a single-screen window, LibreCorsa falls back to one view and the **Screens** tab explains why.

## Your measurements

| Setting | What to measure |
| :-- | :-- |
| **Screens** | `Three` gives each screen its own view. |
| **Screen size** | One monitor's advertised diagonal size in inches (`27` for a 27-inch monitor). Aspect ratio is taken from the window. |
| **Distance to screen** | Straight-line distance from your eyes to the centre screen, in cm. |
| **Bezel** | Width of one monitor's side frame in mm, from the edge of the display area to the outer edge of the casing. LibreCorsa doubles it for each gap between two monitors. Set to `0` if Surround or Eyefinity bezel correction is on, or below `0` if you use bezel-free optical strips. |
| **Side screen angle** | Angle each side monitor turns inward from the centre screen. The default, **facing you**, points the middle of each side screen at your eyes. Enter your measured angle if your monitors stand differently. |
| **Eye height** (Advanced) | Your eyes above (+) or below (−) the middle of the monitors. |

The top-down diagram below the settings previews each monitor's view. While paused, Settings sits on the centre screen and the side screens stay live, so you can adjust angle or bezel and watch a wall or kerb line up across the seams.

## Field of view

- **True field of view** (on by default with three screens): calculates the exact view your monitors frame from your screen size and seating distance. It is usually narrower than arcade defaults (about 27° for a 27-inch monitor at 70 cm), which makes speed and distances look true to life. Setting a field of view manually in the pause menu turns it off. Per-car seat adjustments (hold the camera key, or press `[` / `]` in the cockpit) still apply on top.
- With it off, **Settings > Display > Camera > Field of view** sets the centre screen and the side screens follow it.
- With one screen, the **Screens** tab also calculates the true field of view for your monitor and applies it with one press.

Chase, TV, and other exterior cameras keep their own field of view on the centre screen while the side screens extend the view outward.

## Performance

Three screens render the scene three times per frame, each with its own shadows and sky. On Bugesera, that is roughly 1,900 draw calls per frame versus 870 for a single wide view of the same size, so expect a lower frame rate than on one screen.

- **Side screen resolution:** renders the side screens at `75%` or `50%` to recover frame rate where peripheral vision notices less detail.
- **Automatic quality** and **Render resolution** apply to all three screens (see [Performance and troubleshooting](PERFORMANCE.md)).
- Very wide canvases are capped by your GPU's maximum texture width (typically 16,384 pixels), so three 4K monitors at high Windows display scaling render slightly below native resolution.

## Known limits

- All three monitors are assumed to share the same size and resolution, with symmetric side-monitor angles.
- Rain on the windscreen or visor shows on the centre screen only.
- VR and touch controls use one view; turning on VR switches triple screens off until you leave it (see [VR headsets](VR.md)).
