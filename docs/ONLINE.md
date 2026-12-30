# Racing online and lap boards

LibreCorsa has four online features: private rooms for racing friends, open races round the clock (Race A, B and C) with a weekly championship, lap boards with Time trials (three a week and the permanent Middle Gear Lap Board), and optional accounts that sync your names and save across devices. On `librecorsa.org`, these run on the site's Cloudflare Worker (see [Self-hosting and the online backend](SELF-HOSTING.md) to run your own). Self-hosted copies without that backend still support peer-to-peer private rooms (via the public PeerJS broker) and save personal bests locally in the browser.

## Driver profile

In rooms and open races, other drivers see your **Name**, three-letter **Code**, and **Colour**; lap boards show your name and code. New players start with a generated profile (such as `Apex Falcon 27` / `FAL`).

- Customise your identity under **Settings > Profile and data > Driver**: **Name** (up to 16 characters), **Code** (3 letters), and **Colour**.
- Lap boards reject slurs, profanity, and names impersonating official LibreCorsa accounts with `"Pick another name"`.

## Private rooms

### Hosting and joining

1. Open **Multiplayer** from the main menu or pause menu.
2. Click **Host a room** to generate a 6-character code (omitting `I`, `O`, `0`, and `1` to prevent typos). Use **Copy invite link** or **Share** (on devices with a native share sheet) to invite friends, or click **New room** for a fresh lobby and code.
3. Guests enter the code under **Join a friend's room** and click **Join**, or open the invite link to join automatically once the circuit loads.
4. Running a league? **Room code and password** under **Host a room** keeps one code every week and adds a password. [Running a league](LEAGUES.md) covers that, the race director's calls, and exporting results.
5. Turn on **Streamer mode** in the Private room card when streaming or recording. It hides the room code, connection lines, and join field on screen, and strips `?room=` from the address bar once joined. **Copy invite link** still copies the real link so you can share it off stream. This preference stays on the current device.

Ground rules for rooms:

- **Host presence:** The host must keep the game tab open. If a room cannot be found, guests are prompted to check the code and make sure the host still has the game open.
- **Capacity and reconnects:** On `librecorsa.org`, a room holds the host plus up to 23 guests (24 cars), capped by the circuit's starting grid (currently 20 places on every circuit). Up to 6 AI drivers can join the race (2 when the host is on a phone or tablet); they take grid places too. If the host briefly loses connectivity, their client reopens the room automatically under the same code.
- **Large rooms route through the server:** Up to 8 cars, vehicle state travels directly between players (relayed by the host when needed) for lowest latency. When a 9th car joins, the room server takes over relay at 20 Hz, matching open races, so no player's upload has to carry the whole grid. It switches back to direct once the room drops to 6 cars. Lobby control, starts, and race control stay with the host either way.
- **Version matching:** Everyone in a room must run the same build. A mismatched client sees `"This room runs another version of LibreCorsa. Everyone in it needs to reload the page."`
- **Hill climbs:** Multiplayer is disabled on hill-climb venues, which are single-car timed runs.

### The lobby

- The **Drivers** card lists each participant's code, name, car, **Host** badge, **Ready** / **Not ready** status, and live ping and packet loss for remote players.
- If your circuit differs from the host's, the lobby shows `"The host is on"` with a **Switch circuit** button. If your car does not match the room's allowed class, eligible cars are listed and other drivers see a **Wrong class** badge beside your name.
- Guests click **Ready up**, and the host starts the session with **Start race**. With qualifying enabled, that button starts qualifying instead (for example, **Start 5 min qualifying**), and **Start race now** skips straight to the grid.
- Standing starts begin with a 30-second grid phase that places and holds every driver on their grid slot before the start lights, so nobody is caught mid-lap (triggered automatically when qualifying ends or on a host restart). Rolling starts use a 6-second countdown before the formation run.
- **End qualifying** and **End race for everyone** return the lobby to the waiting room. Host settings lock once qualifying or a race starts.
- At the chequered flag, the host distributes one canonical race result to all drivers. Private room results are ephemeral and never stored on the server.

### Host settings

