# Career saves of version 1

Real `librecorsa.career` saves, written by the career code on `main` at e26910aae (before the Formula and Sports Car
ladders), each file exactly the text the game stores. `expect.json` is what that code made of them: the standings, the
next round's plan, and the rest of the season raced on (round scores, the season's end, the series it opens).

`scripts/verify/verify-career.ts` loads them with the current code and checks they read back byte for byte, combine
across devices, mean the same and race on to the same results. Never regenerate them with newer code: they stand for
saves players already have.

- `preseason`: a first season in pre-season, its settings changed, every starting series open
- `midseason`: two rounds raced, test days kept, the third round started and left without a result
- `choosing`: two seasons won, the series after the Touring Cup still to pick
- `complete`: the historic ladder won to the top
- `over`: three seasons missed in the Procar Series
- `scirocco-club-cup`: a Scirocco career from before the Coupé Cup, its first season recorded in the Club Cup
- `several`: the first five in one save, with a career deleted on another device
