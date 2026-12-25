# City sounds

What a free-roam city is heard with (`src/lib/audio/city/`). `day`, `night`, `people` and `roll` (one steady car rolling
by) are loops, each as `.ogg` (Opus, for Chrome, Firefox and Safari 18.4 on) and `.mp3` (older Safari); `horn.wav` is a
car's horn. `thud`, `crunch` and `glass` are the three layers of a crash, each heard once from its start. The game fetches each one the first time it could be heard.

The recordings are from Freesound; their authors and licences (CC0, CC BY 4.0 and CC BY 3.0) are in
[CREDITS.md](../../../CREDITS.md) under "City sounds", and stay with the files wherever they go.

`scripts/audio/build_city_sounds.py` makes the files from the originals.