| Card | Setting | Options |
| :-- | :-- | :-- |
| Event | **Circuit** | Selected via **Change** from the main menu |
| Event | **Cars** | **Any car** (multi-class) or a single car class |
| Event | **Weather**, **Time of day**, **Time speed** | Weather/time presets; time speed set to **Fixed** or a multiplier |
| Race | **Race length** | **Laps** (1 to 50) or **Time** (10, 15, 20, 30, 45, or 60 min). When time expires, the leader finishes their current lap and everyone else finishes theirs. Timed rooms require players on a build that supports timed races |
| Race | **Qualifying** | **Off**, 3, 5, or 10 min (best clean lap sets the grid) |
| Race | **Grid order** | **Qualifying**, **Reverse**, or **Random** (overridden by qualifying when enabled) |
| Race | **Start** | **Standing** or **Rolling**. Selecting a car class defaults to its series start (**Rolling** for GT3 and prototypes, **Standing** for others) until you pick one manually; **Any car** keeps the current setting |
| Race | **AI drivers** | **None**, or up to 6, in the host's car (see [AI drivers](#ai-drivers)) |
| Race | **AI level** | **Rookie** to **Alien**, as in an AI race |
| Race | **Launch** | **Assisted** or **Manual** (standing starts only) |
| Rules | **Rules** | **Classic**, **Auto**, **Open-wheel**, or **Endurance** |
| Rules | **Track limits** | **On** or **Off** |
| Rules | **Penalties** | **On** or **Off** (time penalties for track limits and jump starts) |
| Rules | **Damage** | **Off**, **Reduced**, or **Full** |
| Rules | **Collisions** | **On** (default, with safety guards), **Ghosted lap 1** (no contact on lap 1), or **Off** |

#### AI drivers

The host's device runs the room's AI drivers, on the same physics and at the same pace as in an AI race. They only race: they stay off the track in practice, and their qualifying times are set without driving. They follow the room's start, collisions, damage, pit stops and flags, and get a place in the results, but no safety rating and no lap on a leaderboard. Under a full-course yellow or a red flag they slow to its limit in the time you have for it, and don't overtake. They keep racing while the host is in the pause menu. If the host leaves, they leave too: when the host has finished and goes while others still race, the AI drivers still on track are classified as retired. If the host's device can't run them, the race goes on without them and race control says so on every screen.

How track-limits rule sets score off-track strikes:

- **Classic:** Every third strike incurs a time penalty (`+3 s`, then `+5 s`).
- **Open-wheel:** 4 strikes = `+5 s`, 8 = `+10 s`, 12 = disqualification.
- **Endurance:** Weighted severity points: 5 points = `+5 s`, 10 = `+10 s`, 15 = disqualification.
- **Auto:** Uses **Open-wheel** rules for single-seaters and **Endurance** rules for all other classes.

In a race, touching a barrier while moving deletes that lap and is one strike (one point on the **Endurance** ladder), with nothing to give back; touching one in the final corner deletes the next lap too. Scraping along a wall counts once until the car has been clear of barriers for `3 s`, and the pit lane is not judged. With **Track limits** off, a touch only deletes the lap.

### Connection architecture and fallbacks

- The room server handles matchmaking by room code; once paired, vehicle state streams peer-to-peer at 60 Hz over WebRTC.
- Guests connect to the host, who relays traffic for peers that cannot connect directly. A **Relayed** badge marks drivers routed through the host.
- When strict NATs, firewalls, or mobile carriers block direct peer-to-peer links, the room server issues Cloudflare TURN relay credentials. If a connection still fails, retrying or joining on the same Wi-Fi network usually resolves it.
- To prevent netcode warping, any car that stops sending packets for 0.5 seconds turns translucent and non-collidable, and disappears after 2 seconds until packets resume.
- Under **More ways to connect**, you can also use:
  - **Local tabs:** Click **Connect local tab** to race against another tab in the same browser.
  - **Manual WebRTC:** Serverless peer-to-peer pairing. The host clicks **1. Create offer (host)** and sends the token; the guest pastes it into **Remote token** and clicks **2. Accept offer**; the host pastes the guest's answer back and clicks **3. Accept answer (host)**.
  - **Custom TURN relay:** Supply your own relay (**Relay address** starting with `turn:` or `turns:`, plus optional **Username** and **Password**).

## Open races

### The three races

Three races run round the clock, each with one car and one circuit for everyone:

