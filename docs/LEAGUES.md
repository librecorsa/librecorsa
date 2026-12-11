# Running a league

Private rooms have what a league needs on race night: a room code that stays the same every week, a password, race control by hand, and results you can keep. Everything runs in the players' browsers and on the room server that already pairs rooms, so a league costs nothing to run.

## Before race night

1. Open **Multiplayer**, then **Room code and password** under **Host a room**.
2. Pick a **Room code** of 3 to 6 letters or numbers, such as `GT3CUP`. Host under the same code every week and the league's invite link never changes: `https://librecorsa.org/play?room=LC-GT3CUP`.
3. Add a **Password** if you like. Drivers type it when they join; it isn't in the invite link, so you can post the link in public and the password in your drivers' channel.
4. Click **Host a room**, set the circuit, cars, laps or minutes, qualifying, start, rules and race control in the lobby, and share the link.

A code is free whenever nobody is hosting it. If someone else has it open, you're told so; pick another or wait.

### Car numbers and teams

In the lobby, the host presses **Number and team** beside a driver to give them a car number (up to 3 digits; `07` and `7` are different numbers) and a team. Two drivers in the room can't have the same number. The entry list is kept on the host's device by driver name, so the same driver gets the same number and team every race night, as long as the same person hosts on the same browser. Numbers show in the lobby and on the spectators' running order, and numbers and teams go into the results file, so the standings page picks up the teams by itself.

Passwords need the game's `https` address and the room server. Rooms paired by the public broker (self-hosted copies without the online backend) can't check a password, so the game refuses to open one rather than open it to anyone.

## During the race

### Race control

Turn on **Race control** in the room's rules and the stewards judge contacts, wrong-way driving, blocking, weaving, brake tests and blue flags on their own, as in the open races. In a private room their calls apply: time penalties are added at the flag, and repeat offenders are sent to the pits or removed.

### Race directors

The host is always a **race director**, with or without the stewards. In the lobby, the host can press **Make race director** beside anyone else in the room to give them the same powers; **Remove race director** takes them back. A race director can drive in the race or watch it (below).

During a race, press **Race director** beside a driver: in the lobby's driver list (open **Multiplayer** from the pause menu), or on the running order while watching.

- **+5 s**, **+10 s**, or a penalty of your own length up to 300 s, added to their race time at the flag.
- **Drive-through**, or a **10 s**, **20 s** or **30 s stop-go**: served in the pit lane within 3 laps. A stop-go means standing still in the pit lane for its seconds. Not served within 3 laps: disqualified. Still not served when they take the flag: 20 s added, plus a stop-go's seconds.
- **Warning**: shown to the driver, no penalty.
- **Back to the pits**: their car is moved to the pit lane.
- **Disqualify**: their car leaves the road for everyone and they're classified last. The game asks first, and it can't be taken back.
- **Message**: up to 80 characters, shown to that driver.
- **Rescind**: takes back one penalty from the driver's log, or all of them with **Rescind all**.

Every call reaches the drivers through the race control feed, marked as the race director's decision, and counts in the official result. The dialog lists every call for that driver and what they still have to serve. A race director who isn't the host sends their calls to the host's game, which makes them, so they reach everyone the same way.

### Flags

**Race control** (in the lobby during a race, or at the top of the screen while watching) shows a flag to the whole field:

- **Full-course yellow** at 60, 80 or 100 km/h: every car slows to the limit, no overtaking. The driver's screen shows their speed against it.
- **Virtual safety car**: every car keeps a positive delta against a slower pace, as in the AI races. A car can't bank more than 4 s of delta by crawling.
- **Red flag**: the race is stopped; cars slow to 80 km/h and go back to the pit lane.
- **Green**: ends a yellow, safety car or red flag 10 s after you call it, so nobody is caught out.
- **Chequered**: ends the race early, at the end of the leader's current lap. The result is classified on that distance.

Each car judges itself under a flag, as it judges its own jump start:

- **Speed:** 10 s to slow down (6 s for the safety car), then a car too fast for long enough takes a 5 s penalty, at most one every 10 s.
- **Overtaking:** under a full-course yellow or the safety car, a car that gets past another on the track has 15 s to give the place back. Passing a car in the pit lane or a crawling, damaged car is fine.

The car reports these to the host, which makes them race control's penalties: they show in the race control log, and a race director can rescind them. They only apply when the room's rules have penalties on; otherwise the driver gets a warning.

**Race control** also sends a message to every driver, and the host can **Restart in running order** or **Restart from the grid**: the race ends for everyone and they line up again. Use it after a red flag or a pile-up at the start.

### Pit stops

In a private room's race the pit lane works as it does against AI cars: the limiter comes on at the pit entry, the crew changes tyres and fixes damage in the car's own box (one per grid slot), and speeding in the lane is a 5 s penalty when the room's penalties are on. Open races have no pit crew.

Set **Mandatory pit stops** in the room's rules to 1 or 2 and every car has to make that many stops. A stop counts when the car stands still in the pit lane for at least 2 s and then drives out. These don't count:

- a visit that served a drive-through or a stop-go;
- standing in the pit box after **Back to the pits** or a reload: the car has to leave the pit lane first.

The host's game counts the stops for every car. Each stop not made by the flag adds 30 s to the car's time, as a race control call that a race director can rescind. With the room's penalties off, the driver gets a warning instead. A 3-lap race asks for at most 1 stop, a shorter one for none, and so does a circuit without a pit lane.

### Spectators

Up to 4 people can watch a race live without driving:

- To watch from the start, turn on **Join as a spectator** before joining a room.
- Anyone already in the room can turn on **Watch, don't drive**. They're left off the grid from the next race.
- The host can turn on **Run the race from outside, don't drive** to direct without a car. The host's browser still runs the room, so it has to stay open.

Spectators don't take a grid slot. They see the TV cameras with the running order, the race control feed, the flag, and the car they're following: its speed, gear and pedals. Click a car on the running order to follow it, or use **Auto** to follow the closest fight. Race directors who are watching get a **Race director** button on each row.

Set **Spectator delay** in the room's rules to show spectators the race 15 s, 30 s or 1 min late, so nobody watching can tell a driver what's coming. Race directors always watch live.

Spectators get the cars from the host's game, not from the room server. Each one adds to the host's upload, which is why there's a limit of 4. Nothing about a race is stored on our servers.

### Streaming the race

For a league's stream, the host of a private room can copy a **broadcast link** in the room panel: the invite link with `&broadcast=1` added. Opened in a browser, it joins the room as a spectator and shows nothing but the race, with no menus, buttons, cursor, music, notices or driving lines.

To use it in OBS:

1. Add a **Browser** source with the broadcast link as its URL, at 1920 × 1080.
2. Turn on **Control audio via OBS** to put the cars' sound on the stream.
3. If the room has a password, right-click the source, choose **Interact** and type it on the card the feed shows.

During a race the feed shows the TV cameras, following the closest fight, with the running order, the flag, race control's calls and the followed car's speed, gear and pedals. Between races it shows a card with the next race (circuit and length) and the room's state. Under that, the entry list with car numbers and teams, or qualifying times while qualifying runs. After a race, the last result and the entry list take turns every 15 s. The room code is never on screen.

The feed is a spectator: it takes one of the room's 4 spectator places and sees the race with the room's spectator delay. Like any spectator it gets the race from the host's game, and nothing about it is stored on our servers.

### If a driver's game reloads

A connection that drops and comes back by itself needs nothing: the car carries on where it is. A driver whose browser reloads or crashes can come back into the race too. They open the same invite link in the same browser tab; the room knows them and keeps their place:

- Their car comes back in its pit box, with the laps and lap times it had, its best lap and its own time penalties. It never comes back further round the lap than it had got to: if the pit box is further round, that costs the rest of the lap.
- The pit stops they made still count.
- Anything they still have to serve, such as a drive-through, is still theirs to serve, with the same laps left. Driving out of the pit box doesn't serve it: they have to come round and go through the pit lane.
- A race director stays a race director.
- While they are away the running order shows them as disconnected. They're classified as retired only if they aren't back before the result is final.

