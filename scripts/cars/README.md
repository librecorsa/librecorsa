# Sketchfab F1 Car Porter (`port_sketchfab_f1.py`)

`scripts/cars/port_sketchfab_f1.py` converts single-hierarchy Sketchfab F1 car GLB exports (`Sketchfab_model > root > GLTF_SceneRootNode > <car>_0 > Object_N`) into the node hierarchy and `CAR` root `extras` expected by LibreCorsa's generic ported-car rig (`src/lib/ported-car-model.ts`).

## Usage

Run with `uv` (using cached `numpy` and `Pillow`, without modifying any project virtualenv):

```bash
uv run --python 3.14 --no-project --with numpy --with scipy --with opencv-python-headless --with pillow \
  python -P scripts/cars/port_sketchfab_f1.py \
  path/to/<id>.glb \
  public/cars/<id>/model/<id>.glb
```

### Optional CLI Flags

- `--car <id>`: Explicitly select a car preset (`sf26`, `w17`, `rb22`, `sf71h`, `rb8`, `r25`, `f2004`). By default, inferred from the destination/source filename stem, with an automatic material-name/geometry fallback for unknown models.
- `--scale <factor>` / `--wheelbase <metres>`: Uniformly scale the model by a constant factor or to match a target wheelbase in metres.
- `--max-tex <px>` / `--small-tex <px>`: Maximum texture dimension for primary livery/body textures (default `2048`) and secondary/part textures (default `1024`).
- `--jpeg-quality <1-100>`: JPEG quality for opaque textures (default `92`).
- `--tyre-mats ...` / `--rim-mats ...` / `--steer-mats ...`: Override material name lists for tyres, rims, or steering wheel extraction.
- `--steer-box XMIN XMAX YMIN YMAX ZMIN ZMAX`: Override the 3D bounding box (in metres) used to isolate steering wheel connected components.
- `--no-steer`: Keep the steering wheel inside `BODY` instead of splitting a `STEER` pivot node.

## Output Layout