| | Race A | Race B | Race C |
| :-- | :-- | :-- | :-- |
| **Length** | about 8 minutes | about 20 minutes | 45 minutes, against the clock |
| **Starts** (UTC) | every 15 minutes: :00, :15, :30, :45 | every half hour: :10, :40 | every two hours: 20 past the even hours |
| **Car and circuit change** | at every start | every day, 00:00 UTC | every Monday, 00:00 UTC |
| **Setup** | fixed | fixed | your own |
| **Pit stops** | none | none | one required; a missed one adds 60 s |
| **Time of day** | stands still; one start in eight at dawn, golden hour, dusk or night | stands still | runs five times as fast |
| **Grid** | your best lap on the leaderboard | qualifying | qualifying |
| **To enter** | open to anyone | open to anyone | one clean qualifying lap |
| **Points for a win** | 25 | 50 | 100 |

The server sets the schedule, so the cards always show the race you will get. The card beside the championship lists Race A's next four starts, and **This week** on it Race B and C for the days to come.

**Race A is random:** every start has another circuit and car. Each pair comes up about once a day, never the same circuit or car twice in a row, and never the pair Race B or C is on that day. Most races run at 14:00, or at night on a circuit raced under lights. One start in every two hours is at another time of day; night only comes up if the car has headlights or the circuit is lit.

**Real race weekends:** when a series races at one of the game's circuits in 2027, the open races are there too, in the nearest car: Race B on the Sunday of a sprint weekend, Race C all week for an endurance race. On the other days they go round the other pairs of circuit and car, and Race B and C never share a circuit or a car on the same day.

### Qualifying

- Race B and C have qualifying, Race A doesn't. **Qualify** on a race's card puts you on track in its car and conditions with a flying start. In Race B you drive the fixed setup, in Race C your own.
- Your best clean lap is saved by itself on that race's board and counts for **every start** until its car and circuit change. The card shows your time and where it would have put you on the last grid; **Times** opens the whole board.
- Without a time you start at the back in Race B. Race C can't be entered without one.
- **Race A's grid** goes by your best lap on the normal leaderboard for that circuit and car. Its card shows that lap and your place, and **Times** opens the leaderboard. Without a lap you start behind the drivers who have one. Once you've entered, **Practise until the start** puts you on track in the race's car, and a clean lap there counts too.

### Entering

- Press **Enter** any time before the start and play whatever you like: your place is held as long as the game is open. Two races that overlap can't both be entered; **Switch** gives up one for the other.
- **Five minutes before the lights** the game asks whether you want to go to the race. On track it says so, and you pause to answer. Without an answer your place is free again, without a penalty.
- Once you're in the lobby, a **Race start** clock at the top of the screen counts down to the lights while you drive.
- Entries close **35 seconds before the start lights**, and at 24 cars or the circuit's grid places (currently 20 everywhere); a full race opens another split. Open-race grids also stop before corners: at Chang, for instance, slot 13 sits in the final hairpin, so open races cap at 12. Private rooms still use every grid slot.
- If no other human enters, you race the AI under the same rules.
- Race C asks whether you have 45 minutes before it takes you. There are no bans or waiting times for leaving any of the three: someone who leaves scores no points, and their profile shows the share of races they finish.

### Grid, start, and results

