# Formula Season Lab

Unofficial 2000 and 2016 season development for the upstream racing simulator.
Powered by LibreCorsa — https://librecorsa.org

The fork retains the upstream AGPL licence, additional terms and credits.
No hosted car models or audio from the original service are included in the season patch.

## Apply the season changes

Clone this fork, then from the repository root run

```sh
gzip -dc season-changes.patch.gz | git apply --3way
```

The compressed patch contains the season code and approximate circuit data with
its individual licence notices. The review patch is provided for reading the
code changes and is already included in the compressed patch. Do not apply both.

The patch was checked against the fork's initial main branch. After applying,
install the dependencies with `npm ci` and build with `npm run build -- --webpack`.
The season pages are at /season-2000 and /season-2016.

## Important limitations

This is a source patch, not a ready-to-play download. The upstream repository
does not include hosted cars or circuits. Obtain suitable licensed car assets
and complete the independent branding and asset setup before distributing or
hosting a playable build. Original hosted assets are not licensed by this fork.
