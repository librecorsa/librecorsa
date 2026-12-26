/*
 * A test build of the desktop app: a copy to try beside the one installed, never published (launcher/build.mjs
 * --test-build, the release workflow's test_build input). The launcher in it keeps to its own folders, port and saves
 * (launcher/testbuild.go); the page in it:
 *
 *   - says it is a test build, on every screen and in the window's title (components/launcher/TestBuildMark.tsx);
 *   - looks for the force-feedback bridge on that launcher's own port, not the installed app's;
 *   - has no accounts: signing in would sync its settings into the player's saves everywhere else.
 *
 * Laps go to the online boards as from any other build. No React here, so the sim worker can import it.
 */

/** This page belongs to a test build of the desktop app */
export const TEST_BUILD = process.env.NEXT_PUBLIC_TEST_BUILD === "1";

/** The port the desktop app's force-feedback bridge is on (launcher/testbuild.go `ffbPort`) */
export const DESKTOP_FFB_PORT = TEST_BUILD ? 18600 : 18500;