- Thirty seconds before the start lights, the grid locks and places every driver on their slot, even from the pause or main menu. Drivers line up by their time on the race's qualifying board (in Race A, on the leaderboard for its circuit and car), followed by drivers without a time in join order. If no other human joins, you race the AI field.
- On the grid, a launch tip shows your start procedure: hold the clutch and revs and release at lights out for manual starts (jump starts cost `+5 s`, or `+10 s` for a large jump), or hold throttle for assisted starts.
- Everyone spawns in the race's car on a dry track with the week's fixed assists. In Race C, a stop in your pit box also gives you fresh tyres, and the pit limiter and speeding penalties work as in a private room. There is no fuel burn.
- Start type follows the car class. GT3 and prototype races use rolling starts (the field holds in formation through the grid phase, then runs to green under the rolling-start pace limiter). All other classes use standing starts with five red lights illuminating one second apart and extinguishing after a random hold.
- Open races enforce **Protected** collisions: all cars are ghosted on lap 1, and from lap 2 onward any car that is stopped, crawling, wrong-way, off-track, or attempting to ram passes harmlessly through others. Across all online modes, cars that have crossed the finish line also become ghosts.
- If you disconnect mid-race, the client reconnects automatically; only drivers who started on the grid can rejoin an active race.
- Each car submits its finish time. Official results finalise once every car finishes or 90 seconds after the winner crosses the line (after Race C, 1.5× the winner's best lap, with a 90-second minimum, so everyone can finish their final lap).
- Results count toward your standings only when your client proves ownership of your driver name with its driver key. Finishing an open race under an unclaimed name claims it for your key, just like posting your first lap. Racing under a name held by someone else does not count for you.

### Championship

- One championship runs from Monday 00:00 UTC to the next, over all three races. Every finisher scores: in Race A 25 points for the win, then 20, 17, 15 and so on down to 1; twice that in Race B, four times in Race C.
- Your **ten best results** of the week count, so a few good evenings are enough. The top three on Monday win the championship's medals, shown as badges on the boards.
- A race with nobody else on the grid scores nothing, and neither does a car that left or was taken out.
- **Full table** on the championship card shows everyone with points and your own line.

### Safety rating

Drivers in the open races have a safety rating from 0 to 100, shown in the lobby and on their profile with a letter from A to E. It starts at 50. Only races with at least one other driver on the grid are rated: if you are alone at the start, you race the AI on your own device and your rating stays as it is. After each rated race it climbs with the distance you drive (distance close to another car counts twice), more slowly the higher it is, and falls with incidents: contact, being sent to the pits or taken out by race control, and track-limits strikes. One race moves it by 15 at most.

Under 20 you race as a ghost, which no car can touch, until your rating is back to **30** the first time and **40** every time after. While you are a ghost the rating climbs with your distance alone, and track-limits strikes cost nothing; what race control counts itself still does. The lobby and the notice at the start tell you your rating, the one you need and about how many clean races with another driver that is. Only you see that.

## Lap boards

### Browsing boards

- Open **Lap times** from the main menu or pause menu (the same boards appear on the home page).
- Each circuit and car pair has its own board. Every driver appears once with their fastest lap and metadata tags: realism (every lap since 25 December 2026 is **Full**; the V1 to V3 boards also hold **Standard** and **Casual**), assists (**Pro**, **Semi**, or **Assisted**), **Wet** (if any part of the lap was wet), and an input-device icon.
- In the game the board shows the car you are driving, and a record set in another car opens that car's board, with a switch back to yours. On the home page, pick the car. There is no board of every car.
- Use **Filters** for **No assists** or **Wet laps** (and **Full realism** on the older boards). Boards show 20 entries per page, and **Jump to me** scrolls straight to your row.
- Click **Race ghost** on any row for your loaded circuit to drive against that ghost, or **Apply setup** (on rows for your current car) to load the exact setup used.

### The hot lap's target

While you drive hot laps (a circuit on your own, outside races and Time trials), the HUD shows one lap to beat and how far off your best is. With a lap on the board for that circuit and car, it is the next place up; in first place it is your own time. Without one, or offline, it is your best lap on this device, and before your first lap the AI's. Only laps of the same kind compare: the same car, physics and realism, dry against dry and wet against wet (the board's own wet laps). Beat it and it says so, then moves to the next. It takes the lap board's read where the board is on screen. Elsewhere it makes one cached read per circuit, car and weather, and a read by name only when your lap is further down than that page, so it adds almost nothing to the database. Turn it off under **Settings > HUD > Instruments**.

### Uploading laps

- Laps qualify for upload from **Hot lap**, a room's practice, the **Time trials** and an open race's **Qualify**. Laps in races and AI qualifying are excluded.
- Any valid lap that beats your current best uploads automatically under your name (including your best weekly challenge lap). Disable automatic uploads via **Auto-upload best laps** under **Settings > Profile and data > Driver**.
- With auto-upload off, the lap summary card provides **Post online**; after a network error, it shows **Retry upload**.
- Each lap is tagged with the highest assist level active at any point on that lap, and marked **Wet** if tyres touched any wet surface.
- The server stores one best lap per driver for every combination of assists and dry or wet conditions (and realism, on the V1 to V3 boards) so filtered boards always show accurate category bests.
- Uploads and driver renames are rate-limited to 30 requests per hour per IP address.

### Lap validity and anti-cheat limits