A car that already took the flag, or was disqualified or removed, can't come back: its driver watches the rest of the race instead. Coming back in a new tab or another browser is a new player, who can only watch. A spectator who comes in late gets race control's log of the race so far.

### If the host finishes first

The host keeps the official result for the room. A host who takes the flag and leaves the results screen while others are still racing steps out of the race, and the result keeps going: the other finishes, race control and the final classification all still arrive. The room's AI cars are driven by the host's game, though, so they stop once the host steps out: with AI cars in the race, stay on the results screen until they're in. A host who leaves the race before their own flag ends it for everyone. A host who doesn't want to drive should watch instead (above).

## After the race

On the results screen, press **Export**:

- **Download JSON**: the whole race in one file (below), for league sites and scripts.
- **Download CSV**: the classification with every lap time, for spreadsheets.
- **Copy for Discord**: a results table to paste into a Discord message.
- **Post to Discord**: the same table posted to your league's channel, with the JSON file attached so anyone can add it to the standings.

Export again once the result is final if cars were still running when you first pressed it. The host's file is the fullest: it is the only one with race control's incidents.

### Posting to Discord

Posting needs the channel's webhook link: in Discord, open **Server Settings**, **Integrations**, **Webhooks**, make one for the results channel and press **Copy Webhook URL**. Paste it into **Discord webhook link** once; after the first post that works, the game keeps it in that browser, and **Change** or **Forget** replace or remove it. The link stays on your machine: it isn't in the room, the results file or the championship file, and the post goes from your browser straight to Discord, not through LibreCorsa. Nobody is pinged by a post, whatever a driver is called. A forum channel gets each post as a new thread.

Anyone with the link can post to that channel, so keep it among the people who run the league, and delete the webhook in Discord if it gets out.

## Championship standings

[librecorsa.org/leagues](https://librecorsa.org/leagues) turns a season's results files into championship standings. Add each race's JSON file (the host's, once it's final) and pick the points:

- **Points for each place**: F1, F1 2019–2024 (a point for the fastest lap in the top 10), MotoGP, IndyCar (a point for pole, retired cars score their place), the top 10 or top 20 on a straight count down, or the league's own list.
- **Pole and fastest lap**: points for each. Pole goes to the best grid place among the cars that score, so a room's AI cars never take it from a driver. A disqualified car can't have the fastest lap.
- **Dropped rounds**: each driver's worst rounds are left out of their total, a missed round first.
- **AI drivers**: left out by default, and the drivers keep their places among themselves.

Equal points are split on count-back: more wins, then more second places, and so on. Teams and car numbers come from the room's entry list in the results files; the page's **Entry list** can set a driver's team itself (a team scores all its drivers' points, dropped rounds too) and joins a driver who raced under another name. A race added twice is one round, and a file that isn't the host's or isn't final is marked.

The season is kept in your browser. **Save championship file** writes it to one `librecorsa-championship/1` file, with the rounds, points and entry list in it: send it to the league and anyone can open it on the same page for the same table. **Download CSV** and **Copy for Discord** give the standings for a spreadsheet or a Discord message, and **Post to Discord** posts them through the league's webhook (above), with the championship file attached. Nothing goes to LibreCorsa's servers.

## The results file

`librecorsa-results/1` is a JSON file made in the browser. Nothing is uploaded. Readers should ignore fields they don't know; a change that breaks a reader gets a new number.

