import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { CONTACT_EMAIL, REPO_URL, SITE_NAME } from "@/lib/site";

// What the site keeps about the people who play it. Every statement here follows from the code: the browser's own
// storage, cloudflare/api (boards, races, rooms, usage, accounts), the connection servers in multiplayer-sync.ts and
// the desktop app's own requests (launcher/update.go, launcher/toolchain.go).
// Change this page in the same commit as anything that changes what is stored or sent.
const DESCRIPTION = "What LibreCorsa keeps in your browser, what it sends online and when, and how to have it removed.";
const UPDATED = "30 December 2026";

export const metadata: Metadata = {
  title: "Privacy",
  description: DESCRIPTION,
  alternates: { canonical: "/privacy" },
  openGraph: { type: "website", url: "/privacy", siteName: SITE_NAME, title: `Privacy | ${SITE_NAME}`, description: DESCRIPTION, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary", title: `Privacy | ${SITE_NAME}`, description: DESCRIPTION },
};

const LIST = "lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-3 ps-5 text-[16px] leading-[1.6] marker:text-lc-dim";
const B = "font-semibold text-lc-chalk";

export default function PrivacyPage() {
  return (
    <SitePage>
      <SiteIntro title="Privacy">
        <p className={LEAD}>
          LibreCorsa has no ads and no third-party trackers. Accounts are optional, and the only cookies are the ones
          that sign you in to one. You can play without an account and without giving a name. This page says what the
          game keeps, what it sends online and when.
        </p>
        <p className="lc-hint m-0">Last changed {UPDATED}</p>
      </SiteIntro>

      <SiteSection id="browser" title="What stays in your browser">
        <p className={READ}>
          Your settings, controls, car setups, saved laps, race history, careers and driver name are kept in your browser’s
          own storage on your device. So is a driver key: a random code that proves a name on the lap boards is yours.
          None of it leaves your device except as described below, and clearing this site’s data in your browser
          removes all of it. Telemetry out, if you switch it on, goes only to the bridge program running on your own
          computer, which passes it to that computer or to a device on your own network.
        </p>
        <p className={READ}>
          Replays you save are kept there too: where the cars were, with the drivers’ names and paint colours as the
          session showed them, those of other players in an online race included. They are never uploaded or synced with
          an account. A replay file you download and send to someone shows them the same, and you choose who gets it.
        </p>
      </SiteSection>

      <SiteSection id="online" title="What goes online, and when">
        <ul className={LIST}>
          <li>
            <span className={B}>Lap boards.</span> When a lap is posted, the board stores your driver name and
            three-letter code, the lap (times, circuit, car, assists, realism, tyre, and whether it was driven on a keyboard, controller, wheel
            or touch screen), the car setup it was driven with (without its fuel load) and a recording of it that
            others can race as a ghost. It also stores a scrambled form of your driver key, which can’t be turned back
            into the key. Names, laps and setups on a board are public. Laps go up under your driver name, including
            the one the game gives you at first, and you can switch off “Auto-upload best laps” in the settings.
          </li>
          <li>
            <span className={B}>Open races and race control.</span> The race server passes each car’s position to the
            others while a race runs, and stores the result: the name you raced under, your place, times and best lap.
            The week’s standings list a name only when its driver key proved it. For proven drivers, the server also
            keeps a safety rating and per-race rating history under your account id (or a scrambled form of your driver
            key if you have no account). Automated race control logs incidents (contact, wrong-way driving, blocking,
            weaving and ignored blue flags) with the drivers’ names, codes and car states for review and tuning; those incident logs are
            deleted after 60 days.
          </li>
          <li>
            <span className={B}>Player reports.</span> If you report another driver after an online race, the site
            stores the race id, circuit, reporter and accused driver names and codes, the reason, any short note you
            typed (up to 300 characters), a short replay clip of the cars’ states, a scrambled form of your driver key,
            and a daily scrambled form of your IP address (to enforce the daily report limit). Reports and their clips
            are deleted after 30 days.
          </li>
          <li>
            <span className={B}>Bans.</span> If a driver is barred from the lap boards or open races for cheating or
            abuse, the site keeps the barred driver name, scrambled driver key, account id (if any), reason and date so
            the ban holds.
          </li>
          <li>
            <span className={B}>Rooms with friends.</span> The site pairs the players of a room code. After that the
            cars’ data goes straight between your browsers, so, as in any game that connects players directly,
            the other players’ devices can see your IP address. To find that direct route your browser asks
            public connection servers run by Google, which see your IP address and nothing else. Where no direct
            route exists, the data passes through a relay run by Cloudflare. If the site’s own pairing is switched off,
            a public pairing service (PeerJS) pairs the room instead and sees your IP address too. Nothing from a room
            is stored.
          </li>
          <li>
            <span className={B}>Usage totals.</span> When a stretch of driving ends, the game reports the circuit, the
            car, the mode, the minutes driven and how many laps you completed. The site adds them to that day’s totals,
            by country, and the lap boards show the laps as each circuit’s total. It also
            says what you drove with (keyboard, controller, wheel or touch screen), on what (desktop, tablet, phone or
            standalone VR headset), whether the track was wet, which assists were on, which app channel and browser
            engine you used (for example desktop app, browser tab, Chromium or Safari) and which version of the game you
            had, plus how the game ran, in wide bands: WebGL or WebGPU, the graphics preset, whether Automatic quality
            stepped down or hit its floor, the frame rate (for example 60 to 90 frames a second), how often it hitched
            or stuttered, whether something held the frame rate (your own frame-rate cap, or the browser or system at 30
            frames a second, such as a battery saver), Chromium’s coarse CPU thermal pressure state, whether the session
            recovered from an out-of-memory track load or graphics reset, coarse memory and CPU core bands (never exact
            numbers), and who made the graphics chip (such as Apple, NVIDIA or Intel, never the model). It also lists
            what the pause menu was used for in that stretch, by name only (for example “restart”, “garage tab” or
            “mirror changed”): whether each was used, not how often, when or what it was set to. Each of these is
            counted on its own, never combined with the circuit or country. The two exceptions: the frame-rate band is
            also counted together with the kind of screen (for example “phone, 30 to 45 frames a second”) and with the
            graphics preset (for example “high, 60 to 90 frames a second”). Nothing else is combined.
            The report carries no name, key or id, and it can’t be tied to you or to your other sessions. You can
            switch this off at any time under Settings, Profile and data, Data (“Share anonymous usage stats”). Besides
            each circuit’s laps, the
            site shows three things made from these totals: the hours and laps driven and the number of countries, all
            added together, on the press page; the circuits and cars driven most over the last 30 days, as an order
            with no numbers, in the menus (a circuit or car takes a place in that order only after at least 50
            sessions); and anonymous 30-day totals and shares on the{" "}
            <Link href="/stats" className={TEXT_LINK}>
              stats page
            </Link>{" "}
            (each category on its own, with at least 10 sessions before a circuit, car or country is listed).
          </li>
          <li>
            <span className={B}>Live count.</span> While the game is open and its tab is in view, your browser sends an
            empty message to the site once a minute, and none while the tab is hidden. The site counts the messages of
            the last minute to show how many people are playing right now. The message carries no name, key or id. The
            site keeps only the time each one arrived, in memory, and forgets it after a minute. Switching off “Share
            anonymous usage stats” in Settings stops these heartbeats too.
          </li>
          <li>
            <span className={B}>Donate presses.</span> When you press one of the game’s own Donate, Support monthly or
            support page links, your browser tells the site which one (for example “home page tile” or “online race
            waiting room”) and what it opened. The site adds one to that day’s count for that place, and keeps nothing
            else: no name, key, id or time of day. Switching off “Share anonymous usage stats” in Settings stops this too.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="accounts" title="Accounts">
        <p className={READ}>
          An account is optional. It keeps your driver names and save the same on every device you sign in on. You
          sign in with Discord, Google, Steam or a passkey. An account stores:
        </p>
        <ul className={LIST}>
          <li>
            <span className={B}>Sign-ins.</span> For each sign-in, the account id that Discord, Google or Steam gives
            the site, and when it was added and last used.
          </li>
          <li>
            <span className={B}>Passkeys.</span> For each passkey, its public key and when it was added and last used.
            The passkey itself never leaves your device or password manager.
          </li>
          <li>
            <span className={B}>Devices.</span> For each signed-in browser or app, a label such as “Chrome on macOS”
            and when it signed in and was last seen. For each device that joined, a scrambled form of its driver key,
            so that it can post laps under the account’s driver names until it signs out.
          </li>
          <li>
            <span className={B}>The synced save.</span> Your settings (not controls, graphics or volumes), car setups,
            liveries, race history, careers, driver totals, and best laps with their ghosts.
          </li>
        </ul>
        <p className={READ}>
          An account stores no email address, no user name and no avatar. Of what Discord, Google or Steam send back
          when you sign in, the site keeps the account id and nothing else. Signing in sets a cookie that keeps that browser signed in. It holds a random code
          and nothing else. While a sign-in page is open, a second cookie checks that the sign-in comes back to the
          same browser, and it ends after ten minutes.
        </p>
        <p className={READ}>
          Signing in with Google uses Google’s basic sign-in (the “openid” scope) and nothing more. The site receives your
          Google account’s unique id, which it stores only to sign you in. It isn’t used for anything else, shared with
          anyone, sold, or used for advertising or AI, and it is deleted with the account. You can also end the site’s
          access at any time in your Google Account, under Security, then Your connections to third-party apps and
          services. Signing in with Discord or Steam works the same way: the site keeps only the account id they give it.
        </p>
        <p className={READ}>
          LibreCorsa’s use and transfer of information received from Google APIs adheres to the{" "}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" className={TEXT_LINK}>
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements.
        </p>
        <p className={READ}>
          Accounts are for players aged 13 or older (or the minimum digital consent age in your country). If you believe
          an account was created by someone under that age, email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>{" "}
          and I will delete it promptly.
        </p>
        <p className={READ}>
          To delete an account, open Settings, then Profile and data, then Account, or sign in at{" "}
          <Link href="/account" className={TEXT_LINK}>
            librecorsa.org/account
          </Link>
          , and choose Delete. The account, its sign-ins, passkeys, devices, synced save and account safety-rating
          history are deleted at once. Its driver names and laps stay on the boards, unless you tick “Also remove my
          laps and race results from the boards”, which removes them as well, along with its driver-key safety ratings
          and supporter badge links. Active bans remain for moderation, and open-race incident and report logs expire on
          their normal 60-day and 30-day windows.
        </p>
      </SiteSection>

      <SiteSection id="supporters" title="Supporting me">
        <p className={READ}>
          Coffees and monthly support go through Buy Me a Coffee, under its own privacy policy. When someone supports me,
          Buy Me a Coffee tells the site about the payment. The site keeps the amount, the currency, the dates, whether it
          was refunded or a subscription was cancelled, and Buy Me a Coffee’s number for the supporter. It reads the message
          only to look for a supporter code, and keeps no name, email address or message.
        </p>
        <p className={READ}>
          The supporter code on the support page is random. It is kept with a scrambled form of your driver key, the way
          driver names are. A code in a message links that supporter to the driver key, which
          puts the Supporter badge on its driver names. The month’s total on the support page counts amounts only.
        </p>
        <p className={READ}>
          The home page’s Donate opens Buy Me a Coffee’s own popup over the page. Its script and page come from Buy Me a
          Coffee only once you press Donate, and fall under its privacy policy; it may set its own cookies.
        </p>
        <p className={READ}>
          Beside your supporter code you can switch on “Thank me by name in the credits”. While your driver names wear
          the Supporter badge, the name you last drove with is then listed in the game’s credits and on the support page.
          Switching it off takes it off again.
        </p>
      </SiteSection>

      <SiteSection id="desktop-app" title="The desktop and mobile apps">
        <p className={READ}>
          The desktop, Android and Apple apps play the same game. While online they load the game or its cars and
          circuits from librecorsa.org, talk to librecorsa.org’s online API, and keep cached copies on your device so
          you can play offline, so everything on this page applies to them too. The desktop app also sends:
        </p>
        <ul className={LIST}>
          <li>
            <span className={B}>Update checks.</span> Shortly after it starts and every six hours while it runs, it asks
            GitHub for the app’s latest release, and downloads a newer one from GitHub when there is one. GitHub sees your
            IP address and which version of the app you have.
          </li>
          <li>
            <span className={B}>The converter’s tools.</span> Only when you convert a circuit or a car and agree to the
            download: uv and Node.js from GitHub and nodejs.org, then Python and the converter’s packages through uv, from
            GitHub and the Python Package Index. Those sites see your IP address.
          </li>
        </ul>
        <p className={READ}>
          Your mods, the files you convert and what the converter makes stay on your computer. The game’s window tells
          the app it is still open, so the app can quit when you close it; that message never leaves your computer.
        </p>
      </SiteSection>

      <SiteSection id="addresses" title="IP addresses and logs">
        <p className={READ}>
          The site is served by Cloudflare, which handles your IP address to deliver the pages, to work out the country
          for the usage totals, and to limit how often one address can post, sign in or send the live count’s message.
          Cloudflare keeps request logs for a few days. The site’s own database stores no raw IP address. To limit lap
          uploads it keeps a scrambled form of the address for up to two hours and then deletes it; when a player sends
          a race report, a daily scrambled form of the sender’s address is kept with the report to enforce the daily
          report limit and deleted with the report after 30 days.
        </p>
      </SiteSection>

      <SiteSection id="kept" title="How long it is kept">
        <ul className={LIST}>
          <li>Laps and race results stay for as long as the boards exist, or until you ask for them to be removed.</li>
          <li>
            A driver name on an account stays the account’s for as long as the account exists. Any other driver name
            stays yours while you use it, and after six months without a lap it can be claimed by someone else.
          </li>
          <li>
            An account, its synced save and its safety-rating history stay until the account is deleted. A browser or
            app that hasn’t been used for a year is signed out.
          </li>
          <li>Race control incident logs are deleted after 60 days.</li>
          <li>Player reports and their replay clips are deleted after 30 days.</li>
          <li>Bans are kept for as long as the ban stands.</li>
          <li>
            Support payments, supporter codes and the links between them stay for as long as the Supporter badge exists,
            or until you ask for them to be removed (or delete your account with laps removed, which unlinks your codes
            and badges).
          </li>
          <li>The usage totals are kept as daily totals. They hold nothing about any one player.</li>
          <li>The live count keeps nothing: each message is forgotten a minute after it arrives.</li>
        </ul>
      </SiteSection>

      <SiteSection id="choices" title="Legal basis and your rights">
        <p className={READ}>
          LibreCorsa is made and run by Alp Yalay (data controller), reachable at{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>
          . Optional features you choose to use — accounts, cloud saves, posting laps, open races, rooms and supporter
          badges — process only the data needed to run those features. Rate limiting, race control logs, player reports
          and bans rely on legitimate interest in keeping online play fair and protecting the service from abuse;
          anonymous usage totals and the live count rely on legitimate interest in running the site and can be switched
          off in Settings.
        </p>
        <p className={READ}>
          The site runs on Cloudflare (which may process requests globally). Other services see data only when you use
          the feature tied to them: Google, Discord or Steam when you sign in; Google STUN or PeerJS when you join a
          room with friends; Buy Me a Coffee when you support; and GitHub, nodejs.org or PyPI when the desktop app
          updates or downloads converter tools.
        </p>
        <p className={READ}>
          You can play without a name or an account, switch off posting laps and anonymous usage stats, delete your
          account, and clear the browser’s storage at any time. Under GDPR and similar privacy laws, you can ask to see,
          correct, export or delete what is stored under your driver name or account, or object to its processing, by
          emailing{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>{" "}
          or opening an issue on{" "}
          <a href={`${REPO_URL}/issues`} className={TEXT_LINK}>
            GitHub
          </a>
          . Tell me the driver name; I will ask you to confirm it is yours and respond within 30 days. You also have the
          right to lodge a complaint with your local data protection authority.
        </p>
        <p className={READ}>
          The code that does everything described here is open: the game and its online side are in the same{" "}
          <a href={REPO_URL} className={TEXT_LINK}>
            repository
          </a>
          . See also the{" "}
          <Link href="/terms" className={TEXT_LINK}>
            terms of service
          </Link>
          . This page changes whenever what the site keeps changes.
        </p>
      </SiteSection>
    </SitePage>
  );
}
