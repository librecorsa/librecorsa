# Career saves from the build with the Formula and Sports Car ladders

`librecorsa.career` saves written by the career code with the Formula and Sports Car ladders and the Stock Cup
(`scripts/verify/fixtures/career-newer/generate.ts` on the career branch, on a fixed clock), each file exactly the text the game stores. An older build cannot read some
careers in them; its suite checks it keeps those careers unchanged through every career action it can perform.

- `formula`: a Formula career, a test day and two rounds raced
- `sports-car`: a Sports Car career, its race settings changed, one round raced
- `stock-cup`: a road career promoted from the Club Cup into the Stock Cup, one round raced there
- `mixed`: those three with an ordinary road career mid-season and a historic one in pre-season, interleaved
- `active-newer`: the career shown is the Sports Car one
- `removed-newer`: the Formula career deleted on another device while this copy still held it

Never regenerate them on a build that cannot write these careers.
