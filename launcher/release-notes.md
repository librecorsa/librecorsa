LibreCorsa as a desktop app: the game runs from this computer, with no network needed, opens in its own window, and converts circuits and cars from other games into mods. Built by GitHub Actions from this tag's source (`.github/workflows/release-launcher.yml`).

## What's new in 0.5.0
- **Choose where your data lives.** Settings > Profile and data > Data > **Data folder** moves your saves, the game's downloaded circuits and cars, and the converter's tools to another folder or drive. You can also start fresh there, or use data that's already there. The app restarts to move it, and if a move gets cut short, nothing is lost. `--data <folder>` picks the folder for one start, handy for a portable install.
- **Test** in the Mods panel runs the checks I run on my own ports on a converted mod: it drives each car, compares its sound's level with the game's cars, and laps each circuit with the AI. It only reads the mod and changes nothing.
- Converted cars join the class of their kind, on that class's base model and sound. At Pro they race with the traction control and ABS their own data gives them, set from their tyres.
- A converted car's force feedback is fitted on a lap of RISE, so the wheel feels like it does in the game's own cars.
- Converted circuits get the game's finer 1 m physics rows, so the road follows the model through corners and over kerbs, and ovals keep their banking. Every circuit import checks that the AI can drive it before it's packed.
- A mod car can carry up to 128 liveries.
- Car conversion fixes: an animated part no longer moves the whole car, a texture mask no longer turns a part chrome, and a livery that replaces one of the car's maps keeps it.
- On Windows, the game no longer stalls when an overlay or another window covers it, or when it sits on a second monitor.

## Downloads
- **macOS (Apple Silicon):** `LibreCorsa-*-mac-arm64.dmg` (or the `.zip`)
- **macOS (Intel):** `LibreCorsa-*-mac-x64.dmg` (or the `.zip`)
- **Windows (x64):** `LibreCorsa-*-win-x64.zip`
- **Linux (x64):** `LibreCorsa-*-linux-x64.tar.gz`

`launcher-latest.json` and its `.sig` are for the app itself: it checks for a newer release, and installs one only when its signature matches the key built into the app.

## Installing
- **macOS:** open the `.dmg` and drag LibreCorsa to Applications. The app is signed with a Developer ID and notarised by Apple, so macOS opens it without a warning. It then asks once to let LibreCorsa use Documents, where your mods go.
- **Windows:** unzip the folder anywhere you can write to (not Program Files), and run `LibreCorsa.exe`; it adds LibreCorsa to your Start menu. If SmartScreen stops it, click **More info**, then **Run anyway**.
- **Linux:** unpack the folder anywhere and run `librecorsa`; it adds LibreCorsa to your app menu.

The game opens in Chrome, Edge, Brave or Chromium when one is installed (wheels, pedals and pads need one), else in your default browser. Closing the game's window quits the app.

## Your files
Mods and the circuits and cars to convert are in **Documents/LibreCorsa** (`mods/`, `import/`); the Mods panel's **Open folder** buttons take you there. Saves live in the app's own browser profile and stay through updates. The profile, the game's downloaded files and the converter's tools are the app's data folder, which you can move under Settings > Profile and data > Data.

## Updates
The app checks this repository's releases every few hours when online, downloads a newer one in the background, and offers **Restart to update** on the title screen (or installs it the next time it starts). If an update can't be installed, the app keeps its version.

## Code signing policy
Free Windows code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). Who builds, reviews and approves releases, and what the app sends, is in the [code signing policy](https://github.com/librecorsa/librecorsa#code-signing-policy).