- **Axes & Scale**: Real-world metres, `+X` car-left, `+Y` up, `+Z` forward, lowest tyre contact at `y = 0`, symmetric wheel X centres.
- **Hierarchy**:
  - `CAR` (root node with `extras`: `wheelCentres`, `tyreRadius`, `tyreHalfWidth`, `wheelbaseM`, `steerBase`, `cameras`, `source`)
    - `BODY` (static chassis, aero, cockpit, suspension, and brake calipers merged by material)
    - `STEER` (steering wheel pivot positioned at the steering hub centre, rotating around local `Z`)
    - `WHEEL_RF`, `WHEEL_LF`, `WHEEL_RR`, `WHEEL_LR` (hub pivots at each tyre's tread centre)
      - `WHEEL_xx_RIM` (rotating wheel rim, spokes, hub, and brake disc)
      - `WHEEL_xx_TYRE` (single-primitive tyre mesh for `installTyreDeformation`)

# 2026 Prototype body (`port_qvist_f1.mjs`)

`port_qvist_f1.mjs` builds the 2026 Prototype's body, `public/cars/f12026/model/f12026.glb`, from Qvist Designs'
"F1 2026 concept (polygon model)" (CC BY 4.0, [qvistdesigns.framer.website](https://qvistdesigns.framer.website/); its GLB is not in the
repository), in the layout
`src/lib/lc26-car-model.ts` reads:

```bash
node --max-old-space-size=12288 scripts/cars/port_qvist_f1.mjs path/to/f1_2026_concept_polygon_model.glb
```

- **Source**: one CAD shell in eleven export chunks, no UVs, one grey material. Pieces are found by shared vertex
  positions: four wheels (split into rim and tyre at 0.25 m from the axle), two mirror glasses, the exhaust, and one
  welded body.
- **Frame**: metres, +X left, +Y up, +Z forward, tyres on y = 0, the front axle at z = 1.5045 (where the AM26 had it,
  so its cameras carry over unchanged). Wheelbase 3.400 m, the LC26 physics' own.
- **Flaps**: the two upper elements of each wing are cut out of the body (between the endplates; the front ones as left
  and right halves), both cut ends capped, each hinged on a line fitted through its leading edge, with
  `aeroClosed` / `aeroOpen` extras (16 degrees rear, 10 front, trailing edge down).
- **Paint**: zones by position (`zoneOf`): `EXT_PAINT_PRIMARY` / `_SECONDARY` / `_ACCENT` take the livery's colours,
  `EXT_carbon` the procedural weave, `EXT_clearled_security` (the crash structure's rear face) the rain light. Triangles
  are cut along the zone lines first so the edges are clean; each zone is simplified with its borders kept.
- **From the AM26** (`scripts/cars/sources/am26-steering-wheel.glb`, `--steer-from`): `STEER_BASE` (steering wheel,
  shift lights, display) and the root's `cameras`. That file is DeX's AM26 (CC BY 4.0, the car's previous body) cut
  down to its `LC26` root (with its `cameras` and `steerBase` extras) and `STEER_BASE` subtree, 1 MB instead of 16. The root's `helmet.pos` places the game's own helmet.

# Assetto Corsa Car Porter (`port_ac_car.py`)

`scripts/cars/port_ac_car.py` converts an Assetto Corsa car (its main `.kn5` plus one skin) into the same `CAR` / `BODY` / `STEER` / `WHEEL_xx` layout. Each car has a preset in `PRESETS`: its material table, the nodes and materials it leaves out, the skin files that override the kn5's, how its tyre meshes and spinning parts are named, and its windscreen. The Suzuki Liana 1.6 (`liana`) and the MTRacing 496R (`mtr-496r`) have hand-written material tables; gregsediting's Nissans (`nissan-r33-jgtc`, `nissan-r32-jtcc`) and Pfalzdriver's BMW M1 Procar (`bmw-m1-procar`), Volkswagen Scirocco GTX 16V (`vw-scirocco-gtx`) and Porsche 934 Turbo RSR (`porsche-934-rsr`) are `auto` presets (below); vityaz's BMW M6 GT3 (`bmw-m6-gt3`) has no preset at all and takes the automatic one the porter works out from the car (`auto_preset`), plus its `AUTO_EXTRAS` (shift lights a script drives, which `digital_instruments.ini` doesn't list); iballobar13's Mazda MX-5 NE GT4 (`mx5-gt4`) takes the automatic one too, plus its `AUTO_EXTRAS` (the rear wing posed at its setup default, which no clip sets), PedroW.C's Global Mazda MX-5 Cup (`mx5-cup`) the automatic one plus its `AUTO_EXTRAS` (the number plate left out with the broken glass), and so does iballobar13's Audi R8 Hypercar (`audi-r8-hit`: its rear wing posed at its setup default, the Low Drag kit's parts left out), and Yezhrod's Nissan GT-R NISMO GT1 (`nissan-gtr-gt1`: a livery's own `txMaps` marks no chrome, `maps_alpha_no_metal`); Yezhrod's Oreca 07 (`oreca-07`) takes it with a `skin_ids` entry (the one livery folder whose name isn't ASCII keeps its umlaut, `Mühlner` → `muehlner`); Exzzeria's Pagani Zonda C12R (`zonda-c12r`), iballobar13's Chevrolet Copa Montana (`copa-montana`) and Ligier JS P4 (`ligier-jsp4`) and Yezhrod's Vanwall Vandervell 680 (`vanwall-680`), Porsche 911 RSR (`porsche-911-rsr`) and Ferrari 488 GTE Evo (`ferrari-488-gte`) take the automatic one alone, and iballobar13's ETSEIB Motorsport CAT04 (`cat04`) the automatic one with `skin_flats`; Yezhrod's Aston Martin V8 Vantage GTE (`aston-vantage-gte`) takes the automatic one plus its `AUTO_EXTRAS` (its 2017 #97 livery by default, the low-detail cockpit, the belts-on node and the add-on inner windscreen layer left out). Virtua Simulazioni's Formula Renault 3.5 2014 (`fr35-2014`) takes the automatic one alone, and their McLaren MP4-13 (`mclaren-mp4-13`) the automatic one plus its `AUTO_EXTRAS` (the display plaque beside the car left out); A3DR's Lamborghini Diablo SE30 Jota (`lamborghini-diablo-se30-jota`) takes the automatic one plus its `AUTO_EXTRAS` (the low-detail cockpit, the belts-on node and the rear number plate left out), its pop-up headlamps raised by the headlights' own animation. The kn5 reader, the hierarchy split and the paint bake are generic AC.

```bash
uv run --python 3.14 --no-project --with numpy --with pillow \
  python -P scripts/cars/port_ac_car.py \
  path/to/suzuki_liana \
  public/cars/liana/model/liana.glb --skin light_blue
uv run --python 3.14 --no-project --with numpy --with pillow \
  python -P scripts/cars/port_ac_car.py \
  path/to/mt_mtr_496r \
  public/cars/mtr-496r/model/mtr-496r.glb
```

Flags: `--car <preset>` (default: by the car folder's name), `--skins-out <folder>` (also every skin's livery files, the preset's `skin_maps`, into `<folder>/<skin>/` with a `skins.json` listing them: the 496R's go to `public/cars/mtr-496r/skins`), `--skin <folder>` (skin whose maps override the kn5's, default the preset's: `light_blue`, `04_mtrgreen_metallic`), `--kn5 <file>` (default `<folder name>.kn5`), `--max-tex` / `--small-tex` / `--normal-tex` (size caps: 2048 paint, 1024 other colour maps, 512 normal maps), `--jpeg-quality` (default 88).

- **Axes**: the kn5 frame is already the rig's (+X left, +Y up, +Z forward, counter-clockwise faces); the porter only lifts the lowest tyre point to `y = 0` and centres X on the wheels. car.ini's `GRAPHICS_OFFSET` is not applied (the rig aligns by wheel centres).
- **Parts**: meshes under `WHEEL_xx` are the wheel (the tyre, `object__90*` on the Liana and `g_Tyre_*` on the 496R, one primitive; everything else `WHEEL_xx_RIM`, joined by the 496R's `DISC_xx` brake discs), under `STEER_HR` the steering wheel (its node frame becomes `STEER`), the rest `BODY`, one mesh per material. The blurred rims (`RIM_BLUR_*`) are kept as each wheel's `WHEEL_xx_RIMBLUR` (with `extras.hides`, the rim materials the mod swaps them for), which the game shows at speed (`src/lib/render/wheel-blur.ts`; `--no-rim-blur` leaves them out); `scripts/cars/splice-rim-blur.mjs <served.glb> <fresh port.glb> <out.glb>` adds just them to a car already served. LODs, damage and dirt maps are dropped, and each preset's own list (the Liana's shift-light quads, the 496R's fastened belts and inner windscreen).
- **Paint**: `ksPerPixelMultiMap` materials are baked to one opaque colour texture as AC shades them, `diffuse * (detail * (1 - diffuse.a) + diffuse.a)` in gamma space, with the skin's `MAT_plancia.dds` as the body's detail: the paint takes the skin colour, badges (alpha 1) keep their own. The 496R's paint is its skin's `skin.dds` under the same mask with the flake map as its mean colour (`bakemean:`); its carbon takes the material's detail weave, its UVs scaled by `detailUVMultiplier`.
- **Wheel dash**: a preset's `steer_nodes` (the 496R's screen `GEO_LCD` and its `RPM_*` shift lights) stay nodes of their own under `STEER`; the screen's material becomes `INT_DISPLAY`, which the game draws its live display on, and the CAR node's `revLeds` extras give each light's rpm and colour from the car's `digital_instruments.ini` (`src/lib/render/ported-wheel-dash.ts`).
- **Liveries**: the GLB's `skinMaps` extras name the materials a livery repaints and the file each takes from a skin's folder; the rig swaps them in for the livery a player picks (`CarDefinition.skins`).
- **Cameras**: the cockpit eye from car.ini `DRIVEREYES` (read from `data/` or `data.acd`); dash, bumper and roof cameras placed from the geometry.

## Automatic materials (`auto` presets)

An `auto` preset names only its paint material(s), its tyre materials (`tyre_materials`: several kn5 materials on one
tyre, such as a tread and a sidewall, become one primitive in the first's), what it leaves out and the textures a
livery replaces (`skin_textures`); every other material comes from its AC shader values (`auto_spec`):

- **Colour**: the diffuse map, or its flat colour; a multimap's detail baked over it as AC shades it (`bake:` on the same
  UVs, `bakemean:` when the detail tiles finer), or the detail texture itself tinted by a flat diffuse (carbon weave). The
  colour is dimmed by `ksDiffuse` against AC's usual ~0.4, since modders darken a grey map that way.
- **Finish**: roughness from `ksSpecularEXP` (snapped to steps), metal when `fresnelC` is high, or `fresnelMaxLevel` is
  high on a part named or textured as metal; BLEND / MASK from the material's blend flag and alpha-tested shaders.
- **Names**: the GLB material is named by its class and a number (`paint_059`, `glass_069`, `metal_002`, `part_012`), so
  the game's material clean-up (`src/lib/render/ported-car-materials.ts`) classes it right; its kn5 names are in its
  extras. Kn5 materials that come out the same share one glTF material.
- **Palettes**: flat-coloured opaque parts with no map share one material per class and finish, drawn from a small
  palette texture (8 px cells, unfiltered) with each part's UVs on its colour's cell.
- **Paint atlas**: another part drawn from the paint's own atlas (a banner, a weatherstrip) takes the paint's texture.
- **Tyre atlas**: a tyre's tread and sidewall materials become one picture, each in a band of its own
  (`merge_tyre_textures`). A tread that repeats round the tyre has its repeats drawn into its band
  (`tile_tyre_textures`), its normals bent to keep their strength, and a livery that brings its own tyres gets the whole
  picture as `tyre_atlas.jpg`. `npx tsx scripts/verify/verify-tyre-textures.ts` checks the models for a tyre material
  nothing draws and for a tread drawn from the sidewall's lettering.
- **Recoloured plain parts** (`skin_flats`, in a car's `AUTO_EXTRAS`): a flat map a livery replaces stays a small
  texture, baked as AC shades it, so the livery's file can swap it (the CAT04's CAT01 livery turns its orange hubs black
  and its rims white). Without it such a part is one palette colour, which no livery file reaches.
- **Coverage masks** (`maps_alpha_coverage`, in a car's `AUTO_EXTRAS`): the car's txMaps alpha is 1 on the UV islands and
  0 between them, which marks no chrome. Read as chrome (`metal_mask`), a small bake smears the edges onto the body as
  white streaks (the CAT04's black livery) and turns dark rims silver, and a 16 px paint is baked at the map's full size
  (the MX-5's body at 1292x2048). On for iballobar13's four cars, whose txMaps alphas are 0 or 1 and nothing between,
  but for the Copa Montana's grille badge: a graded alpha still marks chrome (the badge's txMaps is its icon).
- **Detail tiles that only repeat the paint** (`shares_paint`, in a car's `AUTO_EXTRAS`): materials named there are
  not moved onto the paint's atlas by the paint-atlas rule and keep their own entry in `paint`'s livery file (the Legends
  coupe's `maali_metalli` bumpers).
- **Dense meshes nobody sees up close** (`simplify_nodes`, in a car's `AUTO_EXTRAS`): node name → cell size in metres;
  the node's subtree is simplified by vertex clustering (the Legends coupe's engine under its bonnet and its lamp).
- **No chrome in a txMaps** (`maps_alpha_no_metal`, in a car's `AUTO_EXTRAS`): the txMaps textures it names mark no
  chrome, graded or not. The GT-R GT1's two Sumo Power liveries bring their own `Car_Body_Map.dds`, its alpha in steps
  of 0.15, 0.5 and 0.76, which baked their black rear pale lilac; the mod's previews show it black. The car's other
  txMaps (its cockpit's, its small parts') still mark their metal.

A damage shader's normal map (`ksPerPixelMultiMap_damage_dirt` with a `DAMAGE` texture in `txNormal`) is the car's dents,
which AC fades in with damage: it is left out, so the paint is smooth.

With `--skins-out`, every skin folder becomes a livery (`export_auto_skins`), its id (and folder) the skin folder's name in
lower case with each run of other characters as one `_` (`Mars Red` → `mars_red`); a preset's `skin_ids` names a folder
that doesn't come out right (the M1's `1980_Procar_M?ller_66`, whose umlaut its archive lost): each colour map made from a `skin_textures`
texture is a livery file, written only for the skins whose textures differ from the default skin's (the one the GLB is
painted in), and `skins.json` lists each skin's `files`. `src/lib/cars/classic-skins.ts` copies those lists into the
registry (`CarSkin.files`); the rig keeps the model's own texture for any file a skin doesn't list. Skin textures match
the kn5's regardless of case, as AC does.

## Livery parts and animation poses

Some mods change parts as well as paint per skin (a skin's `ext_config.ini` `[MODEL_REPLACEMENT_*]` hides kn5 nodes and
inserts `extension/*.kn5` files), or keep parts that the setup's wing animations scale out of sight. A skin's ACTIVE
sections count together (one may only hide nodes, another only insert a model); a node filter's `?` stands for any run of
characters (`lumirank?`); an inserted kn5 is looked for in the skin's folder, then the car's `extension/`, and goes in
the node `INSERT_IN` names or beside the one `INSERT_AFTER` names. The M6 GT3's two skins each swap their own set of
dash and lighting parts this way, so neither is the `base` set (the kn5 as it is, which a car with no livery shows). A
preset can say:

- `parts`: kn5 node → part name; the node's subtree becomes a node of its own, `PART_<name>` under `BODY` (one mesh per
  material), instead of joining the body's per-material meshes;
- `extra_kn5`: `(file in extension/, part name)` pairs; those kn5s are read in the car's frame and become parts too (a
  material with the car's own name and maps is the car's; one that differs is added as `<name>~<file stem>`);
- `part_variants`: part → the variants whose liveries show it; `skin_variants`: skin folder → its variant (else
  `base`). The CAR node's `partVariants` extras map each `PART_` node to its variants, `skins.json` gives each skin's
  `variant`, and the rig (`ported-car-model.ts`) shows a part only for a livery of one of its variants
  (`CarSkin.variant`). The first livery must wear the base parts;
- `part_poses`: kn5 node → `(file in animations/, frame)`: the node (and its subtree) placed where that frame of the
  `.ksanim` has it, for a part the animation scales into view (the Chaparral 2D 1967's Sebring spoiler and canards).

```bash
# the Chaparral 2Ds: the public mod's folder with NPanic's unencrypted kn5 in it (the folder name keys data.acd)
uv run ... port_ac_car.py <...>/wsc_legends_chaparral_2d_66 public/cars/chaparral-2d/model/chaparral-2d.glb \
  --kn5 chaparral_2d.kn5 --skins-out public/cars/chaparral-2d/skins
uv run ... port_ac_car.py <...>/wsc_legends_chaparral_2d_67 public/cars/chaparral-2d-67/model/chaparral-2d-67.glb \
  --kn5 chaparral_2d_67.kn5 --skins-out public/cars/chaparral-2d-67/skins
```

```bash
# the M6 GT3: no preset; its kn5 isn't named after its folder
uv run ... port_ac_car.py <...>/bm_bmw_m6_gt3 public/cars/bmw-m6-gt3/model/bmw-m6-gt3.glb \
  --kn5 m6_gt3.kn5 --skins-out public/cars/bmw-m6-gt3/skins
```

```bash
# the MX-5 GT4: the automatic preset with part_poses (its rear wing) and maps_alpha_coverage; its kn5 is named after
# its folder
uv run ... port_ac_car.py <...>/ib13_mazda_mx5_ne_gt4 public/cars/mx5-gt4/model/mx5-gt4.glb \
  --skins-out public/cars/mx5-gt4/skins
```

```bash
# the MX-5 Cup: the automatic preset with skip_materials (its number plate); sixteen of its seventeen skins
uv run ... port_ac_car.py <...>/ks_mazda_mx5_cup_pwc public/cars/mx5-cup/model/mx5-cup.glb \
  --skins-out public/cars/mx5-cup/skins --skins-only 00_official,01_cup_07,...,15_speedsource_71
```

```bash
# the Zonda C12R: no preset; its kn5 is mesh.kn5
uv run ... port_ac_car.py <...>/exzzeria_pagani_zonda_c12r public/cars/zonda-c12r/model/zonda-c12r.glb \
  --kn5 mesh.kn5 --skins-out public/cars/zonda-c12r/skins
```

```bash
# the Copa Montana: the automatic preset with maps_alpha_coverage; its kn5 is named after its folder
uv run ... port_ac_car.py <...>/ib13_copa_montana public/cars/copa-montana/model/copa-montana.glb \
  --skins-out public/cars/copa-montana/skins
# the Euro NASCAR: the automatic preset, one run per body (its kn5 is euronascar<body>.kn5, the Chevrolet's
# euronascar.kn5); its AUTO_EXTRAS name each livery by body and number, all into the one entry's skins folder
uv run ... port_ac_car.py <...>/pg_euronascar public/cars/euronascar/model/euronascar.glb \
  --kn5 euronascar.kn5 --skins-out public/cars/euronascar/skins
uv run ... port_ac_car.py <...>/pg_euronascarford public/cars/euronascar/model/euronascar-ford.glb \
  --kn5 euronascarford.kn5 --skins-out public/cars/euronascar/skins
uv run ... port_ac_car.py <...>/pg_euronascarfj public/cars/euronascar/model/euronascar-fj.glb \
  --kn5 euronascarfj.kn5 --skins-out public/cars/euronascar/skins
uv run ... port_ac_car.py <...>/pg_euronascarshadow public/cars/euronascar/model/euronascar-shadow.glb \
  --kn5 euronascarshadow.kn5 --skins-out public/cars/euronascar/skins
# the Ligier JS P4: the automatic preset with maps_alpha_coverage
uv run ... port_ac_car.py <...>/ib13_ligier_jsp4 public/cars/ligier-jsp4/model/ligier-jsp4.glb \
  --skins-out public/cars/ligier-jsp4/skins
# the Audi R8 Hypercar: the automatic preset with its AUTO_EXTRAS (the rear wing at its default angle, the Low Drag
# kit's wing and the brake-duct blanks left out, maps_alpha_coverage)
uv run ... port_ac_car.py <...>/audi_r8_hit public/cars/audi-r8-hit/model/audi-r8-hit.glb \
  --skins-out public/cars/audi-r8-hit/skins
# the Oreca 07 (the pack's 2022 car; its kn5 is oreca07-2022.kn5): the automatic preset with its AUTO_EXTRAS (a
# skin_ids entry for its one livery folder whose name isn't ASCII), all 70 skins as liveries
uv run ... port_ac_car.py <...>/yzd_oreca_07_2022 public/cars/oreca-07/model/oreca-07.glb \
  --skins-out public/cars/oreca-07/skins
# the Vanwall Vandervell 680: the automatic preset alone (the driver its data names is not in the mod: none is ported)
uv run ... port_ac_car.py <...>/yzd_vanwall_vandervell_680 public/cars/vanwall-680/model/vanwall-680.glb \
  --skins-out public/cars/vanwall-680/skins
# the Aston Martin V8 Vantage GTE: the automatic preset with its AUTO_EXTRAS; --skins-only takes its 13 liveries and
# leaves out the mod's "generated" placeholder skin
uv run ... port_ac_car.py <...>/Yzd_Aston_Martin_V8_Vantage_GTE public/cars/aston-vantage-gte/model/aston-vantage-gte.glb \
  --skins-out public/cars/aston-vantage-gte/skins --skins-only 97_AMR_2017,95_AMR_2017,98_AMR_2017,98_AMR_2018,98_AMR_2019,2016_WEC_Aston_Martin_Racing_97_Nurburgring,95_AMR,97_AMR,98_AMR_AM,90_CU_AM,92_AutemoRacing,99_BEECH_AM,ShowCar
# the 911 RSR: the automatic preset alone; its Le Mans liveries take their own body parts from their skin folders
uv run ... port_ac_car.py <...>/yzd_porsche_911_rsr_gte_2018 public/cars/porsche-911-rsr/model/porsche-911-rsr.glb \
  --skins-out public/cars/porsche-911-rsr/skins
# the Ferrari 488 GTE Evo: the automatic preset alone; --kn5 picks the main model over its LODs, and the pack's Le Mans
# version (a folder of its own) is left alone
uv run ... port_ac_car.py <...>/yzd_ferrari_488_gte_evo public/cars/ferrari-488-gte/model/ferrari-488-gte.glb \
  --kn5 ferrari_488_gte.kn5 --skins-out public/cars/ferrari-488-gte/skins
# the Nissan GT-R NISMO GT1: the automatic preset with its AUTO_EXTRAS (the Sumo Power liveries' Car_Body_Map.dds
# alpha read as no chrome); --kn5 names the car's kn5 beside its collider.kn5. The pack's 2009, 2011 and endurance cars
# are left alone
uv run ... port_ac_car.py <...>/Yzd_Nissan_GTR_R35_GT1 public/cars/nissan-gtr-gt1/model/nissan-gtr-gt1-r2.glb \
  --kn5 nissan_gtr_gt1.kn5 --skins-out public/cars/nissan-gtr-gt1/skins
# the McLaren MP4-13: the automatic preset with its AUTO_EXTRAS (the display plaque and its shadow on the ground left
# out), with the liveries that carry no tobacco sponsor (two small logos still on them are painted out of the glb's and
# the skins' paint afterwards)
uv run ... port_ac_car.py <...>/vsf1_mclaren-mp413 public/cars/mclaren-mp4-13/model/mclaren-mp4-13.glb \
  --skin 1998_hakkinen_nt --skins-out public/cars/mclaren-mp4-13/skins \
  --skins-only 1998_hakkinen_nt,1998_coulthard_nt,test_1998_coulthard,test_1998_hakkinen,virtua_simulazioni
# the Formula Renault 3.5 2014: the automatic preset alone on the medium-downforce car (the other two packages' cars
# share its kn5)
uv run ... port_ac_car.py <...>/vsfr-formularenault35_2014_mdf public/cars/fr35-2014/model/fr35-2014.glb \
  --skins-out public/cars/fr35-2014/skins
# the CAT04: the automatic preset with skin_flats (its CAT01 livery recolours plain parts) and maps_alpha_coverage; its
# spare _BKP kn5 is left alone, and so are the two skin folders that repeat these liveries with another driver's suit
uv run ... port_ac_car.py <...>/etseibmotorsport_cat04 public/cars/cat04/model/cat04.glb \
  --skins-out public/cars/cat04/skins \
  --skins-only 54_black_cat04_etseibmotorsport,54_racing_cat04_etseibmotorsport,57_cat01_etseibmotorsport
# the Diablo SE30 Jota (its kn5 isn't named after its folder): the automatic preset with its AUTO_EXTRAS, all nine
# skins as liveries
uv run ... port_ac_car.py <...>/a3dr_lambo_diablo_se30_jota public/cars/lamborghini-diablo-se30-jota/model/lamborghini-diablo-se30-jota.glb \
  --kn5 lambo_diablo_se30.kn5 --skins-out public/cars/lamborghini-diablo-se30-jota/skins
```

```bash
# David125_ITA's Legends coupe: the automatic preset with its AUTO_EXTRAS (paint, the engine and lamp simplified);
# all 78 liveries
uv run ... port_ac_car.py <...>/legends_cars_2026 public/cars/legends-car/model/legends-car.glb \
  --skins-out public/cars/legends-car/skins
```

```bash
# the 934's kn5 isn't named after its folder
uv run --python 3.14 --no-project --with numpy --with pillow python -P scripts/cars/port_ac_car.py \
  <...>/pfa_porsche_934t_rsr_rr public/cars/porsche-934-rsr/model/porsche-934-rsr.glb \
  --kn5 porsche_934_turbo_rsr.kn5 --skins-out public/cars/porsche-934-rsr/skins
```

```bash
uv run --python 3.14 --no-project --with numpy --with pillow python -P scripts/cars/port_ac_car.py \
  <...>/content/cars/nissan_r32_jtcc public/cars/nissan-r32-jtcc/model/nissan-r32-jtcc.glb \
  --skins-out public/cars/nissan-r32-jtcc/skins
# the R33's kn5 isn't named after its folder; its skins/ was merged with the mod's 1997skins.zip (23_pennzoil as
# 23_pennzoil_97)
uv run ... port_ac_car.py <...>/nissan_skyline_bcnr33_jgtc public/cars/nissan-r33-jgtc/model/nissan-r33-jgtc.glb \
  --kn5 Nissan_r33_JGTC.kn5 --skins-out public/cars/nissan-r33-jgtc/skins
```

# Physics from a mod's data (`mod-physics-import.ts`, `verify-mod-parity.ts`)

`port_ac_car.py` ports a car's meshes. Its physics is a `*Config.ts` written by hand from the mod's data files, and two
scripts keep that honest:

```bash
# Draft the part of a config the data states (car folder with data/ or data.acd, or an unpacked data folder)
npx tsx scripts/cars/mod-physics-import.ts <folder> > /tmp/NewCarConfig.draft.ts

# Check every value a config takes from its data against the files, and list the keys it leaves uncarried
npx tsx scripts/verify/verify-mod-parity.ts [--unread]
```

The draft carries each value converted to this sim's units and tagged with its file and key; what the data does not
state is marked `TODO`. The parity suite reads the data folders from the local reference kit (`REALISM_REF`, default
`../_realism-ref/mods/<id>`) and skips a car whose folder is absent. A new car gets a section there.

