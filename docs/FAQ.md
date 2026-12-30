# FAQ

Short answers to common questions, with links to the full guides.

## About LibreCorsa

### Is LibreCorsa free? Will it stay free?

Yes, for good. There are no ads, no paid content, and no paid tiers. Donations pay for the servers and support development without unlocking anything in the game.

### Who makes it?

I do, Alp Yalay, as a side project alongside my job, with the help of AI coding tools. Most cars and circuits were built by modders who granted permission to host their work; every contributor is credited in the game and in [CREDITS.md](../CREDITS.md).

### Why is it called LibreCorsa?

"Libre" means free and open; "corsa" is Italian for race.

### How often is it updated?

Whenever I have time. Because LibreCorsa is a hobby alongside my job, updates arrive in bursts. The "What's new" log on [librecorsa.org](https://librecorsa.org/) lists every release. The game notifies you when a new version is ready, and reloading loads it.

### Is librecorsa.com, or another site with the name, official?

No. **[librecorsa.org](https://librecorsa.org/) is the only official LibreCorsa website**, and the code lives at [github.com/librecorsa/librecorsa](https://github.com/librecorsa/librecorsa). Every other site with LibreCorsa in its address or title is unofficial, regardless of what it claims. I do not run or endorse any of them, including librecorsa.com, librecorsa.games, librecorsaplay.com, and "guide", "play", or "unblocked" sites. Many use the name without permission to serve ads that trigger pop-ups and fake virus warnings. LibreCorsa has no ads, and I earn nothing from those sites.

**Sites that copy LibreCorsa's cars and circuits without permission, or run ads around non-commercial assets, are breaking the law.** LibreCorsa's code is open source, but most of its cars and circuits are not. Modders granted permission for LibreCorsa only, many models are licensed for non-commercial use only, and RISE Motordrome is all rights reserved. Rehosting those files without permission, or monetising them with ads, violates their licences and infringes their creators' copyright. I report offending sites to their hosts and ad networks. In December 2026, librecorsaplay.com ran ads around a copy of RISE Motordrome (since taken offline), and librecorsa.games began running ads on a page hosting its own copy of RISE Motordrome.

Play on librecorsa.org so your laps, settings, and garage save reliably, and so wheel support and full screen work properly. Rules for using the name and logo are in the [trademark policy](../TRADEMARK.md).

### Is it safe? A site showed me pop-ups or said my phone was hacked

librecorsa.org has no ads and no pop-ups, and playing in a browser installs nothing. Pop-ups and "your phone is hacked" alerts come from ads on unofficial sites using the name. Close those tabs, do not install anything they offer, and play on [librecorsa.org](https://librecorsa.org/). Official desktop and Android apps are distributed only on [librecorsa.org/download](https://librecorsa.org/download) and the project's GitHub Releases.

### Is it affiliated with Formula 1, the FIA or any team?

No. LibreCorsa is an independent fan project, unaffiliated with Formula 1, the FIA, any team, or any circuit.

## Playing

### What can I play it on?

- **Browser** on Windows, macOS, or Linux: any browser with WebGL2 and hardware acceleration enabled.
- **Desktop and Android apps**: the desktop app (Windows, macOS, Linux) supports offline play, local mods, and automatic updates; the Android app requires Android 7 or later and Chrome. While online, both run the live game so updates arrive without reinstalling. See [Desktop and Android apps](DOWNLOADS.md).
- **iPhone and iPad** in Safari: tap **Share**, then **Add to Home Screen** for full screen.
- **VR headsets** via WebXR (standalone headsets such as Quest and Pico, or PCVR in Chrome/Chromium with SteamVR or OpenXR): start from **Settings > Display > Graphics** or **Enter VR** in the pause menu. Includes in-cockpit HUD plates, headset controller support, and an in-headset pause and recenter panel. VR is experimental, so expect rough edges. See [VR headsets](VR.md).

See [System requirements](PERFORMANCE.md#system-requirements) for minimum and recommended desktop, mobile, and VR hardware specs.

### LibreCorsa is blocked at my school. Can you unblock it?

No. School and work networks use web filters that sort sites into categories, and they list librecorsa.org as a game, which is correct. If your network blocks games, it blocks LibreCorsa too, and only the network's IT admin can change that.

- **Ask your teacher or IT admin** whether they will allow it, and send them this page.
- **Don't use "unblocked" copies.** Sites that offer LibreCorsa "unblocked" are not mine. They run ads, some show fake virus warnings, and many host the cars and circuits without permission (see [Is librecorsa.com, or another site with the name, official?](#is-librecorsacom-or-another-site-with-the-name-official)). Getting around the filter with a VPN or proxy usually breaks school rules, so ask first.

**For IT admins:** LibreCorsa is a free, open-source racing simulator with no ads and no paid content, and no account is needed to play. To allow it without unblocking other games, allow `librecorsa.org` and `*.librecorsa.org`, for example as a static URL filter entry with the Allow or Exempt action on a FortiGate. That covers the game, its cars and circuits, lap times, and the scheduled online races. Private multiplayer rooms connect players' browsers directly over WebRTC, which some networks block; everything else works without it. Optional sign-in goes through Discord, Google, or Steam. The source code is at [github.com/librecorsa/librecorsa](https://github.com/librecorsa/librecorsa).

### Can I play offline?

Yes, in the desktop app. It bundles the game and caches every car and circuit you load, so offline sessions play anything you have previously opened. Because most circuits and cars are licensed for hosting on librecorsa.org rather than redistribution inside installers, load each one once while online to cache it. Online multiplayer still requires a connection.

Browser offline play is not supported yet. If you clone the repository, you can run RISE Motordrome with the LC26 and LC25 Prototypes locally without a connection.

### Which wheels and controllers work?

- **Controllers**: Xbox and PlayStation gamepads with rumble. A DualSense connected in Chrome or Edge also supports adaptive triggers, haptics, and lightbar feedback. Phones and tablets offer touch controls or tilt steering.
- **Wheels**: any wheel recognised by your OS as a game controller can steer, brake, and accelerate. Force feedback works directly in Chrome or Edge on many bases, or via a lightweight Windows bridge for the rest.
- I have only tested a MOZA R9 personally, and a player has confirmed force feedback on a PXN V99 in Chrome on Windows; other listed wheels are supported in code but unverified on hardware. [Which wheels work](CONTROLS.md) has the compatibility table, and a wheel report on GitHub adds your wheel to it.

### My Xbox controller doesn't vibrate on my Mac. Why?

Over a USB cable, Chrome and other Chromium browsers on macOS (version 148 and later) report the controller's motors but nothing moves. Connect the controller by Bluetooth instead and vibration works, including the brake trigger's warning. See [Controls](CONTROLS.md).

### How do I race my friends?

Open **Multiplayer** and click **Host a room**, then share the invite link or six-character code. Rooms hold up to 16 players (you and 15 friends), and everyone needs the same game version. There are also three open races round the clock: Race A every 15 minutes on a random circuit and car, Race B every half hour and the 45-minute Race C every two hours. See [Racing online](ONLINE.md).

### It's slow, the screen went black, or it crashed. What do I do?

- **Slow performance**: verify that browser hardware acceleration is enabled (in Chrome: **Settings > System > Use graphics acceleration when available**) and reload. If it is still slow, lower **Quality** under **Settings > Display > Graphics**, enable **Automatic quality**, and reduce the AI grid size. On phones, the 30 fps cap helps keep temperatures down.
- **Black or blank screen**: the browser usually lost its GPU context. Follow the on-screen recovery prompt. If it reports that 3D graphics are off, enable browser hardware acceleration and reload.
- See [Performance and troubleshooting](PERFORMANCE.md) for further fixes and instructions on filing a bug report.

### How are lap times checked? Are there cheaters?

The leaderboard checks every lap for plausibility, though it cannot prove a lap was driven legitimately. If a time looks wrong, report the entry in a GitHub issue and I will inspect it.

### What changed in the physics?

LibreCorsa has a new physics engine, written in Rust, and every car, every mode and the AI drivers run on it. The old one is gone. Tyres heat and wear in full, a hard lock-up leaves a flat spot that stays until you change tyres, and there are no realism levels any more. Online rooms have no AI cars for now: they can't drive on the new physics there yet. If a car feels too hard to drive, turn ABS and TC up: in **Settings**, under **Driving**, set the assist level to **Intermediate** or **Beginner**. I have checked the physics against real telemetry and published figures for the cars that have them, but it will have faults: please report what feels wrong in a [GitHub issue](https://github.com/librecorsa/librecorsa/issues/new/choose).

### Where did my lap times go?

All lap times started again with the new physics: the online leaderboards, personal bests and the weekly challenge. The cars drive differently, so old times can't be compared. The earlier boards are still there to read: pick **Physics V1**, **V2** or **V3** in a board's version picker. New laps go on **Physics V4**, and each board is now one car's: there is no board of every car.

### Do I need an account? What do you collect?

No account is needed, and you do not have to enter a name to drive. When you finish a session, the game sends what you drove and for how long, which is added only to anonymous daily totals. No player ID, cookie, or IP address is stored. See the [privacy page](https://librecorsa.org/privacy) for details.

Accounts are optional and support Discord, Google, Steam, or a passkey. Signing in syncs your driver names, settings, setups, liveries, race history, and personal bests across devices. If you play on one device, you do not need an account; your name is tied to a driver key saved in your browser, so export that key (**Settings > Profile and data > Data**) before clearing site data.

## Cars and circuits

### Are the cars and circuits taken from other games?

Some cars and circuits began as community mods for other sims. They are in LibreCorsa with their authors' permission, and each credits its creator in the in-game Source panel and in [CREDITS.md](../CREDITS.md). The rest are freely licensed models or built for LibreCorsa. If you think an asset is included without permission, open an [issue](https://github.com/librecorsa/librecorsa/issues/new/choose) and I will check and remove it if necessary.

### Why isn't Monza, Spa or Silverstone in the game?

I only add circuits that are freely licensed or used with the author's permission. Famous circuits arrive when a modder who built their own version grants permission.

### Can I request a car or circuit?

Yes, though a request alone rarely gets content added because I need permission first. The paths that work:

- **Ask the modder.** Ask the author of a mod you want whether LibreCorsa may host it, then post their reply in a [content request](https://github.com/librecorsa/librecorsa/issues/new?template=content-request.yml).
- **Port it yourself.** With the author's permission, convert it using the [circuit](PORTING-TRACKS.md) or [car](PORTING-CARS.md) guide and open a pull request. See [Get involved](GET-INVOLVED.md).
- **Make your own.** Original circuits or cars under a licence that permits hosting on LibreCorsa follow the same process.

### Will you add real F1 teams, drivers or liveries?

No. Content I add myself requires rights clearance. Some ported community mods carry real brand names and liveries; those remain their authors' work and responsibility.

### Can I paint my own liveries or install mods?

Yes, in the [desktop app](DOWNLOADS.md) (the hosted web version on `librecorsa.org` does not load local mods):

- **Custom liveries:** painting templates are included for five cars (LC26 Prototype, LC25 Prototype, Mercedes-AMG GT3 Evo, BMW M4 GT3 Evo, and LC-LMDH). See [Painting liveries](LIVERIES.md) for templates and packaging instructions.
- **Mods and conversions:** place mod packages in `Documents/LibreCorsa/mods/` (see [Making mods](modding.md)), or place Assetto Corsa, Speed Dreams, or Blender circuits and cars in `Documents/LibreCorsa/import/` to convert them directly in the desktop app's **Mods** panel (see [Importing mods from other games](importing-mods.md)).

### Will LibreCorsa come to Steam or consoles?

No plans right now.

## Open source

### Can I use the code or host my own copy?

Yes. The code is licensed under the [GNU Affero General Public License v3.0](../LICENSE), so you may run, modify, and host it. If you host a modified version for others, you must share its source under the same licence. A clone of the repository includes no cars or circuits; all hosted content, including RISE Motordrome and the LC26 and LC25 Prototypes, stays on librecorsa.org.

### Can I use the cars and circuits in my own game or mod?

It depends on the asset; [CREDITS.md](../CREDITS.md) lists every creator and licence.

- **Creative Commons**: usable under that licence's terms, including the LC26 Prototype, LC25 Prototype, and LC-LMDH bodies (CC BY 4.0).
- **RISE Motordrome**: created by me and [all rights reserved](licenses/rise-motordrome.md). Play it in LibreCorsa or in Assetto Corsa via its [OverTake release](https://www.overtake.gg/downloads/rise-motordrome-bugesera-rwanda.88890/); any other use requires my permission.
- **Used with permission**: applies to most modder-contributed cars and circuits, and covers LibreCorsa only. Ask the creator directly for other uses.

### How can I support LibreCorsa?

- **Donate** on [Buy Me a Coffee](https://buymeacoffee.com/alpyalayg) to pay for servers and support development.
- **Support the modders.** Each car and circuit's in-game Source panel links to its creator's Patreon or PayPal where available.
- **Play, report, and share.** Bug reports, wheel reports, and word of mouth all help.

### Is there a Discord or a subreddit?

Join the official [Discord](https://discord.gg/hCZCvsksgH) or the [r/librecorsa](https://www.reddit.com/r/librecorsa/) subreddit for clips, setups, lap times, and questions. Report bugs in [GitHub issues](https://github.com/librecorsa/librecorsa/issues/new/choose) (or via **Feedback** in the game), and post ideas in [GitHub Discussions](https://github.com/librecorsa/librecorsa/discussions).