```json
{
  "format": "librecorsa-results/1",
  "generatedAt": "2026-12-08T20:00:00.000Z",
  "game": { "build": "abc1234", "physics": 9 },
  "session": {
    "type": "race",
    "kind": "room",
    "raceId": "r-123",
    "track": { "id": "spielberg", "name": "Spielberg", "lengthM": 4318 },
    "laps": 20,
    "minutes": null,
    "startType": "standing",
    "gridOrder": "qualifying",
    "carClass": "gt3",
    "collisions": "on",
    "rules": { "preset": "classic", "trackLimits": "auto", "stewards": true },
    "official": true,
    "final": true
  },
  "classification": [
    {
      "position": 1,
      "driver": { "code": "ALP", "name": "Alp", "number": "07", "team": "Northlight" },
      "car": "amg-gt3",
      "grid": 2,
      "status": "finished",
      "laps": 20,
      "timeS": 1812.5,
      "gapS": null,
      "lapsDown": 0,
      "penaltyS": 0,
      "bestLapMs": 89900,
      "lapTimesMs": [92600, 89900],
      "lapValid": [true, true]
    }
  ],
  "calls": [
    { "n": 2, "atS": 120.123, "kind": "time_penalty", "reason": "collision", "driver": "BOB", "other": "CAR", "seconds": 5 }
  ],
  "incidents": [
    {
      "n": 1,
      "atS": 118,
      "kind": "contact",
      "cars": ["BOB", "CAR"],
      "points": { "BOB": 4, "CAR": 0 },
      "calls": [{ "driver": "BOB", "kind": "time_penalty", "reason": "collision", "seconds": 5 }],
      "applied": true
    }
  ]
}
```

### `session`

| Field | Meaning |
|---|---|
| `kind` | `room` for a private room, `open` for an open race. |
| `laps`, `minutes` | A race over laps has `laps` and `minutes: null`. A timed race has `minutes`, and `laps` is the leader's lap count once the time was up. |
| `carClass`, `car` | The room's car rule; `car` only when everyone raced one model. |
| `official` | The classification is the room host's or the race server's. `false` means the exporting player's own timing, before the official result arrived. |
| `final` | No more changes: every car is in, or the classification closed 90 s after the winner. |

### `classification`

One entry per car, in finishing order.

| Field | Meaning |
|---|---|
| `driver` | `code` and `name` as raced; `ai: true` for a room's AI driver; `number` (1 to 3 digits, a string) and `team` from the room's entry list, when the host gave them. |
| `car` | The car's model id, when known. |
| `grid` | Starting place, 1 for pole. |
| `status` | `finished`, `dnf`, `dq`, or `running` (not final yet). |
| `reason` | For `dnf` and `dq`: `collision`, `wall_impact`, `suspension`, `damage`, `disconnected`, `time_limit`, `track_limits` or `race_control`. |
| `timeS` | Race time at the flag in seconds, penalties included. |
| `gapS` | Behind the winner, for cars on the lead lap. |
| `penaltyS` | Time penalties included in `timeS`. |
| `lapTimesMs` | Each lap's time in milliseconds, lap 1 first. `null` where a lap's time never reached the exporting player. |
| `lapValid` | Which laps were clean, when known (the exporting player's own laps). |

### `calls` and `incidents`

`calls` lists race control's calls, numbered in race order: `investigation`, `nfa`, `warning`, `time_penalty`, `drive_through`, `stop_go`, `served`, `cleared`, `message`, `dq`, `pits`, `removed` or `ghost`. Each has a reason: `collision`, `punt`, `contact`, `wrong_way`, `blocking`, `weaving`, `brake_test`, `incident_limit`, `blue_flag`, `fcy`, `vsc`, `red_flag` (speeding under each flag), `neutral_pass` (a place taken under a yellow or the safety car and not given back), `unserved` (a drive-through or stop-go not served in time), `mandatory_stop` (a mandatory pit stop not made by the flag), or `race_director` for a race director's own calls. Drivers are named by code. Calls can also have these fields:

- A `drive_through` or `stop_go` has `withinLaps`.
- A `served` or `cleared` call has `clears`, the number of the call it settles. A `cleared` call with no `clears` takes back all of that driver's penalties.
- A `message` has its `text`, and `all: true` when it went to every driver.

`incidents` is in the host's file only: everything the stewards looked at, the incident points they gave, what they called, and whether the call applied.
