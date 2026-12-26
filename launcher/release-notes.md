LibreCorsa as a desktop app: the game runs from this computer, with no network needed, opens in its own window, and converts circuits and cars from other games into mods. Built by GitHub Actions from this tag's source (`.github/workflows/release-launcher.yml`).

## What's new in 0.6.0
- **Choose how a car is converted.** In the Mods panel, under **Convert from another game**, **Check first** reads a car and test-drives it without converting it. It shows the base car, class, engine sound and liveries the car would get, and you can pick others. If you choose nothing, a car converts on its own as before.
- **Problems in a car's data** can now be fixed for you. Some cars lock their rear brakes and spin, idle so low that the engine never pulls away, or have an engine with no power. **Fix them** repairs that and lists each change with its value before and after, **Ask me** lets you decide car by car, and **Leave them** keeps the car as its author made it.
- **Drift cars can keep their own physics.** A car that spins or slides on the test drive used to get its base car's physics. Now you can say that it's meant to.
- **Convert again** lists the cars an older version converted and converts them again from the same download, if it's still in the import folder. It's worth doing once after this update, because the next two only come with a new conversion.
- Converted cars get brake discs of their own size. On their base car's discs, some fast road cars lost a lot of their braking by the second lap.
- Converted single-seaters keep their DRS, with the rules of the car's year.
- In a pack, one car or circuit that fails no longer stops the others, and the panel names what failed and why. A mod you already have stays as it is until the new one is complete, also when you cancel or the disk fills up.
- Damaged, empty and encrypted downloads are refused in plain words. Some cars that used to fail now convert: a sound that can't be read is replaced by a game car's, and a texture that can't be read leaves that part grey.
- A car that ends up far below its stated speed, or brakes weakly, comes with a warning that says what in its data holds it back.
- Converted circuits keep the kerb shapes of their model, and more kinds of texture can be read.
- With a lot of mods installed, the game no longer starts without them.
- If conversions stop working because the converter's tools are damaged, **Repair tools** in the Mods panel sets them up again.

The converter's test drive, and **Test** in the Mods panel, still use the game's older physics. A lap there can differ from the same car's lap in the game, where converted cars drive on the new physics with their own data.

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
