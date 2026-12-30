# Get involved

LibreCorsa is a solo side project, so every contribution makes a difference, whether you have five minutes or a weekend. Ask questions in [GitHub Discussions](https://github.com/librecorsa/librecorsa/discussions).

## Play it and tell me what's wrong

- **Bugs**: click **Feedback** on the title menu (or the **Feedback** tab in the pause menu) and choose **Bug** to open a GitHub issue pre-filled with your circuit, car, device, and error log, or use the [bug report form](https://github.com/librecorsa/librecorsa/issues/new?template=bug-report.yml).
- **Stutter or low frame rate**: launch [librecorsa.org/play?perf=1](https://librecorsa.org/play?perf=1) and attach the performance report from the pause menu. See [Performance](PERFORMANCE.md).
- **Handling feedback**: note your input device (keyboard, controller, or wheel), car, circuit, and how the car felt. Comparisons with other sims are useful.
- **Wheel compatibility**: submit a [wheel report](https://github.com/librecorsa/librecorsa/issues/new?template=wheel-report.yml) noting whether steering, pedals, and force feedback work so your wheel can be added to the [compatibility table](CONTROLS.md).

## Bring a circuit or a car

I can only host content I have the right to distribute: your own work, open-licensed work (CC BY, CC BY-SA, CC0, or Free Art License), non-commercial work (CC BY-NC or CC BY-NC-SA), or a community mod whose author gave written permission. Mods built from another game's assets would also need that publisher's permission, so they cannot be included.

1. **Get permission.** Ask the mod author whether LibreCorsa may host their work and save their reply (a linkable post or screenshot). For original work, state the licence.
2. **Port it.** Follow [Porting circuits](PORTING-TRACKS.md) or [Porting cars](PORTING-CARS.md), including compression and racing-line generation, and test-drive the result.
3. **Open a pull request** with the code changes only. For a circuit, that means entries in `scripts/tracks/tracks.json` and `public/tracks/index.json`, any required update in `src/lib/track-registry.ts`, and attribution in [CREDITS.md](../CREDITS.md). Keep model files out of git (`public/tracks/` and `public/cars/` are gitignored). If you built the circuit yourself for LibreCorsa, add `"community"` with your driver name to its `index.json` entry (`"community": "Your Name"`): its card then wears the Community badge with your name on it, and you get the Circuit creator badge beside your driver name.
4. **Attach proof and assets** in the pull request: the author's permission, a link to the original, and a download link to your converted folder. I will review it, drive it, upload the files to the site, and merge.

Even if you cannot port the content yourself, getting permission is the biggest step: post the author's reply in a [content request](https://github.com/librecorsa/librecorsa/issues/new?template=content-request.yml).

## Paint a livery

The two F1 cars, both GT3s, and the LC-LMDH support custom liveries painted on exact-fit templates. See [Painting liveries](LIVERIES.md) for templates, testing in the desktop app, and submitting a livery for inclusion with your name on it.

## Translate

UI text lives in `src/i18n/messages/`, one folder per language. Open a pull request against those files to add or improve a translation. See [Translating](TRANSLATING.md) for the steps, including AI-assisted translation and checking the result.

## Write code

- Follow [CONTRIBUTING.md](../CONTRIBUTING.md) for local setup (Node.js 24, `npm install`, `npm run dev`), or [open in GitHub Codespaces](https://codespaces.new/librecorsa/librecorsa). Run `npm run typecheck` and `npm run verify` before opening a pull request.
- Keep each pull request focused on one change and describe its player-visible effect.
- Good starting points are tagged [good first issue](https://github.com/librecorsa/librecorsa/issues?q=is%3Aopen+label%3A%22good+first+issue%22) or [help wanted](https://github.com/librecorsa/librecorsa/issues?q=is%3Aopen+label%3A%22help+wanted%22).
- Codebase map: [How the code fits together](ARCHITECTURE.md). Physics and AI internals: [Physics validation](physics/README.md) and [Race AI](race-ai.md).

## Fix the docs

All documentation lives as Markdown in `docs/`. Open a pull request against any file; merged changes publish automatically to [docs.librecorsa.org](https://docs.librecorsa.org/).

## Spread the word

Clips, streams, and posts bring in most new players. Share yours on the official [Discord](https://discord.gg/hCZCvsksgH) or [r/librecorsa](https://www.reddit.com/r/librecorsa/). If you make a video, include `librecorsa.org` in the caption or description so viewers find the official site, and send the link to [press@librecorsa.org](mailto:press@librecorsa.org) to appear on the [press page](https://librecorsa.org/press#creators) (which also hosts screenshots, logos, and the trailer). I am [@alpyalay](https://x.com/alpyalay) on X. For financial support, see [How can I support LibreCorsa?](FAQ.md#how-can-i-support-librecorsa).

## Report a security problem

Report vulnerabilities privately as described in [SECURITY.md](../SECURITY.md), never in a public issue.