Outside races (in hot laps, practice and Time Trials), track-limits enforcement is strict:

- **Off-track and kerb-hop probing:** Putting all four wheels outside track limits invalidates the lap immediately, with no option to give time back. A tyre is outside only once its entire tread crosses the edge; keeping part of the tread on the white line or kerb keeps the car on track. When 1–3 wheels lift briefly over a kerb or collider seam while grounded wheels sit on runoff or grass, the simulator probes straight down beneath each lifted wheel (falling back to last contact only over a collider gap) so an aggressive kerb hop does not falsely invalidate the lap.
- **Final-corner forfeit zone:** Going off-track or touching a barrier inside the final-corner zone (from `120 m` before the final turn's apex, or `450 m` before start/finish on circuits without turn markers, never extending past Sector 3; on the out-lap, the whole run from the hot-lap start) through the timing line invalidates **both the current lap and the next lap** so you cannot carry an illegal launch onto the main straight. Restarting clears the next-lap forfeit. Using **Flashback** in hot laps, practice or time trials also invalidates the current lap, and rewinding across Start/Finish or inside Sector 3 forfeits the next lap as well.
- **Course cuts:** Skipping part of the circuit triggers `"Course cut · lap deleted"`.
- **Wall contact:** Touching a barrier while moving (from `2 m/s`) deletes the lap with `"Wall contact · lap deleted"`, however lightly. Scraping or bouncing along a wall counts once, until the car has been clear of every barrier for `3 s`. The pit lane is not judged. On hill climbs, any barrier contact ends the run immediately.
- **Hill climb starts:** A run counts only from a standing start at the start spot (`6 m` before the line). Backing up behind it for a longer run-up shows `"Backed up · run won't count"`; stop at the start spot again or restart.
- **Autopilot:** Laps where autopilot was engaged at any point display locally but are never ranked.

Invalid laps display **Invalid: track limits**, **Invalid: touched a barrier** or **Invalid: no standing start** on the lap card. Before accepting an upload, the server validates that the lap starts and ends at the timing line (except hill climbs), sector times sum to total lap time, lap time matches ghost telemetry duration, speeds match distance covered without exceeding `420 km/h` or teleporting, acceleration stays within each car's physical limit (checked over every second of the lap), and the lap matches the current physics version.

> **Honest limitation:** Server checks catch casual tampering (such as attaching a faster lap time to a genuine ghost), but browser-side telemetry cannot cryptographically prove a lap was genuinely driven; a carefully fabricated payload can still pass. If you spot a cheated time, click the driver's name to open their profile and press the flag beside the lap to open a pre-filled **[Lap Issue]** report on GitHub. Drivers found cheating lose their laps and can be barred from the boards.

### Driver name and identity key

- Your first posted lap or finished open race claims your driver name with your driver key (a random code stored in your browser). Later laps under that name, ignoring case and extra spaces, require the same key.
- Without it, the board answers `"This name is taken. Sign in to the account that holds it, import your driver key under Lap Times, or race under another name"`.
- With an account, every device joined to it can post under any of its names (see [Accounts](#accounts)).
- To use your name in another browser, export the key from **Settings > Profile and data > Data > Identity key > Save** and **Load** it in the other browser (**Lap times** offers the same pair as **Export key** and **Import key**). Importing a key automatically restores the driver name and three-letter code claimed by it. Keep the file private.
- **Clear saved data**, or clearing site data in your browser, deletes the key. Save a copy first.
- Renaming (in Settings or via **Rename** on the lap card) moves your laps and race results to the new name and frees the old one. If you already had laps under the new name, the fastest of each category stays. Ghosts keep the name they were driven under.
- After six months without an upload or open race, someone else can claim the name, which removes its remaining laps. Names on an account do not lapse.

### Input icons

- Each leaderboard row shows an icon for the primary input used on that lap: keyboard, controller, wheel, or touch screen. Hover to view `"Driven with ..."` details.
- The icon reflects whichever input you actively drove with most during the lap (touch controls, bound wheel axes, keyboard or mouse steering/pedals, or controller sticks/pedals).
- Non-standard gamepads count as a wheel when **Wheel** is your active device. Older laps uploaded before input tracking display no icon.

### Physics and circuit version updates

- When a physics update meaningfully alters lap times, the physics version increments and fresh boards open. New uploads require the current version.
- Every board started again on 25 December 2026 with Physics V4, because the cars drive differently and old times can't be compared.
- Older boards remain browsable via the version picker on each board (for example, **Physics V4 (New)** alongside **Physics V3**, **Physics V2** and **Physics V1**).
- Submitting a lap from a stale tab left open across an update returns `"This lap is from an older version of the physics or the circuit. Reload the game to drive on the new one"`.
- Circuit changes (kerbs, walls, track limits, or surface grip) can reset that circuit's boards independently without bumping the global physics version; its previous board stays in the picker.
- Ghosts, personal bests, and weekly challenge entries follow the same versioning.

### Recovering unposted bests

- If the leaderboard server is unreachable, the game queues your lap and retries automatically once connectivity returns (up to 5 attempts per session, and again after a reload if the queued lap is your saved personal best). Laps rejected by the server are not retried automatically.
- Under **Lap times > Your best laps**, any local best missing from the online board shows `"Not on the online board yet"` (**Post**) or `"Not on the online board"` with the rejection reason (**Retry**), including laps set with auto-upload off or before online boards launched.

## Time trials

**Time trials** has three trials a week, all new on Monday, and the permanent Middle Gear Lap Board. Every time trial standardises track and car conditions: dry, fully rubbered-in asphalt (no marbles or rain wash-off), the car's softest dry tyre compound (soft slicks, street tyres on the Liana and Scirocco, or vintage slicks/slicks on historic cars), and minimum permitted fuel load with fuel burn off (`"Dry track · Soft tyres · Low fuel"` on most cars). Starting one (after confirming your driver name if you still have a generated one) applies these rules automatically and restores your personal assists and weather settings afterwards.

### The week's three trials

| Trial | What it is |
| :-- | :-- |
| **Race cars** | The weekly challenge as it has run since November 2026: GT3s, prototypes, touring cars and single-seaters |
| **Classics** | Classic, touring and road cars, most of them where they raced |
| **Special stage** | Hill climbs, the Nordschleife, Daytona's oval and short layouts |

- **Target times:** **Gold** is within **3 %** of the week's fastest lap, **Silver** within **5 %**, **Bronze** within **10 %**. Anyone can reach them. They move with the fastest lap and stand once the week has ended. The scale on each trial shows how many drivers are at each pace, and where you are.
- **Medals** are apart from the targets: the three fastest of each trial win them when the week ends.

- **Schedule:** Weeks run from **Monday 00:00 UTC** to the next Monday (`YYYY-Www` ISO week IDs). The race cars' calendar is written out to the week of **27 December 2027** and then goes round again.
- **Fixed rules per trial:** Every driver runs the same circuit, car, and assists. Every fourth week uses **Pro** assists; all other weeks use **Semi** assists.
- **Dual board posting:** Valid laps post to both **This week's times** (with a physics version picker) and the circuit's regular open board. Laps qualify for the weekly board only if driven under that week's rules and uploaded before the week closes; late uploads still post to the open board.
- **Fixed setup (from week 2026-W50, Monday 7 December 2026):** Everyone drives the car's default chassis setup, tyre pressures, and aero package at the week's fixed time of day (the circuit's native time on night circuits; otherwise midday, 14:00, with the clock stopped). Each run starts on the car's default electronics (brake bias, traction control, ABS, and other in-car dials), which you can adjust on track; a flying restart keeps your adjustments. Only laps driven on the full fixed setup qualify for the weekly board (others still post to the open board). Earlier weeks left garage setups open, locking only fuel load and tyre compound.

### Middle Gear Lap Board

- **Permanent benchmark:** Always active (`event: "middle-gear"`) in the **Suzuki Liana 1.6** around **Dunsfold Aerodrome**.
- **Fixed factory setup:** Locks chassis and tyre setup to the factory baseline (lowest fuel), and **Semi** assists so every driver runs an identical car.
- **`S.T.I.G.` badge:** Middle Gear never expires and awards no weekly medals. Instead, whoever holds **P1** on the current shipping physics revision wears the live **`S.T.I.G.`** badge across the boards; it transfers automatically when the record is beaten.

### Ghosts, setups, and the data logger

- **Racing ghosts:** Toggle your personal best ghost in Settings, or click **Race ghost** on any row of an open or time-trial board for your loaded circuit to load that driver's lap onto the track. You can also export and import `.json` ghost files from the lap summary card or pause menu (**Lap times**) — see [Exported lap files](TELEMETRY.md#exported-lap-files) for the JSON schema.
- **Applying setups:** Every uploaded lap embeds its car setup (minus setup name and fuel load). Click **Apply setup** on any row for your current car to load that setup into your Garage (disabled on fixed-setup trials).
- **Driver profiles:** Click any driver on a board to open their **Driver Profile** (best laps, rankings, and cross-circuit ratings).
- **Data logger:** Compare any two laps of a circuit, yours or from a board: speed and gap over distance, pedals, steering and gears, both driving lines, G forces and where each corner's time goes. Open it from the compare button on a board row (your best against that lap) or from **Lap times**. A board lap is read once when you choose it.

### Hall of Fame and driver badges

- **Weekly medals:** When a week finishes, P1, P2, and P3 earn **Gold**, **Silver**, and **Bronze** weekly medals (recorded per physics version such as Physics V1 and V2, so medals persist across physics updates).
- **`GOAT` badge:** Held dynamically by the driver(s) leading **Most decorated** (most finished-week golds, then silvers, then bronzes; requires at least one gold; shared on exact ties).
- **`Fastest Lap` record holders:** Holding P1 on a contested open board (at least **5 unique drivers** on an official circuit and shipping physics revision) awards a Fastest Lap record and ranks you in the Hall of Fame overall and by car class.
- **`S.T.I.G.` and `OG` badges:** **`S.T.I.G.`** marks the live Middle Gear P1 holder; **`OG`** marks drivers who posted a lap on Physics V1.
- **`Circuit creator` badge:** Given by hand to someone who made a circuit that is in the game. Its tooltip names the circuit or circuits. It is not the `Creator` badge, which only LibreCorsa's own maker wears.

## Public stats

LibreCorsa publishes live and 30-day aggregate statistics at [librecorsa.org/stats](https://librecorsa.org/stats). All data comes from anonymous single-dimension daily totals or public lap-board and open-race aggregates; no individual player names, accounts, IP addresses, or cross-tabulated slices are exposed.

The page covers:

- **Overview:** Live tabs on `/play` (updated every 30 seconds), all-time hours, laps, countries, and drivers on the boards, alongside 30-day totals.
- **Daily activity:** 30-day daily trends (hours, sessions, laps, countries) and average hours by day of the week.
- **Circuits & cars:** Top active circuits and cars (requiring at least **10 sessions** in the 30-day window), driving-mode shares (`practice`, `time_trial`, `ai_race`, `open_race`, `room_race`), and top 15 countries (`≥ 10` sessions).
- **How people play:** Independent 30-day hour shares by input device (`keyboard`, `controller`, `wheel`, `touch`), device class (`desktop`, `tablet`, `phone`), assists (`pro`, `semi_pro`, `assisted`), and weather (`dry`, `wet`).
- **Boards & races:** Standing lap counts, 30-day board tyre splits, recent weekly challenge participation, and scheduled open-race volume, grid size, and finish rate.

### Public JSON endpoints

Community dashboards and tools can query the same read-only JSON endpoints directly (no authentication, rate-limited per IP):

| Endpoint | Cache TTL | Query parameters | Returns |
| :-- | :-- | :-- | :-- |
| `GET /api/stats/public` | 1 hour (`3600 s`) | None *(query strings return `400`)* | Full `/stats` payload: `{ ok, days, from, to, allTime, totals, perDay, byCircuit, byCar, byMode, byCountry, extras, boards, races }` |
| `GET /api/stats` | 30 seconds | None | `{ ok, drivers, live }` (all-time verified drivers and live tabs currently on `/play`) |
| `GET /api/stats/totals` | 1 hour (`3600 s`) | None *(query strings return `400`)* | `{ ok, since, hours, laps, countries, drivers }` |
| `GET /api/stats/popular` | 6 hours (`21600 s`) | None *(query strings return `400`)* | `{ ok, days, circuits, cars }` (30-day ranked IDs with `≥ 50` sessions, most hours first, no counts) |
| `GET /api/stats/circuit` | 60 seconds | `track=<id>&vehicle=<id\|all>` (optional `physics` / `version`) | `{ ok, laps, drivers }` for one circuit and car (or all cars) |

All three aggregate endpoints (`/api/stats/public`, `/api/stats/totals`, `/api/stats/popular`) reject query strings so callers share a single edge-cached snapshot. `byCircuit`, `byCar`, and `byCountry` in `/api/stats/public` omit entries with fewer than 10 sessions in the 30-day window, and `boards`, `races`, and `extras` return `null` on self-hosted instances where those features are disabled.

## Accounts

Accounts are optional. Without one, each browser keeps its own driver key and local save as before.

### Signing in

- Sign in under **Settings > Profile and data > Account**, or on the [account page](https://librecorsa.org/account), with Discord, Google, Steam, or a passkey. **Create an account with a passkey** requires no third-party login.
- LibreCorsa stores only the ID Discord, Google, or Steam returns for you: no email, username, or picture. A passkey stores only its public key.
- Because the desktop app and iPhone home-screen web apps cannot open external sign-in pages, sign in on another device first, choose **Show a code for another device**, and enter it under **Use a code from another device**. Each code works once for 10 minutes and shows which account it will join before confirming.
- Adding a second sign-in method while signed in (such as Google alongside Discord) links it to your account. If that sign-in already belongs to another account, the two merge and keep everything from both.

### Your devices and your names

- After signing in, a device asks to join the account, bringing any names held by its driver key into the account.
- Any device on the account can then post laps and race under any of its names. Names on an account never lapse after six months.
- If a name belongs to another of your accounts, sign in to it with **Add** to merge the two accounts.
- Your account lists all sign-ins, passkeys, and devices, each with **Remove**. A removed device can no longer post under the account's names. The last remaining sign-in method cannot be removed.

### Your save

- Your account syncs one save across devices: best laps and ghosts, race history, careers, setups, liveries, last car and circuit, and personal settings (assists, profile, sessions, and music).
- Hardware-specific settings (controls, graphics, field of view, HUD, volumes, and driver key) stay local to each device.
- When both this device and the account have a save, choose **Combine** (default), **Use the cloud save**, or **Keep this device's save**. **Combine** keeps both sets of best laps (taking the faster lap on duplicates), merges race histories and saved setups, and keeps every career from either device (using the most recently played copy for the same career).

### Deleting your account

- **Delete account** removes the account, its sign-ins, passkeys, devices, and cloud save. Your names return to the driver keys that hold them and lapse after six months of inactivity as usual.
- Tick **Also remove my laps and race results from the boards** to remove your laps and badges from the boards and strip your name from race results.

## Sharing a car setup

- Open **Garage** (see [Garage and car setups](DRIVING.md#garage-and-car-setups)) and click **Share code** to copy a portable `LC1-` string for your current setup. Saved setups also have individual **Copy share code** buttons.
- Click **Import** to open **Paste share code or JSON**, paste an `LC1-` string, or click **Load .json** to import a file. Click **Export setup (.json)** to download your current setup.
- Before applying an imported setup, LibreCorsa previews its name, target car, and key changes. Choose **Apply** to load it immediately or **Save & apply** to store it in your saved list as well.
- Importing a setup built for another car displays `"Built for ..."` and clamps chassis offsets, electronics, and tyre values to your current car's valid ranges while keeping your fuel load.
- Every uploaded lap embeds its car setup (without setup name or fuel load), which is what **Apply setup** loads from the leaderboards.

## Data and privacy

See the [privacy policy](https://librecorsa.org/privacy) for full details. For online racing and leaderboards specifically:

- A posted lap stores your driver name and code, lap metadata (times, circuit, car, assists, realism, tyre, and input device), and a ghost recording. Names and laps on a board are public. The board also stores a hashed form of your driver key that cannot be reversed.
- An open race stores its result: your driver name, finish position, times, and best lap.
- For rate limiting, a hashed form of your IP address is kept for up to two hours. The database never stores raw IP addresses.
- An account stores the provider ID for each sign-in, passkey public keys, each device's self-reported label (such as `"Chrome on macOS"`), and your save, never your email or username. Delete it anytime from the account page or in-game.
- To see what is stored under your name, or to request deletion of your name, laps, and race results, email me at contact@alpyalay.org or open an issue on GitHub. Include your driver name and I'll ask you to confirm it's yours.
