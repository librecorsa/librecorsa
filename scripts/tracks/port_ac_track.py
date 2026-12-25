"""
Assetto Corsa circuit mod (KN5 + AI + INI data) → LibreCorsa track
(public/tracks/<id>/track_data.json + public/tracks/<id>/<id>.glb).

    python -P scripts/tracks/port_ac_track.py <id|id,id|all> [--src DIR] [--no-glb] [--no-line-opt | --light-lines] [--no-compress]
                                              [--extras-only] [--no-register] [--max-tex 1024]
    python -P scripts/tracks/port_ac_track.py <new id> --src DIR [--layout NAME] [--settings overrides.json]
                                              [--entry-only FILE] ...

Reads the KN5 models listed in the layout's models_*.ini, the binary AI lanes (fast_lane.ai and pit_lane.ai),
and the INI metadata (sections.ini, surfaces.ini, drs_zones.ini, cameras*.ini, groove.ini, crew.ini, lighting.ini),
builds the simulator track_data.json and GLB (with Track_Collider_* and Track_Surface_* physics nodes), runs the
lap-time racing-line optimiser for both F1 (`ro`) and GT3 (`roGt3`), and meshopt-compresses the GLB.

Each circuit's settings are in AC_TRACKS below. `folder` is the mod's track folder (the one holding models*.ini,
data/ and the layouts), found by the first of: --src DIR (porting a single folder), scripts/tracks/sources.local.json
({"<folder or id>": "<path>"}, git-ignored), or $LIBRECORSA_AC_TRACKS/<folder> (e.g. Assetto Corsa's content/tracks).
A mod with no entry here is converted under an id of its own from its folder (--src): its settings are read from the
mod itself (ac_mod_entry.py), with --settings merged over them. See docs/PORTING-TRACKS.md.
"""
import argparse
import configparser
import errno
import gc
import glob
import hashlib
import io
import json
import math
import os
import re
import struct
import subprocess
import sys
import types
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
LOCAL_SOURCES = os.path.join(HERE, 'sources.local.json')
# The sibling modules (build_track, centreline, surface) import from here, also under `python -P`
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import cv2  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
from scipy import ndimage  # noqa: E402
from scipy.spatial import cKDTree  # noqa: E402

import ac_mod_entry  # noqa: E402
import ac_mod_lane  # noqa: E402
import build_track as bt  # noqa: E402
import centreline as cl  # noqa: E402
import surface as srf  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
# Texture cap of the shipped (phone and desktop) build; `--max-tex 4096` for a desktop 4K build of the textures, whose
# images scripts/tracks/hires_track_textures.py grafts into the live model instead of shipping a re-port
MAX_TEX = 1024

MAT_ROAD = 0
MAT_KERB = 1
MAT_RUNOFF = 2
MAT_GRAVEL = 3
MAT_GRASS = 4

PHYS_COLOURS = {
    MAT_ROAD: np.array([80.0, 80.0, 80.0], np.float32),
    MAT_KERB: np.array([200.0, 30.0, 30.0], np.float32),
    MAT_RUNOFF: np.array([110.0, 110.0, 110.0], np.float32),
    MAT_GRAVEL: np.array([190.0, 165.0, 120.0], np.float32),
    MAT_GRASS: np.array([60.0, 130.0, 50.0], np.float32),
}

# Red Bull Ring props drawn with Assetto Corsa's own textures, left out (`hideTextures`): the pit wall panels with the
# Assetto Corsa logo, the marshals, the pit crew and pit props, and three prop atlases from Kunos's Monza, Magione and
# Silverstone. scripts/tracks/strip-track-props.mjs takes the same props out of built GLBs.
SPIELBERG_AC_TEXTURES = r'^(ac_crew|misc|misc1|misc_silver_2|commissario_NEW|DRIVER_Suit2|driver_face|props_pitlane)\.dds$'

# Korea's track edge past the ends of two kerbs (Turn 1 and the Turn 4 hairpin) is a line painted on wider asphalt
KOREA_PAINTED_EDGES = (
    ((966.5, 599.9), (974.9, 602.8), (982.9, 605.7), (986.5, 607.1),
     (989.0, 608.5), (992.5, 609.4), (996.6, 610.2), (1000.7, 610.7), (1004.7, 610.7), (1007.9, 610.5),
     (1010.8, 609.7), (1013.5, 608.4), (1016.3, 606.5), (1018.5, 604.3), (1020.5, 601.3)),
    ((827.6, -340.9), (834.8, -341.2), (842.0, -341.5), (847.2, -341.7),
     (851.6, -341.7), (855.6, -342.2), (860.3, -343.2), (866.2, -344.6), (871.1, -347.1), (874.4, -349.8),
     (877.5, -353.3), (879.6, -356.7), (881.2, -360.8), (883.0, -366.6), (883.6, -370.7)),
)

# Where the Short Circuit's road triangles give no edge, its painted lines' outer edges are: the link drawn across a
# wide apron, and the bulge past it where the mod's AI lane runs on the green strip beside the road
KOREA_SHORT_PAINTED_EDGES = (
    ('left', ((-115.1, 7.3), (-121.2, 7.5), (-128.3, 7.7), (-133.5, 8.2), (-138.9, 8.8), (-144.6, 9.7),
              (-150.4, 10.9), (-153.2, 12.0), (-155.8, 13.4), (-158.2, 15.2), (-160.3, 17.2), (-162.1, 19.6),
              (-163.7, 22.0), (-165.1, 24.5), (-167.5, 29.6), (-169.2, 34.6), (-170.5, 39.5), (-171.4, 44.6),
              (-171.7, 47.3))),
    ('right', ((-107.3, -6.4), (-112.3, -6.2), (-117.4, -5.8), (-122.6, -5.4), (-130.1, -4.8), (-136.7, -4.1),
               (-143.4, -3.0), (-150.1, -1.4), (-156.4, 1.0), (-162.3, 4.2), (-167.3, 8.8), (-171.7, 14.1),
               (-173.5, 17.2), (-181.1, 28.9), (-185.1, 42.2))),
    ('right', ((5.9, 349.1), (5.2, 352.3), (4.4, 355.4), (3.6, 358.6), (2.6, 361.7), (1.8, 364.8), (1.0, 367.7),
               (0.3, 370.4), (-0.3, 373.1), (-0.8, 375.6), (-1.3, 378.3), (-1.7, 381.2), (-2.0, 384.2),
               (-2.3, 387.5), (-2.7, 390.7), (-2.9, 394.1), (-3.1, 396.1))),
    # a junction's mouth, where the edge bowed inside the continuous line
    ('right', ((291.7, -166.5), (290.1, -167.9), (288.3, -169.3), (286.5, -170.8), (284.5, -172.5), (282.4, -174.0),
               (280.0, -175.2), (277.3, -175.9), (274.6, -176.5), (271.8, -176.6), (269.1, -176.4), (266.3, -175.9),
               (263.7, -175.0), (261.1, -173.9), (258.8, -172.5), (256.5, -171.0), (254.5, -169.4), (252.9, -167.5),
               (251.5, -165.6), (250.1, -163.9))),
)

# ... and where a junction's mouth lies beside the continuous line that is the lap's edge (the Short's link joining, a lane
# splitting off), the line
KOREA_GP_PAINTED_EDGES = (
    ('left', ((166.2, -262.5), (163.3, -265.3), (160.5, -268.1), (157.7, -270.8), (155.0, -273.4), (152.2, -276.2),
              (149.2, -279.1), (146.0, -282.2), (142.9, -285.7), (140.0, -289.9), (138.0, -294.8), (137.2, -300.3),
              (138.2, -306.1), (141.3, -311.2), (144.5, -314.1))),
    ('right', ((205.7, -307.8), (209.5, -308.1), (213.4, -308.2), (217.4, -308.4), (221.5, -308.6), (225.8, -308.6),
              (230.1, -308.9), (234.2, -309.1), (238.2, -309.2), (242.1, -309.4), (245.9, -309.7), (249.7, -309.7))),
    ('right', ((882.0, -383.8), (880.1, -388.4), (877.5, -392.6), (874.4, -396.5), (870.8, -399.8), (866.6, -402.4),
              (862.1, -404.2), (857.5, -405.4), (852.9, -406.3), (848.7, -406.9), (844.8, -407.5), (842.0, -408.0))),
    ('left', ((-241.6, -23.6), (-237.8, -23.3), (-233.9, -23.0), (-229.8, -22.7), (-225.5, -22.1), (-221.1, -21.2),
              (-216.8, -20.1), (-212.5, -18.8), (-208.4, -17.3), (-204.5, -15.5), (-200.7, -13.5))),
)
# The National Circuit passes two of them
KOREA_NATIONAL_PAINTED_EDGES = KOREA_GP_PAINTED_EDGES[1:3]

# Hokkaido East's two links and West's one: the lines, where the road's triangles run on into the other circuits' asphalt
HOKKAIDO_EAST_PAINTED_EDGES = (
    ('left', ((-160.0, 311.9), (-163.1, 311.2), (-166.4, 310.7), (-169.6, 310.9), (-172.9, 311.4), (-176.0, 312.4),
              (-178.9, 314.0), (-181.4, 315.8), (-183.7, 317.9), (-185.8, 320.1), (-187.9, 322.8), (-190.0, 325.8),
              (-192.2, 328.8), (-194.4, 332.0), (-196.7, 335.2), (-198.9, 338.6), (-201.2, 342.0), (-203.5, 345.4),
              (-205.5, 349.0), (-207.4, 352.4))),
    ('right', ((-154.3, 300.5), (-158.8, 299.0), (-163.6, 298.1), (-168.4, 297.8), (-173.3, 298.3), (-177.9, 299.5),
              (-182.3, 301.5), (-186.2, 304.3), (-189.6, 307.6), (-192.6, 311.2), (-195.5, 314.5), (-198.3, 317.8),
              (-200.8, 321.2), (-202.9, 324.7), (-205.0, 328.2), (-207.4, 331.4), (-209.6, 334.7), (-211.8, 337.9),
              (-214.0, 341.2), (-216.3, 344.5), (-217.4, 346.2))),
    ('left', ((-112.5, 428.9), (-108.6, 430.3), (-104.6, 431.8), (-100.6, 433.3), (-96.7, 434.8), (-93.0, 436.1), (-89.4, 437.4),
              (-85.8, 438.7), (-82.1, 440.1), (-78.4, 441.4), (-74.6, 442.7), (-70.8, 444.0), (-67.2, 445.3), (-63.9, 446.5),
              (-61.1, 447.6), (-58.0, 448.5), (-54.4, 449.8), (-50.3, 451.1), (-46.0, 452.6), (-41.8, 454.0), (-37.8, 455.4),
              (-34.0, 456.8))),
    ('right', ((-116.3, 439.2), (-112.6, 440.5), (-109.2, 441.9), (-105.6, 443.2), (-101.9, 444.6), (-98.1, 446.1),
              (-94.3, 447.5), (-90.5, 449.0), (-86.7, 450.4), (-82.9, 451.9), (-79.2, 453.3), (-75.5, 454.8), (-71.7, 456.2),
              (-67.9, 457.8), (-63.9, 459.4), (-59.8, 460.8), (-55.8, 462.2), (-52.1, 463.5), (-48.6, 464.5), (-45.2, 465.6),
              (-41.7, 466.8), (-38.0, 468.1))),
)
HOKKAIDO_WEST_PAINTED_EDGES = (
    ('left', ((-301.3, 317.6), (-300.5, 313.7), (-299.8, 310.0), (-299.3, 306.5), (-299.2, 303.0), (-299.5, 299.8),
              (-300.3, 296.6), (-301.6, 293.6), (-303.2, 290.6), (-305.2, 287.7), (-307.4, 285.0), (-309.8, 282.5),
              (-312.4, 280.4), (-315.5, 278.9), (-318.5, 277.3), (-321.8, 275.8), (-325.3, 274.5), (-328.7, 273.1),
              (-332.2, 272.4), (-335.5, 272.0), (-338.1, 271.6), (-340.3, 271.7), (-342.9, 271.9), (-346.1, 272.2),
              (-349.9, 272.8), (-353.8, 273.8), (-357.5, 275.1), (-361.2, 276.6))),
    ('right', ((-288.5, 311.6), (-287.9, 307.2), (-287.7, 302.6), (-288.2, 297.9), (-289.3, 293.3), (-291.1, 288.9),
              (-293.2, 284.8), (-295.7, 281.1), (-298.4, 277.6), (-301.6, 274.4), (-305.2, 271.6), (-308.9, 269.1),
              (-312.7, 266.9), (-316.5, 265.1), (-320.4, 263.6), (-324.4, 262.3), (-328.5, 261.4), (-332.8, 260.8),
              (-337.1, 260.4), (-341.5, 260.4), (-346.0, 260.7), (-350.4, 261.1), (-354.6, 261.9), (-358.6, 262.7),
              (-362.8, 263.0), (-364.9, 263.2))),
)

AC_TRACKS = {
    'chang': {
        'folder': 'chang',
        'layout_dir': 'circuit_gp',
        'models_ini': 'models_circuit_gp.ini',
        'name': 'Chang International Circuit',
        'layout': 'Grand Prix layout',
        'country': 'Thailand',
        'city': 'Buriram',
        'baseAltitudeM': 165,
        'pitboxes': 40,
        # physical.kn5's 01ROAD is the GP circuit itself; 02ROAD (shortcut loops and pit-exit blend lane),
        # 03ROAD/04ROAD (service roads and paddock) and 05ROAD (off-circuit) are paved ground off the lap,
        # and 01CARPET (FRICTION 0.6, IS_VALID_TRACK=0) is the astroturf behind the kerbs
        'physicsNodeOverrides': [
            (r'^0[2345]ROAD', 'runoff'),
            (r'^\d+_?CARPET', 'runoff'),
        ],
        'physicsOverridesFirst': True,
        # Chang's drawn asphalt uses Material #31 and Material #924 (tarmac2.dds); 04ROAD's concrete.dds is paddock
        'roadMaterialsByTexture': True,
        # Its physical road (296k triangles) models the asphalt's own bumps: driven as it is (use_mod_road_surface)
        'modRoadSurface': True,
        # Turn 1 exit (~19.5 m) and Turn 3 entry (~25 m) widen to roughly twice the 12.8 m median width
        'maxWidthM': 26.0,
        'maxWidthRatio': 2.2,
        # Follow rapid tapers (T3/T5) and tight hairpins (T12) without smearing the road edges past the white lines
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        'description': 'Chang International Circuit in Buriram, Thailand — 4.55 km FIA Grade 1 Grand Prix layout with long straights, technical stadium turns, 40 pitboxes, and full trackside detail.',
        'credit': {
            'title': 'Chang International Circuit',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/chang-international-circuit.20997/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/chang-international-circuit.20997/',
        },
    },
    'okayama': {
        'folder': 'okayama',
        'layout_dir': 'circuit_gp',
        'models_ini': 'models_circuit_gp.ini',
        'name': 'Okayama International Circuit',
        'layout': 'Grand Prix layout',
        'country': 'Japan',
        'city': 'Mimasaka, Okayama',
        'baseAltitudeM': 260,
        'pitboxes': 36,
        # The crew panels with the Assetto Corsa logo and Assetto Corsa's marshals: left out
        'hideTextures': r'^(ac_crew|marshall)\.dds$',
        'description': 'Okayama International Circuit (formerly TI Circuit Aida) — 3.70 km Grand Prix course in Okayama Prefecture, Japan, home of the Pacific Grand Prix.',
        'credit': {
            'title': 'Okayama International Circuit',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/okayama-international-circuit.15846/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/okayama-international-circuit.15846/',
        },
    },
    'okayama_piper': {
        'folder': 'okayama',
        'layout_dir': 'circuit_piper',
        'models_ini': 'models_circuit_piper.ini',
        'name': 'Okayama International Circuit',
        'layout': 'Piper course',
        'country': 'Japan',
        'city': 'Mimasaka, Okayama',
        'baseAltitudeM': 260,
        'pitboxes': 36,
        'closeBranches': True,
        # The crew panels with the Assetto Corsa logo and Assetto Corsa's marshals: left out
        'hideTextures': r'^(ac_crew|marshall)\.dds$',
        'description': 'Okayama International Circuit — 1.95 km Piper short layout bypassing the Moss S and back straight via the Piper link.',
        'credit': {
            'title': 'Okayama International Circuit',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/okayama-international-circuit.15846/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/okayama-international-circuit.15846/',
        },
    },
    'okayama_drift': {
        'folder': 'okayama',
        'layout_dir': 'circuit_piper_drift',
        'models_ini': 'models_circuit_piper_drift.ini',
        'name': 'Okayama International Circuit',
        'layout': 'Formula Drift layout',
        'country': 'Japan',
        'city': 'Mimasaka, Okayama',
        'baseAltitudeM': 260,
        'pitboxes': 24,
        'closeBranches': True,
        # Assetto Corsa's marshals: left out
        'hideTextures': r'^(ac_crew|marshall)\.dds$',
        'description': 'Okayama International Circuit — 1.95 km Formula Drift layout combining the main straight, First Corner, and the Piper course.',
        'credit': {
            'title': 'Okayama International Circuit',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/okayama-international-circuit.15846/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/okayama-international-circuit.15846/',
        },
    },
    'spielberg': {
        'folder': 'spielberg_ver2',
        'layout_dir': 'circuit_full',
        'modelledKerbs': True,
        # Issue #113: the road and run-off outside Remus (s 1254-1324) laid on the mod's drawn ground, where this
        # build's lie up to 0.8 m under it (made on this build without the patch, which this source rebuilds vertex
        # for vertex)
        'physicsPatches': ('scripts/tracks/patches/spielberg-remus-v3.json',),
        'models_ini': 'models_circuit_full.ini',
        'name': 'Red Bull Ring',
        'layout': 'Grand Prix layout',
        'country': 'Austria',
        'city': 'Spielberg, Styria',
        'baseAltitudeM': 677,
        'pitboxes': 32,
        'hideTextures': SPIELBERG_AC_TEXTURES,
        'description': 'Red Bull Ring in Spielberg, Styria, Austria — 4.32 km Grand Prix circuit with 65 m of elevation change, heavy braking zones, and fast downhill sweeps.',
        'credit': {
            'title': 'Spielberg (Red Bull Ring)',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/spielberg.6437/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/spielberg.6437/',
        },
    },
    'spielberg_south': {
        'folder': 'spielberg_ver2',
        'layout_dir': 'circuit_south',
        'modelledKerbs': True,
        'models_ini': 'models_circuit_south.ini',
        'name': 'Red Bull Ring',
        'layout': 'South course',
        'country': 'Austria',
        'city': 'Spielberg, Styria',
        'baseAltitudeM': 677,
        'pitboxes': 32,
        'closeBranches': True,
        'hideTextures': SPIELBERG_AC_TEXTURES,
        'description': 'Red Bull Ring — 2.33 km South course (Südschleife) linking the Castrol Edge shortcut directly into the infield corners and Rindt / Red Bull Mobile.',
        'credit': {
            'title': 'Spielberg (Red Bull Ring)',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/spielberg.6437/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/spielberg.6437/',
        },
    },
    'spielberg_inner': {
        'folder': 'spielberg_ver2',
        'layout_dir': 'circuit_inner',
        'modelledKerbs': True,
        'models_ini': 'models_circuit_inner.ini',
        'name': 'Red Bull Ring',
        'layout': 'Inner skill course',
        'country': 'Austria',
        'city': 'Spielberg, Styria',
        'baseAltitudeM': 677,
        'pitboxes': 7,
        'fixedWidthM': 10.5,
        'wallCapM': 16.0,
        'refineEdges': False,
        'recentre': False,
        'hideTextures': SPIELBERG_AC_TEXTURES,
        'description': 'Red Bull Ring — 0.94 km Inner skill course in the driving-centre paddock.',
        'credit': {
            'title': 'Spielberg (Red Bull Ring)',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/spielberg.6437/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/spielberg.6437/',
        },
    },
    'monaco': {
        'folder': 'monaco_v101',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['monaco.kn5'],
        'modelledKerbs': True,
        # The start straight crests sharply out of Anthony Noghès (mod R ~134 m over ~15 m at s ~2980): the default R 400 m
        # limit and 1.5-sample smoothing left the road 22 cm under the mod's at the centre and 43 cm at the left edge, past
        # the 0.32 m the drawn road is laid within, so the drawn road stood over the wheels there
        'crestMinRadiusM': 150,
        'profileSmoothSamples': 0.75,
        'name': 'Circuit de Monaco',
        'layout': 'Grand Prix layout',
        'country': 'Monaco',
        'city': 'Monte Carlo',
        'type': 'street',
        'baseAltitudeM': 15,
        'pitboxes': 24,
        'minWidthM': 7.2,
        'wallMinGapM': 0.0,
        'wallCapM': 32.0,
        'openWalls': False,
        'description': 'Circuit de Monaco in Monte Carlo — 3.34 km historic Formula 1 street circuit winding past Casino Square, Fairmont Hairpin, the Tunnel, Harbour Chicane, Swimming Pool, and La Rascasse.',
        'credit': {
            'title': 'Monaco',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/monaco.3340/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/monaco.3340/',
        },
        'turns_override': [
            (180, 'Sainte Dévote'),
            (450, 'Beau Rivage'),
            (630, 'Massenet'),
            (740, 'Casino'),
            (940, 'Mirabeau Haute'),
            (1070, 'Fairmont Hairpin'),
            (1180, 'Mirabeau Bas'),
            (1290, 'Portier'),
            (1550, 'Tunnel'),
            (1940, 'Nouvelle Chicane'),
            (2180, 'Tabac'),
            (2310, 'Louis Chiron'),
            (2480, 'Piscine'),
            (2670, 'La Rascasse'),
            (2830, 'Anthony Noghès'),
        ],
    },
    'dunsfold': {
        'folder': 'topgear',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['topgear.kn5'],
        'name': 'Dunsfold Aerodrome',
        'layout': 'Full lap',
        'country': 'United Kingdom',
        'city': 'Dunsfold, Surrey',
        'baseAltitudeM': 50,
        'pitboxes': 10,
        # The mod names its surfaces by its own surfaces.ini keys: ASPH (the run to the line) and SHLDR (paved shoulder
        # the AI lane drives over) are IS_VALID_TRACK=1, OFFTRACK (the open runway past the edges) is 0
        'physicsNodeOverrides': [
            (r'^\d+_?(ASPH|SHLDR)', 'road'),
            (r'^\d+_?OFFTRACK', 'runoff'),
        ],
        # No kerbs in the model: painted lines and tyre stacks on an airfield, so no generated corner kerbs either
        'cornerKerbs': False,
        # The leg from Willson to the crossover and Chicago's exit are a 5-6 m marked lane (fast_lane.ai's own sides);
        # 7 m puts the edge on the visual grass line there instead of 0.75 m into the grass
        'minWidthM': 7.0,
        # The lap runs beside and across itself (the figure of eight through the crossover): the barriers capped at
        # 45 m where no tyre wall stands would cross the other leg's road here. The crossover's own tyre walls stay
        'openWallsAt': [
            (600, 735, 'L'),
            (865, 885, 'L'),
            (1980, 2010, 'L'),
            (580, 605, 'R'),
            (2218, 2260, 'R'),
        ],
        # ... and its run-off / grass bands would lie over the other leg's road: those faces read as road
        'offroadOverRoad': True,
        'description': 'Dunsfold Aerodrome in Surrey: a 2.8 km airfield lap with the Hammerhead, the Follow Through and Gambon.',
        'credit': {
            'title': 'Dunsfold Aerodrome',
            'author': 'ACU',
            # Version 1.01 (2015), released with no licence and no permission on record (CREDITS.md): no licence or
            # source link to show, so the game says "no licence stated" and credits ACU by name only
            'url': '',
            'short': None,
            'license': '',
            'licenseUrl': '',
        },
        # No sections.ini: the named corners in lap order (Wikipedia's list), on the detected turns. Turn 2 (the
        # left kink before the crossover) and Crooner Curves (kinks too gentle to count as turns) stay unnamed
        'turns_override': [
            (600, 'Willson'),
            (900, 'Chicago'),
            (1430, 'Hammerhead'),
            (1945, 'Follow Through'),
            (2250, 'Bentley'),
            (2690, 'Bacharach'),
            (2820, 'Gambon'),
        ],
    },
    'istanbul_park': {
        'folder': 'istanbul_park',
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 4.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': '1',
        'models_ini': None,
        # models_1.ini also places the helicopters and the blimp (animated extension objects): the circuit, plus the brake boards
        # that the mod's ext_config inserts in place of the old ones. 1.kn5 has no meshes, only an older texture set
        'kn5_files': ['istanbul_park.kn5', 'brakemarkers.kn5'],
        # The mod's active skin ("Formula 1 2020", skins/default) replaces these textures by name in AC
        'skinDir': 'skins/default',
        # ext_config: HIDE=material:sponsor_brake? inside istanbul_park.kn5 (brakemarkers.kn5 replaces them, with
        # materials of the same names, so only the main model's are hidden)
        'hideMaterials': r'^sponsor_brake',
        'hideMaterialsIn': ['istanbul_park.kn5'],
        # ext_config: fences, garages, grandstands, gantries and parked cars drawn double-sided
        'doubleSidedMaterials': r'fence|greentaup|_pitlane_garages_|_grandstand_main_|_gantry_|^car_',
        'name': 'Istanbul Park',
        'layout': 'Grand Prix layout',
        'country': 'Turkey',
        'city': 'Tuzla, Istanbul',
        # Copernicus DEM over the circuit: 128-162 m
        'baseAltitudeM': 140,
        'pitboxes': 28,
        # The mod's own surface keys (surfaces.ini): OFFTRACK is the painted asphalt run-off and PEN-CNC-* the concrete
        # penalty strips (both IS_VALID_TRACK=0), PEN-GRS-* the grass beyond them. CARPET is the astroturf behind the
        # kerbs (FRICTION 0.7, not the kerb's 0.95): it drives as run-off, so it is mapped before the shared names
        'physicsNodeOverrides': [
            (r'^\d+_?(OFFTRACK|PEN-CNC)', 'runoff'),
            (r'^\d+_?PEN-GRS', 'grass'),
            (r'^\d+_?CARPET', 'runoff'),
        ],
        'physicsOverridesFirst': True,
        # Turn 8's four apexes are one numbered corner (the bends between them are R > 320 m for up to 100 m), and
        # Turns 5 and 6 are two lefts 25 m apart that the default 35 m gap joins: the 14 corners of sections.ini
        'turnMergeGapM': 120.0,
        'turnSplitAtM': [1525.0],
        # The crew panels with the Assetto Corsa logo and Assetto Corsa's pit props: left out
        'hideTextures': r'^(ac_crew|props_pitlane)\.dds$',
        # Istanbul Park's timing/finish line (AC_TIME_0, s=0) sits ~190 m behind the painted starting grid
        # boxes and overhead start gantry (AC_START_0..19 at s=179.7..27.3 m): place spawnGrid on AC_START_*
        'useAcStartGrid': True,
        'description': 'Istanbul Park in Tuzla, on the Asian side of Istanbul: a 5.34 km anticlockwise Grand Prix circuit over four levels, with the long, fast multi-apex Turn 8.',
        'credit': {
            'title': 'Intercity Istanbul Park',
            'author': 'Enver Bozkaya (SRTR)',
            'authorUrl': 'https://www.enverbozkaya.com/',
            'url': 'http://www.simracerstr.net/forum/viewtopic.php?t=903',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'http://www.simracerstr.net/forum/viewtopic.php?t=903',
        },
    },
    'grobnik': {
        'folder': 'grobnik',
        # Its kerb meshes are drawn and driven on (relief p90 7.1 cm): kept as modelled, not the generic hump. Their
        # 60 deg sides make 4.6-4.7 cm edges at 335 and 1140 m, as the mod's do
        'modelledKerbs': True,
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['grobnik.kn5'],
        'name': 'Automotodrom Grobnik',
        'layout': 'Full circuit',
        'country': 'Croatia',
        'city': 'Rijeka',
        # Copernicus DEM at the circuit (Open-Meteo): 300 m
        'baseAltitudeM': 300,
        'pitboxes': 28,
        # ROCK is one of the mod's surfaces.ini keys (rocky ground off the track, FRICTION 0.75, IS_VALID_TRACK=0): it
        # drives as grass. FOREST, ORANGE and GRAVE match no key, so they are scenery in AC too. CONCRET (FRICTION 0.80,
        # valid track) is the flat kerb stones on the track's edge (kerb_stone / kerb_red textures, where other corners
        # have KERB): kerb, not the run-off that counts as off the track. 01CONCRET03 is a pad by the pit wall
        'physicsNodeOverrides': [
            (r'^01CONCRET03', 'runoff'),
            (r'^\d+_?CONCRET', 'kerb'),
            (r'^\d+_?ROCK', 'grass'),
        ],
        'physicsOverridesFirst': True,
        'roadMaterialsByTexture': True,
        'hideTextures': r'^(monz_banbrg_0[12]|commissario)\.dds$',
        # sections.ini is in Croatian, without its diacritics: the two straights ("ravnina", "pravac") are not corners
        'sectionSkip': r'ravnina|pravac',
        'sectionNames': {
            'Treci': 'Treći',
            'Cetvrti': 'Četvrti',
            'Rijecki zavoj': 'Riječki zavoj',
            'Sikana': 'Šikana',
            'Zagrebacki zavoj 1. dio': 'Zagrebački zavoj 1. dio',
            'Zagrebacki zavoj 2. dio': 'Zagrebački zavoj 2. dio',
        },
        'description': 'Automotodrom Grobnik in the hills above Rijeka, Croatia: a 4.17 km anticlockwise circuit of long straights and fast left-right sweepers, home of the Yugoslav motorcycle Grand Prix from 1978 to 1990.',
        'credit': {
            'title': 'Automotodrom Grobnik',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/automotodrom-grobnik.4835/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/automotodrom-grobnik.4835/',
        },
    },
    'oschersleben': {
        'folder': 'oschersleben',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['oschersleben.kn5'],
        # Its chicane kerb at 468 m stands 9-10 cm inside the road's width: the AI keeps off it (aiMaxKerbRiseM)
        'modelledKerbs': True,
        'name': 'Motorsport Arena Oschersleben',
        'layout': 'Grand Prix layout',
        'country': 'Germany',
        'city': 'Oschersleben, Saxony-Anhalt',
        # Copernicus DEM at the circuit (Open-Meteo): 86-90 m
        'baseAltitudeM': 88,
        'pitboxes': 24,
        # The mod's own surface keys: CUBE is the rumble strips (rmbl2a01, FRICTION 0.84, valid track) and CARPET (also
        # spelt CARPTET once) the green paint past the kerbs at FRICTION 0.72, which drives as run-off, not kerb.
        # 01pits is a tower's wall, not pit-lane ground
        'physicsNodeOverrides': [
            (r'^\d+_?CUBE', 'kerb'),
            (r'^\d+_?CARP', 'runoff'),
            (r'^\d+_?pits$', 'wall'),
        ],
        'physicsOverridesFirst': True,
        'hideTextures': r'^(sign_turn_kunosSim|flag_bmw[23])\.dds$',
        # bridge01c.dds: the Kunos Simulazioni and Assetto Corsa logos on the bridge's sides
        'texturePatches': {'bridge01c.dds': [(0.0, 0.0, 1.0, 1.0)]},
        'description': 'Motorsport Arena Oschersleben near Magdeburg, Germany: a flat 3.70 km clockwise Grand Prix circuit, where a hard left at the end of the main straight leads into the sweeping Hotel right-hander.',
        'credit': {
            'title': 'Oschersleben',
            'author': 'Mitja Bonca',
            'url': 'https://www.overtake.gg/downloads/oschersleben.4549/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/oschersleben.4549/',
        },
    },
    'barbagallo': {
        'folder': 'barbagallo',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['barbagallo.kn5'],
        # Its 5-10 cm right-hander kerb at ~2150 m threw the LC26 at 145 km/h: the AI keeps off it (aiMaxKerbRiseM)
        'modelledKerbs': True,
        'name': 'Barbagallo Raceway',
        'layout': 'Long circuit',
        'country': 'Australia',
        'city': 'Wanneroo, Western Australia',
        # Copernicus DEM at the circuit (Open-Meteo): 78 m
        'baseAltitudeM': 78,
        'pitboxes': 30,
        # The mod's own surface keys (surfaces.ini): RACELINE is the rubbered line (FRICTION 0.965, valid track),
        # MXTRACK the crossing by the motocross course (valid track) and RESTRICTED paved ground off the lap
        # (IS_VALID_TRACK=0)
        'physicsNodeOverrides': [
            (r'^\d+_?RACELINE', 'road'),
            (r'^\d+_?MXTRACK', 'runoff'),
            (r'^\d+_?RESTRICTED', 'runoff'),
        ],
        # sections.ini numbers its corners: "T1: Cat Corner"
        'sectionStrip': r'^T\d+(&\d+)?:\s*',
        # The crew panels with the Assetto Corsa logo, Assetto Corsa's pit props and marshals, and the toolbox with the
        # Assetto Corsa logo: left out
        'hideTextures': r'^(ac_crew|Props_PITLANE|MarshallT2|marshallW|toolbox)\.dds$',
        'description': 'Barbagallo Raceway at Wanneroo, north of Perth in Western Australia: a 2.41 km clockwise circuit of seven corners over sandy hills, climbing to the blind crest at Skyline before the drop into the Basin.',
        'credit': {
            'title': 'Barbagallo Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/barbagallo-raceway.4407/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/barbagallo-raceway.4407/',
        },
    },
    'vir': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'full course',
        'models_ini': None,
        # models_full course.ini also lists the pit crews, the crowd, 3D grass, the DRS cones and two balloons
        'kn5_files': ['vir.kn5', 'vir_full.kn5', 'raceday_signage.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'Full course',
        'country': 'United States',
        'city': 'Alton, Virginia',
        # Copernicus DEM at the circuit (Open-Meteo): 128 m
        'baseAltitudeM': 128,
        'pitboxes': 33,
        # SLIP is one of the mod's surfaces.ini keys: the slip road off the lap (FRICTION 0.97)
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'Virginia International Raceway at Alton, on the North Carolina border: the 5.26 km Full course, with the uphill Climbing Esses, Oak Tree and the plunge of the Roller Coaster.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'vir_north': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'north course',
        'models_ini': None,
        'kn5_files': ['vir.kn5', 'vir_north.kn5', 'trackday_signage.kn5', 'patriot_objects.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'North course',
        'country': 'United States',
        'city': 'Alton, Virginia',
        'baseAltitudeM': 128,
        'pitboxes': 33,
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'The 3.6 km North course of Virginia International Raceway: the Full course with a shortcut from Oak Tree back towards the start.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'vir_south': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'south course',
        'models_ini': None,
        'kn5_files': ['vir.kn5', 'vir_south.kn5', 'trackday_signage.kn5', 'south_objects.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'South course',
        'country': 'United States',
        'city': 'Alton, Virginia',
        'baseAltitudeM': 128,
        'pitboxes': 33,
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'The 2.6 km South course of Virginia International Raceway: its own paddock and the back half of the circuit, through the Roller Coaster and Hog Pen.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'vir_grand_east': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'grand east course',
        # The Patriot course's crest (mod R ~130 m) was cut up to 0.41 m under the mod's road by the default R 400 m limit,
        # past the 0.32 m the drawn road is laid within, so the drawn road stood over the wheels there
        'crestMinRadiusM': 200,
        'models_ini': None,
        'kn5_files': ['vir.kn5', 'vir_grand_east.kn5', 'trackday_signage.kn5', 'patriot_objects.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'Grand East course',
        'country': 'United States',
        'city': 'Alton, Virginia',
        'baseAltitudeM': 128,
        'pitboxes': 33,
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'The 6.4 km Grand East course of Virginia International Raceway: the Full course joined to the Patriot course on its east side.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'vir_grand_west': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'grand west course',
        'models_ini': None,
        'kn5_files': ['vir.kn5', 'vir_grand_west.kn5', 'trackday_signage.kn5', 'patriot_objects.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'Grand West course',
        'country': 'United States',
        'city': 'Alton, Virginia',
        'baseAltitudeM': 128,
        'pitboxes': 33,
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'The 6.6 km Grand West course of Virginia International Raceway: the Full course joined to the Patriot course on its west side.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'vir_patriot': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'patriot course',
        # The Patriot course's crest (mod R ~130 m) was cut up to 0.41 m under the mod's road by the default R 400 m limit,
        # past the 0.32 m the drawn road is laid within, so the drawn road stood over the wheels there
        'crestMinRadiusM': 200,
        'models_ini': None,
        'kn5_files': ['vir.kn5', 'vir_patriot.kn5', 'trackday_signage.kn5', 'patriot_objects.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'Patriot course',
        'country': 'United States',
        'city': 'Alton, Virginia',
        'baseAltitudeM': 128,
        'pitboxes': 33,
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'The 1.8 km Patriot course of Virginia International Raceway, run anticlockwise on its own beside the main circuit.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'vir_patriot_reverse': {
        'folder': 'vir',
        # Its kerb meshes are drawn and driven on (relief p90 11.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'patriot reverse course',
        # The Patriot course's crest (mod R ~130 m) was cut up to 0.41 m under the mod's road by the default R 400 m limit,
        # past the 0.32 m the drawn road is laid within, so the drawn road stood over the wheels there
        'crestMinRadiusM': 200,
        'models_ini': None,
        'kn5_files': ['vir.kn5', 'vir_patriot_reverse.kn5', 'trackday_signage.kn5', 'patriot_objects.kn5'],
        'name': 'Virginia International Raceway',
        'layout': 'Patriot course reversed',
        'country': 'United States',
        'city': 'Alton, Virginia',
        'baseAltitudeM': 128,
        'pitboxes': 33,
        'physicsNodeOverrides': [
            (r'^\d+_?SLIP', 'runoff'),
        ],
        'description': 'The 1.8 km Patriot course of Virginia International Raceway, run clockwise.',
        'credit': {
            'title': 'Virginia International Raceway',
            'author': 'dazzyb2k3',
            'url': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/virginia-international-raceway.11892/',
        },
    },
    'sachsenring': {
        'folder': 'g333_sachsenring_2022',
        # Its kerb meshes are drawn and driven on (relief p90 3.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'event',
        'models_ini': None,
        # models_event.ini also places helicopters, marshals, flag men and camera crews (animated extension objects). AC.kn5 holds
        # only the grid, pit and timing markers; roadmesh.kn5 and walls.kn5 are the physical road and barriers
        'kn5_files': ['g333_sachsenring_2022.kn5', 'event.kn5', 'GarageDoors.kn5', 'walls.kn5', 'roadmesh.kn5',
                      'trees.kn5', 'groove.kn5'],
        # The pit crews of event.kn5 (two levels of detail of each, one over the other)
        'hideNodes': r'^AC_CREW_',
        'name': 'Sachsenring',
        'layout': 'Grand Prix layout',
        'country': 'Germany',
        'city': 'Hohenstein-Ernstthal, Saxony',
        # Copernicus DEM at the circuit (Open-Meteo): 335 m
        'baseAltitudeM': 335,
        'pitboxes': 32,
        # The mod's own surface keys (surfaces.ini): PAINTED is the painted run-off (IS_VALID_TRACK=0) and SKID the skid
        # pad (FRICTION 0.60, IS_VALID_TRACK=0). The other names match no key: walls, a bridge, stairs and the kart hall
        # stand in the way as barriers, and GARAGENBODEN is the garage floor
        'physicsNodeOverrides': [
            (r'^\d+_?(CONCRETEWALL|GLADIOLWALL|BRUECKE|KARTHALLE|STAIR)', 'wall'),
            (r'^\d+_?(PAINTED|SKID)', 'runoff'),
            (r'^\d+_?GARAGENBODEN', 'pit'),
        ],
        'physicsOverridesFirst': True,
        # Assetto Corsa's pit props and marshals (and their flat stand-ins): left out
        'hideTextures': r'^(props_pitlane|Track-Marshall_HP|Marshall_LP2?)\.dds$',
        'description': 'The Sachsenring at Hohenstein-Ernstthal in Saxony: a 3.67 km anticlockwise circuit, tight through the Omega before a run of fast left-handers over the hill and the steep drop to the Sachsenkurve.',
        'credit': {
            'title': 'Sachsenring 2022',
            'author': 'gunnar333',
            'url': 'https://www.overtake.gg/downloads/sachsenring-2022.41511/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/sachsenring-2022.41511/',
        },
    },
    'sachsenring_short': {
        'folder': 'g333_sachsenring_2022',
        # Its kerb meshes are drawn and driven on (relief p90 3.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'trackday_short',
        'models_ini': None,
        'kn5_files': ['g333_sachsenring_2022.kn5', 'trackday_short.kn5', 'walls.kn5', 'roadmesh.kn5', 'trees.kn5',
                      'groove.kn5'],
        'hideNodes': r'^AC_CREW_',
        'name': 'Sachsenring',
        'layout': 'Short course',
        'country': 'Germany',
        'city': 'Hohenstein-Ernstthal, Saxony',
        'baseAltitudeM': 335,
        'pitboxes': 32,
        'physicsNodeOverrides': [
            (r'^\d+_?(CONCRETEWALL|GLADIOLWALL|BRUECKE|KARTHALLE|STAIR)', 'wall'),
            (r'^\d+_?(PAINTED|SKID)', 'runoff'),
            (r'^\d+_?GARAGENBODEN', 'pit'),
        ],
        'physicsOverridesFirst': True,
        # Assetto Corsa's pit props and marshals (and their flat stand-ins): left out
        'hideTextures': r'^(props_pitlane|Track-Marshall_HP|Marshall_LP2?)\.dds$',
        'description': 'The Sachsenring at Hohenstein-Ernstthal in Saxony: the 1.52 km short course, which turns back to the start straight before the hill.',
        'credit': {
            'title': 'Sachsenring 2022',
            'author': 'gunnar333',
            'url': 'https://www.overtake.gg/downloads/sachsenring-2022.41511/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/sachsenring-2022.41511/',
        },
    },
    'norisring': {
        'folder': 'norisring',
        # Its kerb meshes are drawn and driven on (relief p90 3.0 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': '',
        'models_ini': None,
        # AC.kn5 holds only the grid, pit and timing markers; norisring_RDMesh.kn5 is the physical road
        'kn5_files': ['norisring.kn5', 'norisring_RDMesh.kn5', 'groove.kn5', 'roadmarks.kn5'],
        'name': 'Norisring',
        'layout': 'Street circuit',
        'type': 'street',
        'country': 'Germany',
        'city': 'Nuremberg, Bavaria',
        # Copernicus DEM at the circuit (Open-Meteo): 323 m
        'baseAltitudeM': 323,
        'pitboxes': 36,
        # OUT is one of the mod's surfaces.ini keys: the paved ground off the lap (FRICTION 0.92, IS_VALID_TRACK=0).
        # COLLISION matches no key: the barriers' collision boxes
        'physicsNodeOverrides': [
            (r'^\d+_?COLLISION', 'wall'),
            (r'^\d+_?OUT', 'runoff'),
        ],
        'physicsOverridesFirst': True,
        'description': 'The Norisring in Nuremberg: a 2.3 km street circuit round the Zeppelin grandstand, two long straights joined by the Grundig hairpin, the Schöller S and the Dutzendteich hairpin, between concrete walls all the way.',
        'credit': {
            'title': 'Norisring 2009',
            'author': 'gunnar333',
            'url': 'https://www.overtake.gg/downloads/norisring-2009.27646/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/norisring-2009.27646/',
        },
    },
    'le_mans_82': {
        'folder': 'le_mans_82',
        # Its kerb meshes are drawn and driven on (relief p90 5.4 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'regular',
        'models_ini': None,
        # models_regular.ini also places the airship, a helicopter and camera crews (animated extension objects). physical.kn5 is
        # the physical road and barriers
        'kn5_files': ['le_mans_82.kn5', 'trees.kn5', 'lights.kn5', 'trib_lights.kn5', 'timing.kn5', 'ferriswheel.kn5',
                      'physical.kn5'],
        'name': 'Circuit de la Sarthe 1982',
        # The lap as raced in 1982: the Mulsanne straight has no chicanes (they came in 1990), which the label says, since
        # players expect the modern lap of a "full circuit"
        'layout': '1982 layout (no Mulsanne chicanes)',
        'country': 'France',
        'city': 'Le Mans',
        # Copernicus DEM at the circuit (Open-Meteo): 66 m
        'baseAltitudeM': 66,
        'pitboxes': 56,
        # CARPET is one of the mod's surfaces.ini keys (FRICTION 0.91, IS_VALID_TRACK=0): it drives as run-off, not kerb.
        # TWALLCOL matches no key: a barrier's collision box
        'physicsNodeOverrides': [
            (r'^\d+_?CARPET', 'runoff'),
            (r'^\d+_?TWALLCOL', 'wall'),
        ],
        'physicsOverridesFirst': True,
        # The Hunaudières straight is no corner (the bend halfway along it is "Courbe des Hunaudières")
        'sectionSkip': r'^Hunaudières$',
        'sectionNames': {
            '´S´ du Tertre Rouge': 'S du Tertre Rouge',
            'Courbe d´Antares': "Courbe d'Antarès",
            'Esses d´Indianapolis': "Esses d'Indianapolis",
            'Virage d´Arnage': "Virage d'Arnage",
        },
        # Assetto Corsa's marshals (and their flat stand-ins): left out
        'hideTextures': r'^(Track-Marshall_LM_HP|Marshall_LP2)\.dds$',
        'description': 'The Circuit de la Sarthe as it was for the 1982 24 Hours of Le Mans: 13.6 km, most of it public road, with the Hunaudières straight unbroken for almost 6 km from Tertre Rouge to Mulsanne.',
        'credit': {
            'title': 'Le Mans 1982',
            'author': 'gunnar333',
            'url': 'https://www.overtake.gg/downloads/le-mans-1982.52192/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/le-mans-1982.52192/',
        },
    },
    'borgloh': {
        'folder': 'g333_borgloh_2024',
        'layout_dir': '',
        'models_ini': None,
        # models.ini also places marshals, a TV camera crew, a plane and birds (animated extension objects). track_hp.kn5 is the
        # physical road and walls.kn5 the barriers
        'kn5_files': ['g333_borgloh_2024.kn5', 'track_hp.kn5', 'road_marks.kn5', 'road_edges.kn5', 'plants.kn5',
                      'borgloh_TSOs.kn5', 'tso_small_01.kn5', 'start_timing.kn5', 'timing_clock.kn5', '2d_crowd.kn5',
                      '3d_crowd.kn5', 'tyrewalls.kn5', 'walls.kn5'],
        # A hill climb: one run from the start gate to the finish gate (AC.kn5's AC_AB_START / AC_AB_FINISH)
        'pointToPoint': True,
        'markersKn5': 'AC.kn5',
        'type': 'hillclimb',
        'laneMinWidthM': 3.0,
        'minWidthM': 4.5,
        'minHalfWidthM': 1.8,
        # A country road: no kerbs where the mod has none, and barriers close to its edges
        'cornerKerbs': False,
        'lineMarginM': 1.4,
        'name': 'Borgloh',
        'layout': 'Osnabrück hill climb',
        'country': 'Germany',
        'city': 'Borgloh, Lower Saxony',
        # Copernicus DEM at the start (Open-Meteo): 91 m
        'baseAltitudeM': 91,
        'pitboxes': 30,
        # COLWALL is the mod's barrier collision mesh
        'physicsNodeOverrides': [
            (r'^\d+_?COLWALL', 'wall'),
        ],
        # sections.ini names the straights ("Gerade"), the start and the finish ("Ziel") too: not corners
        'sectionSkip': r'Gerade|Start$|Ziel$',
        'description': 'The Osnabrück hill climb at Borgloh in Lower Saxony: 2.0 km up the Uphöfener Berg on a narrow country road through the woods, from the village to the finish 75 m higher.',
        'credit': {
            'title': 'Borgloh 2024',
            'author': 'gunnar333',
            'url': 'https://www.overtake.gg/downloads/borgloh-2024.18393/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/borgloh-2024.18393/',
        },
    },
    'goodwood': {
        'folder': 'g333_goodwood_hillclimb',
        # The LQ layout: the HQ one uses extension shaders and animated objects. Its AI lane is the HQ one's
        'layout_dir': 'layout_b',
        'models_ini': None,
        # models_layout_b.ini also places a Ferris wheel and marshals at their own offsets and the 3D crowd.
        # RoadHP.kn5 is the physical road and walls.kn5 the barriers
        'kn5_files': ['g333_goodwood_hillclimb.kn5', 'trees.kn5', 'cars.kn5', 'walls.kn5', 'lights.kn5', 'Haybales.kn5',
                      'Haybales2.kn5', 'NoAnimations.kn5', 'RoadHP.kn5'],
        'pointToPoint': True,
        'markersKn5': 'AC.kn5',
        'type': 'hillclimb',
        'laneMinWidthM': 3.0,
        'minWidthM': 4.5,
        'minHalfWidthM': 1.8,
        # A country road: no kerbs where the mod has none, and barriers close to its edges
        'cornerKerbs': False,
        'lineMarginM': 1.4,
        'name': 'Goodwood',
        'layout': 'Festival of Speed hill climb',
        'country': 'United Kingdom',
        'city': 'Chichester, West Sussex',
        # Copernicus DEM at the start (Open-Meteo): 55 m
        'baseAltitudeM': 55,
        'pitboxes': 30,
        'description': 'The Festival of Speed hill climb in the grounds of Goodwood House, West Sussex: 1.86 km past the house, through Molecomb and along the flint wall to the finish 94 m up, between hay bales all the way.',
        'credit': {
            'title': 'Goodwood Festival of Speed 2017',
            'author': 'gunnar333',
            'url': 'https://www.overtake.gg/downloads/goodwood-festival-of-speed-2017.26839/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/goodwood-festival-of-speed-2017.26839/',
        },
    },
    'bridgehampton': {
        'folder': 'bridgehampton',
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 1.7 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': '',
        'models_ini': None,
        # models.ini also lists 3D grass (grass.kn5) and the crowd (people.kn5, 314k triangles). phy.kn5 is the
        # physical road, kerbs and barriers
        'kn5_files': ['bridgehampton.kn5', 'phy.kn5', 'land.kn5', 'pb.kn5', 'trees.kn5', 'cones.kn5', 'groove.kn5'],
        'hideNodes': r'CREW',
        'texturePatches': {'signs.dds': [(0.30, 0.715, 0.545, 0.91)]},
        'name': 'Bridgehampton Race Circuit',
        'layout': 'Full circuit',
        'country': 'United States',
        'city': 'Bridgehampton, New York',
        # Copernicus DEM at the circuit (Open-Meteo): 70 m
        'baseAltitudeM': 70,
        'pitboxes': 24,
        # The mod's own surface keys (surfaces.ini): EXTEND is paved ground beside the lap that counts as track
        # (FRICTION 0.97, IS_VALID_TRACK=1), PADDOCK the paddock (FRICTION 0.85)
        'physicsNodeOverrides': [
            (r'^\d+_?EXTEND', 'road'),
            (r'^\d+_?PADDOCK', 'runoff'),
        ],
        # The terrain's materials are named ROAD_002__land-main*: the asphalt is told apart by its diffuse texture
        'roadMaterialsByTexture': True,
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        # sections.ini numbers its corners: "Turn 1, Hansgen Turn"
        'sectionStrip': r'^Turn \d+(/\d+)?,\s*',
        'description': 'Bridgehampton Race Circuit on Long Island, New York, as it was in the late 1980s: a 4.5 km clockwise lap through the sand hills of the Hamptons, from Hansgen Turn at the end of the straight to the Valley of the Lefts. It closed in 1997 and is a golf course now.',
        'credit': {
            'title': 'Bridgehampton Race Circuit',
            'author': 'LilSki',
            'authorUrl': 'https://www.overtake.gg/members/lilski.218202/',
            'url': 'https://www.overtake.gg/downloads/bridgehampton-race-circuit.6604/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/bridgehampton-race-circuit.6604/',
        },
    },
    'watkins_glen': {
        'folder': 'lilski_watkins_glen',
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 4.3 cm): kept as modelled, not the
        # generic hump.
        'modelledKerbs': True,
        'layout_dir': 'boot',
        'models_ini': None,
        # models_boot.ini also lists 3D grass, the parked tents and RVs (veh.kn5, 531k triangles) and the blimp and
        # scout plane (animated extension objects). lt.kn5 is the layout's timing gates, groove_b.kn5 its rubber, cones and two
        # blocking walls
        'kn5_files': ['lilski_watkins_glen.kn5', 'pb.kn5', 'phy.kn5', 'land.kn5', 'trees.kn5', 'lt.kn5', 'groove_b.kn5',
                      'cf.kn5', 'people.kn5', 'pitobjects.kn5', 'lights.kn5', 'endurance.kn5'],
        'hideNodes': r'^AC_CREW_',
        # pitwall.dds: the band of Assetto Corsa logos between the I Love NY and NASCAR bands
        'texturePatches': {'signs1.dds': [(0.71, 0.755, 0.99, 0.87)], 'signs3.dds': [(0.0, 0.50, 1.0, 0.60)],
                           'pitwall.dds': [(0.0, 0.3105, 1.0, 0.373)]},
        'name': 'Watkins Glen International',
        'layout': 'Grand Prix course',
        'country': 'United States',
        'city': 'Watkins Glen, New York',
        # Copernicus DEM at the circuit (Open-Meteo): 484 m
        'baseAltitudeM': 484,
        'pitboxes': 43,
        # The mod's own surface keys (surfaces.ini): CLASSIC is the old line through the Inner Loop (IS_VALID_TRACK=0
        # on the modern layouts), OUT paved ground off the lap and PADDOCK the paddock
        'physicsNodeOverrides': [
            (r'^\d+_?(CLASSIC|OUT|PADDOCK)', 'runoff'),
        ],
        'roadMaterialsByTexture': True,
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        # sections.ini numbers its corners: "Turn 1, The 90"
        'sectionStrip': r'^Turn \d+,\s*',
        'description': 'Watkins Glen International in the Finger Lakes of New York: the 5.4 km Grand Prix course, with the Inner Loop on the back straight and the Boot, the Toe and the Heel, out in the woods. The Six Hours of the Glen is raced here.',
        'credit': {
            'title': 'Watkins Glen International',
            'author': 'LilSki',
            'authorUrl': 'https://www.overtake.gg/members/lilski.218202/',
            'url': 'https://www.overtake.gg/downloads/watkins-glen-international.20204/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/watkins-glen-international.20204/',
        },
    },
    'watkins_glen_short': {
        'folder': 'lilski_watkins_glen',
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 4.3 cm): kept as modelled, not the
        # generic hump. The GT3's line was
        # re-optimised on them (the old one, tuned on the hump, spun it at 3.4 km)
        'modelledKerbs': True,
        'layout_dir': 'short',
        'models_ini': None,
        'kn5_files': ['lilski_watkins_glen.kn5', 'pb.kn5', 'phy.kn5', 'land.kn5', 'trees.kn5', 'st.kn5', 'groove_s.kn5',
                      'cf.kn5', 'people.kn5', 'pitobjects.kn5', 'lights.kn5', 'endurance.kn5'],
        'hideNodes': r'^AC_CREW_',
        # pitwall.dds: the band of Assetto Corsa logos between the I Love NY and NASCAR bands
        'texturePatches': {'signs1.dds': [(0.71, 0.755, 0.99, 0.87)], 'signs3.dds': [(0.0, 0.50, 1.0, 0.60)],
                           'pitwall.dds': [(0.0, 0.3105, 1.0, 0.373)]},
        'name': 'Watkins Glen International',
        'layout': 'Short course',
        'country': 'United States',
        'city': 'Watkins Glen, New York',
        'baseAltitudeM': 484,
        'pitboxes': 43,
        'physicsNodeOverrides': [
            (r'^\d+_?(CLASSIC|OUT|PADDOCK)', 'runoff'),
        ],
        'roadMaterialsByTexture': True,
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        'sectionStrip': r'^Turn \d+,\s*',
        'description': 'Watkins Glen International: the 3.9 km short course, which leaves out the Boot and turns back from the Outer Loop to the start. NASCAR races on it.',
        'credit': {
            'title': 'Watkins Glen International',
            'author': 'LilSki',
            'authorUrl': 'https://www.overtake.gg/members/lilski.218202/',
            'url': 'https://www.overtake.gg/downloads/watkins-glen-international.20204/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/watkins-glen-international.20204/',
        },
    },
    'riverside': {
        'folder': 'riverside',
        # Some of its physics walls are faces 20-80 m tall that lean in over the road, which the converter used to measure
        # by their top edge (raycast_leaning_walls): Turn 9's outside barrier stood 5.1 m inside the drawn wall, over
        # the banked asphalt. --physics-only --shipped-samples measures the run-off and walls again in these stretches
        # (m along the lap): Turn 9, the outside of Turn 6 (0.9 m), the right side from Turn 6 to Turn 7A (0.65 m) and the
        # left side at 2750-2920 m (1.45 m)
        'remeasureEdgesAt': [(1381, 1451), (1586, 2051), (2750, 2918), (4480, 4975)],
        # Turn 9's banking is the mod's road out to the wall (01ROAD, valid track in the mod): past the lap's edge it is
        # driven as track, the race's line kept on the lap's own width
        'validRunoff': [{'from': 4480, 'to': 4975, 'side': 'left'}],
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 6.6 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        # The run into Turn 7A crests at R ~280 m (s ~2010): the default R 400 m limit cut the road 0.34 m under the mod's,
        # past the 0.32 m the drawn road is laid within, so the drawn road stood 0.34 m over the wheels there
        'crestMinRadiusM': 250,
        'layout_dir': 'long',
        'models_ini': None,
        # models_long.ini also lists 3D grass, the parked cars and RVs (veh.kn5, 749k triangles) and the blimp.
        # long.kn5 is the layout's timing gates, rubber, cones and two blocking walls
        'kn5_files': ['riverside.kn5', 'phy.kn5', 'land.kn5', 'long.kn5', 'trees.kn5', 'crowd.kn5', 'misc.kn5'],
        'hideNodes': r'^AC_CREW_',
        'texturePatches': {'signs.dds': [(0.54, 0.43, 0.665, 0.545)]},
        'name': 'Riverside International Raceway',
        'layout': 'Long course',
        'country': 'United States',
        'city': 'Riverside, California',
        # Copernicus DEM at the circuit (Open-Meteo): 494 m
        'baseAltitudeM': 494,
        'pitboxes': 24,
        # The mod's own surface keys (surfaces.ini): one physical road for every layout, its branches valid or not
        # per layout. On the long course LONG (the run down the back straight to Turn 9) and CONFINE count as track;
        # SHORT, DRAG, EXTEND and CUT are paved ground off the lap, PADDOCK the paddock
        'physicsNodeOverrides': [
            (r'^\d+_?(LONG|CONFINE)', 'road'),
            (r'^\d+_?(SHORT|DRAG|EXTEND|CUT|PADDOCK)', 'runoff'),
        ],
        'roadMaterialsByTexture': True,
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        'description': 'Riverside International Raceway in California, as it was in 1988 before it closed: the 5.3 km long course, its back straight running over a kilometre to the banked Turn 9. Formula 1, Can-Am, IndyCar and NASCAR all raced here.',
        'credit': {
            'title': 'Riverside International Raceway',
            'author': 'LilSki',
            'authorUrl': 'https://www.overtake.gg/members/lilski.218202/',
            'url': 'https://www.overtake.gg/downloads/riverside-international-raceway.9492/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/riverside-international-raceway.9492/',
        },
    },
    'riverside_short': {
        'folder': 'riverside',
        # As the long course's: the walls measured again at Turn 9, the outside of Turn 6 and the right side from there to
        # Turn 7A (remeasureEdgesAt), and Turn 9's banking driven as track (validRunoff)
        'remeasureEdgesAt': [(1382, 1452), (1577, 2052), (3281, 3777)],
        'validRunoff': [{'from': 3281, 'to': 3777, 'side': 'left'}],
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 6.6 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        # The run into Turn 7A crests at R ~280 m (s ~2010): the default R 400 m limit cut the road 0.34 m under the mod's,
        # past the 0.32 m the drawn road is laid within, so the drawn road stood 0.34 m over the wheels there
        'crestMinRadiusM': 250,
        'layout_dir': 'short',
        'models_ini': None,
        'kn5_files': ['riverside.kn5', 'phy.kn5', 'land.kn5', 'short.kn5', 'trees.kn5', 'crowd.kn5', 'misc.kn5'],
        'hideNodes': r'^AC_CREW_',
        'texturePatches': {'signs.dds': [(0.54, 0.43, 0.665, 0.545)]},
        'name': 'Riverside International Raceway',
        'layout': 'Short course',
        'country': 'United States',
        'city': 'Riverside, California',
        'baseAltitudeM': 494,
        'pitboxes': 24,
        'physicsNodeOverrides': [
            (r'^\d+_?(LONG|SHORT|CONFINE)', 'road'),
            (r'^\d+_?(DRAG|EXTEND|CUT|PADDOCK)', 'runoff'),
        ],
        'roadMaterialsByTexture': True,
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        'description': 'Riverside International Raceway: the 4.0 km short course, one of the three layouts raced there until it closed in 1989.',
        'credit': {
            'title': 'Riverside International Raceway',
            'author': 'LilSki',
            'authorUrl': 'https://www.overtake.gg/members/lilski.218202/',
            'url': 'https://www.overtake.gg/downloads/riverside-international-raceway.9492/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/riverside-international-raceway.9492/',
        },
    },
    'riverside_nascar': {
        'folder': 'riverside',
        # As the long course's: the walls measured again at Turn 9, the outside of Turn 6 and the left side after it, 1.4 m
        # in (remeasureEdgesAt), and Turn 9's banking driven as track (validRunoff)
        'remeasureEdgesAt': [(1381, 1451), (1511, 1838), (3400, 3895)],
        'validRunoff': [{'from': 3400, 'to': 3895, 'side': 'left'}],
        # It drives on hidden kerb meshes and draws its kerbs apart (relief p90 6.6 cm): kept as modelled, not the generic hump
        'modelledKerbs': True,
        'layout_dir': 'nascar',
        'models_ini': None,
        'kn5_files': ['riverside.kn5', 'phy.kn5', 'land.kn5', 'nascar.kn5', 'trees.kn5', 'crowd.kn5', 'misc.kn5'],
        'hideNodes': r'^AC_CREW_',
        'texturePatches': {'signs.dds': [(0.54, 0.43, 0.665, 0.545)]},
        'name': 'Riverside International Raceway',
        'layout': 'NASCAR course',
        'country': 'United States',
        'city': 'Riverside, California',
        'baseAltitudeM': 494,
        'pitboxes': 24,
        'physicsNodeOverrides': [
            (r'^\d+_?CONFINE', 'road'),
            (r'^\d+_?(LONG|SHORT|DRAG|EXTEND|CUT|PADDOCK)', 'runoff'),
        ],
        'roadMaterialsByTexture': True,
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        'description': 'Riverside International Raceway: the 4.1 km course NASCAR raced on until 1988, through the Esses and round Turn 9.',
        'credit': {
            'title': 'Riverside International Raceway',
            'author': 'LilSki',
            'authorUrl': 'https://www.overtake.gg/members/lilski.218202/',
            'url': 'https://www.overtake.gg/downloads/riverside-international-raceway.9492/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/riverside-international-raceway.9492/',
        },
    },
    'road_america': {
        'folder': 'lilski_road_america',
        # It drives on its drawn kerbs (land.kn5's 01CURB meshes): kept as modelled, not the generic hump. phy.kn5's six
        # 01KERB pieces outside the main corners' apexes have no surfaces.ini key, so the game ignores them; they lie on
        # the drawn kerbs (within 5 cm) and drive as kerb here
        'modelledKerbs': True,
        'layout_dir': '',
        'models_ini': None,
        # models.ini also lists the parked cars and RVs (veh.kn5), Assetto Corsa's pit crews (crew.kn5), camera-facing
        # crowd stand-ins (people.kn5) and the animated marshals, blimp and scout plane (extension objects).
        # spawns.kn5 holds the grid, pit and timing markers, groove.kn5 the rubber
        'kn5_files': ['lilski_road_america.kn5', 'land.kn5', 'spawns.kn5', 'objects.kn5', 'trees.kn5', 'phy.kn5',
                      'groove.kn5', 'generators.kn5'],
        'hideNodes': r'^AC_CREW_',
        # Roadamerica_signage1.dds: the Kunos Simulazioni board between the H&R and Manitou boards
        'texturePatches': {'Roadamerica_signage1.dds': [(0.0, 0.638, 0.5, 0.763)]},
        'name': 'Road America',
        'layout': 'Full circuit',
        'country': 'United States',
        'city': 'Elkhart Lake, Wisconsin',
        # Copernicus DEM at the circuit (Open-Meteo): 296-319 m
        'baseAltitudeM': 310,
        'pitboxes': 43,
        # The mod's own surface keys (surfaces.ini): EXTEND is paved ground beside the lap that counts as track
        # (FRICTION 0.97, IS_VALID_TRACK=1), PADDOCK the paddock (FRICTION 0.95, off the track)
        'physicsNodeOverrides': [
            (r'^\d+_?EXTEND', 'road'),
            (r'^\d+_?PADDOCK', 'runoff'),
        ],
        # Johnr777's buildings and signs (RoadAM_objects1.., drawn with Roadamerica_*.dds) are not asphalt
        'notRoadMaterials': r'^RoadAM_',
        # LilSki's terrain is a mask blending detail textures over a blank carrier
        'bakeMultilayerMasks': True,
        'sectionNames': {'Corvette Bridge / Turn 6': 'Turn 6'},
        'description': 'Road America in the Kettle Moraine of Wisconsin: 6.5 km of long straights and fast sweepers through the woods, from Moraine Sweep and the Carousel to the Kink, Canada Corner and Thunder Valley. IMSA, IndyCar and NASCAR race here.',
        'credit': {
            'title': 'Road America',
            # A joint project: LilSki built the circuit and the land, Johnr777 the buildings and objects
            'author': 'LilSki and Johnr777',
            'url': 'https://www.overtake.gg/downloads/road-america.32732/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/road-america.32732/',
            'note': 'Circuit by LilSki, buildings and objects by Johnr777, TV cameras by Leonardo Ratafiá. Used with permission.',
        },
    },
    'road_america_moto': {
        'folder': 'lilski_road_america',
        # As road_america, on the bike layout's own lane
        'modelledKerbs': True,
        'layout_dir': 'moto',
        'models_ini': None,
        # moto.kn5 is the layout's own: the tyre wall across the Kink and the rubber on its loop
        'kn5_files': ['lilski_road_america.kn5', 'land.kn5', 'spawns.kn5', 'objects.kn5', 'trees.kn5', 'phy.kn5',
                      'groove.kn5', 'generators.kn5', 'moto.kn5'],
        'hideNodes': r'^AC_CREW_',
        'texturePatches': {'Roadamerica_signage1.dds': [(0.0, 0.638, 0.5, 0.763)]},
        'name': 'Road America',
        'layout': 'Motorcycle course',
        'country': 'United States',
        'city': 'Elkhart Lake, Wisconsin',
        'baseAltitudeM': 310,
        'pitboxes': 43,
        'physicsNodeOverrides': [
            (r'^\d+_?EXTEND', 'road'),
            (r'^\d+_?PADDOCK', 'runoff'),
        ],
        'notRoadMaterials': r'^RoadAM_',
        'bakeMultilayerMasks': True,
        'sectionNames': {'Corvette Bridge / Turn 6': 'Turn 6'},
        'description': 'Road America: the motorcycle course, which leaves the Kink for a slower loop of its own to the left and turns back onto the lap through a tight right-hander, 6.5 km in all.',
        'credit': {
            'title': 'Road America',
            'author': 'LilSki and Johnr777',
            'url': 'https://www.overtake.gg/downloads/road-america.32732/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/road-america.32732/',
            'note': 'Circuit by LilSki, buildings and objects by Johnr777, TV cameras by Leonardo Ratafiá. Used with permission.',
        },
    },
    'speedvegas': {
        'folder': 'speedvegas',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['speedvegas.kn5', 'walls.kn5', 'models.kn5', 'models2.kn5', 'models3.kn5', 'models4.kn5',
                      'models5.kn5', 'objects.kn5'],
        'modelledKerbs': True,
        # walls.kn5 draws the tyre walls and fences as well as holding the barriers' physics meshes
        'physicsFiles': (),
        'name': 'SpeedVegas',
        'layout': 'Full circuit',
        'country': 'United States',
        'city': 'Las Vegas, Nevada',
        # Copernicus DEM at the circuit (Open-Meteo): 822 m
        'baseAltitudeM': 822,
        'pitboxes': 10,
        # The mod's own surface names: SURFACE_SAND is a sand patch and SURFACE the paved areas beside the lap
        'physicsNodeOverrides': [
            (r'^\d+_?SURFACE_SAND', 'gravel'),
            (r'^\d+_?SURFACE', 'runoff'),
        ],
        'description': 'SpeedVegas, the driving centre in the desert south of Las Vegas: a 1.8 km clockwise lap between tyre walls, two long straights joined by tight turns and kinks.',
        'credit': {
            'title': 'SpeedVegas',
            'author': 'Gogol',
            'authorUrl': 'https://www.overtake.gg/members/gogol-the-chaos.153450/',
            'url': 'https://www.overtake.gg/downloads/speedvegas-2025.86996/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/speedvegas-2025.86996/',
        },
    },
    # The kart track at the same driving centre, a mod of its own. Unlisted: a kart preview opens it by its link only
    'speedvegas_kart': {
        'folder': 'speedvegas_kart_v4_6',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': ['speedvegas_kart_v4_6.kn5', 'walls.kn5', 'models.kn5', 'models2.kn5'],
        # walls.kn5 draws the tyre walls and fences as well as holding the barriers' physics meshes
        'physicsFiles': (),
        'unlisted': True,
        'name': 'SpeedVegas',
        'layout': 'Kart track',
        'country': 'United States',
        'city': 'Las Vegas, Nevada',
        # The full circuit's site: Copernicus DEM (Open-Meteo), 822 m
        'baseAltitudeM': 822,
        'pitboxes': 10,
        # Hairpins of 4-5 m radius between tyre walls 6-8 m apart
        'sampleSpacingM': 1.5,
        'minWidthM': 5.0,
        'laneMinWidthM': 4.0,
        'minHalfWidthM': 2.0,
        # The author's kart line, a kart's centre a metre from the tyre walls (it is 1.4 m wide, the walls stand at the
        # road's edge): the elastic band's ran 0.7 m from them, and the AI's karts slid into the walls in the hairpins
        'laneLine': {'edgeM': 0.95, 'wallM': 1.05},
        # The same surface names as the full circuit's: SURFACE is the paved ground beside the lap
        'physicsNodeOverrides': [
            (r'^\d+_?SURFACE', 'runoff'),
        ],
        # The tyre-wall blocks lining every lane are 12.7 million triangles, 93 % of the scene: brought down to a few
        # per cent at 3 cm, and the heaviest prop with them
        'simplifyMaterials': [
            (r'^TECPRO_(Red|White)$', 0.03, 0.03),
            (r'^Scene_-_Root$', 0.3, 0.02),
        ],
        'description': 'The kart track at SpeedVegas, the driving centre in the desert south of Las Vegas.',
        'credit': {
            'title': 'SpeedVegas Kart',
            'author': 'Gogol',
            'authorUrl': 'https://www.overtake.gg/members/gogol-the-chaos.153450/',
            'url': 'https://www.overtake.gg/downloads/speedvegas-kart-track-las-vegas.87320/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/speedvegas-kart-track-las-vegas.87320/',
        },
    },
    'willow_springs': {
        'folder': 'willow_springs',
        # big_willow_real: the everyday circuit, the model the physics comes from. The other layout's event dressing and
        # its balloons and blimp (DYNAMIC_OBJECT_n, which get_kn5_list would bake in as static meshes) are added below
        # (`extraModels`, `driftingObjects`)
        'layout_dir': 'big_willow_real',
        'models_ini': None,
        'kn5_files': ['willow_springs_real.kn5'],
        'name': 'Willow Springs International Raceway',
        'layout': 'Big Willow',
        'country': 'United States',
        'city': 'Rosamond, California',
        # Copernicus DEM at the circuit (Open-Meteo): 735-745 m
        'baseAltitudeM': 740,
        'pitboxes': 40,
        # Background is the satellite-photo terrain, also drawn over some ROAD physics meshes off the lap; TRACK_LIGHT
        # the light towers; sml_rock_003 a rocky access path
        'notRoadMaterials': r'^(Background|TRACK_LIGHT|sml_rock_003)$',
        # The ROAD physics meshes off the circuit: the satellite-photo ground (1ROAD2, 17, 20, 22, 24, 25), the paddock's
        # cracked service roads (19, 21) and a rocky path (26). As road they widened the lap before Turn 1 onto the
        # ground beside it, and the racing lines ran there
        'physicsNodeOverrides': [(r'^1ROAD(2|17|19|20|21|22|24|25|26)$', 'runoff')],
        'physicsOverridesFirst': True,
        # Turn 4's crest is R 295 m (taken at ~120 km/h, a car goes light there only past ~190 km/h): the default
        # R 400 m limit cut the profile 0.73 m under it, and the drawn road, laid onto that within 0.32 m, came out
        # stepped
        'crestMinRadiusM': 250,
        # Its skidmark layer (Skidmark01, ksPerPixelAT set to blend) draws blended, not cut out
        'blendedCutouts': True,
        # Its kerbs (1_KERB0-5, drawn and driven on) are 0.45 m strips 1.9 cm proud with a slot every metre: kept as
        # modelled, not flattened into the generic hump
        'modelledKerbs': True,
        # The mod's other layout (big_willow) is this lap dressed for an event day. From its model: the camera truck
        # (OBJ133), the team transporters (OBJ45), a Ferris wheel (OBJ53), a canvas pavilion (OBJ15), tents (OBJ54), a
        # row of parked cars beside them (OBJ213), a light pole with Nukedrop's donation sign (OBJ42) and two banner
        # stands (OBJ9, OBJ154). Its other differences are this model's car parks and buses laid out again and two of
        # its banner rows in other panels, left out as they would stand in the same places
        'extraModels': [{
            'kn5': 'willow_springs.kn5',
            'nodes': r'^OBJ(9|15|42|45|53|54|133|154|213)(_SUB\d+)?$',
        }],
        # That layout's models ini also floats 31 hot-air balloons and a blimp over the circuit
        'driftingObjects': 'models_big_willow.ini',
        'description': 'Willow Springs in the Mojave Desert, California: Big Willow, a fast and open 4.0 km lap of nine turns that climbs over a hill and drops back down to the long front straight.',
        'credit': {
            'title': 'Willow Springs - Big Willow',
            'author': 'Nukedrop',
            'url': 'https://www.overtake.gg/downloads/willow-springs-big-willow.32338/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/willow-springs-big-willow.32338/',
        },
    },
    'las_vegas': {
        'folder': 'lasvegas23',
        'layout_dir': '',
        'models_ini': None,
        'kn5_files': [
            'lasvegas23.kn5', 'lasvegas23-objects.kn5', 'lasvegas23__caesars.kn5', 'paris2.kn5',
            'palazzo.kn5', 'wynn.kn5', 'bellagio-f.kn5', 'south.kn5', 'wheel.kn5', 'cosmo.kn5',
            'wardorf.kn5', 'mariott.kn5', 'hilton.kn5', 'background.kn5', 'msg.kn5', 'bellagio.kn5',
            'lasvegas23-walls.kn5', 'lasvegas23-sf.kn5', 'lasvegas23-stringobjects.kn5',
            'lv-23-start-lights.kn5', 'lasvegas23-buildings.kn5', 'palazzo2.kn5',
            'lasvegas23-objects-extra.kn5', 'heli_yellowfly.kn5', 'heli_hughesfly_00.kn5',
        ],
        'name': 'Las Vegas Strip Circuit',
        'layout': 'Grand Prix layout',
        'country': 'United States',
        'city': 'Las Vegas, Nevada',
        'type': 'street',
        'defaultTimeOfDay': 'night',
        'baseAltitudeM': 610,
        'pitboxes': 30,
        'modelledKerbs': True,
        'blendedCutouts': True,
        'physicsFiles': ('lasvegas23-walls.kn5',),
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^1ASAPHALT$', 'road'),
            (r'^1ASPHALT', 'runoff'),
            (r'^1ROAD1[34]$', 'runoff'),
            (r'^1_PAINTED', 'kerb'),
        ],
        'notRoadMaterials': r'PALAZZO|SOUTH_|kuwait_bridge',
        'hideNodes': r'^(CROWD_STAND|CROWD_SIT)',
        'doubleSidedMaterials': r'metal_frame_40cm|wiremeshl|loxia|BELLAGIO_Shingles|BELLAGIOWallPillar2|baranda_pasarela',
        'singleSidedMaterials': r'^(lv_gs_railings|fence_transparent)$',
        'dedupeSameNormalMaterials': r'^lv_gs_railings$',
        'autoOpaqueMasks': True,
        'atlasSmallMaterials': True,
        # The road, barriers, catch fence and lines run the length of the Strip: chunks spanning the site culled nothing,
        # and the car's reflection probe drew 3 million triangles a cube face (scripts/tracks/split-track-chunks.mjs)
        'splitChunksM': 500,
        'materialMaxTex': [(r'^material1$', 2048)],
        'subdivideSphereMaterials': [(r'^material1$', 1)],
        'noShadowMaterials': r'^(fence_transparent|concrete_wall_nd|metal_surfaces|tecpro_barriers|Aluminum2|Steel_Brushed_Stainless|metal_frame_40cm|vegas-sponsors-main|lv_gs_railings|lv_grandstand_seats|material1|Background|COSMO|SOUTH_|PALAZZO|BELLAGIO|WYNN|WAR_|H1_|vegasbackdrop_1|purewhite|marbles5|Line )',
        'minWidthM': 8.5,
        'maxWidthM': 26.0,
        'maxWidthRatio': 2.2,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        'wallMinGapM': 0.0,
        'wallCapM': 32.0,
        'openWalls': False,
        'autoKn5Emissive': True,
        'autoKn5EmissiveMax': 3.5,
        'autoKn5EmissiveDefault': 2.2,
        'nightEmissiveMaterials': [
            {'match': r'^material1$', 'day': 0.35, 'night': 2.7, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^rgb(_|$)', 'day': 0.25, 'night': 2.8, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^(tv_screen|tv_screens|tv_screens2|vegas-screen-[12]|start_ads)$', 'day': 0.2, 'night': 2.6, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^lv_signs$', 'day': 0.1, 'night': 2.8, 'color': [1.0, 0.98, 0.9], 'emissiveMap': 'extension/lv_signs_emissive.dds', 'spill': True},
            {'match': r'^lv_signs2$', 'day': 0.1, 'night': 2.8, 'color': [1.0, 0.98, 0.9], 'emissiveMap': 'extension/lv_signs2_emissive.dds', 'spill': True},
            {'match': r'^lv_signs3$', 'day': 0.1, 'night': 2.2, 'color': [1.0, 0.98, 0.9], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^PALAZZOwindow_large$', 'day': 0.0, 'night': 2.2, 'color': [1.0, 0.95, 0.85], 'emissiveMap': 'extension/window_large_emissive.dds', 'spill': True},
            {'match': r'^(PALAZZOname_Treasure|PALAZZOname_Island|PALAZZOsands2_1|WYNNtitle|WYNNtop1|PH_LV_logo_1|SOUTH_sign|SOUTH_cirque|COSMOlightup|BELLAGIOBellagio)$', 'day': 0.1, 'night': 3.0, 'color': [1.0, 0.95, 0.82], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^(PALAZZOglass1|PALAZZO_Black_3|PALAZZObottom|PALAZZOpazo3|COSMOpt(800|323)|SOUTH_goldtile|Paris_LV_Eiffel_Glass_1|Ballys_LV_1|WAR_waldorf|torre_02|m_glass|lv-windows)$', 'day': 0.0, 'night': 1.4, 'color': [1.0, 0.93, 0.8], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^brown$', 'day': 0.0, 'night': 1.15, 'color': [1.0, 0.82, 0.48], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^purewhite$', 'day': 0.0, 'night': 1.25, 'color': [0.75, 0.88, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(Kuwait_windows_9|Kuwait_windows_10|Kuwait_glass_[2-5])$', 'day': 0.0, 'night': 1.6, 'color': [0.95, 0.97, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^BELLAGIOWindow', 'day': 0.0, 'night': 1.3, 'color': [1.0, 0.92, 0.78], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(fountain2|bfountain1)$', 'day': 0.0, 'night': 1.6, 'color': [0.85, 0.95, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^led_flag', 'day': 0.15, 'night': 2.5, 'color': [0.3, 1.0, 0.45], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(Hughes500_(Red|Green|White)Light)', 'day': 0.2, 'night': 3.0, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
        ],
        'materialDepthOffset': [
            (r'^(Line White|Line Yellow|Line Red|flat_kerbs_white|flat_kerbs_red|vegas track overlays|tyre_skids[12]|decal5|marbles5|vegas-sponsors-main(\.\d+)?|wall-colours)$', -2),
        ],
        'simplifyMaterials': [
            (r'^concrete_wall_nd$', 0.35, 0.02),
            (r'^(metal_surfaces|tecpro_barriers|Aluminum2|Steel_Brushed_Stainless|metal_frame_40cm|marbles5)', 0.28, 0.04),
            (r'^(concrete_smooth|Metal1|Tents1|Textures (WheeL|Body))', 0.32, 0.05),
        ],
        'turns_override': [
            (225, 'Turn 1 — Harbor Island'),
            (475, 'Turn 3 — Rochelle Ave'),
            (1509, 'Turn 5 — Caesars Forum'),
            (1974, 'Turn 6 — Sphere'),
            (2019, 'Turn 7 — Sphere Chicane'),
            (2154, 'Turn 9 — Sands Ave'),
            (2634, 'Turn 10 — Sands Sweep'),
            (2914, 'Turn 11 — Palazzo Venetian'),
            (3110, 'Turn 12 — Treasure Island'),
            (5098, 'Turn 14 — City Center'),
            (5143, 'Turn 15 — Chicane'),
            (5213, 'Turn 16 — Harmon Ave'),
            (5992, 'Turn 17 — Top Golf'),
        ],
        'description': 'Las Vegas Strip Circuit in Nevada — 6.17 km 17-turn night street circuit racing past the Sphere, Venetian, Palazzo, Wynn, Caesars Palace, Bellagio Fountains, and Paris along Las Vegas Boulevard.',
        'credit': {
            'title': 'Las Vegas 2023',
            'author': 'Nukedrop',
            'url': 'https://www.patreon.com/cw/nukedrop/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.patreon.com/cw/nukedrop/',
            'note': 'UI by Fanapryde; helicopters by Mascot.',
        },
    },
    'jeddah': {
        'folder': 'jeddah21',
        'layout_dir': '',
        'models_ini': 'models.ini',
        'name': 'Jeddah Corniche Circuit',
        'layout': 'Grand Prix layout',
        'country': 'Saudi Arabia',
        'city': 'Jeddah',
        'type': 'street',
        'defaultTimeOfDay': 'night',
        'baseAltitudeM': 5,
        'pitboxes': 28,
        'modelledKerbs': True,
        'blendedCutouts': True,
        'colliderRowsPerSample': 2,
        'roadTwistM': 0.005,
        'minWidthM': 8.5,
        'maxWidthM': 22.0,
        'wallMinGapM': 0.0,
        'wallCapM': 32.0,
        'openWalls': False,
        'notRoadMaterials': r'^(Background|Dazzle\d*|TarmacLightAC)$',
        'physicsNodeOverrides': [
            (r'^1ASPHALT', 'runoff'),
            (r'^1ROAD(18|24)$', 'pit'),
            (r'^1ROAD(19|20|22|23|25|28)$', 'runoff'),
            (r'^PAINT_KERB', 'kerb'),
        ],
        'physicsOverridesFirst': True,
        'hideMaterials': r'^(Grid01|BackColor(_jeddah21_string)?|BackColor2|wire_fence_green)$',
        'hideNodes': r'^MARBLES',
        'hideTextures': r'^(ac_crew|props_pitlane|commiss01|commissario\w*|marshal+\w*)\.dds$',
        'doubleSidedMaterials': r'wire_fence|gstand|fence|flag|bleacher|rail|^green2?$',
        'simplifyMaterials': [
            (r'^tecpro_barriers$', 0.28, 0.08, True),
            (r'^(green|green2|signs_metal|Rail01)$', 0.30, 0.08, True),
            (r'^nd_walls1$', 0.35, 0.06),
        ],
        'materialDepthOffset': [
            (r'^(JapaneseRoadMarkings|main_kerbs|Line White|Line Yellow|Skidmark01|tyre_skids1)$', -2),
        ],
        'nightEmissiveMaterials': [
            {'match': r'^rgb$', 'day': 0.0, 'night': 2.4, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^jeddahglassMaterial$', 'day': 0.0, 'night': 1.5, 'color': [0.85, 0.94, 1.0], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^mat11$', 'day': 0.0, 'night': 14.0, 'color': [1.0, 0.94, 0.80], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^mat7$', 'day': 0.0, 'night': 1.6, 'color': [1.0, 0.97, 0.92], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^mat8$', 'day': 0.0, 'night': 0.8, 'color': [1.0, 0.96, 0.90], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^Pit02c2$', 'day': 0.0, 'night': 0.32, 'color': [1.0, 0.96, 0.90], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(mat18|mat22)$', 'day': 0.0, 'night': 0.55, 'color': [0.88, 0.93, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^mat20$', 'day': 0.0, 'night': 0.30, 'color': [0.90, 0.94, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(mat24|jeddahseats)$', 'day': 0.0, 'night': 0.45, 'color': [0.88, 0.94, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(startgantry|start_ads)$', 'day': 0.0, 'night': 3.5, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^tracksigns$', 'day': 0.0, 'night': 0.45, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^signs_new_1$', 'day': 0.0, 'night': 0.25, 'color': [1.0, 1.0, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^(mat29|mat93|mat97)$', 'day': 0.0, 'night': 2.6, 'color': [1.0, 0.92, 0.78], 'emissiveMap': 'diffuse', 'spill': True},
            {'match': r'^SS 5$', 'day': 0.0, 'night': 1.6, 'color': [0.94, 0.96, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^SS 2$', 'day': 0.0, 'night': 1.2, 'color': [0.96, 0.96, 1.0], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^glassgreen$', 'day': 0.0, 'night': 1.8, 'color': [0.75, 1.0, 0.88], 'emissiveMap': 'diffuse', 'spill': False},
            {'match': r'^led_flag2?$', 'day': 0.1, 'night': 0.7, 'color': [0.4, 0.9, 0.5], 'emissiveMap': 'diffuse', 'spill': False},
        ],
        'description': 'Jeddah Corniche Circuit along the Red Sea waterfront in Saudi Arabia — a 6.17 km high-speed 27-turn floodlit night street circuit featuring blind sweeps, the banked Turn 13 hairpin, and wall-lined esses.',
        'credit': {
            'title': 'Jeddah Corniche Circuit',
            'author': 'Nukedrop',
            'url': 'https://www.patreon.com/cw/nukedrop/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.patreon.com/cw/nukedrop/',
            'note': 'Logo, UI and sections by Fanapryde.',
        },
    },
    'sebring': {
        'folder': 'circuit_sebring2021',
        # It drives on 3D modelled kerbs in str_seb.kn5 (1KERB*), soft-capped to 7.5 cm with a 0.45 m grass-side
        # back-ramp skirt so wheels crossing between grass and kerb never hit a 16-22 cm cliff.
        'modelledKerbs': True,
        'kerbMaxRiseM': 0.075,
        'kerbOuterRampM': 0.45,
        'layout_dir': '',
        'models_ini': None,
        # models.ini also lists 3D static people (pers_seb.kn5, 1.3M triangles); arbis1_seb.kn5 and panost_seb.kn5 are
        # unused alternates omitted by models.ini itself.
        'kn5_files': [
            'circuit_sebring2021.kn5', 'str_seb.kn5', 'objon_seb.kn5', 'arb_seb.kn5', 'arb2_seb.kn5',
            'bat1_seb.kn5', 'potelectbat_seb.kn5', 'escal1_seb.kn5', 'abrcabtra_seb.kn5', 'grill_seb.kn5',
            'fla_seb.kn5',
        ],
        # Hide the remaining static marshal/crowd stand-ins inside objon_seb.kn5 and the 479k-tri off-track Metal2
        # cage (SOBJ274..278, 63 m off track at the Hairpin)
        'hideMaterials': r'^(marshall3persobis|perso2dseb1|persofem1|Metal2)$',
        'name': 'Sebring International Raceway',
        'layout': 'Full circuit',
        'country': 'United States',
        'city': 'Sebring, Florida',
        # Hendricks Field / Sebring, FL elevation: ~18 m above sea level
        'baseAltitudeM': 18,
        'pitboxes': 30,
        # Keep Sebring's macro runway undulations (especially Turn 1 and Turn 17 Sunset Bend) instead of ironing them
        # out with the default 7.5 m Gaussian smoother, and double collider row density for crisp vertical transitions.
        'profileSmoothSamples': 0.75,
        'crestMinRadiusM': 150,
        'colliderRowsPerSample': 2,
        # Snap road edges tightly to the 3D apex kerbs through Bishop / Turn 15 / Le Mans without smearing across bends
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        # Turn 1 and Sunset Bend run across wide WWII airfield concrete runways bounded by barriers rather than kerbs;
        # keep the paved runway apron valid track (stopping Sunset right before the pit-entry lane splits at s~5525).
        'validRunoff': [
            {'from': 320, 'to': 520, 'side': 'left'},
            {'from': 390, 'to': 610, 'side': 'right'},
            {'from': 5225, 'to': 5685, 'side': 'left'},
            {'from': 5225, 'to': 5515, 'side': 'right'},
        ],
        # data/surfaces.ini marks OUT as grass (IS_VALID_TRACK=0). 1ROAD63/64 are overpass ramps beside Sunset Bend.
        # In str_seb.kn5 and circuit_sebring2021.kn5, guardrail posts (barrail/barrail2), black tyre walls (TyreBlack),
        # and vertical concrete walls (Cement001, ContreteBlock01) share 1ROAD* names; keep them as walls.
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+OUT', 'grass'),
            (r'^1ROAD6[34]$', 'runoff'),
        ],
        'physicsMaterialOverrides': [
            (r'^(barrail2?|TyreBlack|Cement001|ContreteBlock01)$', 'wall'),
        ],
        # lgroadat1 uses astroturf2v.dds (green astroturf, not asphalt)
        'notRoadMaterials': r'^(Background|barrail2?|TyreBlack|Cement001|Cement004|ContreteBlock01|lgroadat1)$',
        # Background2Map.dds paints the circuit area white (carrier ~1.0, not LilSki's 0.39 grey) and blends grass/sand
        # through BackgroundMapMask.dds; gain 0.95 keeps natural Florida grass tones, and Grass02.dds feeds ground-detail.ts
        'bakeMultilayerMasks': True,
        'multilayerGain': 0.95,
        'groundDetailMaterials': [
            (r'^Background$', 'Grass02.dds', 14.0),
        ],
        # Sebring's road diffuse textures are near-white (mean sRGB 188-227) authored for AC ksDiffuse=0.14 + txDetail;
        # scale into realistic weathered WWII concrete (TarmacDarkAC) and darker charcoal asphalt (TarmacLightAC)
        'materialBaseColorFactor': [
            (r'^TarmacDarkAC$', [0.25, 0.245, 0.235]),
            (r'^Tarmac ?Light ?AC$', [0.20, 0.20, 0.20]),
            (r'^TarmacLightCracked$', [0.24, 0.24, 0.23]),
            (r'^652_solid$', [0.18, 0.18, 0.18]),
        ],
        # Skidmarks, oil stains, and concrete crack overlays use ksPerPixelAT in AC; export them as soft
        # non-depth-writing decals so they never trigger leafShading alpha-mip pop-in or Z-fight with the road surface
        'decalMaterials': r'^(tracepneu\d*|fiss\d*|tachd?\d*)(_|$)',
        'doubleSidedMaterials': r'grillage|grillenoir|grillagerond|grilleescalier|fence|flag|drap|arbre|tree|rail',
        'autoOpaqueMasks': True,
        'splitChunksM': 500,
        'materialDepthOffset': [
            (r'^(Line White|Line Yellow|Line Red|tracepneu\d*|fiss\d*|tachd?\d*)(_|$)', -2),
        ],
        'simplifyMaterials': [
            # Catch fences (1.1M tris, including grillenoir_grill_seb) and tyre stacks (570k tris)
            (r'^(grillenoir|grillagerond)', 0.15, 0.08, True),
            (r'^(TyreBlue|TyreWhite|TyreBlack)', 0.20, 0.06, True),
            # Overhead power lines (118k tris) and high-poly infield campers/RVs/trucks/scaffolding
            (r'^cableelectplat', 0.25, 0.06, True),
            (r'^(vehicullowa\d+|caravan\d+|camplow\d+|bigtruck\w*|lowvehiculs\d+|minibus1|Vehicles|golf|struccheck|rackpneu|barfer|echafo\w*)', 0.25, 0.08, True),
        ],
        'turns_override': [
            (445, 'Turn 1'),
            (955, 'Turn 3'),
            (1010, 'Turn 4'),
            (1140, 'Turn 5'),
            (2000, 'Turn 7 — Hairpin'),
            (2050, 'Turn 8'),
            (2245, 'Fangio Chicane'),
            (2450, 'Turn 9'),
            (2780, 'Turn 10 — Cunningham'),
            (2880, 'Turn 11 — Collier'),
            (3120, 'Turn 12'),
            (3280, 'Turn 13 — Tower'),
            (3695, 'Tower Exit'),
            (3855, 'Bishop Entry'),
            (4035, 'Turn 14 — Bishop'),
            (4145, 'Turn 15'),
            (4295, 'Turn 16 — Le Mans'),
            (5240, 'Ulmann End'),
            (5395, 'Turn 17 — Sunset Bend'),
        ],
        'description': 'Sebring International Raceway in Florida: a 5.8 km historic circuit laid out across the runways of former Hendricks Army Airfield, famous for its bumpy concrete slabs through Turn 1 and Sunset Bend, the Hairpin, Cunningham, Tower Turn, and Ulmann Straight. Home of the 12 Hours of Sebring.',
        'credit': {
            'title': 'Sebring 2021',
            'author': 'MadBrain',
            'url': 'https://www.overtake.gg/downloads/sebring-2021.51408/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/downloads/sebring-2021.51408/',
        },
    },
    'lusail': {
        'folder': 'losail23',
        'layout_dir': '',
        'models_ini': 'models.ini',
        'name': 'Lusail International Circuit',
        'layout': 'Grand Prix circuit',
        'country': 'Qatar',
        'city': 'Lusail',
        'baseAltitudeM': 13,
        'pitboxes': 46,
        'modelledKerbs': True,
        # Its AI lane's side distances run 6-9 m through most of the lap, where the road is 12-14 m, and put the road's
        # middle up to 3.5 m to one side at Turn 1: the road's own width and middle are the start the edges are found from
        'laneSidesFromRoad': True,
        # A flat kerb runs out past Turn 12's exit: the racing line keeps the car's centre on the road, or the drivers
        # following it run off past the kerb
        'lineMarginM': 0.2,
        # Its materials are numbered (ROADA0001...), so the road's are told by their textures
        'roadMaterialsByTexture': True,
        # surfaces.ini: CARPET is the green painted strip past the kerbs and ROFF the paved run-off, neither one track
        # About 1.5 km round the lap the run-off's fill lies 6-9 mm over the road's outer two metres, which read as
        # run-off there: lowered 2 cm, under the road
        'physicsSinkNodes': [(r'^1roff_new_35$', 0.02)],
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?CARPET', 'runoff'),
            (r'^\d+_?ROFF', 'runoff'),
            # Road pieces laid with the run-off's fill, its red paint and the sponsor logo by the main straight: run-off
            (r'^1road_(07_SUB[01]|12|13|15_SUB[01]|32|34|new_01_2_SUB[01])$', 'runoff'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the giant screens and the clock tower by the pit straight, and the
        # footbridge's banner
        'hideTextures': r'^(ac_crew|props_pitlane|commiss01|commissario\w*|marshal+\w*|abu_brid)\.dds$',
        'hideMaterials': r'^ROADA(3124|3159|3161|3287|3288)$',
        'hideMaterialsIn': ['losail23_objects.kn5', 'losail23_buildings.kn5'],
        # The mod's two-triangle white end of one kerb has no texture coordinates (all NaN): left undrawn, still a kerb
        'hideNodes': r'^1kerb_end_242_s1$',
        'description': 'Lusail International Circuit north of Doha, Qatar: a 5.4 km floodlit desert circuit of fast, flowing medium- and high-speed corners off a kilometre-long main straight, home of the Qatar Grand Prix and the opening MotoGP round.',
        'backCopyFiles': [
            'losail23_wallsinv.kn5', 'losail23_treesinv.kn5', 'losail23_buildingsinv.kn5', 'losail23_buildingsinv2.kn5',
        ],
        # A night race: the lap is floodlit (src/lib/render/circuit-night-lights.ts)
        'defaultTimeOfDay': 'night',
        'credit': {
            'title': 'Losail 2023',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/downloads/losail-2023.54547/',
            'short': None,
            'coAuthors': ['Lucho (LFT)'],
            'note': 'The mod also credits Lucho from LFT rFactor Tracks.',
            'license': "Used with the authors' permission",
            'licenseUrl': 'https://www.overtake.gg/downloads/losail-2023.54547/',
        },
    },
    'korea': {
        'folder': 'korea23',
        'layout_dir': 'gp',
        'models_ini': None,
        # Its layouts share one model and each adds its own layout file (korea_<layout>.kn5: the layout's kerbs, lines
        # and barriers) and sector gates (actime_<layout>.kn5)
        'kn5_files': [
            'korea23.kn5', 'korea_walls.kn5', 'korea_wallsinv.kn5', 'korea_buildings.kn5', 'korea_buildingsinv.kn5',
            'korea_col.kn5', 'korea_trees.kn5', 'korea_objects.kn5', 'korea_groove.kn5', 'korea_digiflags.kn5',
            'startlights.kn5', 'actime_gp.kn5', 'korea_gp.kn5', 'korea_people.kn5', 'korea_peopleinv.kn5',
        ],
        'name': 'Korea International Circuit',
        'layout': 'Grand Prix circuit',
        'country': 'South Korea',
        'city': 'Yeongam',
        'baseAltitudeM': 2,
        'pitboxes': 32,
        'modelledKerbs': True,
        # Its tallest kerbs stand just over 20 cm over the ground behind them, past what a modelled kerb may: their tops
        # are eased down (the tallest to about 16 cm)
        'kerbMaxRiseM': 0.25,
        # Its AI lanes' side distances put the road at 8.5-9.5 m through Turn 1, where it is 17 m: the road's own width
        # and middle are the start the edges are found from
        'laneSidesFromRoad': True,
        # ... as far as a kerb: past some of its kerbs the same asphalt carries on (the pit exit road past Turn 1)
        'laneSidesStopAtKerbs': True,
        'roadCutLines': KOREA_PAINTED_EDGES,
        'paintedEdges': KOREA_GP_PAINTED_EDGES,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        'roadMaterialsByTexture': True,
        # surfaces.ini: ROLD (the first asphalt) and RNEW (the resurfaced stretches) are road, CARPET is the green
        # painted strip past the kerbs and ROFF the paved run-off. ROLD and RNEW share one section of the file, so the
        # shared names don't find ROLD. The file counts its ROLDOFF pieces as track too, but they are the turf past the
        # kerbs, and some ROLD pieces lie beyond the road's edge (the run-off's asphalt out to 39 m, green paint and a
        # sponsor logo): run-off. One of them (1rold_25) is the Short circuit's link, run-off to the other layouts
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?ROLDOFF', 'runoff'),
            ('^1rold_(01_2|03_2|25|262|ff_34|46|54|55|57_2|58_2|60_2)$', 'runoff'),
            (r'^\d+_?ROLD', 'road'),
            (r'^\d+_?RNEW', 'road'),
            (r'^\d+_?CARPET', 'runoff'),
            (r'^\d+_?ROFF', 'runoff'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the parked ambulance and service vans, the start gantry, the pit entry
        # and exit lights (their housings, and the lamps by name), and the curved roof over the tent by the paddock
        'hideTextures': (
            r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|k_ambul|k_vehicl|kor_building_curvedroof_a_d'
            r'|lg_pit_exit_light_a_01_d|core_start_lights_a_01_d)\.dds$'),
        'hideNodes': r'^pitlight(in|out)_SUB\d+$',
        'description': 'Korea International Circuit at Yeongam, South Korea: the 5.6 km Grand Prix circuit, a 1.2 km back straight into a tight hairpin, then a long run of slow and medium-speed corners round the lake, raced anti-clockwise. Home of the Korean Grand Prix from 2010 to 2013.',
        'backCopyFiles': ['korea_wallsinv.kn5', 'korea_buildingsinv.kn5', 'korea_peopleinv.kn5'],
        'credit': {
            'title': 'Korea 2024',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/downloads/korea-2024.61197/',
            'short': None,
            'coAuthors': ['macci dESIGN'],
            'note': 'The mod also credits macci dESIGN.',
            'license': "Used with the authors' permission",
            'licenseUrl': 'https://www.overtake.gg/downloads/korea-2024.61197/',
        },
    },
    'korea_national': {
        'folder': 'korea23',
        'layout_dir': 'nat',
        'models_ini': None,
        # Its layouts share one model and each adds its own layout file (korea_<layout>.kn5: the layout's kerbs, lines
        # and barriers) and sector gates (actime_<layout>.kn5)
        'kn5_files': [
            'korea23.kn5', 'korea_walls.kn5', 'korea_wallsinv.kn5', 'korea_buildings.kn5', 'korea_buildingsinv.kn5',
            'korea_col.kn5', 'korea_trees.kn5', 'korea_objects.kn5', 'korea_groove.kn5', 'korea_digiflags.kn5',
            'startlights.kn5', 'actime_nat.kn5', 'korea_nat.kn5',
        ],
        'name': 'Korea International Circuit',
        'layout': 'National circuit',
        'country': 'South Korea',
        'city': 'Yeongam',
        'baseAltitudeM': 2,
        'pitboxes': 32,
        'modelledKerbs': True,
        # Its tallest kerbs stand just over 20 cm over the ground behind them, past what a modelled kerb may: their tops
        # are eased down (the tallest to about 16 cm)
        'kerbMaxRiseM': 0.25,
        # Its AI lanes' side distances put the road at 8.5-9.5 m through Turn 1, where it is 17 m: the road's own width
        # and middle are the start the edges are found from
        'laneSidesFromRoad': True,
        # ... as far as a kerb: past some of its kerbs the same asphalt carries on (the pit exit road past Turn 1)
        'laneSidesStopAtKerbs': True,
        'roadCutLines': KOREA_PAINTED_EDGES,
        'paintedEdges': KOREA_NATIONAL_PAINTED_EDGES,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        'roadMaterialsByTexture': True,
        # surfaces.ini: ROLD (the first asphalt) and RNEW (the resurfaced stretches) are road, CARPET is the green
        # painted strip past the kerbs and ROFF the paved run-off. ROLD and RNEW share one section of the file, so the
        # shared names don't find ROLD. The file counts its ROLDOFF pieces as track too, but they are the turf past the
        # kerbs, and some ROLD pieces lie beyond the road's edge (the run-off's asphalt out to 39 m, green paint and a
        # sponsor logo): run-off. One of them (1rold_25) is the Short circuit's link, run-off to the other layouts
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?ROLDOFF', 'runoff'),
            ('^1rold_(01_2|03_2|25|262|ff_34|46|54|55|57_2|58_2|60_2)$', 'runoff'),
            (r'^\d+_?ROLD', 'road'),
            (r'^\d+_?RNEW', 'road'),
            (r'^\d+_?CARPET', 'runoff'),
            (r'^\d+_?ROFF', 'runoff'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the parked ambulance and service vans, the start gantry, the pit entry
        # and exit lights (their housings, and the lamps by name), and the curved roof over the tent by the paddock
        'hideTextures': (
            r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|k_ambul|k_vehicl|kor_building_curvedroof_a_d'
            r'|lg_pit_exit_light_a_01_d|core_start_lights_a_01_d)\.dds$'),
        'hideNodes': r'^pitlight(in|out)_SUB\d+$',
        'description': "Korea International Circuit at Yeongam, South Korea: the 3.0 km National circuit, the Grand Prix circuit's twisty second half closed into a lap of its own by a link across the infield.",
        'backCopyFiles': ['korea_wallsinv.kn5', 'korea_buildingsinv.kn5'],
        'credit': {
            'title': 'Korea 2024',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/downloads/korea-2024.61197/',
            'short': None,
            'coAuthors': ['macci dESIGN'],
            'note': 'The mod also credits macci dESIGN.',
            'license': "Used with the authors' permission",
            'licenseUrl': 'https://www.overtake.gg/downloads/korea-2024.61197/',
        },
    },
    'korea_short': {
        'folder': 'korea23',
        'layout_dir': 'short',
        'models_ini': None,
        # Its layouts share one model and each adds its own layout file (korea_<layout>.kn5: the layout's kerbs, lines
        # and barriers) and sector gates (actime_<layout>.kn5)
        'kn5_files': [
            'korea23.kn5', 'korea_walls.kn5', 'korea_wallsinv.kn5', 'korea_buildings.kn5', 'korea_buildingsinv.kn5',
            'korea_col.kn5', 'korea_trees.kn5', 'korea_objects.kn5', 'korea_groove.kn5', 'korea_digiflags.kn5',
            'startlights.kn5', 'actime_short.kn5', 'korea_short.kn5', 'korea_people.kn5', 'korea_peopleinv.kn5',
        ],
        'name': 'Korea International Circuit',
        'layout': 'Short Grand Prix circuit',
        'country': 'South Korea',
        'city': 'Yeongam',
        'baseAltitudeM': 2,
        'pitboxes': 32,
        'modelledKerbs': True,
        # Its tallest kerbs stand just over 20 cm over the ground behind them, past what a modelled kerb may: their tops
        # are eased down (the tallest to about 16 cm)
        'kerbMaxRiseM': 0.25,
        # Its AI lanes' side distances put the road at 8.5-9.5 m through Turn 1, where it is 17 m: the road's own width
        # and middle are the start the edges are found from
        'laneSidesFromRoad': True,
        # ... as far as a kerb: past some of its kerbs the same asphalt carries on (the pit exit road past Turn 1)
        'laneSidesStopAtKerbs': True,
        'roadCutLines': KOREA_PAINTED_EDGES,
        'paintedEdges': KOREA_SHORT_PAINTED_EDGES,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        'roadMaterialsByTexture': True,
        # surfaces.ini: ROLD (the first asphalt) and RNEW (the resurfaced stretches) are road, CARPET is the green
        # painted strip past the kerbs and ROFF the paved run-off. ROLD and RNEW share one section of the file, so the
        # shared names don't find ROLD. The file counts its ROLDOFF pieces as track too, but they are the turf past the
        # kerbs, and some ROLD pieces lie beyond the road's edge (the run-off's asphalt out to 39 m, green paint and a
        # sponsor logo): run-off. One of them (1rold_25) is the Short circuit's link, run-off to the other layouts
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?ROLDOFF', 'runoff'),
            ('^1rold_(01_2|03_2|262|ff_34|46|54|55|57_2|58_2|60_2)$', 'runoff'),
            (r'^\d+_?ROLD', 'road'),
            (r'^\d+_?RNEW', 'road'),
            (r'^\d+_?CARPET', 'runoff'),
            (r'^\d+_?ROFF', 'runoff'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the parked ambulance and service vans, the start gantry, the pit entry
        # and exit lights (their housings, and the lamps by name), and the curved roof over the tent by the paddock
        'hideTextures': (
            r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|k_ambul|k_vehicl|kor_building_curvedroof_a_d'
            r'|lg_pit_exit_light_a_01_d|core_start_lights_a_01_d)\.dds$'),
        'hideNodes': r'^pitlight(in|out)_SUB\d+$',
        'description': "Korea International Circuit at Yeongam, South Korea: the 3.3 km Short Grand Prix circuit, the opening hairpin and back straight cut short by a link to the lap's second half.",
        'backCopyFiles': ['korea_wallsinv.kn5', 'korea_buildingsinv.kn5', 'korea_peopleinv.kn5'],
        'credit': {
            'title': 'Korea 2024',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/downloads/korea-2024.61197/',
            'short': None,
            'coAuthors': ['macci dESIGN'],
            'note': 'The mod also credits macci dESIGN.',
            'license': "Used with the authors' permission",
            'licenseUrl': 'https://www.overtake.gg/downloads/korea-2024.61197/',
        },
    },
    'hokkaido': {
        'folder': '74_hokkaido',
        'layout_dir': 'gp',
        'models_ini': None,
        # Its layouts share one model and each adds its own layout file (hokkaido_layout_<layout>.kn5) and sector gates
        # (actime_<layout>.kn5)
        'kn5_files': [
            '74_hokkaido.kn5', 'actime_gp.kn5', 'hokkaido_walls.kn5', 'hokkaido_walls_inv.kn5', 'hokkaido_col.kn5',
            'hokkaido_signs.kn5', 'hokkaido_layout_gp.kn5', 'hokkaido_buildings.kn5', 'hokkaido_buildings_inv.kn5',
            'hokkaido_objects.kn5', 'startlights.kn5', 'hokkaido_digiflags.kn5', 'hokkaido_sponsors.kn5',
            'hokkaido_trees.kn5', 'hokkaido_trees2.kn5', 'hokkaido_groove.kn5', 'hokkaido_buildings_exterior.kn5',
            'hokkaido_buildings_ferris.kn5',
        ],
        'name': 'Hokkaido SpeedWorld',
        'layout': 'Grand Prix circuit',
        'country': 'Japan',
        'city': 'Hokkaido',
        # A fictional circuit: no real site, so sea level
        'baseAltitudeM': 0,
        'pitboxes': 40,
        'modelledKerbs': True,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        # Paved ground carries on past the paint on one outfield bend: the lines keep their centre inside the edge
        'lineMarginM': 0.6,
        'roadMaterialsByTexture': True,
        # surfaces.ini: ROFF is the paved run-off, ASTRO the green painted strip past the kerbs, WATER the lake's edge.
        # Its road pieces laid with the run-off's fill, and the kart track beside the pits, are run-off, the East and
        # West circuits' links (1road_s0_road_fill_0102, 1road_s2_road_fill_0102) too
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?ROFF', 'runoff'),
            (r'^\d+_?ASTRO', 'runoff'),
            (r'^1road_(kart_\w+|01|alt_01|fill_0101|(\d+|ta27|s0|s2)_road_fill_\d+)$', 'runoff'),
            (r'^\d+_?WATER', 'grass'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the parked ambulance and service vans, the start gantry, one banner, and
        # the photo on the pit building's screens
        'hideTextures': (
            r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|k_ambul|k_vehicl|browners_mobile|spo_assetto'
            r'|spo_startlights|cyclon|cyclon_live)\.dds$'),
        'description': 'Hokkaido SpeedWorld, a fictional circuit in northern Japan: the 5.4 km Grand Prix circuit, anti-clockwise, joining the East and West loops past the lake and the ferris wheel.',
        'backCopyFiles': ['hokkaido_walls_inv.kn5', 'hokkaido_buildings_inv.kn5'],
        'credit': {
            'title': 'Hokkaido SpeedWorld',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'note': "A fictional circuit designed by Browners055 and built by chilenaoexiste; the permission is chilenaoexiste's and covers chilenaoexiste's work.",
            'noteInCredits': True,
        },
    },
    'hokkaido_east': {
        'folder': '74_hokkaido',
        'layout_dir': 'east',
        'models_ini': None,
        # Its layouts share one model and each adds its own layout file (hokkaido_layout_<layout>.kn5) and sector gates
        # (actime_<layout>.kn5)
        'kn5_files': [
            '74_hokkaido.kn5', 'actime_east.kn5', 'hokkaido_walls.kn5', 'hokkaido_walls_inv.kn5', 'hokkaido_col.kn5',
            'hokkaido_signs.kn5', 'hokkaido_layout_east.kn5', 'hokkaido_buildings.kn5', 'hokkaido_buildings_inv.kn5',
            'hokkaido_objects.kn5', 'startlights.kn5', 'hokkaido_digiflags.kn5', 'hokkaido_sponsors.kn5',
            'hokkaido_trees.kn5', 'hokkaido_trees2.kn5', 'hokkaido_groove.kn5', 'hokkaido_buildings_exterior.kn5',
            'hokkaido_buildings_ferris.kn5',
        ],
        'name': 'Hokkaido SpeedWorld',
        'layout': 'East circuit',
        'country': 'Japan',
        'city': 'Hokkaido',
        # A fictional circuit: no real site, so sea level
        'baseAltitudeM': 0,
        'pitboxes': 40,
        'modelledKerbs': True,
        'paintedEdges': HOKKAIDO_EAST_PAINTED_EDGES,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        'roadMaterialsByTexture': True,
        # surfaces.ini: ROFF is the paved run-off, ASTRO the green painted strip past the kerbs, WATER the lake's edge.
        # Its road pieces laid with the run-off's fill, and the kart track beside the pits, are run-off, but for the
        # link this circuit runs on (1road_s0_road_fill_0102)
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?ROFF', 'runoff'),
            (r'^\d+_?ASTRO', 'runoff'),
            (r'^1road_(kart_\w+|01|alt_01|fill_0101|(\d+|ta27|s2)_road_fill_\d+)$', 'runoff'),
            (r'^\d+_?WATER', 'grass'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the parked ambulance and service vans, the start gantry, one banner, and
        # the photo on the pit building's screens
        'hideTextures': (
            r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|k_ambul|k_vehicl|browners_mobile|spo_assetto'
            r'|spo_startlights|cyclon|cyclon_live)\.dds$'),
        'description': 'Hokkaido SpeedWorld, a fictional circuit in northern Japan: the 2.9 km East circuit, anti-clockwise.',
        'backCopyFiles': ['hokkaido_walls_inv.kn5', 'hokkaido_buildings_inv.kn5'],
        'credit': {
            'title': 'Hokkaido SpeedWorld',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'note': "A fictional circuit designed by Browners055 and built by chilenaoexiste; the permission is chilenaoexiste's and covers chilenaoexiste's work.",
            'noteInCredits': True,
        },
    },
    'hokkaido_west': {
        'folder': '74_hokkaido',
        'layout_dir': 'west',
        'models_ini': None,
        # Its layouts share one model and each adds its own layout file (hokkaido_layout_<layout>.kn5) and sector gates
        # (actime_<layout>.kn5)
        'kn5_files': [
            '74_hokkaido.kn5', 'actime_west.kn5', 'hokkaido_walls.kn5', 'hokkaido_walls_inv.kn5', 'hokkaido_col.kn5',
            'hokkaido_signs.kn5', 'hokkaido_layout_west.kn5', 'hokkaido_buildings.kn5', 'hokkaido_buildings_inv.kn5',
            'hokkaido_objects.kn5', 'startlights.kn5', 'hokkaido_digiflags.kn5', 'hokkaido_sponsors.kn5',
            'hokkaido_trees.kn5', 'hokkaido_trees2.kn5', 'hokkaido_groove.kn5', 'hokkaido_buildings_exterior.kn5',
            'hokkaido_buildings_ferris.kn5',
        ],
        'name': 'Hokkaido SpeedWorld',
        'layout': 'West circuit',
        'country': 'Japan',
        'city': 'Hokkaido',
        # A fictional circuit: no real site, so sea level
        'baseAltitudeM': 0,
        'pitboxes': 40,
        'modelledKerbs': True,
        'paintedEdges': HOKKAIDO_WEST_PAINTED_EDGES,
        'refinePasses': 3,
        'refineMedianSamples': 3,
        'refineSmoothSamples': 0.8,
        'refineShiftSmoothSamples': 0.8,
        # Paved ground carries on past the paint on one outfield bend: the lines keep their centre inside the edge
        'lineMarginM': 0.6,
        'roadMaterialsByTexture': True,
        # surfaces.ini: ROFF is the paved run-off, ASTRO the green painted strip past the kerbs, WATER the lake's edge.
        # Its road pieces laid with the run-off's fill, and the kart track beside the pits, are run-off, but for the
        # link this circuit runs on (1road_s2_road_fill_0102)
        'physicsOverridesFirst': True,
        'physicsNodeOverrides': [
            (r'^\d+_?ROFF', 'runoff'),
            (r'^\d+_?ASTRO', 'runoff'),
            (r'^1road_(kart_\w+|01|alt_01|fill_0101|(\d+|ta27|s0)_road_fill_\d+)$', 'runoff'),
            (r'^\d+_?WATER', 'grass'),
            (r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)', 'wall'),
        ],
        # Left out: the marshals and pit crew, the parked ambulance and service vans, the start gantry, one banner, and
        # the photo on the pit building's screens
        'hideTextures': (
            r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|k_ambul|k_vehicl|browners_mobile|spo_assetto'
            r'|spo_startlights|cyclon|cyclon_live)\.dds$'),
        'description': 'Hokkaido SpeedWorld, a fictional circuit in northern Japan: the 2.5 km West circuit, anti-clockwise.',
        'backCopyFiles': ['hokkaido_walls_inv.kn5', 'hokkaido_buildings_inv.kn5'],
        'credit': {
            'title': 'Hokkaido SpeedWorld',
            'author': 'chilenaoexiste',
            'authorUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'url': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'short': None,
            'license': 'Used with permission',
            'licenseUrl': 'https://www.overtake.gg/members/chilenaoexiste.913634/',
            'note': "A fictional circuit designed by Browners055 and built by chilenaoexiste; the permission is chilenaoexiste's and covers chilenaoexiste's work.",
            'noteInCredits': True,
        },
    },
}


def log(*a):
    print(*a, flush=True)


class _Reader:
    def __init__(self, data):
        self.b = memoryview(data)
        self.o = 0

    def take(self, n):
        # Past the end, or backwards (a damaged length, which would read the same bytes round and round)
        if n < 0 or self.o + n > len(self.b):
            raise ValueError('it ends before what it says it holds')
        v = self.b[self.o:self.o + n]
        self.o += n
        return v

    def i32(self):
        return struct.unpack('<i', self.take(4))[0]

    def u8(self):
        return self.take(1)[0]

    def f32(self, n=1):
        v = np.frombuffer(self.take(4 * n), '<f4').astype(np.float64)
        return v[0] if n == 1 else v

    def str(self):
        return bytes(self.take(self.i32())).decode('utf-8', 'replace')


def _kn5_texture_record_at(b, o):
    """Whether a kn5 texture record (flag, name length, name, size, bytes) plausibly starts at `o`."""
    if o + 8 > len(b):
        return False
    flag, n = struct.unpack_from('<ii', b, o)
    if flag not in (0, 1) or not 0 < n <= 1024 or o + 12 + n > len(b):
        return False
    name = bytes(b[o + 8:o + 8 + n])
    size = struct.unpack_from('<i', b, o + 8 + n)[0]
    return all(32 <= c < 127 or c >= 128 for c in name) and 0 < size <= len(b) - (o + 12 + n)


def _kn5_materials_at(b, o):
    """Whether the material section plausibly starts at `o`: where an empty texture record is the section's last."""
    if o + 8 > len(b):
        return False
    n, k = struct.unpack_from('<ii', b, o)
    if n == 0:
        return True
    if not 0 < n < 100000 or not 0 < k <= 1024 or o + 12 + k > len(b):
        return False
    k2 = struct.unpack_from('<i', b, o + 8 + k)[0]
    return 0 < k2 <= 256 and o + 12 + k + k2 <= len(b)


# A coordinate past this (m) is no part of a model: a damaged file's, or an exporter's overflow
WILD_M = 1e6


def sound_mesh(v, idx, floats):
    """A kn5 mesh's vertices and triangles without what a damaged file or a broken exporter leaves in them, and how many
    triangles that took: those naming a vertex the mesh hasn't, or one whose place is no number (or past WILD_M), which
    a graphics card draws as nothing or as a spike across the scene; and a normal or UV (the columns `floats`) that is
    no number made 0. A sound mesh comes back as it is"""
    n = len(v)
    wild = ~(np.abs(v[:, :3]) < WILD_M).all(1)
    odd = ~np.isfinite(v[:, floats])
    past = len(idx) > 0 and int(idx.max()) >= n
    if not past and not wild.any() and not odd.any():
        return v, idx, 0
    v = v.copy()
    tri = idx[:len(idx) // 3 * 3].reshape(-1, 3)
    ok = (tri < n).all(1)
    ok[ok] = ~wild[tri[ok]].any(1)
    v[:, floats] = np.where(odd, 0, v[:, floats])
    if wild.any():
        v[wild, :3] = 0 if wild.all() else v[~wild, :3][0]
    return v, tri[ok].reshape(-1), int((~ok).sum())


def read_kn5_full(path):
    """Reads a KN5 file including mesh `renderable` flag and ancestor `active` state."""
    r = _Reader(open(path, 'rb').read())
    if bytes(r.take(6)) != b'sc6969':
        raise ValueError(f'{path}: not a kn5 file')
    version = r.i32()
    if version > 5:
        r.i32()
    textures = {}
    for _ in range(r.i32()):
        # An empty record some exporters write first: four zero bytes, counted as one of the textures
        if not _kn5_texture_record_at(r.b, r.o) and r.b[r.o:r.o + 4] == bytes(4) and (
                _kn5_texture_record_at(r.b, r.o + 4) or _kn5_materials_at(r.b, r.o + 4)):
            r.take(4)
            continue
        r.i32()
        tname = r.str()
        textures[tname] = bytes(r.take(r.i32()))
    materials = []
    for _ in range(r.i32()):
        mname, shader = r.str(), r.str()
        blend, tested = r.u8(), bool(r.u8())
        r.i32()
        props = {}
        for _ in range(r.i32()):
            pname = r.str()
            fval = float(r.f32())
            vec_vals = r.f32(9)
            props[pname] = fval
            props[pname + '_vec3'] = vec_vals[2:5].tolist()
        maps = {}
        for _ in range(r.i32()):
            slot = r.str()
            r.i32()
            maps[slot] = r.str()
        materials.append({
            'name': mname,
            'shader': shader,
            'blend': blend,
            'alpha_tested': tested,
            'props': props,
            'maps': maps,
        })

    nodes = []
    lost = 0

    def parse_node(parent_mat, parent_active):
        nonlocal lost
        kind = r.i32()
        name = r.str()
        nchild = r.i32()
        active = bool(r.u8()) and parent_active
        mat4 = parent_mat
        mesh = None
        if kind == 1:
            local = r.f32(16).reshape(4, 4).T
            if MOD_IMPORT and not (np.abs(local) < WILD_M).all():
                local = np.eye(4)
            mat4 = parent_mat @ local
        elif kind in (2, 3):
            cast_shadow = bool(r.u8())
            visible, transparent = bool(r.u8()), bool(r.u8())
            if kind == 3:
                for _ in range(r.i32()):
                    r.str()
                    r.take(64)
            n = r.i32()
            stride = 44 if kind == 2 else 76
            v = np.frombuffer(r.take(n * stride), '<f4').reshape(n, stride // 4).astype(np.float32)
            idx = np.frombuffer(r.take(r.i32() * 2), '<u2').copy()
            mat_idx = r.i32()
            r.i32()
            r.take(8)
            renderable = True
            if kind == 2:
                r.take(16)
                renderable = bool(r.u8())
            if MOD_IMPORT:
                if not 0 <= mat_idx < len(materials):
                    raise ValueError(f'the mesh {name} names a material the model has not')
                v, idx, gone = sound_mesh(v, idx, [3, 4, 5, 6, 7])
                lost += gone
            mesh = {
                'pos': v[:, 0:3],
                'nrm': v[:, 3:6],
                'uv': v[:, 6:8],
                'idx': idx,
                'mat': mat_idx,
                'visible': visible,
                'transparent': transparent,
                'renderable': renderable,
                'cast_shadow': cast_shadow,
            }
        nodes.append({
            'name': name,
            'kind': kind,
            'active': active,
            'world': mat4,
            'mesh': mesh,
        })
        for _ in range(nchild):
            parse_node(mat4, active)

    parse_node(np.eye(4), True)
    if lost:
        log(f'  {os.path.basename(path)}: {lost} damaged triangles (naming no vertex of their mesh, or one at no place), left out')
    return textures, materials, nodes


# Set by a mod's import (mod_main): the files of a mod no one has looked at are read as leniently as the game reads them
MOD_IMPORT = False
# A mod's import: called with how far through the layout's build it is (0-1) and what comes next, for the player's
# progress lines (mod_main)
MOD_PROGRESS = None


def stage(frac, what):
    if MOD_PROGRESS is not None:
        MOD_PROGRESS(frac, what)


def parse_ac_ini(path):
    cp = configparser.ConfigParser(strict=False, inline_comment_prefixes=(';', '//'))
    cp.optionxform = str
    if os.path.exists(path) and MOD_IMPORT:
        # A mod's INI files may be UTF-16, and may hold lines the game skips (no "=", a stray word): what reads is kept,
        # as the game keeps it
        txt = ac_mod_entry.decode_text(open(path, 'rb').read())
        head = re.search(r'^\s*\[', txt, re.M)
        try:
            cp.read_string(txt[head.start():] if head else '')
        except configparser.Error:
            pass
    elif os.path.exists(path):
        # utf-8-sig: some mods' INI files start with a byte-order mark, which hides the first section header
        txt = open(path, 'r', encoding='utf-8-sig', errors='replace').read()
        # Some start with a line before the first section (Bridgehampton's surfaces.ini: a version number, "2.0")
        head = re.search(r'^\s*\[', txt, re.M)
        cp.read_string(txt[head.start():] if head else '')
    return cp


def get_kn5_list(cfg):
    base = cfg['base_dir']
    if cfg.get('kn5_files') is not None:
        out = []
        for f in cfg['kn5_files']:
            rel = ac_mod_entry.track_path(base, f)
            if rel is None:
                raise ac_mod_entry.EntryError(f'kn5_files: {f!r} is outside the track folder')
            out.append(rel)
        return out
    ini_path = ac_mod_entry.resolve_track_path(base, cfg['models_ini'], 'models_ini')
    cp = parse_ac_ini(ini_path)
    out = []
    for sec in cp.sections():
        if sec.startswith('MODEL_') or sec.startswith('DYNAMIC_OBJECT_'):
            # Only the track folder's own models: a FILE outside it (an absolute path, '..') is never read
            f = ac_mod_entry.model_path(base, cp[sec].get('FILE', ''))
            if f and f.lower().endswith('.kn5') and os.path.exists(os.path.join(base, f)):
                if f not in out:
                    out.append(f)
    return out


def _compose_ini_matrix(pos, rot_deg):
    """Build a 4x4 world transform from AC models.ini POSITION (x, y, z) and ROTATION (deg)."""
    M = np.eye(4, dtype=np.float64)
    rx, ry, rz = (math.radians(float(a)) for a in rot_deg)
    if rx or ry or rz:
        cx, sx = math.cos(rx), math.sin(rx)
        cy, sy = math.cos(ry), math.sin(ry)
        cz, sz = math.cos(rz), math.sin(rz)
        Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], np.float64)
        Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], np.float64)
        Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], np.float64)
        M[:3, :3] = Ry @ Rx @ Rz
    M[:3, 3] = [float(p) for p in pos]
    return M


def ac_model_matrix(pos, rot_deg):
    """A mod's model where its models INI puts it (POSITION, ROTATION), as a 4x4 transform. Assetto Corsa reads ROTATION
    as degrees of heading (about y), pitch (about x) and roll (about z), each the other way round from the right-hand
    rule in the KN5's own axes, the roll turned first and the heading last. Measured on the mods: Kunos's start lights
    (100.kn5) face along the AI lane at Barcelona, Highlands and the Nordschleife only with the heading that way
    round (across it by 66, 34 and 88 degrees with it the other way), and the marshals modelled lying down
    (ROTATION h, 90, 0) stand on the ground only with the pitch that way round and turned before the heading (upside
    down or leaning otherwise). No mod in the library sets a roll, so its direction is the others' by analogy"""
    h, p, r = (math.radians(float(a)) for a in rot_deg)
    ch, sh = math.cos(h), math.sin(h)
    cp_, sp = math.cos(p), math.sin(p)
    cr, sr = math.cos(r), math.sin(r)
    yaw = np.array([[ch, 0, -sh], [0, 1, 0], [sh, 0, ch]], np.float64)
    pitch = np.array([[1, 0, 0], [0, cp_, sp], [0, -sp, cp_]], np.float64)
    roll = np.array([[cr, sr, 0], [-sr, cr, 0], [0, 0, 1]], np.float64)
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = yaw @ pitch @ roll
    M[:3, 3] = [float(x) for x in pos]
    return M


def get_kn5_transforms(cfg):
    """Per-KN5 world transforms from models*.ini POSITION/ROTATION and optional cfg['kn5Transforms']."""
    base = cfg['base_dir']
    candidates = []
    if cfg.get('models_ini'):
        ac_mod_entry.resolve_track_path(base, cfg['models_ini'], 'models_ini')
        candidates.append(cfg['models_ini'])
    if cfg.get('layout_dir'):
        lay_rel = ac_mod_entry.track_path(base, cfg['layout_dir'], allow_empty=True)
        if lay_rel is None:
            raise ac_mod_entry.EntryError(f"layout_dir: {cfg['layout_dir']!r} is outside the track folder")
        candidates.append(f'models_{lay_rel}.ini')
    candidates.append('models.ini')
    # A mod's models INI places its models itself (`kn5Placements`): read here, a model it moves would move the copy
    # it also draws where it was modelled
    if '_auto' in cfg:
        candidates = []
    out = {}
    for rel in candidates:
        ini_path = ac_mod_entry.resolve_track_path(base, rel, 'models_ini')
        if not os.path.exists(ini_path):
            continue
        cp = parse_ac_ini(ini_path)
        for sec in cp.sections():
            if not sec.startswith('MODEL_'):
                continue
            f = ac_mod_entry.model_path(base, cp[sec].get('FILE', ''))
            if not f:
                continue
            pos = [float(x) for x in cp[sec].get('POSITION', '0,0,0').split(',')]
            rot = [float(x) for x in cp[sec].get('ROTATION', '0,0,0').split(',')]
            if any(abs(v) > 1e-6 for v in pos) or any(abs(v) > 1e-6 for v in rot):
                out[f.lower()] = _compose_ini_matrix(pos, rot)
        break
    for f, tr in (cfg.get('kn5Transforms') or {}).items():
        pos = tr.get('position', [0, 0, 0])
        rot = tr.get('rotation', [0, 0, 0])
        out[f.lower()] = _compose_ini_matrix(pos, rot)
    return out


# Slots in the drifting objects' table (src/lib/render/drifting-objects.ts, DRIFT_SLOTS): a vertex's `_DRIFT` value is
# (slot + 0.5) / DRIFT_SLOTS, which the GLB's 12-bit quantization keeps apart
DRIFT_SLOTS = 32
# Drifting objects that share one mesh are drawn over an atlas of their textures in tiles of DRIFT_TILE px, each image
# wrapped round into a DRIFT_GUTTER px border (AC wraps their UVs a little past 0..1, and the border keeps the mipmaps
# of the neighbouring tiles out)
DRIFT_TILE = 256
DRIFT_GUTTER = 8


def apply_texture_patches(cfg, tex_pool):
    """`texturePatches`: {texture: [(x0, y0, x1, y1) as fractions of its width and height]}, each rectangle painted over
    in its own median colour: a panel of a sign atlas that must not be drawn, where hiding by texture would take every
    other sign on the atlas with it. Also run by scripts/tracks/hires_track_textures.py on the larger originals"""
    for tname, rects in cfg.get('texturePatches', {}).items():
        if tname not in tex_pool:
            log(f'  texture patch: {tname} not found')
            continue
        im = decode_rgba(tex_pool[tname])
        a = np.asarray(im).copy()
        h, w = a.shape[:2]
        for x0, y0, x1, y1 in rects:
            r = (slice(round(y0 * h), round(y1 * h)), slice(round(x0 * w), round(x1 * w)))
            a[r[0], r[1], :3] = np.median(a[r[0], r[1], :3].reshape(-1, 3), 0).astype(np.uint8)
        buf = io.BytesIO()
        Image.fromarray(a, 'RGBA').save(buf, 'PNG')
        tex_pool[tname] = buf.getvalue()
        log(f'  texture patch: {tname}, {len(rects)} rectangle(s) painted over')


def merge_kn5_assets(t_dict, mats, kf, tex_pool, materials, seen_mat_names):
    """Adds another KN5's textures and materials to the pools: a texture name already holding other bytes, and a
    material name already given to a different material, get the file's name added. Returns the offset of its
    materials in `materials`"""
    stem = os.path.splitext(os.path.basename(kf))[0].replace(' ', '_')
    renamed = {}
    for tname, raw in t_dict.items():
        if tname in tex_pool and tex_pool[tname] != raw:
            root_, ext = os.path.splitext(tname)
            renamed[tname] = f'{root_}@{stem}{ext}'
            tex_pool[renamed[tname]] = raw
        else:
            tex_pool[tname] = raw
    for m in mats:
        m['maps'] = {slot: renamed.get(t, t) for slot, t in m['maps'].items()}
        sig = (m['name'], m['shader'], m['blend'], m['alpha_tested'], m['maps'].get('txDiffuse'))
        if m['name'] in seen_mat_names and seen_mat_names[m['name']] != sig:
            m['name'] = f"{m['name']}_{stem}"
        seen_mat_names[m['name']] = sig
    offset = len(materials)
    materials.extend(mats)
    return offset


def world_mesh(nd):
    """A KN5 mesh node's positions and normals in the model's space"""
    m, w = nd['mesh'], nd['world']
    pos = (m['pos'] @ w[:3, :3].T) + w[:3, 3]
    nrm = m['nrm'] @ w[:3, :3].T
    nlen = np.linalg.norm(nrm, axis=1, keepdims=True)
    nrm = np.where(nlen > 1e-9, nrm / np.maximum(nlen, 1e-9), np.array([0.0, 1.0, 0.0], np.float32))
    return pos.astype(np.float32), nrm.astype(np.float32)


def extra_model_items(cfg, tex_pool, materials, seen_mat_names):
    """`extraModels`: [{`kn5`, `nodes` (regex of node names), optional `hideTextures`}], meshes drawn from another of the
    mod's models (the props of a layout dressed for an event), never physics. Each mesh is tagged with its file
    (`fromModel`), which keeps it in nodes of its own"""
    items = []
    base = cfg['base_dir']
    for spec in cfg.get('extraModels', ()):
        kf = spec['kn5']
        kpath = ac_mod_entry.resolve_track_path(base, kf, 'extraModels')
        t_dict, mats, nodes = read_kn5_full(kpath)
        moff = merge_kn5_assets(t_dict, mats, kf, tex_pool, materials, seen_mat_names)
        n_items = n_tris = 0
        for nd in nodes:
            m = nd['mesh']
            if m is None or not re.search(spec['nodes'], nd['name']):
                continue
            mat = mats[m['mat']]
            if not (nd['active'] and m['visible'] and m['renderable']) or mat['shader'].lower() == 'ksgrass':
                continue
            if spec.get('hideTextures') and re.search(spec['hideTextures'], mat['maps'].get('txDiffuse', ''), re.I):
                continue
            pos, nrm = world_mesh(nd)
            items.append({
                'name': nd['name'],
                'pos': pos,
                'nrm': nrm,
                'uv': m['uv'].astype(np.float32),
                'idx': m['idx'],
                'mat': m['mat'] + moff,
                'transparent': m['transparent'],
                'physics': None,
                'matName': mat['name'],
                'fromModel': kf,
            })
            n_items += 1
            n_tris += len(m['idx']) // 3
        log(f'  {kf}: {n_items} meshes ({n_tris} triangles) of its props drawn')
    return items


def drift_atlas(images):
    """One image of DRIFT_TILE px tiles, 8 to a row; returns it and each tile's (x, y) in px"""
    cols = min(8, len(images))
    rows = math.ceil(len(images) / cols)
    inner = DRIFT_TILE - 2 * DRIFT_GUTTER
    atlas = Image.new('RGB', (cols * DRIFT_TILE, rows * DRIFT_TILE))
    corners = []
    for k, im in enumerate(images):
        a = np.asarray(im.convert('RGB').resize((inner, inner), Image.LANCZOS))
        a = np.pad(a, ((DRIFT_GUTTER, DRIFT_GUTTER), (DRIFT_GUTTER, DRIFT_GUTTER), (0, 0)), mode='wrap')
        corners.append(((k % cols) * DRIFT_TILE, (k // cols) * DRIFT_TILE))
        atlas.paste(Image.fromarray(a), corners[-1])
    return atlas, corners


def drifting_object_items(cfg, tex_pool, materials, seen_mat_names):
    """`driftingObjects`: a models ini whose DYNAMIC_OBJECT_n sections float objects over the circuit. Assetto Corsa
    starts each at RND_POS_CENTER plus a random offset within +-RND_POS_RANGE, and moves it in a straight line for the
    whole session at RND_VEL_BASE plus a random +-RND_VEL_RANGE (m, m/s, x y z). Each is drawn at its centre with its
    vertices tagged with a slot (`_DRIFT`); the node's `drift` extras give every slot's ranges, and
    src/lib/render/drifting-objects.ts draws the random values and moves them. Objects with the same mesh (a fleet of
    balloons in their own liveries) become one mesh over an atlas of their diffuse textures, one draw call. Their ksFlags
    meshes (a balloon's burner flame, a few cm across) are left out, and they cast no shadow"""
    base = cfg['base_dir']
    ini_path = ac_mod_entry.resolve_track_path(base, cfg['driftingObjects'], 'driftingObjects')
    cp = parse_ac_ini(ini_path)
    secs = sorted((s for s in cp.sections() if re.match(r'^DYNAMIC_OBJECT_\d+$', s)), key=lambda s: int(s.rsplit('_', 1)[1]))
    kn5_cache = {}
    objects = []
    for sec in secs:
        c = cp[sec]
        raw_f = c.get('FILE', '').strip()
        if not raw_f:
            continue
        f = ac_mod_entry.track_path(base, raw_f)
        if f is None:
            log(f'  {sec}: {raw_f} is outside the track folder, left out')
            continue
        disk_f = ac_mod_entry.on_disk(base, f)
        if disk_f is not None:
            f = disk_f
        fpath = ac_mod_entry.resolve_track_path(base, f, f'driftingObjects.{sec}')
        if float(c.get('PROBABILITY', '100')) <= 0 or not os.path.exists(fpath):
            continue

        def vec(key):
            return [float(x) for x in c.get(key, '0,0,0').split(',')]

        # Only the RANDOM modes are known (forum notes); any other mode is drawn still at its centre
        pos_random = c.get('POS_MODE', 'RANDOM').strip().upper() == 'RANDOM'
        vel_random = c.get('VEL_MODE', 'RANDOM').strip().upper() == 'RANDOM'
        if not (pos_random and vel_random):
            log(f'  {sec}: POS_MODE/VEL_MODE other than RANDOM, drawn still at RND_POS_CENTER')
        if f not in kn5_cache:
            t_dict, mats, nodes = read_kn5_full(fpath)
            meshes = []
            for nd in nodes:
                m = nd['mesh']
                if m is None or not (nd['active'] and m['visible'] and m['renderable']):
                    continue
                if mats[m['mat']]['shader'].lower() == 'ksflags':
                    continue
                pos, nrm = world_mesh(nd)
                meshes.append({'pos': pos, 'nrm': nrm, 'uv': m['uv'].astype(np.float32), 'idx': m['idx'],
                               'mat': mats[m['mat']], 'tex': t_dict})
            kn5_cache[f] = meshes
        objects.append({
            'file': f,
            'center': np.array(vec('RND_POS_CENTER'), np.float32),
            'drift': {
                'range': vec('RND_POS_RANGE') if pos_random else [0.0, 0.0, 0.0],
                'velBase': vec('RND_VEL_BASE') if vel_random else [0.0, 0.0, 0.0],
                'velRange': vec('RND_VEL_RANGE') if vel_random else [0.0, 0.0, 0.0],
            },
            'meshes': kn5_cache[f],
        })
    if len(objects) > DRIFT_SLOTS:
        raise SystemExit(f'driftingObjects: {len(objects)} objects, the game has {DRIFT_SLOTS} slots')

    # A fleet: one-mesh objects whose mesh is the same, each with its own diffuse texture
    def shape_key(o):
        if len(o['meshes']) != 1:
            return None
        ms = o['meshes'][0]
        return (len(ms['pos']), ms['pos'].tobytes(), ms['uv'].tobytes(), ms['idx'].tobytes())

    groups = {}
    for slot, o in enumerate(objects):
        key = shape_key(o)
        groups.setdefault(key if key is not None else ('one', slot), []).append(slot)

    items = []
    for key, slots in groups.items():
        fleet = key[0] != 'one' and len(slots) > 1
        if fleet:
            ms0 = objects[slots[0]]['meshes'][0]
            images = [decode_rgba(objects[s]['meshes'][0]['tex'][objects[s]['meshes'][0]['mat']['maps']['txDiffuse']])
                      for s in slots]
            atlas, corners = drift_atlas(images)
            stem = os.path.splitext(objects[slots[0]]['file'])[0]
            tname = f'drift_atlas_{stem}.png'
            buf = io.BytesIO()
            atlas.save(buf, 'PNG')
            tex_pool[tname] = buf.getvalue()
            materials.append({'name': f'Drift_{stem}_atlas', 'shader': 'ksPerPixel', 'blend': 0, 'alpha_tested': False,
                              'props': {}, 'maps': {'txDiffuse': tname}, 'maxTex': max(atlas.size)})
            mat_i = len(materials) - 1
            # Shift the UVs by whole tiles of the image (the same texels when wrapped) to sit around 0..1; the border
            # covers what is left past it
            uv = ms0['uv'].astype(np.float64)
            uv = uv - np.floor((uv.min(0) + uv.max(0)) / 2)
            inner = DRIFT_TILE - 2 * DRIFT_GUTTER
            over = max(float(-uv.min()), float(uv.max() - 1), 0.0) * inner
            if over > DRIFT_GUTTER:
                log(f'  driftingObjects: {stem} UVs run {over:.0f} px past their tile, clamped')
                uv = np.clip(uv, -DRIFT_GUTTER / inner, 1 + DRIFT_GUTTER / inner)
            W, H = atlas.size
            parts = []
            for k, s in enumerate(slots):
                x0, y0 = corners[k]
                uv_a = np.stack([(x0 + DRIFT_GUTTER + uv[:, 0] * inner) / W, (y0 + DRIFT_GUTTER + uv[:, 1] * inner) / H], 1)
                parts.append((s, ms0['pos'] + objects[s]['center'], ms0['nrm'], uv_a, ms0['idx']))
            pieces = [(f'Drift_{stem}_fleet', mat_i, parts)]
        else:
            pieces = []
            for s in slots:
                o = objects[s]
                stem = os.path.splitext(o['file'])[0]
                for j, ms in enumerate(o['meshes']):
                    mat = dict(ms['mat'], maps=dict(ms['mat']['maps']))
                    moff = merge_kn5_assets({t: ms['tex'][t] for t in mat['maps'].values() if t in ms['tex']}, [mat],
                                            o['file'], tex_pool, materials, seen_mat_names)
                    pieces.append((f'Drift_{stem}_{j}', moff, [(s, ms['pos'] + o['center'], ms['nrm'], ms['uv'], ms['idx'])]))
        for name, mat_i, parts in pieces:
            pos, nrm, uvs, idx, drift = [], [], [], [], []
            nv = 0
            for s, p, n, u, ix in parts:
                pos.append(p)
                nrm.append(n)
                uvs.append(u)
                idx.append(ix.astype(np.uint32) + nv)
                drift.append(np.full(len(p), (s + 0.5) / DRIFT_SLOTS, np.float32))
                nv += len(p)
            slot_list = sorted({s for s, *_ in parts})
            items.append({
                'name': name,
                'pos': np.concatenate(pos).astype(np.float32),
                'nrm': np.concatenate(nrm).astype(np.float32),
                'uv': np.concatenate(uvs).astype(np.float32),
                'idx': np.concatenate(idx),
                'mat': mat_i,
                'transparent': False,
                'physics': None,
                'matName': materials[mat_i]['name'],
                'drift': np.concatenate(drift),
                'ownNode': True,
                'nodeExtras': {
                    'castShadow': False,
                    'drift': [{'slot': s, 'file': objects[s]['file'], **objects[s]['drift']} for s in slot_list],
                },
            })
    n_fleet = sum(len(it['nodeExtras']['drift']) for it in items if it['name'].endswith('_fleet'))
    log(f"  {cfg['driftingObjects']}: {len(objects)} drifting objects ({n_fleet} drawn over one atlas), "
        f'{sum(len(it["idx"]) for it in items) // 3} triangles in {len(items)} meshes')
    return items


def parse_groove_ini(data_dir):
    cp = parse_ac_ini(os.path.join(data_dir, 'groove.ini'))
    grooves = {}
    for sec in cp.sections():
        if sec.startswith('GROOVE_'):
            mname = cp[sec].get('NAME', '').strip()
            if mname:
                grooves[mname] = {
                    'min': float(cp[sec].get('MIN', '0.0').split()[0]),
                    'max': float(cp[sec].get('MAX', '1.0').split()[0]),
                    'mult': float(cp[sec].get('MULT', '1.0').split()[0]),
                }
    return grooves


def classify_physics_node(name):
    """Returns physics category ('road'|'kerb'|'runoff'|'gravel'|'grass'|'wall'|'pit'|None) from AC node name."""
    if re.match(r'^\d+_?(CURB|KERB|CUBES|CARPET)', name, re.I):
        return 'kerb'
    if re.match(r'^\d+_?PIT', name, re.I):
        return 'pit'
    if re.match(r'^\d+_?(R[O0]AD|TARMAC|ASPHALT|TRACK|APRON|WHITELINES|BLACKLINES|LINES|2R\b)', name, re.I):
        return 'road'
    if re.match(r'^\d+_?(RUN[O0]FF|RUN\b|CONCRETE|CONCRET|DRAIN)', name, re.I):
        return 'runoff'
    if re.match(r'^\d+_?(GRAVEL|SAND)', name, re.I):
        return 'gravel'
    if re.match(r'^\d+_?(GRASS)', name, re.I):
        return 'grass'
    if re.match(r'^\d+_?(WALL|GUARDRAIL|SEEWALL|FENCE)', name, re.I):
        return 'wall'
    return None


def is_ac_editor_marker(name):
    # AC_REVERB_*: the boxes that mark AC's sound reverb zones (under a bridge), which a mod may leave visible
    return bool(re.match(r'^AC_(AB|AUDIO|CHECKPOINT|HOTLAP|OB|PIT|REVERB|START|TIME)', name, re.I))


def is_semaphore_node(name):
    return bool(re.match(r'^(AC_SEMAPHORE_(RED|GREEN)\d+|KS_START_LIGHT_[0-4]|startlight_SUB1)$', name, re.I))


def read_ai_lane(path):
    data = open(path, 'rb').read()
    ver, n, _, _ = struct.unpack_from('<4i', data, 0)
    pts = np.frombuffer(data, [('x', '<f4'), ('y', '<f4'), ('z', '<f4'), ('s', '<f4'), ('id', '<i4')], count=n, offset=16)
    ex_off = 20 + n * 20
    ex = None
    if len(data) >= ex_off + n * 18 * 4:
        ex = np.frombuffer(data, '<f4', count=n * 18, offset=ex_off).reshape(n, 18)
    return pts, ex


def parse_surface_overrides(data_dir):
    """Map AC data/surfaces.ini onto LibreCorsa's metadata.surfaceTable overrides."""
    cp = parse_ac_ini(os.path.join(data_dir, 'surfaces.ini'))
    out = {}
    for sec in cp.sections():
        key = cp[sec].get('KEY', '').strip().upper()
        if not key:
            continue
        try:
            fric = float(cp[sec].get('FRICTION', '1.0').split()[0])
            sin_h = float(cp[sec].get('SIN_HEIGHT', '0.0').split()[0])
            sin_l = float(cp[sec].get('SIN_LENGTH', '0.0').split()[0])
            vib = float(cp[sec].get('VIBRATION_GAIN', '0.0').split()[0])
            valid = int(cp[sec].get('IS_VALID_TRACK', '1').split()[0]) == 1
        except Exception:
            continue
        if key in ('KERB', 'CURB') and 'kerb' not in out:
            out['kerb'] = {
                'friction': round(min(1.0, max(0.88, fric)), 3),
                # AC kerbs leave SIN_HEIGHT at 0 and the fitted kerb meshes are smooth: 2 mm keeps them felt. The old
                # 7-12 mm floor lifted the wheels off for a third of the time on every kerb
                'bumpHeightM': round(min(0.012, sin_h if sin_h > 0 else 0.002), 4),
                'bumpLengthM': round(min(1.2, max(0.4, sin_l if sin_l > 0 else 0.65)), 2),
                'vibration': round(min(1.5, max(1.0, vib if vib > 0 else 1.0)), 2),
                'validTrack': True,
            }
        elif key in ('SAND', 'GRAVEL') and 'gravel' not in out:
            out['gravel'] = {
                'friction': round(min(0.65, max(0.35, fric * 0.6)), 3),
                'validTrack': False,
            }
        elif key == 'GRASS' and 'grass' not in out:
            out['grass'] = {
                'friction': round(min(0.7, max(0.45, fric)), 3),
                'validTrack': valid and False,
            }
    if 'kerb' not in out:
        out['kerb'] = {
            'friction': 0.90,
            'bumpHeightM': 0.002,
            'bumpLengthM': 0.65,
            'vibration': 1.0,
            'validTrack': True,
        }
    return out


def parse_drs_zones(data_dir, s, k, L):
    cp = parse_ac_ini(os.path.join(data_dir, 'drs_zones.ini'))
    zones = []
    for sec in cp.sections():
        if sec.startswith('ZONE_'):
            try:
                det = float(cp[sec].get('DETECTION', '0').split()[0]) % 1.0
                st = float(cp[sec].get('START', '0').split()[0]) % 1.0
                en = float(cp[sec].get('END', '0').split()[0]) % 1.0
                # A stub zone a mod leaves in place of none (Road America's runs 0.0 to 0.0001, 0.6 m) is no zone
                if (en - st) % 1.0 * L < 50.0:
                    continue
                zones.append({
                    'id': sec,
                    'detection': round(det, 4),
                    'start': round(st, 4),
                    'end': round(en, 4),
                })
            except Exception:
                pass
    return zones if zones else bt.drs_zones(s, k, L)


def parse_cameras(data_dir, P, rgt2, width, wall, off, L, frac_map=None):
    """Parse AC cameras.ini (choosing the main TV camera file) and convert into LibreCorsa world frame. `frac_map`: an AC
    lap fraction to one of the built loop (a point-to-point course's loop is not the AI lane)"""
    cams = []
    cam_file = os.path.join(data_dir, 'cameras.ini')
    if os.path.exists(cam_file):
        cp = parse_ac_ini(cam_file)
        for sec in cp.sections():
            if not sec.startswith('CAMERA_'):
                continue
            try:
                pos_s = [float(x) for x in cp[sec].get('POSITION', '').replace(',', ' ').split()[:3]]
                if len(pos_s) != 3:
                    continue
                pos = np.array(pos_s, float) - off
                fwd_s = [float(x) for x in cp[sec].get('FORWARD', '0,0,1').replace(',', ' ').split()[:3]]
                fwd = np.array(fwd_s if len(fwd_s) == 3 else [0.0, 0.0, 1.0], float)
                fn = np.linalg.norm(fwd)
                if fn < 1e-4:
                    d2 = np.linalg.norm(P[:, [0, 2]] - pos[[0, 2]], axis=1)
                    i_near = (int(np.argmin(d2)) + 4) % len(P)
                    fwd = P[i_near] - pos
                    fn = np.linalg.norm(fwd)
                fwd = fwd / max(fn, 1e-6)
                up_s = [float(x) for x in cp[sec].get('UP', '0,1,0').replace(',', ' ').split()[:3]]
                up = np.array(up_s if len(up_s) == 3 else [0.0, 1.0, 0.0], float)
                up = up / max(np.linalg.norm(up), 1e-6)
                min_fov = float(cp[sec].get('MIN_FOV', '12').split()[0])
                max_fov = float(cp[sec].get('MAX_FOV', '48').split()[0])
                in_p = float(cp[sec].get('IN_POINT', '0').split()[0])
                out_p = float(cp[sec].get('OUT_POINT', '1').split()[0])
                if frac_map is not None:
                    in_p, out_p = frac_map(in_p), frac_map(out_p)
                cname = cp[sec].get('NAME', '').strip() or f'TV {len(cams) + 1}'
                cams.append({
                    'name': cname,
                    'position': [round(float(v), 3) for v in pos],
                    'forward': [round(float(v), 5) for v in fwd],
                    'up': [round(float(v), 5) for v in up],
                    'minFov': round(max(5.0, min(min_fov, max_fov)), 1),
                    'maxFov': round(min(75.0, max(min_fov, max_fov, 25.0)), 1),
                    'inPoint': round(float(np.clip(in_p, 0.0, 1.0)), 4),
                    'outPoint': round(float(np.clip(out_p, 0.0, 1.0)), 4),
                })
            except Exception:
                continue
    n = len(P)
    if len(cams) < 6:
        need = 12 - len(cams)
        for c in range(need):
            i = int(round((c + 0.5) * n / need)) % n
            side = 1.0 if wall[i, 1] >= wall[i, 0] else -1.0
            lat_off = min(wall[i, 1 if side > 0 else 0] + 4.0, width[i] / 2 + 25.0)
            p = P[i] + np.array([rgt2[i, 0] * side * lat_off, 9.0, rgt2[i, 1] * side * lat_off])
            look = P[(i + 6) % n]
            f = look - p
            f /= max(np.linalg.norm(f), 1e-6)
            cams.append({
                'name': f'TV {len(cams) + 1}',
                'position': [round(float(v), 3) for v in p],
                'forward': [round(float(v), 5) for v in f],
                'up': [0, 1, 0],
                'minFov': 12,
                'maxFov': 48,
                'inPoint': round(c / need, 4),
                'outPoint': round((c + 1) / need, 4),
            })
    return cams


def apply_turn_names(turns, data_dir, L, cfg, to_s=None):
    """Apply corner / section names from AC data/sections.ini or cfg['turns_override']. `to_s`: an AC lap fraction
    to m along the built loop (a point-to-point course's loop is not the AI lane)"""
    to_s = to_s or (lambda f: f * L)
    named = []
    if cfg.get('turns_override'):
        named = [(float(s0), float(s0), text) for s0, text in cfg['turns_override']]
    else:
        cp = parse_ac_ini(os.path.join(data_dir, 'sections.ini'))
        for sec in cp.sections():
            if not sec.startswith('SECTION_'):
                continue
            text = cp[sec].get('TEXT', '').strip()
            if not text:
                continue
            try:
                inp = to_s(float(cp[sec].get('IN', '0').split()[0]))
                outp = to_s(float(cp[sec].get('OUT', '0').split()[0]))
                if re.search(r'\bstraight\b', text, re.I) and not re.search(r'corner|turn|curve|bend|hairpin|chicane|shoe', text, re.I):
                    continue
                # `sectionSkip`: a regex for the straights of a sections.ini in another language
                if cfg.get('sectionSkip') and re.search(cfg['sectionSkip'], text, re.I):
                    continue
                # `sectionStrip`: a regex cut from each name (a mod that numbers them: "T1: Cat Corner")
                if cfg.get('sectionStrip'):
                    text = re.sub(cfg['sectionStrip'], '', text).strip()
                # `sectionNames`: {text: name} for names the mod spells without their diacritics
                text = cfg.get('sectionNames', {}).get(text, text)
                named.append((inp, outp, text))
            except Exception:
                continue
    if not named or not turns:
        return turns
    for t in turns:
        sa = float(t['sApprox'])
        best = None
        for inp, outp, text in named:
            if outp < inp:
                # A section over the start line (or a point-to-point one that `to_s` wraps round the loop): it runs on
                # past L, so its end and middle are taken on that far side
                outp += L
                mid = 0.5 * (inp + outp)
                inside = sa >= inp or sa + L <= outp
                ends = (abs(sa - inp), abs(sa + L - outp))
            else:
                mid = 0.5 * (inp + outp)
                inside = inp <= sa <= outp
                ends = (abs(sa - inp), abs(sa - outp))
            if inside:
                d = 0.0
            else:
                d = min(*ends, abs(sa - mid), abs(sa - mid + L), abs(sa - mid - L))
            if d < 140.0 and (best is None or d < best[0]):
                best = (d, text)
        if best is not None:
            t['name'] = best[1]
            t['complexName'] = best[1]
    return turns


def read_ac_markers(path):
    """World positions of a layout's AC_* marker nodes: start and finish gates, split-time gates, grid and pit spots"""
    _, _, nodes = read_kn5_full(path)
    return {nd['name']: np.asarray(nd['world'][:3, 3], float) for nd in nodes if re.match(r'^AC_', nd['name'])}


def polyline_s(P, q):
    """Arc length along the open polyline P (n x 2) of its point nearest q"""
    d = np.diff(P, axis=0)
    l2 = np.maximum((d * d).sum(1), 1e-12)
    t = np.clip(((q - P[:-1]) * d).sum(1) / l2, 0.0, 1.0)
    foot = P[:-1] + d * t[:, None]
    k = int(np.argmin(np.linalg.norm(foot - q, axis=1)))
    seg = np.sqrt(l2)
    return float(np.concatenate([[0.0], np.cumsum(seg)])[k] + t[k] * seg[k])


def polyline_at(P, s_query):
    """Points at arc lengths `s_query` along the open polyline P"""
    seg = np.linalg.norm(np.diff(P, axis=0), axis=1)
    sc = np.concatenate([[0.0], np.cumsum(seg)])
    return np.stack([np.interp(s_query, sc, P[:, k]) for k in range(P.shape[1])], 1)


def trace_road_on(R, road, soup_road, p, t, y, length, step=2.0):
    """Follows the road raster from `p` (heading `t`, height `y`) for up to `length` m, centring on the road as it
    goes: the road on past the end of an AI lane that stops at a hill climb's finish line. Returns points, heights
    and widths"""
    pts, ys, ws = [], [], []
    t = t / np.linalg.norm(t)
    for _ in range(int(length / step)):
        # Straight on, else turned a little more each try either way (a bend sharper than the heading's smoothing)
        for turn in (0.0, 0.14, -0.14, 0.28, -0.28, 0.42, -0.42, 0.56, -0.56):
            c, sn = math.cos(turn), math.sin(turn)
            td = np.array([t[0] * c - t[1] * sn, t[0] * sn + t[1] * c])
            q = p + td * step
            rg = np.array([-td[1], td[0]])
            ed = cl.edge_distances(R, road, q[None], rg[None], max_m=15.0)[0]
            if ed[0] + ed[1] >= 3.0:
                break
        else:
            break
        q = q + rg * float(np.clip((ed[1] - ed[0]) / 2, -0.6, 0.6))
        h = soup_road.height_near(q[0], q[1], y, 3.0)
        if h is not None:
            y = h[0]
        tn = (q - p) / max(float(np.linalg.norm(q - p)), 1e-9)
        t = 0.6 * t + 0.4 * tn
        t /= np.linalg.norm(t)
        p = q
        pts.append(q)
        ys.append(y)
        ws.append(min(float(ed[0] + ed[1]), 22.0))
    return np.array(pts).reshape(-1, 2), np.array(ys), np.array(ws)


def dead_leg(road_xz, E, tE, S, tS, clear_m, lead_m, res=2.0):
    """The stretch with no road that closes a point-to-point course into a loop: on from the road's end E along its
    heading for `lead_m`, round the course `clear_m` from it, and in to the road's start S from behind. Away from its
    two ends it never comes nearer the road than that, so a car on the road is never placed on it. Returns the
    corners of the path from E to S, both left out"""
    E1 = E + tE * lead_m
    S1 = S - tS * lead_m
    lo = np.minimum(road_xz.min(0), np.minimum(E1, S1)) - clear_m - 60.0
    hi = np.maximum(road_xz.max(0), np.maximum(E1, S1)) + clear_m + 60.0
    W, H = (np.ceil((hi - lo) / res)).astype(int) + 1
    img = np.full((H, W), 255, np.uint8)
    cv2.polylines(img, [np.round((road_xz - lo) / res).astype(np.int32)], False, 0, 1)
    dist = cv2.distanceTransform(img, cv2.DIST_L2, 5) * res
    cs, _ = cv2.findContours((dist <= clear_m).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    C = max(cs, key=len)[:, 0, :].astype(float) * res + lo
    i1 = int(np.argmin(np.linalg.norm(C - E1, axis=1)))
    i2 = int(np.argmin(np.linalg.norm(C - S1, axis=1)))
    fwd = np.roll(C, -i1, 0)[: ((i2 - i1) % len(C)) + 1]
    bwd = np.roll(C[::-1], -(len(C) - 1 - i1), 0)[: ((i1 - i2) % len(C)) + 1]
    arc = fwd if len(fwd) <= len(bwd) else bwd
    return np.vstack([E1[None], arc, S1[None]])


def p2p_loop(cfg, base, lane_xz, lane_w, lane_y, R, road, T_road):
    """A point-to-point course (`pointToPoint`, a hill climb) as the loop the rest of the build and the game work on.
    The road runs from `preStartM` before the start gate (AC_AB_START_*) to `runOutM` past the finish gate
    (AC_AB_FINISH_*), traced on along the road raster where the AI lane stops short, and a dead stretch round the
    course (dead_leg) closes it. Returns the course's marks and the loop's points, widths and heights"""
    # A mod's gates were found in its models, or set near its lane's ends (mod_lane_course)
    mk = cfg['_gates'] if cfg.get('_gates') is not None else read_ac_markers(
        ac_mod_entry.resolve_track_path(base, cfg['markersKn5'], 'markersKn5')
    )

    def gate(name):
        return 0.5 * (mk[name + '_L'] + mk[name + '_R'])[[0, 2]]

    start, finish = gate('AC_AB_START'), gate('AC_AB_FINISH')
    splits = [gate(f'AC_TIME_{k}') for k in range(1, 9) if f'AC_TIME_{k}_L' in mk and f'AC_TIME_{k}_R' in mk]
    seg = np.linalg.norm(np.diff(lane_xz, axis=0), axis=1)
    lane_s = np.concatenate([[0.0], np.cumsum(seg)])
    lane_len = float(lane_s[-1])
    sS, sF = polyline_s(lane_xz, start), polyline_s(lane_xz, finish)
    if sF <= sS + 100:
        raise SystemExit(f'finish gate {sF:.0f} m along the lane is not after the start gate {sS:.0f} m')
    pre, run_out = float(cfg.get('preStartM', 60.0)), float(cfg.get('runOutM', 250.0))
    s_lo, s_hi = max(0.0, sS - pre), min(lane_len, sF + run_out)
    q = np.arange(s_lo, s_hi, 1.0)
    xz = polyline_at(lane_xz, q)
    w = np.interp(q, lane_s, lane_w)
    y = np.interp(q, lane_s, lane_y)
    # The road before the gate needs room for the grid (its first slot 6 m short of the line, 8 m between slots) and for
    # a collider row or two (the physics road is cut in rows `ds` m apart: a stub shorter than one has none, and a car
    # put there falls through the world). A lane that starts at the gate (Trento-Bondone's, 4.5 m short of it) is
    # carried back along the road as the run-out is, else straight back
    min_pre = min(pre, float(cfg.get('minPreStartM', 30.0)))
    # (a mod's import only: the game's own hill climbs are built as they were)
    lack_pre = min_pre - (sS - s_lo) if '_auto' in cfg else 0.0
    soup_road = R2 = road2 = None
    pre_m = sS - s_lo
    if sF + run_out > s_hi + 5.0 or lack_pre > 1.0:
        soup_road = srf.TriSoup(T_road, np.zeros(len(T_road), np.int32), np.zeros((len(T_road), 3), np.float32))
        # On the road as modelled, not as the barriers cut it: one may stand across the road past the finish, where
        # the car stops against it in the run-out
        R2, _, road2 = cl.build_masks(T_road, np.zeros(len(T_road), np.int32), [0], [])
    if lack_pre > 1.0:
        bx, by, bw = trace_road_on(R2, road2, soup_road, xz[0], xz[0] - xz[7], y[0], lack_pre)
        got = len(bx) * 2.0
        if got < lack_pre - 1.0:
            # No road behind it in the model (or not found): straight back, level with the lane's first point
            tb = (xz[0] - xz[7]) / np.linalg.norm(xz[0] - xz[7])
            k0 = len(bx)
            last = bx[-1] if k0 else xz[0]
            more = np.arange(1, int(math.ceil((lack_pre - got) / 2.0)) + 1)
            bx = np.vstack([bx.reshape(-1, 2), last + tb[None] * 2.0 * more[:, None]])
            by = np.concatenate([by, np.full(len(more), by[-1] if k0 else y[0])])
            bw = np.concatenate([bw, np.full(len(more), bw[-1] if k0 else w[0])])
            log(f'  start: the model\'s road behind the lane\'s start runs out after {got:.0f} m: {len(more) * 2.0:.0f} m more laid straight back')
        # Nearest the lane's first point first: reversed, they run on towards it
        pre_m += float(np.sum(np.linalg.norm(np.diff(np.vstack([xz[:1], bx]), axis=0), axis=1)))
        xz, y, w = np.vstack([bx[::-1], xz]), np.concatenate([by[::-1], y]), np.concatenate([bw[::-1], w])
        log(f'  start: the road before the gate was {sS - s_lo:.1f} m: carried back to {min_pre:.0f} m for the grid')
    if sF + run_out > s_hi + 5.0:
        ex, ey, ew = trace_road_on(R2, road2, soup_road, xz[-1], xz[-1] - xz[-8], y[-1], sF + run_out - s_hi)
        log(f'  run-out: {len(ex) * 2.0:.0f} m traced along the road past the end of the AI lane')
        xz, y, w = np.vstack([xz, ex]), np.concatenate([y, ey]), np.concatenate([w, ew])
    road_len = float(np.sum(np.linalg.norm(np.diff(xz, axis=0), axis=1)))
    E, S = xz[-1], xz[0]
    tE = (xz[-1] - xz[-8]) / np.linalg.norm(xz[-1] - xz[-8])
    tS = (xz[7] - xz[0]) / np.linalg.norm(xz[7] - xz[0])
    lead = float(cfg.get('deadLegLeadM', 80.0))
    corners = np.vstack([E[None], dead_leg(xz, E, tE, S, tS, float(cfg.get('deadLegClearM', 150.0)), lead), S[None]])
    leg_len = float(np.sum(np.linalg.norm(np.diff(corners, axis=0), axis=1)))
    qq = np.arange(2.0, leg_len - 1.0, 2.0)
    leg = polyline_at(corners, qq)
    away = (qq > lead + 30.0) & (qq < leg_len - lead - 30.0)
    clear = float(cKDTree(xz).query(leg[away])[0].min()) if away.any() else 0.0
    log(f'  road {road_len:.0f} m ({pre_m:.0f} m before the start, run {sF - sS:.0f} m), dead stretch {leg_len:.0f} m, '
        f'at least {clear:.0f} m from the road away from its ends')
    if clear < 40.0:
        raise SystemExit('the dead stretch passes too close to the road: raise deadLegClearM or deadLegLeadM')
    loop = np.vstack([xz, leg])
    loop_w = np.concatenate([w, np.full(len(leg), float(np.median(w)))])
    loop_y = np.concatenate([y, np.interp(qq, [0.0, leg_len], [y[-1], y[0]])])

    marks = {
        'start': start,
        'ahead': polyline_at(xz, np.array([min(pre_m + 12.0, road_len)]))[0],
        'finish': finish,
        'end': E,
        'roadStart': S,
        'finishS': sF - sS,
        'endS': road_len - pre_m,
        'preM': pre_m,
        'splits': [(p, polyline_s(lane_xz, p) - sS) for p in splits],
        'laneS0': sS,
        'laneL': lane_len,
    }
    return marks, loop, loop_w, loop_y


def p2p_marks(p2p, xz, L):
    """Where the finish gate, the split gates, the road's end and its start are on the built loop (m), and the dead
    stretch's samples"""
    n = len(xz)
    sg = np.arange(n) * (L / n)
    tan = cl.tangents(xz)

    def at(pt, s_est, win=150.0):
        d = np.abs(((sg - s_est + L / 2) % L) - L / 2)
        cand = np.where(d < win)[0]
        i = int(cand[np.argmin(np.linalg.norm(xz[cand] - pt, axis=1))])
        return float((sg[i] + np.dot(pt - xz[i], tan[i])) % L)

    fin = at(p2p['finish'], p2p['finishS'])
    end = at(p2p['end'], p2p['endS'])
    st = at(p2p['roadStart'], L - p2p['preM'])
    splits = sorted(at(pt, e) for pt, e in p2p['splits'])
    dead = (sg > end) & (sg < st)
    return fin, end, st, splits, dead


def build_pit_lane(layout_path, xz, off, L, ds):
    pit_path = os.path.join(layout_path, 'ai', 'pit_lane.ai')
    if not os.path.exists(pit_path):
        return {'entryS': round(float(L - 300), 1), 'exitS': 250, 'widthM': 10, 'centerline': []}
    if MOD_IMPORT:
        # A mod's pit lane may be empty, broken or another circuit's: the circuit is built without one then. Any error
        # is caught, as a pit lane is never worth a layout
        try:
            pts, _ = ac_mod_lane.parse_lane(open(pit_path, 'rb').read())
            p3 = np.stack([pts['x'], pts['y'], pts['z']], 1).astype(float)
            if len(p3) < 20 or not np.isfinite(p3).all():
                raise ValueError(f'it has {len(p3)} usable points')
            return pit_lane_from_points(p3, xz, off, L, ds)
        except Exception as e:
            log(f'  pit lane: ai/pit_lane.ai can\'t be used ({str(e) or type(e).__name__}): none')
            return {'entryS': round(float(L - 300), 1), 'exitS': 250, 'widthM': 10, 'centerline': []}
    pts, _ = read_ai_lane(pit_path)
    p3 = np.stack([pts['x'], pts['y'], pts['z']], 1).astype(float)
    return pit_lane_from_points(p3, xz, off, L, ds)


def thin_line(V, tol=0.05, gap=3.0):
    """The points of an open line (N, 3) that keep it within `tol` metres, at most `gap` metres apart (Douglas-Peucker
    with a cap on the gap, as export_pit_lanes.py thins a lane)"""
    V = np.asarray(V, dtype=np.float64)
    n = len(V)
    if n < 3:
        return V
    keep = np.zeros(n, bool)
    keep[0] = keep[-1] = True
    cum = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(V, axis=0), axis=1))]
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j - i < 2:
            continue
        A, B, P = V[i], V[j], V[i + 1:j]
        AB = B - A
        t = np.clip((P - A) @ AB / max(float(AB @ AB), 1e-12), 0, 1)
        d = np.linalg.norm(P - (A + t[:, None] * AB), axis=1)
        k = int(np.argmax(d))
        if d[k] <= tol:
            if np.linalg.norm(AB) <= gap:
                continue
            k = int(np.argmin(np.abs(cum[i + 1:j] - (cum[i] + cum[j]) / 2)))
        mid = i + 1 + k
        keep[mid] = True
        stack += [(i, mid), (mid, j)]
    return V[keep]


def pit_lane_from_points(p3, xz, off, L, ds):
    """The pit lane from its centreline points (N, 3), entry first: the line at its own resolution, thinned to points at
    most 3 m apart that keep it within 5 cm (an 80-point copy cut the corners of a lane round a hairpin)"""
    tree = cKDTree(xz)
    _, i_entry = tree.query(p3[0, [0, 2]])
    _, i_exit = tree.query(p3[-1, [0, 2]])
    cl_pts = [[round(float(v[0] - off[0]), 2), round(float(v[1] - off[1]), 2), round(float(v[2] - off[2]), 2)]
              for v in thin_line(p3)]
    return {
        'entryS': round(float(i_entry * ds), 1),
        'exitS': round(float(i_exit * ds), 1),
        'widthM': 10,
        'centerline': cl_pts,
    }


# DDS formats Pillow can't read whose blocks are another's: DXT2 and DXT4 are DXT3 and DXT5 with the colour
# premultiplied by alpha
DDS_AS = {b'DXT2': b'DXT3', b'DXT4': b'DXT5'}
# DX10 DDS formats Pillow doesn't decode, as one it does with the same bytes: sRGB and typeless variants of BC1/2/3/7
# and 8-bit RGBA
_DXGI_SAME_BYTES = {72: 71, 73: 71, 75: 74, 76: 74, 78: 77, 79: 77, 99: 98, 27: 28, 29: 28}
# Uncompressed DDS formats of 16 and 32 bits a channel, floating point or not, that Pillow doesn't read
_DDS_WIDE_D3D = {
    36: ('<u2', 4, (0, 1, 2, 3)),    # A16B16G16R16
    111: ('<f2', 1, (0, 0, 0, -1)),  # R16F
    112: ('<f2', 2, (0, 1, -1, -1)),  # G16R16F
    113: ('<f2', 4, (0, 1, 2, 3)),   # A16B16G16R16F
    114: ('<f4', 1, (0, 0, 0, -1)),  # R32F
    115: ('<f4', 2, (0, 1, -1, -1)),  # G32R32F
    116: ('<f4', 4, (0, 1, 2, 3)),   # A32B32G32R32F
}
_DDS_WIDE_DXGI = {
    2: ('<f4', 4, (0, 1, 2, 3)),     # R32G32B32A32_FLOAT
    6: ('<f4', 3, (0, 1, 2, -1)),    # R32G32B32_FLOAT
    10: ('<f2', 4, (0, 1, 2, 3)),    # R16G16B16A16_FLOAT
    11: ('<u2', 4, (0, 1, 2, 3)),    # R16G16B16A16_UNORM
    16: ('<f4', 2, (0, 1, -1, -1)),  # R32G32_FLOAT
    34: ('<f2', 2, (0, 1, -1, -1)),  # R16G16_FLOAT
    35: ('<u2', 2, (0, 1, -1, -1)),  # R16G16_UNORM
    41: ('<f4', 1, (0, 0, 0, -1)),   # R32_FLOAT
    54: ('<f2', 1, (0, 0, 0, -1)),   # R16_FLOAT
    56: ('<u2', 1, (0, 0, 0, -1)),   # R16_UNORM
}


def _decode_dds_wide(raw):
    """A DDS of 16 or 32 bits a channel (`_DDS_WIDE_D3D`, `_DDS_WIDE_DXGI`) as 8-bit RGBA (its largest image), else
    None. A channel the format lacks is 0 (G, B) or opaque (A); a one-channel map is grey."""
    if raw[:4] != b'DDS ' or len(raw) < 128:
        return None
    pfflags, fourcc = struct.unpack_from('<II', raw, 80)
    if not pfflags & 0x4:  # DDPF_FOURCC
        return None
    if raw[84:88] == b'DX10':
        if len(raw) < 148:
            return None
        spec, start = _DDS_WIDE_DXGI.get(struct.unpack_from('<I', raw, 128)[0]), 148
    else:
        spec, start = _DDS_WIDE_D3D.get(fourcc), 128
    if spec is None:
        return None
    kind, nch, order = spec
    h, w = struct.unpack_from('<II', raw, 12)
    size = np.dtype(kind).itemsize
    if not w or not h or len(raw) < start + w * h * nch * size:
        return None
    px = np.frombuffer(raw, kind, w * h * nch, start).reshape(h, w, nch)
    out = np.zeros((h, w, 4), np.uint8)
    out[..., 3] = 255
    rows = max(1, (1 << 22) // max(1, w * nch))
    for y in range(0, h, rows):
        part = px[y:y + rows].astype(np.float32)
        if kind == '<u2':
            part /= 65535.0
        part = np.nan_to_num(part, nan=0.0, posinf=1.0, neginf=0.0)
        part = (np.clip(part, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
        for c, src in enumerate(order):
            if src >= 0:
                out[y:y + rows, :, c] = part[..., src]
    return Image.fromarray(out, 'RGBA')


def _decode_dds_fallback(raw):
    """A DDS Pillow can't open: wide 16/32-bit, DXT2/DXT4, DX10 sRGB/typeless BCn/RGBA, or 8-bit BGRA/BGRX."""
    wide = _decode_dds_wide(raw)
    if wide is not None:
        return wide
    if raw[:4] != b'DDS ' or len(raw) < 128:
        return None
    if raw[84:88] in DDS_AS:
        im = Image.open(io.BytesIO(raw[:84] + DDS_AS[raw[84:88]] + raw[88:]))
        im.load()
        return im
    if len(raw) < 148 or raw[84:88] != b'DX10':
        return None
    fmt = struct.unpack_from('<I', raw, 128)[0]
    if fmt in _DXGI_SAME_BYTES:
        im = Image.open(io.BytesIO(raw[:128] + struct.pack('<I', _DXGI_SAME_BYTES[fmt]) + raw[132:]))
        im.load()
        return im
    if fmt in (87, 88, 90, 91, 92, 93):
        h, w = struct.unpack_from('<II', raw, 12)
        if not w or not h or len(raw) < 148 + w * h * 4:
            return None
        px = np.frombuffer(raw, np.uint8, w * h * 4, 148).reshape(h, w, 4)[..., [2, 1, 0, 3]].copy()
        if fmt in (88, 92, 93):
            px[..., 3] = 255
        return Image.fromarray(px, 'RGBA')
    return None


def _decode_dds_rgb(raw):
    """An uncompressed DDS (A8R8G8B8, X8R8G8B8, R5G6B5 ...) decoded with numpy, or None for any other file."""
    if raw[:4] != b'DDS ' or len(raw) < 128 or struct.unpack_from('<I', raw, 4)[0] != 124:
        return None
    pfflags, _, bitcount = struct.unpack_from('<III', raw, 80)
    if not pfflags & 0x40:  # DDPF_RGB
        return None
    h, w = struct.unpack_from('<II', raw, 12)
    masks = struct.unpack_from(f'<{4 if pfflags & 0x1 else 3}I', raw, 92)  # DDPF_ALPHAPIXELS
    nbytes = bitcount // 8
    if nbytes not in (1, 2, 3, 4) or not w or not h or len(raw) < 128 + w * h * nbytes:
        return None
    px = np.frombuffer(raw, np.uint8, w * h * nbytes, 128).reshape(-1, nbytes)
    shifts = []
    for mask in masks:
        shift = 0
        if mask:
            while mask >> (shift + 1) << (shift + 1) == mask:
                shift += 1
        shifts.append(shift)
    out = np.zeros((len(px), len(masks)), np.uint8)
    for start in range(0, len(px), 1 << 20):
        part = px[start:start + (1 << 20)]
        value = np.zeros(len(part), np.uint32)
        for i in range(nbytes):
            value |= part[:, i].astype(np.uint32) << np.uint32(8 * i)
        for c, (mask, shift) in enumerate(zip(masks, shifts)):
            top = mask >> shift
            if top:
                out[start:start + len(part), c] = (
                    ((value & np.uint32(mask)) >> np.uint32(shift)).astype(np.float64) / top * 255
                ).astype(np.uint8)
    return Image.fromarray(out.reshape(h, w, len(masks)), 'RGBA' if len(masks) == 4 else 'RGB')


def _decode_png_bare(raw):
    """A PNG Pillow rejects over an ancillary chunk (such as a corrupt iCCP checksum), read with only critical
    chunks and tRNS; None for any other file."""
    if raw[:8] != b'\x89PNG\r\n\x1a\n':
        return None
    keep, p = [raw[:8]], 8
    while p + 12 <= len(raw):
        ln, typ = struct.unpack_from('>I4s', raw, p)
        if typ[:1].isupper() or typ == b'tRNS':
            keep.append(raw[p:p + 12 + ln])
        p += 12 + ln
        if typ == b'IEND':
            break
    im = Image.open(io.BytesIO(b''.join(keep)))
    im.load()
    return im


def decode_rgba(raw_bytes):
    try:
        im = _decode_dds_rgb(raw_bytes)
        if im is None:
            im = Image.open(io.BytesIO(raw_bytes))
            im.load()
    except MemoryError:
        raise
    except Exception as err:
        im = None
        try:
            im = _decode_dds_fallback(raw_bytes)
            if im is None:
                im = _decode_png_bare(raw_bytes)
        except MemoryError:
            raise
        except Exception:
            im = None
        if im is None:
            raise err
    return im.convert('RGBA')


def multilayer_tint(mat, tex_pool, img_cache):
    """For ksMultilayer* shaders whose txDiffuse is an uncoloured white carrier (like Spielberg's grass_base1.dds),
    compute the average detail colour weighted by txMask so the glTF PBR material renders in its true ground colour."""
    shader = mat['shader'].lower()
    if 'multilayer' not in shader:
        return None
    maps = mat['maps']
    td = maps.get('txDiffuse')
    if not td or td not in tex_pool:
        return None

    def get_small_rgb(tname):
        if tname not in img_cache:
            try:
                # Colour alone: Pillow premultiplies an RGBA image's colour by its alpha when resizing it, and a carrier's
                # alpha is often 0 (Spielberg's grass_base1.dds read as black, and got no tint)
                im = decode_rgba(tex_pool[tname]).convert('RGB').resize((64, 64), Image.BILINEAR)
                img_cache[tname] = np.asarray(im, np.float32) / 255.0
            except Exception:
                img_cache[tname] = None
        return img_cache[tname]

    base_rgb = get_small_rgb(td)
    if base_rgb is None:
        return None
    mean_base = base_rgb.mean((0, 1))
    # Only tint when txDiffuse is a bright neutral carrier (white/grey heightmap/AO carrier)
    if mean_base.mean() < 0.72 or (mean_base.max() - mean_base.min()) > 0.12:
        return None
    slots = [maps.get(k) for k in ('txDetailR', 'txDetailG', 'txDetailB', 'txDetailA')]
    det_cols = []
    for s in slots:
        if s and s in tex_pool:
            rgb = get_small_rgb(s)
            det_cols.append(rgb.mean((0, 1)) if rgb is not None else np.array([0.5, 0.5, 0.5]))
        else:
            det_cols.append(None)
    if not any(c is not None for c in det_cols):
        return None
    weights = np.array([0.45, 0.25, 0.20, 0.10], float)
    tmask = maps.get('txMask')
    if tmask and tmask in tex_pool:
        try:
            # (a mask's alpha is a fourth weight: resized apart from the colour, as in bake_multilayer)
            m_full = decode_rgba(tex_pool[tmask])
            mw = np.array([np.asarray(c.resize((64, 64), Image.BILINEAR), np.float32).mean() for c in (*m_full.convert('RGB').split(), m_full.getchannel('A'))])
            if mw.sum() > 1e-3:
                weights = mw
        except Exception:
            pass
    num = np.zeros(3, float)
    den = 0.0
    for w, c in zip(weights, det_cols):
        if c is not None and w > 0:
            num += w * c
            den += w
    if den <= 1e-6:
        return None
    col = (num / den) * mean_base * float(mat['props'].get('magicMult', 1.0))
    col = np.clip(col, 0.08, 1.0)
    return [round(float(col[0]), 4), round(float(col[1]), 4), round(float(col[2]), 4), 1.0]


def bake_multilayer(mat, tex_pool, img_cache, gain=2.0):
    """For a ksMultilayer* material whose look comes from a large txMask (LilSki's terrain: a blank `null.dds` carrier,
    a 4096 px mask blending sand, sand and grass details), the colour AC draws, baked into one texture: the carrier
    times the mask-weighted mean colour of each detail texture. The details' fine grain is lost, the mask's patches of
    sand, dirt and grass are kept. Returns PNG bytes, or None when the material has no such mask"""
    if 'multilayer' not in mat['shader'].lower():
        return None
    maps = mat['maps']
    td, tm = maps.get('txDiffuse'), maps.get('txMask')
    if not td or not tm or td not in tex_pool or tm not in tex_pool:
        return None
    try:
        mask_im = decode_rgba(tex_pool[tm])
    except Exception:
        return None
    if max(mask_im.size) < 512:
        return None
    # Colour and alpha are resized apart: Pillow premultiplies an RGBA image's colour by its alpha when resizing it, and
    # a mask's alpha is a fourth weight, mostly 0 (Riverside's), not a coverage
    k = max(mask_im.size) / MAX_TEX
    size = (max(1, round(mask_im.size[0] / k)), max(1, round(mask_im.size[1] / k))) if k > 1 else mask_im.size
    mask = np.concatenate([
        np.asarray(mask_im.convert('RGB').resize(size, Image.BILINEAR), np.float32),
        np.asarray(mask_im.getchannel('A').resize(size, Image.BILINEAR), np.float32)[..., None],
    ], -1) / 255.0
    det = []
    for slot in ('txDetailR', 'txDetailG', 'txDetailB', 'txDetailA'):
        t = maps.get(slot)
        if t and t in tex_pool:
            if t not in img_cache:
                try:
                    img_cache[t] = np.asarray(decode_rgba(tex_pool[t]).convert('RGB').resize((64, 64), Image.BILINEAR), np.float32) / 255.0
                except Exception:
                    img_cache[t] = None
            rgb = img_cache[t]
            det.append(rgb.mean((0, 1)) if rgb is not None else np.zeros(3))
        else:
            det.append(np.zeros(3))
    combined = sum(mask[..., c:c + 1] * det[c] for c in range(4))
    try:
        base_im = decode_rgba(tex_pool[td]).convert('RGB').resize((mask.shape[1], mask.shape[0]), Image.BILINEAR)
    except Exception:
        return None
    base = np.asarray(base_im, np.float32) / 255.0
    # Only a neutral base: there the colour is the details' (Watkins Glen's grass strips are a grey texture under green
    # details). A coloured base (its hills' 4k photo texture under grey grain details) is drawn as it is
    mean = base.reshape(-1, 3).mean(0)
    if (mean.max() - mean.min()) / max(mean.max(), 1e-3) > 0.15:
        return None
    # A 2x detail blend by default (LilSki's 0.39 grey carrier times details times two); white-carrier terrains pass
    # `multilayerGain` (~0.95) so grass and aerial photos keep natural exposure without clipping
    out = np.clip(float(gain) * base * combined * float(mat['props'].get('magicMult', 1.0)), 0.0, 1.0)
    buf = io.BytesIO()
    Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), 'RGB').save(buf, 'PNG')
    return buf.getvalue()


def ac_alpha_masked(mat, sh, cfg):
    """Whether an AC material draws as a cut-out (glTF MASK). An alpha-test shader (ksPerPixelAT…) is one, unless the
    track sets `blendedCutouts` and the material is set to blend without the alpha-test flag: Willow Springs lays its
    faint skidmarks that way, and cut out at 0.5 they drew as black blotches from afar and vanished up close"""
    if mat['alpha_tested'] or 'tree' in sh or 'grass' in sh:
        return True
    if 'perpixelat' in sh:
        return not (cfg and cfg.get('blendedCutouts') and mat['blend'] in (1, 2))
    return False


_AT_SHADER_RE = re.compile(r'(?:(?:ks|st|ne)PerPixel|_)AT(?:_|$)', re.I)


def _is_at_shader(shader):
    """Whether `shader` is a Kunos or CSP alpha-test shader (excluding opaque shaders like `ksWater` and
    `ksPerPixelFlat` that merely contain the substring `at`)."""
    return bool(_AT_SHADER_RE.search(shader or ''))


def encode_webp_tex(raw_bytes, keep_alpha, max_tex=MAX_TEX):
    im = decode_rgba(raw_bytes)
    if not keep_alpha:
        im = im.convert('RGB')
    w, h = im.size
    k = max(w, h) / max_tex
    if k > 1:
        size = (max(1, round(w / k)), max(1, round(h / k)))
        if keep_alpha:
            # Colour and alpha apart: Pillow premultiplies colour by alpha when resizing RGBA, which blacks out the colour
            # under transparent texels (Watkins Glen's tso9.dds, mostly alpha 0, is also drawn opaque) and darkens the
            # edges of alpha-tested leaves
            rgb = im.convert('RGB').resize(size, Image.LANCZOS)
            im = Image.merge('RGBA', (*rgb.split(), im.getchannel('A').resize(size, Image.LANCZOS)))
        else:
            im = im.resize(size, Image.LANCZOS)
    out = io.BytesIO()
    # exact: keep the colour under transparent texels, which libwebp otherwise discards (same reason)
    im.save(out, 'WEBP', quality=82, method=4, alpha_quality=86, exact=keep_alpha)
    return out.getvalue()


# A mod's import (mod_main): the WebP made of each of its textures, by the texture's bytes, so that its layouts, which
# mostly draw the same models, encode each texture once. None for the game's own circuits
MOD_WEBP_CACHE = None


def mod_texture_webp(raw, keep_alpha, max_tex):
    """A mod's texture as WebP (`encode_webp_tex`), once per import (MOD_WEBP_CACHE). Uncommon DDS/PNG formats are
    handled via `decode_rgba`; one that still can't be read is drawn mid grey rather than stored as it is, which the
    game can't decode. Returns (bytes, what went wrong or None)"""
    key = (hashlib.sha1(raw).digest(), keep_alpha, max_tex)
    if MOD_WEBP_CACHE is not None and key in MOD_WEBP_CACHE:
        return MOD_WEBP_CACHE[key]
    problem = None
    try:
        webp = encode_webp_tex(raw, keep_alpha, max_tex)
    except Exception as e:
        problem = str(e)
        out = io.BytesIO()
        Image.new('RGB', (4, 4), (128, 128, 128)).convert('RGBA' if keep_alpha else 'RGB').save(out, 'WEBP', quality=82)
        webp = out.getvalue()
    if MOD_WEBP_CACHE is not None:
        MOD_WEBP_CACHE[key] = (webp, problem)
    return webp, problem


def _dedupe_same_normal_tris(pos, idx):
    """Drop coincident duplicate triangles whose 3 vertices match within 1 mm and face the same direction."""
    tris = np.asarray(idx, np.uint32).reshape(-1, 3)
    if len(tris) == 0:
        return idx
    p = np.asarray(pos, np.float64)
    q = np.round(p * 1000.0).astype(np.int64)
    v0, v1, v2 = p[tris[:, 0]], p[tris[:, 1]], p[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    fn_len = np.linalg.norm(fn, axis=1)
    kept = []
    buckets = {}
    for k in range(len(tris)):
        fl = float(fn_len[k])
        if fl <= 1e-9:
            continue
        n_unit = fn[k] / fl
        i0, i1, i2 = int(tris[k, 0]), int(tris[k, 1]), int(tris[k, 2])
        key = tuple(sorted((
            (int(q[i0, 0]), int(q[i0, 1]), int(q[i0, 2])),
            (int(q[i1, 0]), int(q[i1, 1]), int(q[i1, 2])),
            (int(q[i2, 0]), int(q[i2, 1]), int(q[i2, 2])),
        )))
        prev = buckets.get(key)
        if prev is not None and any(float(np.dot(n_unit, pn)) > 0.95 for pn in prev):
            continue
        buckets.setdefault(key, []).append(n_unit)
        kept.append(k)
    if len(kept) == len(tris):
        return idx
    return tris[np.asarray(kept, np.int64)].reshape(-1).astype(np.uint32)


def _subdivide_sphere_mesh(pos, nrm, uv, idx, levels):
    """Spherical midpoint subdivision preserving each vertex's radial distance from the mesh's bbox center."""
    p = np.asarray(pos, np.float64)
    n = np.asarray(nrm, np.float64)
    u = np.asarray(uv, np.float64)
    tris = np.asarray(idx, np.uint32).reshape(-1, 3)
    if len(tris) == 0 or len(p) == 0 or levels <= 0:
        return pos, nrm, uv, idx
    center = 0.5 * (p.min(0) + p.max(0))
    for _ in range(int(levels)):
        radii = np.linalg.norm(p - center, axis=1)
        p_list = list(p)
        n_list = list(n)
        u_list = list(u)
        r_list = list(radii)
        edge_cache = {}

        def mid(a, b):
            key = (a, b) if a < b else (b, a)
            hit = edge_cache.get(key)
            if hit is not None:
                return hit
            pm = 0.5 * (p_list[a] + p_list[b])
            d = pm - center
            dl = float(np.linalg.norm(d))
            rm = 0.5 * (r_list[a] + r_list[b])
            if dl > 1e-9 and rm > 1e-9:
                pm = center + (d / dl) * rm
            nm = 0.5 * (n_list[a] + n_list[b])
            nl = float(np.linalg.norm(nm))
            if nl > 1e-9:
                nm = nm / nl
            elif dl > 1e-9:
                nm = d / dl
            else:
                nm = np.array([0.0, 1.0, 0.0], np.float64)
            ua, ub = u_list[a], u_list[b]
            u0 = 0.5 * (ua[0] + ub[0])
            if abs(ua[0] - ub[0]) > 0.5:
                u0 = (0.5 * (ua[0] + (ub[0] + (1.0 if ua[0] > ub[0] else -1.0)))) % 1.0
            um = np.array([u0, 0.5 * (ua[1] + ub[1])], np.float64)
            vi = len(p_list)
            p_list.append(pm)
            n_list.append(nm)
            u_list.append(um)
            r_list.append(rm)
            edge_cache[key] = vi
            return vi

        new_tris = np.empty((len(tris) * 4, 3), np.uint32)
        for k, (a, b, c) in enumerate(tris):
            a, b, c = int(a), int(b), int(c)
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            o = k * 4
            new_tris[o] = (a, ab, ca)
            new_tris[o + 1] = (ab, b, bc)
            new_tris[o + 2] = (ca, bc, c)
            new_tris[o + 3] = (ab, bc, ca)
        p = np.asarray(p_list, np.float64)
        n = np.asarray(n_list, np.float64)
        u = np.asarray(u_list, np.float64)
        tris = new_tris
    return p.astype(np.float32), n.astype(np.float32), u.astype(np.float32), tris.reshape(-1)


SMALL_ATLAS_TILE = 256
SMALL_ATLAS_GUTTER = 12
SMALL_ATLAS_GRID = 8


def _pack_small_material_atlases(merged_nodes, special_nodes, materials, tex_pool, auto_opaque_mats,
                                 mat_emissive, double_sided_re, single_sided_re, no_shadow_re,
                                 depth_offset_rules, skip_bake, cfg):
    """Pack small opaque non-emissive non-tiling materials (<= 1500 tris, UV span <= 1.05) into 2048x2048
    texture atlases grouped by castShadow so dense city/hotel KN5s collapse into a handful of draw calls."""
    special_mats = {m_idx for _, _, m_idx, _, _ in special_nodes}
    simplify_res = [r[0] for r in ((cfg or {}).get('simplifyMaterials') or ())]
    nodes_by_mat = {}
    for idx_n, entry in enumerate(merged_nodes):
        nodes_by_mat.setdefault(entry[2], []).append(idx_n)

    eligible_by_shadow = {True: [], False: []}
    node_uv_shifts = {}
    for old_mi, n_idxs in nodes_by_mat.items():
        if old_mi in special_mats or old_mi in mat_emissive:
            continue
        m = materials[old_mi]
        mname = m['name']
        sh = m['shader'].lower()
        if mname in (skip_bake or ()) or 'multilayer' in sh:
            continue
        is_mask = ac_alpha_masked(m, sh, cfg) and (old_mi not in auto_opaque_mats)
        is_blend = (m['blend'] in (1, 2) or 'perpixelalpha' in sh) and not is_mask and (old_mi not in auto_opaque_mats)
        if is_mask or is_blend:
            continue
        is_single = bool(single_sided_re and re.search(single_sided_re, mname, re.I))
        is_ds = (not is_single) and ('tree' in sh or 'grass' in sh or bool(double_sided_re and re.search(double_sided_re, mname, re.I)))
        if is_ds:
            continue
        if any(re.search(rx, mname, re.I) for rx, _ in depth_offset_rules):
            continue
        if any(re.search(rx, mname, re.I) for rx in simplify_res):
            continue
        tname = m['maps'].get('txDiffuse')
        if not tname or tname not in tex_pool:
            continue
        total_tris = 0
        ok = True
        shifts_for_mat = {}
        for ni in n_idxs:
            _, it, _, is_decal, groove_cfg = merged_nodes[ni]
            if is_decal or groove_cfg is not None or it.get('keepShape') or it.get('fromModel') or it.get('drift') is not None or it.get('nodeExtras'):
                ok = False
                break
            total_tris += len(it['idx']) // 3
            uv = np.asarray(it['uv'], np.float64)
            if len(uv) == 0 or not np.all(np.isfinite(uv)):
                ok = False
                break
            u_min, u_max = float(uv[:, 0].min()), float(uv[:, 0].max())
            v_min, v_max = float(uv[:, 1].min()), float(uv[:, 1].max())
            du = math.floor(u_min + 0.05)
            dv = math.floor(v_min + 0.05)
            if (u_min - du) < -0.05 or (u_max - du) > 1.05 or (v_min - dv) < -0.05 or (v_max - dv) > 1.05:
                ok = False
                break
            shifts_for_mat[ni] = (du, dv)
        if not ok or total_tris <= 0 or total_tris > 1500:
            continue
        cast_shadow = not bool(no_shadow_re and re.search(no_shadow_re, mname, re.I))
        eligible_by_shadow[cast_shadow].append((old_mi, tname, n_idxs))
        node_uv_shifts.update(shifts_for_mat)

    replaced_node_idxs = set()
    new_atlas_nodes = []
    inner = SMALL_ATLAS_TILE - 2 * SMALL_ATLAS_GUTTER
    per_atlas = SMALL_ATLAS_GRID * SMALL_ATLAS_GRID
    n_packed_mats = n_packed_tex = n_atlases = 0

    for cast_shadow in (False, True):
        group = eligible_by_shadow[cast_shadow]
        if len(group) < 2:
            continue
        # Decode each unique texture once; drop any material whose texture fails to decode
        tex_tiles = {}
        valid_group = []
        for old_mi, tname, n_idxs in group:
            if tname not in tex_tiles:
                try:
                    im = decode_rgba(tex_pool[tname]).convert('RGB').resize((inner, inner), Image.LANCZOS)
                    arr = np.asarray(im, np.uint8)
                    arr = np.pad(
                        arr,
                        ((SMALL_ATLAS_GUTTER, SMALL_ATLAS_GUTTER), (SMALL_ATLAS_GUTTER, SMALL_ATLAS_GUTTER), (0, 0)),
                        mode='wrap',
                    )
                    tex_tiles[tname] = Image.fromarray(arr, 'RGB')
                except Exception:
                    tex_tiles[tname] = None
            if tex_tiles[tname] is not None:
                valid_group.append((old_mi, tname, n_idxs))
        if len(valid_group) < 2:
            continue
        # Group materials by texture so materials sharing one texture share one tile
        mats_by_tex = {}
        for old_mi, tname, n_idxs in valid_group:
            mats_by_tex.setdefault(tname, []).append((old_mi, n_idxs))
        tex_list = list(mats_by_tex.keys())
        tag = 'sh' if cast_shadow else 'ns'
        for batch_i in range(0, len(tex_list), per_atlas):
            batch_tex = tex_list[batch_i:batch_i + per_atlas]
            batch_mats = [entry for tn in batch_tex for entry in mats_by_tex[tn]]
            if len(batch_mats) < 2:
                continue
            cols = min(SMALL_ATLAS_GRID, len(batch_tex))
            rows = math.ceil(len(batch_tex) / cols)
            W, H = cols * SMALL_ATLAS_TILE, rows * SMALL_ATLAS_TILE
            atlas = Image.new('RGB', (W, H))
            corners = {}
            for k, tn in enumerate(batch_tex):
                xy = ((k % cols) * SMALL_ATLAS_TILE, (k // cols) * SMALL_ATLAS_TILE)
                atlas.paste(tex_tiles[tn], xy)
                corners[tn] = xy
            atlas_tname = f'__small_atlas_{tag}_{n_atlases}.png'
            buf = io.BytesIO()
            atlas.save(buf, 'PNG')
            tex_pool[atlas_tname] = buf.getvalue()
            atlas_mname = f'SmallAtlas_{tag}_{n_atlases}'
            materials.append({
                'name': atlas_mname,
                'shader': 'ksPerPixel',
                'blend': 0,
                'alpha_tested': False,
                'props': {},
                'maps': {'txDiffuse': atlas_tname},
                'maxTex': max(W, H),
            })
            atlas_mi = len(materials) - 1
            n_atlases += 1
            n_packed_tex += len(batch_tex)
            n_packed_mats += len(batch_mats)

            cur_p, cur_n, cur_uv, cur_idx = [], [], [], []
            v_count = 0
            chunk_id = 0

            def flush_atlas():
                nonlocal cur_p, cur_n, cur_uv, cur_idx, v_count, chunk_id
                if not cur_idx:
                    return
                it_out = {
                    'pos': np.concatenate(cur_p, 0),
                    'nrm': np.concatenate(cur_n, 0),
                    'uv': np.concatenate(cur_uv, 0),
                    'idx': np.concatenate(cur_idx, 0),
                }
                if not cast_shadow:
                    it_out['nodeExtras'] = {'castShadow': False}
                new_atlas_nodes.append((f'{atlas_mname}_chunk{chunk_id}', it_out, atlas_mi, False, None))
                chunk_id += 1
                cur_p, cur_n, cur_uv, cur_idx = [], [], [], []
                v_count = 0

            for tn in batch_tex:
                x0, y0 = corners[tn]
                for _, n_idxs in mats_by_tex[tn]:
                    for ni in n_idxs:
                        replaced_node_idxs.add(ni)
                        _, it, _, _, _ = merged_nodes[ni]
                        nv = len(it['pos'])
                        if v_count + nv > 65534:
                            flush_atlas()
                        du, dv = node_uv_shifts[ni]
                        uv = np.asarray(it['uv'], np.float64)
                        uv_a = np.stack([
                            (x0 + SMALL_ATLAS_GUTTER + (uv[:, 0] - du) * inner) / W,
                            (y0 + SMALL_ATLAS_GUTTER + (uv[:, 1] - dv) * inner) / H,
                        ], 1).astype(np.float32)
                        cur_p.append(it['pos'])
                        cur_n.append(it['nrm'])
                        cur_uv.append(uv_a)
                        cur_idx.append(it['idx'].astype(np.uint32) + v_count)
                        v_count += nv
            flush_atlas()

    if not replaced_node_idxs:
        return merged_nodes
    kept = [entry for i, entry in enumerate(merged_nodes) if i not in replaced_node_idxs]
    log(f'  atlasSmallMaterials: packed {n_packed_mats} materials ({n_packed_tex} textures) into {n_atlases} atlas(es) '
        f'({len(new_atlas_nodes)} node(s), saved {len(replaced_node_idxs) - len(new_atlas_nodes)} draw calls)')
    return kept + new_atlas_nodes


def write_ac_glb(visual_items, tex_pool, materials, grooves, scale, off, extra_meshes, out_path, clip=4000.0,
                 double_sided_re=None, bake_masks=False, skip_bake=None, cfg=None):
    """Build a glTF 2.0 binary (GLB) directly from the AC visual meshes and generated physics colliders."""
    # Optional auto-opaque promotion for MASK materials whose txDiffuse has no real alpha cutouts (min_alpha >= 250)
    auto_opaque_mats = set()
    if cfg and cfg.get('autoOpaqueMasks'):
        alpha_min_cache = {}
        for m_idx, mat in enumerate(materials):
            sh = mat['shader'].lower()
            if 'tree' in sh or 'grass' in sh or not ac_alpha_masked(mat, sh, cfg):
                continue
            tname = mat['maps'].get('txDiffuse')
            if not tname or tname not in tex_pool:
                continue
            if tname not in alpha_min_cache:
                try:
                    alpha_min_cache[tname] = int(np.asarray(decode_rgba(tex_pool[tname]).getchannel('A'), np.uint8).min())
                except Exception:
                    alpha_min_cache[tname] = 0
            if alpha_min_cache[tname] >= 250:
                auto_opaque_mats.add(m_idx)
        if auto_opaque_mats:
            log(f'  autoOpaqueMasks: {len(auto_opaque_mats)} material(s) promoted from MASK to OPAQUE')

    # Optional `decalMaterials`: regex forcing alpha-tested skidmark/crack overlays to soft BLEND decals (depthWrite=false)
    decal_mat_re = (cfg or {}).get('decalMaterials')
    base_color_rules = (cfg or {}).get('materialBaseColorFactor') or ()
    ground_detail_rules = (cfg or {}).get('groundDetailMaterials') or ()
    multilayer_gain = float((cfg or {}).get('multilayerGain', 2.0))

    # 1. Group static visual meshes by (mat_idx, is_decal) while keeping semaphores and dynamic grooves separate
    special_nodes = []
    grouped = {}
    for item in visual_items:
        pos = item['pos']
        lo, hi = pos.min(0) * scale - off, pos.max(0) * scale - off
        if lo[0] > clip or hi[0] < -clip or lo[2] > clip or hi[2] < -clip:
            continue
        name = item['name']
        mat_idx = item['mat']
        mat = materials[mat_idx]
        sh = mat['shader'].lower()
        forced_decal = bool(decal_mat_re and re.search(decal_mat_re, mat['name'], re.I)) and (mat_idx not in auto_opaque_mats)
        is_mask = (not forced_decal) and ac_alpha_masked(mat, sh, cfg) and (mat_idx not in auto_opaque_mats)
        is_decal = forced_decal or ((mat['blend'] in (1, 2) or 'perpixelalpha' in sh) and not is_mask and (mat_idx not in auto_opaque_mats))
        # `ownNode`: drawn as its own node, unmerged (the drifting objects, which carry a vertex attribute of their own)
        if is_semaphore_node(name) or name in grooves or item.get('ownNode'):
            special_nodes.append((name, item, mat_idx, is_decal, grooves.get(name)))
        else:
            # A mesh from another of the mod's models (`extraModels`) is merged only with others from it
            key = (mat_idx, is_decal, bool(item.get('keepShape')), item.get('fromModel'))
            grouped.setdefault(key, []).append(item)

    # Chunk grouped meshes into <= 65534 vertices per primitive
    merged_nodes = []
    for (mat_idx, is_decal, keep_shape, from_model), items in grouped.items():
        cur_p, cur_n, cur_uv, cur_idx = [], [], [], []
        v_count = 0
        chunk_id = 0

        def flush():
            nonlocal cur_p, cur_n, cur_uv, cur_idx, v_count, chunk_id
            if not cur_idx:
                return
            mname = (f"{materials[mat_idx]['name']}{'_shaped' if keep_shape else ''}"
                     f"{'_' + os.path.splitext(from_model)[0] if from_model else ''}_chunk{chunk_id}")
            chunk_id += 1
            merged_nodes.append((
                mname,
                {
                    'pos': np.concatenate(cur_p, 0),
                    'nrm': np.concatenate(cur_n, 0),
                    'uv': np.concatenate(cur_uv, 0),
                    'idx': np.concatenate(cur_idx, 0),
                    'keepShape': keep_shape,
                    'fromModel': from_model,
                },
                mat_idx,
                is_decal,
                None,
            ))
            cur_p, cur_n, cur_uv, cur_idx = [], [], [], []
            v_count = 0

        for it in items:
            nv = len(it['pos'])
            if nv > 65534:
                flush()
                merged_nodes.append((it['name'], it, mat_idx, is_decal, None))
                continue
            if v_count + nv > 65534:
                flush()
            cur_p.append(it['pos'])
            cur_n.append(it['nrm'])
            cur_uv.append(it['uv'])
            cur_idx.append(it['idx'].astype(np.uint32) + v_count)
            v_count += nv
        flush()

    # Optional per-material geometry cleanup: dedupe coincident same-normal tris and spherical subdivision
    dedupe_re = (cfg or {}).get('dedupeSameNormalMaterials')
    subdiv_rules = list((cfg or {}).get('subdivideSphereMaterials', ()))
    if dedupe_re or subdiv_rules:
        n_deduped = n_subdiv = 0
        for lst in (special_nodes, merged_nodes):
            for k, (nm, it, mi, is_d, gcfg) in enumerate(lst):
                mname = materials[mi]['name']
                changed = False
                it_new = dict(it)
                if dedupe_re and re.search(dedupe_re, mname, re.I):
                    old_t = len(it_new['idx']) // 3
                    new_idx = _dedupe_same_normal_tris(it_new['pos'], it_new['idx'])
                    if len(new_idx) != len(it_new['idx']):
                        it_new['idx'] = new_idx
                        n_deduped += old_t - len(new_idx) // 3
                        changed = True
                for rx, levels in subdiv_rules:
                    if re.search(rx, mname, re.I):
                        p2, n2, u2, i2 = _subdivide_sphere_mesh(
                            it_new['pos'], it_new['nrm'], it_new['uv'], it_new['idx'], levels
                        )
                        it_new['pos'], it_new['nrm'], it_new['uv'], it_new['idx'] = p2, n2, u2, i2
                        n_subdiv += 1
                        changed = True
                        break
                if changed:
                    lst[k] = (nm, it_new, mi, is_d, gcfg)
        if n_deduped:
            log(f'  dedupeSameNormalMaterials: dropped {n_deduped} coincident duplicate triangle(s)')
        if n_subdiv:
            log(f'  subdivideSphereMaterials: subdivided {n_subdiv} sphere mesh(es)')

    all_visual = special_nodes + merged_nodes
    used_mats = sorted({m_idx for _, _, m_idx, _, _ in all_visual})

    # Resolve per-material night emissive rules (explicit nightEmissiveMaterials + optional autoKn5Emissive)
    base_max_tex = int((cfg or {}).get('maxTex', MAX_TEX))
    mat_max_tex_rules = list((cfg or {}).get('materialMaxTex', ()))
    single_sided_re = (cfg or {}).get('singleSidedMaterials')
    no_shadow_re = (cfg or {}).get('noShadowMaterials')
    emissive_rules = []
    for rule in (cfg or {}).get('nightEmissiveMaterials', ()):
        if isinstance(rule, dict):
            emissive_rules.append((rule['match'], rule))
        elif isinstance(rule, (list, tuple)) and len(rule) == 2:
            emissive_rules.append((rule[0], rule[1]))
    depth_offset_rules = list((cfg or {}).get('materialDepthOffset', ()))
    auto_kn5_emissive = bool((cfg or {}).get('autoKn5Emissive', False))
    auto_kn5_cap = float((cfg or {}).get('autoKn5EmissiveMax', 4.0))
    auto_kn5_default = float((cfg or {}).get('autoKn5EmissiveDefault', 2.0))
    base_dir = (cfg or {}).get('base_dir')

    mat_emissive = {}
    for old_mi in used_mats:
        m = materials[old_mi]
        mname = m['name']
        spec = None
        for rx, rcfg in emissive_rules:
            if re.search(rx, mname, re.I):
                spec = dict(rcfg)
                break
        em_vec = m.get('props', {}).get('ksEmissive_vec3', [0.0, 0.0, 0.0])
        em_peak = max((float(v) for v in em_vec), default=0.0)
        kn5_tx_em = m['maps'].get('txEmissive')
        if spec is None and auto_kn5_emissive and (em_peak > 0.01 or (kn5_tx_em and kn5_tx_em in tex_pool)):
            if em_peak > 0.01:
                col = [max(0.0, float(v)) / em_peak for v in em_vec]
                night_val = min(em_peak, auto_kn5_cap)
            else:
                col = [1.0, 1.0, 1.0]
                night_val = auto_kn5_default
            spec = {'day': 0.0, 'night': night_val, 'color': col}
        if spec is None:
            continue
        col = spec.get('color')
        if col is None:
            col = [max(0.0, float(v)) / em_peak for v in em_vec] if em_peak > 0.01 else [1.0, 1.0, 1.0]
        else:
            cpeak = max((float(v) for v in col), default=1.0)
            col = [max(0.0, float(v)) / cpeak for v in col] if cpeak > 1.0 else [max(0.0, float(v)) for v in col]
        # Resolve emissive texture: explicit path/keyword, else KN5 txEmissive, else txDiffuse
        if 'emissiveMap' in spec:
            emap = spec['emissiveMap']
            if emap is None or emap is False or emap == '':
                etex = None
            elif emap == 'diffuse':
                etex = m['maps'].get('txDiffuse')
            elif emap == 'txEmissive':
                etex = kn5_tx_em
            else:
                etex = emap
                if etex not in tex_pool and base_dir:
                    fpath = ac_mod_entry.resolve_track_path(base_dir, etex, 'nightEmissiveMaterials.emissiveMap')
                    if os.path.isfile(fpath):
                        tex_pool[etex] = open(fpath, 'rb').read()
                    else:
                        log(f'  nightEmissive {mname}: emissiveMap {etex} not found')
                        etex = None
        else:
            etex = kn5_tx_em if (kn5_tx_em and kn5_tx_em in tex_pool) else m['maps'].get('txDiffuse')
        if etex and etex not in tex_pool:
            etex = None
        mat_emissive[old_mi] = {
            'day': float(spec.get('day', 0.0)),
            'night': float(spec.get('night', auto_kn5_default)),
            'color': col,
            'tex': etex,
            'spill': spec.get('spill', True),
        }
    if mat_emissive:
        log(f'  nightEmissive: {len(mat_emissive)} material(s) configured')

    # Optional small-material texture atlasing & mesh merging (collapses dense city/hotel draw calls)
    if cfg and cfg.get('atlasSmallMaterials'):
        merged_nodes = _pack_small_material_atlases(
            merged_nodes, special_nodes, materials, tex_pool, auto_opaque_mats,
            mat_emissive, double_sided_re, single_sided_re, no_shadow_re,
            depth_offset_rules, skip_bake, cfg,
        )
        all_visual = special_nodes + merged_nodes
        used_mats = sorted({m_idx for _, _, m_idx, _, _ in all_visual})

    mat_remap = {old: new for new, old in enumerate(used_mats)}

    # `bakeMultilayerMasks`: terrain drawn from a mask over a blank carrier gets the colour AC draws baked into its
    # diffuse (the road's materials are left alone: the game draws them with its own asphalt shader)
    if bake_masks:
        bake_cache = {}
        n_baked = 0
        for old_mi in used_mats:
            m = materials[old_mi]
            if m['name'] in (skip_bake or ()):
                continue
            png = bake_multilayer(m, tex_pool, bake_cache, gain=multilayer_gain)
            if png is None:
                continue
            key = f"{m['name']}__baked.png"
            tex_pool[key] = png
            m['maps'] = {**m['maps'], 'txDiffuse': key}
            m['baked'] = True
            n_baked += 1
        log(f'  multilayer masks baked into {n_baked} materials')

    # Resolve optional world-tiled `groundDetailMaterials` (carried in emissiveTexture with emissiveFactor=[0,0,0] for ground-detail.ts)
    mat_ground_detail = {}
    if ground_detail_rules:
        for old_mi in used_mats:
            if old_mi in mat_emissive:
                continue
            m = materials[old_mi]
            for rx, gd_tex, tile_m in ground_detail_rules:
                if re.search(rx, m['name'], re.I) and gd_tex in tex_pool:
                    try:
                        im = decode_rgba(tex_pool[gd_tex]).convert('RGB').resize((64, 64), Image.BILINEAR)
                        srgb = np.asarray(im, np.float32) / 255.0
                        lin = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
                        mean_lin = [round(float(c), 4) for c in lin.mean((0, 1))]
                        mat_ground_detail[old_mi] = {'tex': gd_tex, 'tileM': float(tile_m), 'mean': mean_lin}
                    except Exception:
                        pass
                    break

    # Determine which textures are used and whether any user material requires alpha
    tex_alpha_need = {}
    # A material's `maxTex` lets its texture keep more than MAX_TEX px (the drifting objects' atlas or materialMaxTex)
    tex_max = {}
    for old_mi in used_mats:
        m = materials[old_mi]
        sh = m['shader'].lower()
        needs_alpha = (old_mi not in auto_opaque_mats) and (
            m['alpha_tested']
            or m['blend'] in (1, 2)
            or _is_at_shader(m['shader'])
            or 'alpha' in sh
            or 'tree' in sh
            or 'grass' in sh
        )
        m_max_tex = m.get('maxTex', base_max_tex)
        for rx, px in mat_max_tex_rules:
            if re.search(rx, m['name'], re.I):
                m_max_tex = max(m_max_tex, int(px))
        tname = m['maps'].get('txDiffuse')
        if tname and tname in tex_pool:
            tex_alpha_need[tname] = tex_alpha_need.get(tname, False) or needs_alpha
            tex_max[tname] = max(tex_max.get(tname, base_max_tex), m_max_tex)
        em_spec = mat_emissive.get(old_mi)
        if em_spec and em_spec['tex'] and em_spec['tex'] in tex_pool:
            etex = em_spec['tex']
            tex_alpha_need[etex] = tex_alpha_need.get(etex, False)
            tex_max[etex] = max(tex_max.get(etex, base_max_tex), m_max_tex)
        gd_spec = mat_ground_detail.get(old_mi)
        if gd_spec and gd_spec['tex'] in tex_pool:
            gtex = gd_spec['tex']
            tex_alpha_need[gtex] = tex_alpha_need.get(gtex, False)
            tex_max[gtex] = max(tex_max.get(gtex, base_max_tex), 512)

    chunks = []
    accessors = []

    def add_view(data, target=None, stride=None):
        chunks.append((data, target, stride))
        return len(chunks) - 1

    def put_acc(arr, comp, typ, target, normalized=False, minmax=False, stride=None):
        a = {
            'bufferView': add_view(arr.tobytes(), target, stride),
            'componentType': comp,
            'count': int(arr.shape[0]),
            'type': typ,
        }
        if normalized:
            a['normalized'] = True
        if minmax:
            a['min'] = arr.min(0).astype(float).tolist()
            a['max'] = arr.max(0).astype(float).tolist()
        accessors.append(a)
        return len(accessors) - 1

    # Encode textures to WebP
    img_cache = {}
    tex_to_gltf_idx = {}
    gltf_images = []
    gltf_textures = []
    gltf_samplers = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]
    raw_bytes_total = webp_bytes_total = 0
    for tname, needs_alpha in tex_alpha_need.items():
        raw = tex_pool[tname]
        raw_bytes_total += len(raw)
        if cfg is not None and '_auto' in cfg:
            # A mod's import: encoded once for all its layouts, and never stored as a file the game can't decode
            webp, problem = mod_texture_webp(raw, needs_alpha, tex_max[tname])
            mime = 'image/webp'
            if problem:
                log(f'  the texture {tname} could not be read ({problem}): drawn plain grey')
        else:
            try:
                webp = encode_webp_tex(raw, needs_alpha, tex_max[tname])
                mime = 'image/webp'
            except Exception as e:
                log(f'  tex {tname} fallback ({e})')
                webp, mime = raw, 'image/png'
        webp_bytes_total += len(webp)
        img_i = len(gltf_images)
        gltf_images.append({'bufferView': add_view(webp), 'mimeType': mime, 'name': tname})
        tex_i = len(gltf_textures)
        gltf_textures.append({'sampler': 0, 'extensions': {'EXT_texture_webp': {'source': img_i}}})
        tex_to_gltf_idx[tname] = tex_i
    log(f'  textures: {len(gltf_images)} used ({raw_bytes_total / 1e6:.1f} MB DDS/PNG -> {webp_bytes_total / 1e6:.1f} MB WebP)')

    # Build glTF materials
    gltf_materials = []
    for old_mi in used_mats:
        m = materials[old_mi]
        sh = m['shader'].lower()
        tname = m['maps'].get('txDiffuse')
        pbr = {'metallicFactor': 0.0, 'roughnessFactor': 0.78}
        if tname and tname in tex_to_gltf_idx:
            pbr['baseColorTexture'] = {'index': tex_to_gltf_idx[tname]}
        tint = None if m.get('baked') else multilayer_tint(m, tex_pool, img_cache)
        if tint is not None:
            pbr['baseColorFactor'] = tint
        for rx, rgb in base_color_rules:
            if re.search(rx, m['name'], re.I):
                bcf = list(pbr.get('baseColorFactor', [1.0, 1.0, 1.0, 1.0]))
                bcf[0] = round(float(rgb[0]), 4)
                bcf[1] = round(float(rgb[1]), 4)
                bcf[2] = round(float(rgb[2]), 4)
                pbr['baseColorFactor'] = bcf
                break
        forced_decal = bool(decal_mat_re and re.search(decal_mat_re, m['name'], re.I)) and (old_mi not in auto_opaque_mats)
        is_mask = (not forced_decal) and ac_alpha_masked(m, sh, cfg) and (old_mi not in auto_opaque_mats)
        is_blend = forced_decal or ((m['blend'] in (1, 2) or 'perpixelalpha' in sh) and not is_mask and (old_mi not in auto_opaque_mats))
        gmat = {'name': m['name'], 'pbrMetallicRoughness': pbr}
        if is_mask:
            gmat['alphaMode'] = 'MASK'
            gmat['alphaCutoff'] = 0.45 if ('tree' in sh or 'grass' in sh) else 0.5
        elif is_blend:
            gmat['alphaMode'] = 'BLEND'
            bcf = list(pbr.get('baseColorFactor', [1.0, 1.0, 1.0, 1.0]))
            bcf[3] = 0.85
            pbr['baseColorFactor'] = bcf
        if forced_decal or (single_sided_re and re.search(single_sided_re, m['name'], re.I)):
            pass
        elif 'tree' in sh or 'grass' in sh or is_mask:
            gmat['doubleSided'] = True
        elif double_sided_re and re.search(double_sided_re, m['name'], re.I):
            gmat['doubleSided'] = True
        mat_extras = {}
        em_spec = mat_emissive.get(old_mi)
        gd_spec = mat_ground_detail.get(old_mi)
        if em_spec:
            gmat['emissiveFactor'] = [round(float(c), 4) for c in em_spec['color']]
            if em_spec['tex'] and em_spec['tex'] in tex_to_gltf_idx:
                gmat['emissiveTexture'] = {'index': tex_to_gltf_idx[em_spec['tex']]}
            ne = {'day': round(em_spec['day'], 3), 'night': round(em_spec['night'], 3)}
            if em_spec['spill'] is False:
                ne['spill'] = False
            mat_extras['nightEmissive'] = ne
        elif gd_spec and gd_spec['tex'] in tex_to_gltf_idx:
            gmat['emissiveFactor'] = [0.0, 0.0, 0.0]
            gmat['emissiveTexture'] = {'index': tex_to_gltf_idx[gd_spec['tex']]}
            mat_extras['groundDetail'] = {'tileM': gd_spec['tileM'], 'mean': gd_spec['mean']}
        if forced_decal:
            mat_extras['decal'] = True
        for rx, doff in depth_offset_rules:
            if re.search(rx, m['name'], re.I):
                mat_extras['depthOffset'] = float(doff)
                break
        if mat_extras:
            gmat['extras'] = mat_extras
        gltf_materials.append(gmat)

    # Build visual meshes & child nodes under Track_Model
    gltf_meshes = []
    gltf_nodes = []
    model_children = []
    for name, item, old_mi, is_decal, groove_cfg in all_visual:
        pos = item['pos'].astype(np.float32)
        nrm = item['nrm'].astype(np.float32)
        uv = item['uv'].astype(np.float32)
        idx = item['idx']
        if len(idx) == 0 or len(pos) == 0:
            continue
        if cfg is not None and '_auto' in cfg and not np.isfinite(pos).all():
            # A mod's mesh with vertices that aren't numbers: the triangles using them are left out, as their bounds
            # would break the file, and the rest drawn
            bad = ~np.isfinite(pos).all(1)
            tri = np.asarray(idx).reshape(-1, 3)
            tri = tri[~bad[tri].any(1)]
            log(f'  the mesh {name}: {int(bad.sum())} vertices that are not numbers, left out')
            if len(tri) == 0 or bad.all():
                continue
            idx = tri.reshape(-1)
            pos[bad] = pos[~bad][0]
            nrm = np.nan_to_num(nrm)
            uv = np.nan_to_num(uv)
        pa = put_acc(pos, 5126, 'VEC3', 34962, minmax=True)
        q = np.zeros((len(nrm), 4), np.int8)
        q[:, :3] = np.clip(np.round(nrm * 127.0), -127, 127)
        na = put_acc(q, 5120, 'VEC3', 34962, normalized=True, stride=4)
        accessors[na]['count'] = len(nrm)
        ua = put_acc(uv, 5126, 'VEC2', 34962)
        max_i = int(idx.max(initial=0))
        if max_i < 65535:
            ia = put_acc(idx.astype(np.uint16), 5123, 'SCALAR', 34963)
        else:
            ia = put_acc(idx.astype(np.uint32), 5125, 'SCALAR', 34963)
        attrs = {'POSITION': pa, 'NORMAL': na, 'TEXCOORD_0': ua}
        # A drifting object's slot (drifting_object_items)
        if item.get('drift') is not None:
            attrs['_DRIFT'] = put_acc(np.asarray(item['drift'], np.float32), 5126, 'SCALAR', 34962)
        prim = {
            'attributes': attrs,
            'indices': ia,
            'material': mat_remap[old_mi],
        }
        mesh_i = len(gltf_meshes)
        gltf_meshes.append({'name': name, 'primitives': [prim]})
        nd = {'name': name, 'mesh': mesh_i}
        extras = {}
        if is_decal:
            extras['decal'] = True
        if groove_cfg is not None:
            extras['decal'] = True
            extras['groove'] = groove_cfg
        # Laid on the colliders here (`modelledKerbs`): the load-time fit leaves it as built (render/fit-visual-road.ts)
        if item.get('keepShape'):
            extras['keepShape'] = True
        if item.get('fromModel'):
            extras['fromModel'] = item['fromModel']
        if no_shadow_re and re.search(no_shadow_re, materials[old_mi]['name'], re.I):
            extras['castShadow'] = False
        extras.update(item.get('nodeExtras', {}))
        if extras:
            nd['extras'] = extras
        node_i = len(gltf_nodes)
        gltf_nodes.append(nd)
        model_children.append(node_i)

    # Track_Model root node
    track_model_node = {
        'name': 'Track_Model',
        'children': model_children,
        'translation': [float(-v) for v in off],
        'scale': [float(scale)] * 3,
    }
    gltf_nodes.append(track_model_node)
    scene_roots = [len(gltf_nodes) - 1]

    # Append generated physics collider / surface meshes
    from glbwrite import _normals
    gen_materials = {}
    for name, pos, idx, extras in extra_meshes:
        if len(idx) == 0 or name == 'Track_Kerbs_Visual':
            continue
        pos = np.asarray(pos, np.float32)
        idx = np.asarray(idx, np.uint32)
        nrm = _normals(pos.astype(np.float64), idx).astype(np.float32)
        pa = put_acc(pos, 5126, 'VEC3', 34962, minmax=True)
        na = put_acc(nrm, 5126, 'VEC3', 34962)
        ia = put_acc(idx, 5125, 'SCALAR', 34963)
        attrs = {'POSITION': pa, 'NORMAL': na}
        if extras.get('_uv') is not None:
            uv = np.asarray(extras['_uv'], np.float32)
            attrs['TEXCOORD_0'] = put_acc(uv, 5126, 'VEC2', 34962)
        prim = {'attributes': attrs, 'indices': ia}
        mat_spec = extras.get('_material')
        if mat_spec is not None:
            if mat_spec['name'] not in gen_materials:
                webp_m = encode_webp_tex(mat_spec['png'], False)
                img_i = len(gltf_images)
                gltf_images.append({'bufferView': add_view(webp_m), 'mimeType': 'image/webp', 'name': mat_spec['name']})
                tex_i = len(gltf_textures)
                gltf_textures.append({'sampler': 0, 'extensions': {'EXT_texture_webp': {'source': img_i}}})
                gltf_materials.append({
                    'name': mat_spec['name'],
                    'pbrMetallicRoughness': {
                        'baseColorTexture': {'index': tex_i},
                        'metallicFactor': 0.0,
                        'roughnessFactor': mat_spec.get('roughness', 0.7),
                    },
                })
                gen_materials[mat_spec['name']] = len(gltf_materials) - 1
            prim['material'] = gen_materials[mat_spec['name']]
        gltf_meshes.append({'name': name, 'primitives': [prim]})
        node_extras = {k: v for k, v in extras.items() if not k.startswith('_')}
        if not extras.get('_visible'):
            node_extras['hidden'] = True
        gltf_nodes.append({'name': name, 'mesh': len(gltf_meshes) - 1, 'extras': node_extras})
        scene_roots.append(len(gltf_nodes) - 1)

    out_buf = bytearray()
    views = []
    for data, target, stride in chunks:
        while len(out_buf) % 4:
            out_buf += b'\0'
        v = {'buffer': 0, 'byteOffset': len(out_buf), 'byteLength': len(data)}
        if target:
            v['target'] = target
        if stride:
            v['byteStride'] = stride
        views.append(v)
        out_buf += data

    j = {
        'asset': {'version': '2.0', 'generator': 'scripts/tracks/port_ac_track.py'},
        'scene': 0,
        'scenes': [{'nodes': scene_roots}],
        'nodes': gltf_nodes,
        'meshes': gltf_meshes,
        'materials': gltf_materials,
        'accessors': accessors,
        'bufferViews': views,
        'buffers': [{'byteLength': len(out_buf)}],
        'extensionsUsed': ['EXT_texture_webp', 'KHR_mesh_quantization'],
        'extensionsRequired': ['EXT_texture_webp', 'KHR_mesh_quantization'],
    }
    if gltf_images:
        j['images'] = gltf_images
        j['textures'] = gltf_textures
        j['samplers'] = gltf_samplers

    def pad(b, ch=b'\0'):
        return b + ch * ((4 - len(b) % 4) % 4)

    js = pad(json.dumps(j, separators=(',', ':')).encode('utf-8'), b' ')
    bn = pad(bytes(out_buf))
    total = 12 + 8 + len(js) + 8 + len(bn)
    with open(out_path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(js), 0x4E4F534A))
        f.write(js)
        f.write(struct.pack('<II', len(bn), 0x004E4942))
        f.write(bn)
    log(f'  wrote raw GLB {out_path} ({total / 1e6:.1f} MB, {len(all_visual)} visual mesh nodes)')


def index_entry(tid, cfg, data):
    """A circuit's entry in public/tracks/index.json, the list the title menu offers"""
    m = data['metadata']
    return {
        'id': tid,
        'name': cfg['name'],
        'layout': cfg['layout'],
        'country': cfg['country'],
        'city': cfg['city'],
        # A point-to-point course is as long as its run (its loop runs on round the dead stretch)
        'lengthM': m.get('pointToPoint', {}).get('finishS', m['lengthMeters']),
        'turns': len(data['turns']),
        'direction': m['direction'],
        'dataUrl': f'/tracks/{tid}/track_data.json',
        'credit': cfg['credit'],
        **({'type': cfg['type']} if cfg.get('type') else {}),
        'quality': 'sim',
        **({'defaultTimeOfDay': cfg['defaultTimeOfDay']} if cfg.get('defaultTimeOfDay') else {}),
        # `unlisted`: left out of the game's lists, opened by its link only (src/lib/track-registry.ts)
        **({'unlisted': True} if cfg.get('unlisted') else {}),
    }


def write_circuit_entry(tid, cfg, data):
    """`--no-register`: the circuit's index entry beside its files (public/tracks/<id>/circuit.json), for
    `npm run mod -- from-circuit` to package, instead of adding the circuit to the game's own lists"""
    path = os.path.join(ROOT, 'public', 'tracks', tid, 'circuit.json')
    entry = index_entry(tid, cfg, data)
    if cfg.get('defaultTimeOfDay'):
        entry['defaultTimeOfDay'] = cfg['defaultTimeOfDay']
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(entry, f, indent=2, ensure_ascii=False)
        f.write('\n')


def sync_track_configs(built_tracks):
    """Update scripts/tracks/tracks.json and public/tracks/index.json with the ported AC tracks."""
    tjson_path = os.path.join(HERE, 'tracks.json')
    cfgs = json.load(open(tjson_path, encoding='utf-8')) if os.path.exists(tjson_path) else {}
    for tid, (cfg, data) in built_tracks.items():
        cfgs[tid] = {
            'folder': cfg['folder'],
            'name': cfg['name'],
            'layout': cfg['layout'],
            'country': cfg['country'],
            'city': cfg['city'],
            'baseAltitudeM': cfg['baseAltitudeM'],
            'credit': cfg['credit'],
            **({'type': cfg['type']} if cfg.get('type') else {}),
        }
    with open(tjson_path, 'w', encoding='utf-8') as f:
        json.dump(cfgs, f, indent=2, ensure_ascii=False)
        f.write('\n')

    idx_path = os.path.join(ROOT, 'public', 'tracks', 'index.json')
    idx = json.load(open(idx_path, encoding='utf-8')) if os.path.exists(idx_path) else []
    for tid, (cfg, data) in built_tracks.items():
        idx = [e for e in idx if e['id'] != tid] + [index_entry(tid, cfg, data)]
    order = list(cfgs.keys())
    # Circuits this script does not know (RISE Motordrome, built by scripts/tracks/rwanda-official) keep their place on top
    idx.sort(key=lambda e: order.index(e['id']) if e['id'] in order else -1)
    with open(idx_path, 'w', encoding='utf-8') as f:
        json.dump(idx, f, indent=2, ensure_ascii=False)
        f.write('\n')


# `bankedWalls`: a barrier standing square to a banking leans in over the road with it, up to this far off the vertical
# (|n_y|)
WALL_BANKED_MAX_NY = 0.8


def raycast_leaning_walls(T, xz, rgt, yc, bank, max_d, min_d):
    """raycast_walls_3d for wall faces leaning over the road (bt.wall_lean): each face is cut by the upright plane across
    the road at the sample, and met at the nearest point of that cut a car's height over the road (0.15-1.5 m, as
    raycast_walls_3d's test), not by its outline seen from above. Riverside's Turn 9 wall is a face 31 m tall whose
    top hangs 5 m in over the banking: by its outline, the barrier stood 5.1 m inside the drawn wall"""
    n = len(xz)
    out = np.full((n, 2), max_d)
    if not len(T):
        return out
    cen = T.mean(1)[:, [0, 2]]
    reach = float(np.linalg.norm(T[:, :, [0, 2]] - cen[:, None], axis=2).max())
    near = cKDTree(cen).query_ball_point(xz, max_d + reach)
    edges = ((0, 1), (1, 2), (2, 0))
    for i in range(n):
        if not near[i]:
            continue
        P = T[near[i]]
        rel = P[:, :, [0, 2]] - xz[i]
        lat = rel @ rgt[i]
        along = rel @ np.array([-rgt[i][1], rgt[i][0]])
        y = P[:, :, 1]
        # where the face's edges cross the plane: up to three points (two of them one corner, when it lies on the plane)
        ok, L, Y = [], [], []
        for a, b in edges:
            sa, sb = along[:, a], along[:, b]
            c = (sa * sb <= 0) & (sa != sb)
            u = np.where(c, sa / np.where(c, sa - sb, 1.0), 0.0)
            ok.append(c)
            L.append(lat[:, a] + u * (lat[:, b] - lat[:, a]))
            Y.append(y[:, a] + u * (y[:, b] - y[:, a]))
        ok, L, Y = np.stack(ok, 1), np.stack(L, 1), np.stack(Y, 1)
        # the cut's two ends: the pair of crossings furthest apart
        best = np.full(len(P), -1.0)
        ends = np.zeros((len(P), 2), int)
        for p, q in ((0, 1), (1, 2), (0, 2)):
            d2 = np.where(ok[:, p] & ok[:, q], (L[:, p] - L[:, q]) ** 2 + (Y[:, p] - Y[:, q]) ** 2, -1.0)
            better = d2 > best
            best[better] = d2[better]
            ends[better] = (p, q)
        cut = best >= 0
        k = np.arange(len(P))
        L1, L2 = L[k, ends[:, 0]][cut], L[k, ends[:, 1]][cut]
        Y1, Y2 = Y[k, ends[:, 0]][cut], Y[k, ends[:, 1]][cut]
        # height over the road along the cut (the road's height at a lateral offset: the sample's, tilted by its bank)
        g = math.sin(bank[i])
        h1, h2 = Y1 - (yc[i] - g * L1), Y2 - (yc[i] - g * L2)
        dh = h2 - h1
        flat = np.abs(dh) < 1e-9
        ua = np.where(flat, 0.0, (0.15 - h1) / np.where(flat, 1.0, dh))
        ub = np.where(flat, 1.0, (1.5 - h1) / np.where(flat, 1.0, dh))
        lo = np.maximum(0.0, np.minimum(ua, ub))
        hi = np.minimum(1.0, np.maximum(ua, ub))
        band = (lo <= hi) & (~flat | ((h1 >= 0.15) & (h1 <= 1.5)))
        La, Lb = L1 + lo * (L2 - L1), L1 + hi * (L2 - L1)
        for si, side in enumerate((-1.0, 1.0)):
            t = np.minimum(side * La, side * Lb)
            hit = band & (t >= min_d) & (t < max_d)
            if hit.any():
                out[i, si] = min(out[i, si], float(t[hit].min()))
    return out


def raycast_walls_3d(T_wall, xz, rgt, yc, bank, max_d, min_d=1.8, banked=False):
    """Raycast horizontal lateral rays from each sample directly against 3D 1WALL* triangles (including subdivided
    W-beam guardrail and tyre-wall strips with dh in 0.05..0.35 m that 2D wall_raster drops). `banked`
    (`bankedWalls`): a triangle's steepness is judged against the road's own plane at the sample (its bank) rather
    than the vertical, and the road's height at the hit from the bank's slope, so an oval's barrier standing square
    to a 31° banking (|n_y| ~0.58) counts as one. Otherwise a face leaning over the road (bt.wall_lean) is met where it
    stands at a car's height (raycast_leaning_walls)"""
    n = len(xz)
    out = np.full((n, 2), max_d)
    if len(T_wall) == 0:
        return out
    nrm = np.cross(T_wall[:, 1] - T_wall[:, 0], T_wall[:, 2] - T_wall[:, 0])
    nlen = np.linalg.norm(nrm, axis=1)
    ny = np.abs(nrm[:, 1]) / np.maximum(nlen, 1e-12)
    ymin_t = T_wall[:, :, 1].min(1)
    ymax_t = T_wall[:, :, 1].max(1)
    keep = (nlen > 1e-6) & (ny < (WALL_BANKED_MAX_NY if banked else 0.55)) & ((ymax_t - ymin_t) > 0.05)
    if not banked:
        lean = keep & bt.wall_lean(T_wall)
        out = raycast_leaning_walls(T_wall[lean], xz, rgt, yc, bank, max_d, min_d)
        keep &= ~lean
    Tw = T_wall[keep]
    ymin_w = ymin_t[keep]
    ymax_w = ymax_t[keep]
    nrm_w = nrm[keep] / nlen[keep][:, None] if banked else None
    if len(Tw) == 0:
        return out

    segs_p0, segs_p1, segs_ymin, segs_ymax, segs_n = [], [], [], [], []
    for a, b in ((0, 1), (1, 2), (2, 0)):
        p0 = Tw[:, a, [0, 2]]
        p1 = Tw[:, b, [0, 2]]
        l2 = np.sum((p1 - p0) ** 2, axis=1)
        ok = l2 > 1e-4
        segs_p0.append(p0[ok])
        segs_p1.append(p1[ok])
        segs_ymin.append(ymin_w[ok])
        segs_ymax.append(ymax_w[ok])
        if banked:
            segs_n.append(nrm_w[ok])
    P0 = np.concatenate(segs_p0, 0)
    P1 = np.concatenate(segs_p1, 0)
    Y0 = np.concatenate(segs_ymin, 0)
    Y1 = np.concatenate(segs_ymax, 0)
    N_seg = np.concatenate(segs_n, 0) if banked else None
    mid = 0.5 * (P0 + P1)
    seg_tree = cKDTree(mid)

    for i in range(n):
        idxs = seg_tree.query_ball_point(xz[i], max_d + 8.0)
        if not idxs:
            continue
        p0 = P0[idxs] - xz[i]
        p1 = P1[idxs] - xz[i]
        y0 = Y0[idxs]
        y1 = Y1[idxs]
        v = p1 - p0
        for si, side in enumerate((-1.0, 1.0)):
            d_vec = rgt[i] * side
            denom = d_vec[0] * (-v[:, 1]) - d_vec[1] * (-v[:, 0])
            ok = np.abs(denom) > 1e-8
            if not np.any(ok):
                continue
            p0_ok = p0[ok]
            v_ok = v[ok]
            den_ok = denom[ok]
            t_ray = (p0_ok[:, 0] * (-v_ok[:, 1]) - p0_ok[:, 1] * (-v_ok[:, 0])) / den_ok
            u_seg = (d_vec[0] * p0_ok[:, 1] - d_vec[1] * p0_ok[:, 0]) / den_ok
            hit = (u_seg >= -0.02) & (u_seg <= 1.02) & (t_ray >= min_d) & (t_ray < max_d)
            if not np.any(hit):
                continue
            t_hit = t_ray[hit]
            y0_h = y0[ok][hit]
            y1_h = y1[ok][hit]
            if banked:
                g = math.tan(bank[i])
                n_road = np.array([g * rgt[i][0], 1.0, g * rgt[i][1]]) / math.sqrt(1.0 + g * g)
                yb = yc[i] - side * g * t_hit
                steep = np.abs(N_seg[idxs][ok][hit] @ n_road) < 0.55
                vert_ok = steep & (y1_h > yb + 0.15) & (y0_h < yb + 1.5)
            else:
                yb = yc[i] - side * math.sin(bank[i]) * t_hit
                vert_ok = (y1_h > yb + 0.15) & (y0_h < yb + 1.5)
            if np.any(vert_ok):
                out[i, si] = min(out[i, si], float(np.min(t_hit[vert_ok])))
    return out


def fill_short_wall_gaps(wall, wall_cap, max_gap=4):
    """Interpolate short (<= max_gap) raycast miss runs linearly between adjacent barrier hits."""
    n = len(wall)
    for si in range(2):
        hit = wall[:, si] < (wall_cap - 0.1)
        if not hit.any() or hit.all():
            continue
        i = 0
        while i < n:
            if not hit[i]:
                j = i
                while j < i + n and not hit[j % n]:
                    j += 1
                gap_len = j - i
                if gap_len <= max_gap:
                    i_prev = (i - 1) % n
                    i_next = j % n
                    v0 = wall[i_prev, si]
                    v1 = wall[i_next, si]
                    for k in range(gap_len):
                        a = (k + 1) / (gap_len + 1)
                        wall[(i + k) % n, si] = v0 * (1.0 - a) + v1 * a
                i = j
            else:
                i += 1


def offroad_over_road(extra, soup, road_set, off, xz, rgt, width, ds):
    """`offroadOverRoad`: run-off / gravel / grass faces lying on the mod's own track surface, or on the built road
    band (`width` about the centreline), move to `Track_Surface_Apron`, tagged as road. Where the lap passes close by
    or across another part of itself, one part's off-road bands otherwise lie over the other's road and the wheels
    there read run-off or grass."""
    kinds = ('Track_Surface_Runoff', 'Track_Surface_Gravel', 'Track_Surface_Grass')
    tree = cKDTree(xz)
    tan = np.stack([rgt[:, 1], -rgt[:, 0]], 1)
    reach = float(width.max()) / 2 + ds

    def over_road(q):
        q = q + off
        out = np.zeros(len(q), bool)
        for k, v in enumerate(q):
            h = soup.height_near(v[0], v[2], v[1], 0.5)
            if h is not None and h[1] in road_set:
                out[k] = True
                continue
            js = np.asarray(tree.query_ball_point(v[[0, 2]], reach), int)
            if len(js):
                rel = v[[0, 2]] - xz[js]
                lat = np.abs(np.einsum('ij,ij->i', rel, rgt[js]))
                along = np.abs(np.einsum('ij,ij->i', rel, tan[js]))
                out[k] = bool(np.any((along <= 0.5 * ds + 0.05) & (lat < width[js] / 2 - 0.05)))
        return out

    rest, moved = [], []
    for name, P, F, extras in extra:
        if name not in kinds:
            rest.append((name, P, F, extras))
            continue
        T = np.asarray(P)[np.asarray(F, np.int64).reshape(-1, 3)]
        keep, on = [], []
        # a band face can span 15 m: one lying partly over a road is quartered until its middle and corners agree
        for depth in range(5):
            if not len(T):
                break
            c = T.mean(1)
            votes = np.stack([over_road(c)] + [over_road(T[:, j] + 0.1 * (c - T[:, j])) for j in range(3)], 1)
            agree = votes.all(1) | ~votes.any(1)
            if depth == 4:
                agree[:] = True
            on.append(T[agree & votes[:, 0]])
            keep.append(T[agree & ~votes[:, 0]])
            T = T[~agree]
            a, b, cc = T[:, 0], T[:, 1], T[:, 2]
            ab, bc, ca = 0.5 * (a + b), 0.5 * (b + cc), 0.5 * (cc + a)
            T = np.concatenate([np.stack(q, 1) for q in ((a, ab, ca), (ab, b, bc), (ca, bc, cc), (ab, bc, ca))]) if len(T) else T
        K = np.concatenate(keep).reshape(-1, 3) if keep else np.zeros((0, 3))
        rest.append((name, K, np.arange(len(K), dtype=np.uint32), extras))
        moved.append(np.concatenate(on).reshape(-1, 3) if on else np.zeros((0, 3)))
    M = np.concatenate(moved) if moved else np.zeros((0, 3))
    if len(M):
        rest.append(('Track_Surface_Apron', M, np.arange(len(M), dtype=np.uint32), {'surface': 'road', 'grip': 1.0}))
    log(f'  off-road faces over the track surface: {len(M) // 3} moved to Track_Surface_Apron (road)')
    return rest


def build_ac_kerb_mesh(phys_kerb_tris, xz, tan2, rgt2, yc, width, ds, off, extra):
    """Build Track_Surface_Kerb directly from AC 1KERB* physics triangles within 5.0 m of the layout road edges,
    with continuous arc-length UVs (u = s / 2.0, v = 0.5) and seated +16..30 mm proud of all road/runoff colliders."""
    if not phys_kerb_tris:
        return
    T_k = np.concatenate(phys_kerb_tris, 0).astype(np.float64)
    c = T_k.mean(1)
    fn = np.cross(T_k[:, 1] - T_k[:, 0], T_k[:, 2] - T_k[:, 0])
    fn_len = np.linalg.norm(fn, axis=1)
    ny = np.abs(fn[:, 1]) / np.maximum(fn_len, 1e-12)
    tree_xz = cKDTree(xz)
    _, ic = tree_xz.query(c[:, [0, 2]])
    ec = np.abs(np.einsum('ij,ij->i', c[:, [0, 2]] - xz[ic], rgt2[ic])) - width[ic] / 2
    dy = np.abs(c[:, 1] - yc[ic])
    keep = (fn_len > 1e-6) & (ny > 0.35) & (ec < 5.0) & (dy < 1.5)
    if not np.any(keep):
        return
    Tk = T_k[keep].copy()
    for _ in range(8):
        e = np.stack([np.linalg.norm(Tk[:, a, [0, 2]] - Tk[:, b, [0, 2]], axis=1) for a, b in ((0, 1), (1, 2), (2, 0))], 1)
        big = e.max(1) > 1.5
        if not big.any():
            break
        Tb, k = Tk[big], e[big].argmax(1)
        a_, b_, c_ = [Tb[np.arange(len(Tb)), (k + j) % 3] for j in range(3)]
        m_ = 0.5 * (a_ + b_)
        Tk = np.concatenate([Tk[~big], np.stack([a_, m_, c_], 1), np.stack([m_, b_, c_], 1)])

    V = (Tk - off).reshape(-1, 3)
    F = np.arange(len(V), dtype=np.uint32).reshape(-1, 3)
    fn_sub = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    F[fn_sub[:, 1] < 0] = F[fn_sub[:, 1] < 0][:, ::-1]
    F = F.reshape(-1)

    # Seat every unique kerb vertex above the drivable surfaces under it (road, run-off), the ground the game takes
    # the wheel's height from, and above the road collider only where there is none. Seated on the collider, which past
    # the edge carries the road's camber on, a kerb behind Watkins Glen's steeply cambered first corner stood 6 cm over
    # the paved run-off it lies on: a ledge that threw the car up
    base_tris = []
    collider_tris = []
    for m_name, m_pos, m_idx, _ in extra:
        if not (len(m_idx) and len(m_pos)):
            continue
        tris = np.asarray(m_pos, np.float64)[np.asarray(m_idx, np.int32).reshape(-1, 3)]
        if m_name in ('Track_Surface_Road', 'Track_Surface_Runoff'):
            base_tris.append(tris)
        elif m_name == 'Track_Collider_Road':
            collider_tris.append(tris)
    collider_soup = None
    if not base_tris:
        base_tris, collider_tris = collider_tris, []
    if collider_tris:
        T_col = np.concatenate(collider_tris, 0)
        collider_soup = srf.TriSoup(T_col, np.zeros(len(T_col), np.int32), np.zeros((len(T_col), 3), np.uint8))

    q_xz = np.round(V[:, [0, 2]] * 1000.0).astype(np.int64)
    _, uniq_idx, inv_idx = np.unique(q_xz, axis=0, return_index=True, return_inverse=True)
    U_v = V[uniq_idx].copy()
    u_xz = U_v[:, [0, 2]] + off[[0, 2]]
    _, iu = tree_xz.query(u_xz)
    lat_signed = np.einsum('ij,ij->i', u_xz - xz[iu], rgt2[iu])
    lat_u = np.abs(lat_signed)
    # The hump rises from the kerb's own inner edge (the nearest of its vertices to the centreline, over ±1 sample), or
    # from 0.35 m inside the road's edge where the kerb starts further in. A kerb laid just outside the edge (Watkins
    # Glen's first corner) otherwise began 3 cm up, a step the wheels came back over
    n_c = len(xz)
    inner = np.full((n_c, 2), np.inf)
    np.minimum.at(inner, (iu, (lat_signed > 0).astype(int)), lat_u)
    reach = 1
    inner = np.stack([ndimage.minimum_filter1d(inner[:, k], 2 * reach + 1, mode='wrap') for k in range(2)], 1)
    start_u = np.maximum(width[iu] / 2 - 0.35, inner[iu, (lat_signed > 0).astype(int)])
    across_u = np.clip((lat_u - start_u) / 1.45, 0.0, 1.0)
    hump_u = 0.016 + 0.014 * np.sin(np.pi * across_u)

    if base_tris:
        T_base = np.concatenate(base_tris, 0)
        base_soup = srf.TriSoup(T_base, np.zeros(len(T_base), np.int32), np.zeros((len(T_base), 3), np.uint8))
        for k, v in enumerate(U_v):
            hs = [h for h, _, _ in base_soup.hits(v[0], v[2]) if abs(h - v[1]) <= 0.8]
            if not hs and collider_soup is not None:
                hs = [h for h, _, _ in collider_soup.hits(v[0], v[2]) if abs(h - v[1]) <= 0.8]
            if hs:
                U_v[k, 1] = max(hs) + hump_u[k]
            else:
                U_v[k, 1] += hump_u[k]
    else:
        U_v[:, 1] += hump_u
    V[:, 1] = U_v[inv_idx, 1]

    # Continuous arc-length UVs along the centreline tangent so u * uvScaleM (2.0 m) has no Voronoi step jumps
    L_m = ds * len(xz)
    s_u = (iu * ds + np.einsum('ij,ij->i', u_xz - xz[iu], tan2[iu])) % L_m
    u_tri = s_u[inv_idx].reshape(-1, 3)
    wrap = u_tri.max(1) - u_tri.min(1) > L_m / 2
    u_tri[wrap] = np.where(u_tri[wrap] < L_m / 2, u_tri[wrap] + L_m, u_tri[wrap])
    UV = np.column_stack([u_tri.reshape(-1) / bt.KERB_UV_M, np.full(len(V), 0.5)]).astype(np.float32)
    log(f'  ac scan kerbs: {len(F) // 3} triangles ({len(U_v)} unique vertices seated proud of road/runoff)')

    kerb_entry = ('Track_Surface_Kerb', V, F, {'surface': 'kerb', 'uvScaleM': bt.KERB_UV_M, '_uv': UV})
    replaced = False
    for idx_m, (m_name, _, _, _) in enumerate(extra):
        if m_name == 'Track_Surface_Kerb':
            extra[idx_m] = kerb_entry
            replaced = True
            break
    if not replaced:
        extra.append(kerb_entry)


# How far around a point the kerb's shift is averaged (m): enough to smooth the road-to-road difference, far less than
# a kerb's length, and the same for every vertex at one spot, so a modelled slot or ridge keeps its depth
KERB_SHIFT_SMOOTH_M = 1.0
# Most a modelled kerb may lift a wheel over the ground beside it (m): Oschersleben's stand 12-18 cm over the gravel
# beside them, Grobnik's 11-14 cm, and Assetto Corsa drives them at that height (`modelledKerbMaxRiseM`: another limit,
# the Nordschleife's stand up to 24 cm over the road)
MODELLED_KERB_MAX_RISE_M = 0.20
# Steepest face of a modelled kerb the wheels ride (deg). Steeper ones (the walls of Willow's slots and its edges,
# 30-90 deg) stay drawn but out of the physics mesh, where they are steps: their slope, smoothed into the flat tops
# beside them at load, tilted the ground under a wheel by up to 68 deg and threw the drawn tyres up off the kerb
# (`modelledKerbMaxFaceDeg`: another limit, for a circuit whose steepest faces are the kerb's own slope and no slots)
MODELLED_KERB_MAX_FACE_DEG = 25.0
# A drawn mesh with this share of its area on the physics kerb (within 5 cm of it) is drawn kerb, moved with it:
# mods that drive on hidden 1KERB meshes draw their kerbs separately (Istanbul Park's rumble strips: all of them on it;
# Watkins Glen's CURB 0.83). Named as kerb, curb or rumble, from the lower share (Watkins Glen's curb grooves: 0.61)
DRAWN_KERB_SHARE = 0.75
# A kerb point the converted road or off-road bands cover (from just under it to this far over it, m) is lifted onto
# them, plus MODELLED_KERB_CLEAR_M: the converted road can run wider than the mod's and the bands, swept out from it,
# higher than the mod's ground, and a kerb under them drives as them (Norisring's at 1.5 km under the road, Grobnik's
# at 400 m 5-13 cm under the grass, both open kerb in the mod). Points above them keep their place
MODELLED_KERB_COVER_M = 0.3
MODELLED_KERB_CLEAR_M = 0.003
DRAWN_KERB_SHARE_NAMED = 0.55
DRAWN_KERB_NAME_RE = re.compile(r'kerb|curb|rumble|ripple|cordol|vibreur', re.I)


# Physics nodes whose patch-table vertices may sit up to PATCH_NEAR_M off the table's height in a rebuild (the grass
# edge is re-seated on the walls' and run-off's edges, which can move it a little)
PATCH_NEAR_NODES = ('Track_Surface_Grass',)
PATCH_NEAR_M = 0.02


def resolve_physics_patch_path(rel):
    """Resolve a relative physics patch path and verify it stays strictly inside scripts/tracks/patches/."""
    if not isinstance(rel, str) or not rel or '\x00' in rel:
        raise ValueError('physics patch path must be a non-empty relative path string')
    if os.path.isabs(rel):
        raise ValueError('physics patch path must be a relative path')
    patches_dir = os.path.realpath(os.path.join(ROOT, 'scripts', 'tracks', 'patches'))
    target = os.path.realpath(os.path.join(ROOT, rel))
    try:
        common = os.path.commonpath([patches_dir, target])
    except ValueError as exc:
        raise ValueError('physics patch path must stay inside scripts/tracks/patches/') from exc
    if common != patches_dir or target == patches_dir:
        raise ValueError('physics patch path must stay inside scripts/tracks/patches/')
    return target


def apply_physics_patch(extra, path, skip=()):
    """A table of physics vertex heights made by a fix to a built GLB (scripts/tracks/patches/*.json: per physics node,
    each vertex's exact float32 position, its new height and how many copies it has), laid into this build's physics
    meshes. Refuses a build that does not hold each vertex exactly as often as the table says: the table was made for
    one build of one mod, and on any other ground it would move the wrong vertices."""
    target = resolve_physics_patch_path(path)
    label = os.path.basename(target)
    with open(target, encoding='utf-8') as f:
        patch = json.load(f)
    moved = []
    for name, entries in patch['nodes'].items():
        if name in skip or not entries:
            continue
        at = [i for i, e in enumerate(extra) if e[0] == name]
        if len(at) != 1:
            raise RuntimeError(f'{label}: {len(at)} {name} meshes in this build, expected one')
        i = at[0]
        P = np.asarray(extra[i][1], np.float32).copy()
        index, by_xz = {}, {}
        for k, q in enumerate(map(tuple, P)):
            index.setdefault(q, []).append(k)
            by_xz.setdefault((q[0], q[2]), []).append(k)
        claimed, near = set(), 0
        todo = []
        for e in entries:
            hits = index.get(tuple(np.float32([e['x'], e['y'], e['z']])), [])
            if len(hits) == e['count']:
                todo.append((e, hits))
                claimed.update(hits)
            elif hits or name not in PATCH_NEAR_NODES:
                raise RuntimeError(f'{label}: {name} vertex ({e["x"]}, {e["y"]}, {e["z"]}) found '
                                   f'{len(hits)} times, expected {e["count"]}: not the build this patch was made for')
            else:
                todo.append((e, None))
        for n_e, (e, hits) in enumerate(todo):
            if hits is None:
                # A grass edge vertex this build seats a little differently: the same place, its height within
                # PATCH_NEAR_M of the table's
                cand = [k for k in by_xz.get((np.float32(e['x']), np.float32(e['z'])), [])
                        if k not in claimed and abs(float(P[k, 1]) - e['y']) <= PATCH_NEAR_M]
                if len(cand) != e['count']:
                    raise RuntimeError(f'{label}: {name} vertex ({e["x"]}, {e["y"]}, {e["z"]}) found '
                                       f'{len(cand)} times within {PATCH_NEAR_M} m, expected {e["count"]}')
                claimed.update(cand)
                hits = cand
                near += 1
                todo[n_e] = (e, hits)
        for e, hits in todo:
            P[hits, 1] = np.float32(e['newY'])
        extra[i] = (extra[i][0], P, *extra[i][2:])
        moved.append(f'{name} {len(entries)}' + (f' ({near} matched within {PATCH_NEAR_M * 100:.0f} cm)' if near else ''))
    log(f'  physics patch {label}: ' + ', '.join(moved) + (f' (left out: {", ".join(skip)})' if skip else ''))


def build_modelled_kerb_mesh(phys_kerb_tris, phys_road_tris, xz, tan2, rgt2, width, ds, off, extra, visual_items, cfg=None,
                             own_heights=False):
    """`modelledKerbs`: the mod's own kerbs, as modelled, moved with the road under them.

    The converted road is rebuilt from the mod's (smoothed, crests limited), so it lies a few centimetres above or
    below the mod's road. Each kerb vertex is moved up or down by that difference at its spot, averaged over
    KERB_SHIFT_SMOOTH_M: the kerb sits on the converted road as it sat on the mod's, keeping its height, ridges and slots.
    The kerb physics mesh (`Track_Surface_Kerb`) and the kerb meshes the mod also draws (1KERB nodes that are visible)
    get the same shift, so what is drawn is what the wheels touch, as in Assetto Corsa, and those drawn meshes are
    tagged `keepShape` for the load-time fit to leave alone. `own_heights`: the road is laid on the mod's heights after
    this and the ground beside it already lies there (`modRoadSurface: 'rows'` with `scanRunoff`), so the kerbs keep
    their own: moved with the built road first, lifted out of that ground, and moved back with the road, they stood
    above it by the difference. With `ownGround` nothing cuts through them and none is lifted. Returns whether it built
    them.
    """
    if not phys_kerb_tris or not phys_road_tris:
        return False
    T_k = np.concatenate(phys_kerb_tris, 0).astype(np.float64)
    c = T_k.mean(1)
    fn = np.cross(T_k[:, 1] - T_k[:, 0], T_k[:, 2] - T_k[:, 0])
    fn_len = np.linalg.norm(fn, axis=1)
    ny = np.abs(fn[:, 1]) / np.maximum(fn_len, 1e-12)
    tree_xz = cKDTree(xz)
    _, ic = tree_xz.query(c[:, [0, 2]])
    ec = np.abs(np.einsum('ij,ij->i', c[:, [0, 2]] - xz[ic], rgt2[ic])) - width[ic] / 2
    # Every face for now: which ones the wheels ride (MODELLED_KERB_MAX_FACE_DEG) is decided once they are moved, as the
    # drawn kerb's are, since lifting a wall's foot (lift_uncovered) can make it a ramp
    keep = (fn_len > 1e-6) & (ny > 0.05) & (ec < 5.0)
    if not np.any(keep):
        return False
    Tk = T_k[keep].copy()

    # The converted road (not moved at load) and the mod's, both in the mod's coordinates
    ours = [np.asarray(m_pos, np.float64)[np.asarray(m_idx, np.int64).reshape(-1, 3)] + off
            for m_name, m_pos, m_idx, _ in extra if m_name == 'Track_Surface_Road' and len(m_idx)]
    if not ours:
        log('  modelled kerbs: no Track_Surface_Road, kerbs left out')
        return False
    T_o = np.concatenate(ours, 0)
    soup_o = srf.TriSoup(T_o, np.zeros(len(T_o), np.int32), np.zeros((len(T_o), 3), np.uint8))
    T_m = np.concatenate(phys_road_tris, 0).astype(np.float64)
    soup_m = srf.TriSoup(T_m, np.zeros(len(T_m), np.int32), np.zeros((len(T_m), 3), np.uint8))

    def road_gap(x, z, y):
        """Converted road minus the mod's road at (x, z), the surfaces nearest height y; None where either is missing"""
        if own_heights:
            return 0.0
        ho = [h for h, _, _ in soup_o.hits(x, z) if abs(h - y) < 1.5]
        hm = [h for h, _, _ in soup_m.hits(x, z) if abs(h - y) < 1.5]
        if not ho or not hm:
            return None
        return min(ho, key=lambda h: abs(h - y)) - min(hm, key=lambda h: abs(h - y))

    # The gap at each kerb vertex, or where the kerb lies off the road, at the road's edge beside it (0.3 m in)
    P = Tk.reshape(-1, 3)
    q_xz = np.round(P[:, [0, 2]] * 1000.0).astype(np.int64)
    _, uniq = np.unique(q_xz, axis=0, return_index=True)
    U = P[uniq]
    _, iu = tree_xz.query(U[:, [0, 2]])
    lat = np.einsum('ij,ij->i', U[:, [0, 2]] - xz[iu], rgt2[iu])
    gap = np.full(len(U), np.nan)
    for k, (x, y, z) in enumerate(U):
        g = road_gap(x, z, y)
        if g is None:
            half = max(width[iu[k]] / 2 - 0.3, 0.0)
            ex, ez = xz[iu[k]] + rgt2[iu[k]] * np.clip(lat[k], -half, half)
            g = road_gap(ex, ez, y)
        if g is not None:
            gap[k] = g
    ok = np.isfinite(gap)
    if not ok.any():
        log('  modelled kerbs: no road under or beside them, kerbs left out')
        return False
    if not ok.all():
        # Fill from the nearest vertex that has it
        _, j = cKDTree(U[ok][:, [0, 2]]).query(U[~ok][:, [0, 2]])
        gap[~ok] = gap[ok][j]
    pts = U[:, [0, 2]]
    pts_tree = cKDTree(pts)

    def shift_at(q):
        """The averaged gap at points q (n x 2)"""
        out = np.empty(len(q))
        for k, nb in enumerate(pts_tree.query_ball_point(q, KERB_SHIFT_SMOOTH_M)):
            if not nb:
                _, j = pts_tree.query(q[k])
                out[k] = gap[j]
                continue
            d = np.linalg.norm(pts[nb] - q[k], axis=1)
            w = (1.0 - d / KERB_SHIFT_SMOOTH_M) ** 2 + 1e-9
            out[k] = float(np.dot(w, gap[nb]) / w.sum())
        return out

    # The converted surfaces a kerb point may lie under (MODELLED_KERB_COVER_M), in the mod's coordinates
    cover = [np.asarray(m_pos, np.float64)[np.asarray(m_idx, np.int64).reshape(-1, 3)] + off
             for m_name, m_pos, m_idx, _ in extra
             if m_name in ('Track_Surface_Road', 'Track_Surface_Runoff', 'Track_Surface_Gravel', 'Track_Surface_Grass')
             and len(m_idx) and not (own_heights and m_name == 'Track_Surface_Road')]
    T_c = np.concatenate(cover, 0)
    soup_c = srf.TriSoup(T_c, np.zeros(len(T_c), np.int32), np.zeros((len(T_c), 3), np.uint8))
    n_lifted = [0]

    def lift_uncovered(P):
        """P (n x 3, the mod's coordinates, already shifted): each point under a converted surface lifted onto it"""
        if own_heights and cfg and cfg.get('ownGround'):
            return P
        for k in range(len(P)):
            x, y, z = P[k]
            hs = [h for h, _, _ in soup_c.hits(x, z) if y - 0.05 < h <= y + MODELLED_KERB_COVER_M]
            if hs and max(hs) + MODELLED_KERB_CLEAR_M > y:
                P[k, 1] = max(hs) + MODELLED_KERB_CLEAR_M
                n_lifted[0] += 1
        return P

    kerb_max_rise = float(cfg['kerbMaxRiseM']) if (cfg and cfg.get('kerbMaxRiseM')) else None
    kerb_outer_ramp = float(cfg['kerbOuterRampM']) if (cfg and cfg.get('kerbOuterRampM')) else 0.0

    def cap_kerb_rise(P):
        """Soft-compress kerb heights above `soup_c` ground toward `kerb_max_rise` (keeping road lip <= 3.5 cm untouched)."""
        if not kerb_max_rise:
            return P
        knee = min(0.035, kerb_max_rise * 0.5)
        span = max(1e-4, kerb_max_rise - knee)
        for k in range(len(P)):
            x, y, z = P[k]
            hs = [h for h, _, _ in soup_c.hits(x, z) if y - 0.35 < h <= y + 0.05]
            if not hs:
                continue
            g_y = max(hs)
            dy = y - g_y
            if dy > knee:
                P[k, 1] = g_y + knee + span * math.tanh((dy - knee) / span)
        return P

    # Physics: the kept triangles as the mod has them, not split: the drawn kerb is moved vertex by vertex, and a physics
    # triangle split where the drawn one is not would bend between the same corners differently once a point is lifted
    V = Tk.reshape(-1, 3).copy()
    V[:, 1] += shift_at(V[:, [0, 2]])
    V = lift_uncovered(V)
    V = cap_kerb_rise(V)
    n_lifted_phys = n_lifted[0]
    T_moved = V.reshape(-1, 3, 3)
    n_moved = np.cross(T_moved[:, 1] - T_moved[:, 0], T_moved[:, 2] - T_moved[:, 0])
    ny_moved = np.abs(n_moved[:, 1]) / np.maximum(np.linalg.norm(n_moved, axis=1), 1e-12)
    max_face = float((cfg or {}).get('modelledKerbMaxFaceDeg') or MODELLED_KERB_MAX_FACE_DEG)
    T_kept = T_moved[ny_moved > math.cos(math.radians(max_face))]

    # Optional outer grass-side back-ramp skirt: turns the sheer drop off the grass edge of tall 3D kerbs into a gentle
    # ~9 deg chamfer down to `soup_c`, so wheels climbing back from the grass onto the kerb never launch airborne.
    n_ramp_tris = 0
    if kerb_outer_ramp > 0.05 and len(T_kept):
        edge_map = {}
        for ti in range(len(T_kept)):
            tri = T_kept[ti]
            keys = [(int(round(p[0] * 100)), int(round(p[1] * 100)), int(round(p[2] * 100))) for p in tri]
            for a_i, b_i, c_i in ((0, 1, 2), (1, 2, 0), (2, 0, 1)):
                ka, kb = keys[a_i], keys[b_i]
                ek = (ka, kb) if ka <= kb else (kb, ka)
                edge_map.setdefault(ek, []).append((tri[a_i], tri[b_i], tri[c_i]))
        ramp_tris = []
        for entries in edge_map.values():
            if len(entries) != 1:
                continue
            p0, p1, p2 = entries[0]
            mid = 0.5 * (p0 + p1)
            hs = [h for h, _, _ in soup_c.hits(float(mid[0]), float(mid[2])) if mid[1] - 0.35 < h <= mid[1] + 0.05]
            if not hs or mid[1] - max(hs) < 0.022:
                continue
            _, iv = tree_xz.query(mid[[0, 2]])
            lat_mid = float(np.dot(mid[[0, 2]] - xz[iv], rgt2[iv]))
            lat_opp = float(np.dot(p2[[0, 2]] - xz[iv], rgt2[iv]))
            # Only outer (grass-side) boundary edges: farther from centreline than the triangle's interior vertex
            if abs(lat_mid) <= abs(lat_opp) + 0.02:
                continue
            out2 = rgt2[iv] * (1.0 if lat_mid >= 0 else -1.0)
            q0 = p0.copy()
            q1 = p1.copy()
            q0[0] += out2[0] * kerb_outer_ramp
            q0[2] += out2[1] * kerb_outer_ramp
            q1[0] += out2[0] * kerb_outer_ramp
            q1[2] += out2[1] * kerb_outer_ramp
            h0 = [h for h, _, _ in soup_c.hits(float(q0[0]), float(q0[2])) if p0[1] - 0.5 < h <= p0[1] + 0.1]
            h1 = [h for h, _, _ in soup_c.hits(float(q1[0]), float(q1[2])) if p1[1] - 0.5 < h <= p1[1] + 0.1]
            if not h0 or not h1:
                continue
            q0[1] = max(h0) - 0.005
            q1[1] = max(h1) - 0.005
            if p0[1] - q0[1] < 0.015 and p1[1] - q1[1] < 0.015:
                continue
            ramp_tris.append(np.array([p0, p1, q1], np.float64))
            ramp_tris.append(np.array([p0, q1, q0], np.float64))
        if ramp_tris:
            n_ramp_tris = len(ramp_tris)
            T_kept = np.concatenate([T_kept, np.asarray(ramp_tris, np.float64)], axis=0)

    V = T_kept.reshape(-1, 3)
    V -= off
    F = np.arange(len(V), dtype=np.uint32).reshape(-1, 3)
    fn_sub = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    F[fn_sub[:, 1] < 0] = F[fn_sub[:, 1] < 0][:, ::-1]
    F = F.reshape(-1)

    # u: metres along the lap (the surface ripple's phase, none by default on these kerbs); v = 0.5
    s_xz = V[:, [0, 2]] + off[[0, 2]]
    _, iv = tree_xz.query(s_xz)
    L_m = ds * len(xz)
    s_u = (iv * ds + np.einsum('ij,ij->i', s_xz - xz[iv], tan2[iv])) % L_m
    u_tri = s_u.reshape(-1, 3)
    wrap = u_tri.max(1) - u_tri.min(1) > L_m / 2
    u_tri[wrap] = np.where(u_tri[wrap] < L_m / 2, u_tri[wrap] + L_m, u_tri[wrap])
    UV = np.column_stack([u_tri.reshape(-1) / bt.KERB_UV_M, np.full(len(V), 0.5)]).astype(np.float32)

    kerb_entry = ('Track_Surface_Kerb', V.astype(np.float32), F, {'surface': 'kerb', 'uvScaleM': bt.KERB_UV_M, '_uv': UV})
    extra[:] = [e for e in extra if e[0] != 'Track_Surface_Kerb'] + [kerb_entry]

    # Drawing: the mod's visible kerb meshes, and the drawn meshes lying on its kerbs (DRAWN_KERB_SHARE), moved the same
    # way
    soup_k = srf.TriSoup(T_k, np.zeros(len(T_k), np.int32), np.zeros((len(T_k), 3), np.uint8))
    k_lo = T_k.reshape(-1, 3).min(0) - 1.0
    k_hi = T_k.reshape(-1, 3).max(0) + 1.0

    def on_kerb_share(P, idx, tol=0.05):
        """The share of the mesh's area lying on the physics kerb (its faces' centres within `tol` m of it)"""
        inside = (P[:, 0] > k_lo[0]) & (P[:, 0] < k_hi[0]) & (P[:, 2] > k_lo[2]) & (P[:, 2] < k_hi[2])
        if inside.sum() < max(3, 0.2 * len(P)):
            return 0.0
        T = P[np.asarray(idx, np.int64).reshape(-1, 3)]
        area = 0.5 * np.linalg.norm(np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]), axis=1)
        pick = np.arange(0, len(T), max(1, len(T) // 600))
        C = T[pick].mean(1)
        on = np.array([any(abs(h - y) < tol for h, _, _ in soup_k.hits(x, z)) for x, y, z in C])
        a = area[pick]
        return float(a[on].sum() / a.sum()) if a.sum() > 0 else 0.0

    n_vis = 0
    n_drawn = 0
    for it in visual_items:
        if it.get('fromModel') or it.get('drift') is not None:
            continue
        if it.get('physics') == 'kerb':
            pass
        elif it.get('physics') is None:
            named = bool(DRAWN_KERB_NAME_RE.search(f"{it.get('name', '')} {it.get('matName', '')}"))
            # A kerb-named 3D visual mesh may sit up to 15 cm proud of a flat hidden 1KERB physics strip
            share = on_kerb_share(it['pos'].astype(np.float64), it['idx'], tol=0.15 if named else 0.05)
            if share < (DRAWN_KERB_SHARE_NAMED if named else DRAWN_KERB_SHARE):
                continue
            n_drawn += 1
        else:
            continue
        p = it['pos'].astype(np.float64)
        p[:, 1] += shift_at(p[:, [0, 2]])
        it['pos'] = cap_kerb_rise(lift_uncovered(p)).astype(np.float32)
        it['keepShape'] = True
        n_vis += 1
    log(f'  modelled kerbs: {len(F) // 3} physics triangles ({n_ramp_tris} outer grass-ramp tris), {n_vis} drawn meshes '
        f'({n_drawn} drawn apart from the physics kerbs); {n_lifted_phys} physics points lifted out from under the '
        f'converted surfaces; road gap under them p10 {np.percentile(gap, 10) * 100:.1f} median {np.median(gap) * 100:.1f} '
        f'p90 {np.percentile(gap, 90) * 100:.1f} cm ({int((~ok).sum())} of {len(ok)} vertices filled from neighbours)')
    return True


def sample_profile_and_bank(soup, road_set, xz, rgt2, width, y_ai_mapped, ds, fall_max=0.27, crest_r=400.0, sigma=1.5,
                            residual=None, banked_start=False):
    """Sample centreline elevation, 9-point lateral profile yprof, and banking on xz. `crest_r`: the sharpest crest
    the profile keeps, `sigma` its smoothing along the lap in samples, `residual` its largest departure from the
    road's fitted plane (build_track.smooth_road_profile). `fall_max` (`maxCrossfall`): the steepest crossfall kept,
    rise per metre across the road (~15° by default; Daytona's turns are banked 31°). `banked_start`: the first
    sample has no crossfall before it to predict from, so its window widens by the crossfall allowed (a start on a
    banked tri-oval is metres off the flat guess)"""
    n = len(xz)
    yc = np.full(n, np.nan)
    y_prev = float(y_ai_mapped[0])
    for i in range(n):
        pred = float(y_ai_mapped[i]) if i == 0 else y_prev
        h = soup.height_near(xz[i, 0], xz[i, 1], pred, 2.0, prefer=road_set)
        if h is None:
            h = soup.height_near(xz[i, 0], xz[i, 1], float(y_ai_mapped[i]), 4.0, prefer=road_set)
        y = h[0] if h is not None else float(y_ai_mapped[i])
        yc[i] = y
        y_prev = y
    yc = ndimage.median_filter(yc, 3, mode='wrap')

    yprof = np.full((n, len(bt.LAT)), np.nan)
    order = [4, 5, 3, 6, 2, 7, 1, 8, 0]
    for i in range(n):
        row = yprof[i]
        row[4] = yc[i]
        for k in order[1:]:
            lat = bt.LAT[k]
            kin = k - 1 if k > 4 else k + 1
            fall = (yprof[i - 1, k] - yprof[i - 1, kin]) if i > 0 else 0.0
            pred = row[kin] + fall
            p = xz[i] + rgt2[i] * lat
            inside = abs(lat) <= (width[i] / 2 + 0.3)
            win = 0.6 if inside else 1.5
            if i == 0 and banked_start:
                win += fall_max * abs(lat - bt.LAT[kin])
            h = soup.height_near(p[0], p[1], pred, win, prefer=road_set if inside else None)
            if h is not None:
                row[k] = h[0]
                continue
            # Nothing under this point (past the end of the mod's physical ground): the drop carried from the last
            # point measured eases back to the road's plane. Carried as it was, one ditch's 3 m held for kilometres
            # on LilSki's Watkins Glen, and the road edge, interpolated towards it, sank under the cars
            kin2 = kin - 1 if k > 4 else kin + 1
            if kin == 4:
                row[k] = pred
                continue
            plane = row[kin] + (row[kin] - row[kin2]) / (bt.LAT[kin] - bt.LAT[kin2]) * (lat - bt.LAT[kin])
            row[k] = plane + 0.8 * (pred - plane)
    # beside the road the ground may fall away a little steeper than the road itself does
    out_fall = 0.35 if fall_max <= 0.27 else max(0.35, fall_max + 0.08)
    for k, lat in enumerate(bt.LAT):
        dev = yprof[:, k] - yprof[:, 4]
        lim = np.where(np.abs(lat) <= width / 2, fall_max * abs(lat) + 0.1, out_fall * abs(lat) + 0.5)
        yprof[:, k] = yprof[:, 4] + np.clip(dev, -lim, lim)
    yprof = bt.smooth_road_profile(yprof, width, ds, sigma=sigma, crest_r=crest_r,
                                   residual=bt.ROAD_RESIDUAL_M if residual is None else float(residual))
    yc = yprof[:, 4].copy()
    bank = bt.bank_from_profile(yprof, fall_max)
    return yc, yprof, bank


def road_to_kerbs(T_road, T_kerb, cuts=(), res=0.25):
    """The road's raster with its kerbs cut out of it, finer than ac_mod_lane.RoadMap's so no kerb leaves a gap, as
    lane_widths reads it. `cuts` are lines of raw model (x, z) that end the road as a kerb does, where only paint
    marks its edge; each runs the way the cars do, with what lies past it on its right"""
    xz = T_road[cl.horizontal(T_road)][:, :, [0, 2]]
    R = srf.Raster(xz.reshape(-1, 2).min(0) - 30.0, xz.reshape(-1, 2).max(0) + 30.0, res)
    road = cv2.morphologyEx(R.fill(R.zeros(), xz), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    road[R.fill(R.zeros(), T_kerb[:, :, [0, 2]]) > 0] = 0
    for line in cuts:
        # 2 m of verge to the line's right: cl.edge_distances walks over anything under 1 m wide
        a = np.asarray(line, float)
        d = np.gradient(a, axis=0)
        out = a + 2.0 * np.stack([-d[:, 1], d[:, 0]], 1) / np.linalg.norm(d, axis=1)[:, None]
        cv2.fillPoly(road, [np.round(R.to_px(np.concatenate([a, out[::-1]]))).astype(np.int32)], 0)
    return types.SimpleNamespace(R=R, road=road, res=res)


def refine_ac_width(soup, road_set, kerb_mats, xz, rgt, yc, bank, width, min_w, max_w, w3d=None,
                    med_samples=7, smooth_sigma=1.8, modelled_kerbs=False, cuts=()):
    """Find the true asphalt-to-kerb/verge boundary on each side of `xz` and return `(new_width, edge_shift)`."""
    n = len(xz)
    half = width / 2
    step = 0.25
    span = 4.0
    offs = np.arange(-span, span + 1e-9, step)
    eshift = np.zeros((n, 2))
    # `cuts` (lines of raw model x, z: a painted edge on wider asphalt) end the road as a kerb does
    cut_pts = cKDTree(np.concatenate([np.linspace(a, b, int(math.dist(a, b) / 0.1) + 2)
                                      for line in cuts for a, b in zip(line, line[1:])])) if cuts else None
    for i in range(n):
        for si, side in enumerate((-1.0, 1.0)):
            h0 = half[i]
            rd = np.zeros(len(offs), bool)
            kb = np.zeros(len(offs), bool)
            for k, d in enumerate(offs):
                lat = max(2.0, h0 + d)
                p = xz[i] + rgt[i] * side * lat
                pred = yc[i] - side * math.sin(bank[i]) * lat
                h = soup.height_near(p[0], p[1], pred, 0.9)
                if h is not None:
                    rd[k] = h[1] in road_set
                    kb[k] = h[1] in kerb_mats
                # 3D modelled kerbs sitting >2 cm proud of an underlying 1ROAD sheet lose the nearest-to-pred tie;
                # check for kerb faces within 0.45 m so refine_ac_width still snaps the road edge to the kerb.
                if modelled_kerbs and not kb[k]:
                    hk = soup.height_near(p[0], p[1], pred, 0.45, prefer=kerb_mats)
                    if hk is not None and hk[1] in kerb_mats:
                        kb[k] = True
                if cut_pts is not None and cut_pts.query(p)[0] < step:
                    kb[k] = True
            if kb.any():
                fk = int(np.argmax(kb))
                eshift[i, si] = offs[fk] - 0.5 * step
                continue
            rd_c = ndimage.binary_closing(rd, np.ones(2))
            non = ~rd_c
            best = None
            for k in range(2, len(offs) - 2):
                if rd_c[k - 2] and rd_c[k - 1] and non[k] and non[k + 1]:
                    s = abs(offs[k])
                    if best is None or s < best[0]:
                        best = (s, offs[k] - 0.5 * step)
            if best is not None:
                eshift[i, si] = best[1]
    for si in range(2):
        eshift[:, si] = ndimage.gaussian_filter1d(
            ndimage.median_filter(eshift[:, si], med_samples, mode='wrap'), smooth_sigma, mode='wrap'
        )
        eshift[:, si] = np.clip(eshift[:, si], -3.0, 3.0)
    hwL = np.clip(half + eshift[:, 0], 0.5 * min_w, 0.5 * max_w)
    hwR = np.clip(half + eshift[:, 1], 0.5 * min_w, 0.5 * max_w)
    if w3d is not None:
        hwL = np.minimum(hwL, np.maximum(0.5 * min_w, w3d[:, 0] - 0.12))
        hwR = np.minimum(hwR, np.maximum(0.5 * min_w, w3d[:, 1] - 0.12))
    eshift[:, 0] = hwL - half
    eshift[:, 1] = hwR - half
    new_w = np.clip(hwL + hwR, min_w, max_w)
    return new_w, eshift


def warn(msg):
    """A warning the player reads in the import's output: one plain sentence"""
    log(f'warning: {msg}')


def mod_lane_course(cfg, base, layout_path, phys_tris, phys_names, unlisted, road_mat_names, markers):
    """A mod's layout (no hand-written entry): its lane, the first of the mod's lane files that is usable, else a course
    traced on its road (ac_mod_lane), and its course: a lap, or a run from one place to another (`pointToPoint`, a hill
    climb in the game) when the lane's ends are apart or the mod is tagged a hill climb. A run is timed between the
    start and finish gates its models mark (AC_AB_START, AC_AB_FINISH), else between gates near the lane's ends. A
    layout tagged a hill climb whose lane is a loop and whose models mark no gates is a closed circuit. Returns the
    lane's points, its extras (None when its side distances can't be used) and the road raster its widths come from.
    `phys_names` holds each mesh's name in `phys_tris`, in step with it, with the material it gives the road's
    (`road_mat_names`) when driven as road; `unlisted` (meshes, names alike) the meshes named as physics surfaces whose
    key no surface names"""
    name = f'The layout "{cfg["layout"]}"'
    if not phys_tris['road']:
        # A rally stage's road is gravel: the surface its lane runs on is driven as the road
        kind = ac_mod_lane.road_surface(cfg, base, layout_path, phys_tris)
        if kind is None:
            raise SystemExit('its models have no road to drive on: no mesh is named as a road surface (1ROAD..., or a '
                             'key data/surfaces.ini gives)')
        phys_tris['road'], phys_tris[kind] = phys_tris[kind], []
        phys_names['road'], phys_names[kind] = phys_names[kind], []
        warn(f'{name} has no asphalt road in its models: its {kind} surface, where its course runs, is driven as the '
             'road.')
    T_road = np.concatenate(phys_tris['road'], 0)
    road_map = ac_mod_lane.RoadMap(T_road)
    pts, ex, rel, other, tried = ac_mod_lane.pick_lane(cfg, base, layout_path, road_map)
    if pts is None:
        # The layout's own lane may run on surfaces besides its road: a wet layout's asphalt, which its surfaces.ini
        # gives the grip of run-off, a rallycross's dirt, or a road whose key its surfaces.ini leaves out. Those
        # surfaces are then driven as road, if the lane is usable on the road with them
        surf = dict(phys_tris, unlisted=unlisted[0])
        names = dict(phys_names, unlisted=unlisted[1])
        more, keys = ac_mod_lane.lane_surfaces(cfg, layout_path, phys_tris, phys_names, unlisted)
        T_more = np.concatenate(phys_tris['road'] + [surf[c][i] for c in more for i in more[c]], 0) if more else None
        if more:
            more_map = ac_mod_lane.RoadMap(T_more)
            got = ac_mod_lane.pick_lane(cfg, base, layout_path, more_map)
            if got[0] is not None and not got[3]:
                pts, ex, rel, other, tried = got
                for c, idx in more.items():
                    phys_tris['road'] += [surf[c][i] for i in idx]
                    phys_names['road'] += [names[c][i] for i in idx]
                    road_mat_names.update(names[c][i][1] for i in idx if names[c][i][1])
                    if c in phys_tris:
                        drop = set(idx)
                        phys_tris[c] = [t for i, t in enumerate(phys_tris[c]) if i not in drop]
                        phys_names[c] = [n for i, n in enumerate(phys_names[c]) if i not in drop]
                T_road, road_map = T_more, more_map
                read_as = {'runoff': 'read as run-off', 'unlisted': 'not in its data/surfaces.ini'}
                warn(f'{name} has an AI lane that runs on more than its road: on '
                     + ', '.join(f'{k} ({read_as.get(c, "read as " + c)})' for k, c in keys)
                     + f', which {"are" if len(keys) > 1 else "is"} driven as road too.')
    for t in tried:
        log(f'  AI lane passed over: {t}')
    if pts is None:
        try:
            pts, L = ac_mod_lane.traced_lane(T_road, road_map, markers)
        except ac_mod_lane.LaneError:
            # A free-roam map whose streets are another surface than its few ROAD meshes (paved ground, gravel): traced
            # on the two together, which are then driven as the road
            kind = max(('runoff', 'gravel', 'pit'), key=lambda c: sum(len(t) for t in phys_tris[c]))
            if not phys_tris[kind]:
                raise
            T_more = np.concatenate(phys_tris['road'] + phys_tris[kind], 0)
            more_map = ac_mod_lane.RoadMap(T_more)
            pts, L = ac_mod_lane.traced_lane(T_more, more_map, markers)
            phys_tris['road'], phys_tris[kind] = phys_tris['road'] + phys_tris[kind], []
            phys_names['road'], phys_names[kind] = phys_names['road'] + phys_names[kind], []
            T_road, road_map = T_more, more_map
            warn(f'{name} has little road in its models: its {kind} surface is driven as road too.')
        cfg['_lane'] = 'traced'
        warn(f'{name} has no AI lane that can be used, so its course was traced along its road: a loop of '
             f'{L / 1000:.2f} km. Drive it once to check it is the course you expect.')
    else:
        cfg['_lane'] = rel
        if other:
            # Run the way this layout's grid faces, or the other way round for a "reverse" layout borrowing its forward
            # one's lane
            lend = ac_mod_lane.lender(rel, cfg['folder'])
            flip = bool(ac_mod_lane.folder_words(cfg['layout_dir'] or cfg['folder']) & ac_mod_lane.REVERSE_WORDS) != bool(
                ac_mod_lane.folder_words(lend) & ac_mod_lane.REVERSE_WORDS)
            closed = not ac_mod_lane.is_open(np.stack([pts['x'], pts['z']], 1).astype(float))[0]
            pts, ex, turned = ac_mod_lane.orient(pts, ex, markers, closed, flip)
            warn(f'{name} has no AI lane of its own that can be used: it takes the layout "{lend}"\'s, which runs on '
                 f'its road{", the other way round" if turned else ""}.')
        elif rel != 'ai/fast_lane.ai':
            log(f'  AI lane: {rel}')
    cfg['_lanePoints'] = pts
    xz = np.stack([pts['x'], pts['z']], 1).astype(float)
    y = pts['y'].astype(float)
    # A map of a whole region (High Force's moors, LA Canyons): only its road along the course is built, or its build
    # would run out of memory. Refused when even that is too large: a course that crosses the region
    if ac_mod_lane.too_large(T_road):
        kept = ac_mod_lane.along_course(phys_tris['road'], xz)
        phys_tris['road'] = [T for _, T in kept]
        phys_names['road'] = [phys_names['road'][i] for i, _ in kept]
        T_road = np.concatenate(phys_tris['road'], 0)
        big = ac_mod_lane.too_large(T_road, 'its course and the road along it spread')
        if big:
            raise SystemExit(big)
        road_map = ac_mod_lane.RoadMap(T_road)
        log(f'  its road is a whole region\'s map: only the road within {ac_mod_lane.CORRIDOR_M:.0f} m of its course is '
            'built')
    lane_open, gap = ac_mod_lane.is_open(xz)
    gates = ac_mod_lane.gate_markers(markers)
    if not lane_open and cfg.get('pointToPoint') and not gates and not cfg.get('markersKn5'):
        cfg.pop('pointToPoint')
        if cfg.get('type') == 'hillclimb':
            cfg.pop('type')
        warn(f'{name} is tagged a hill climb, but its AI lane is a loop and its models mark no start and finish gates: '
             'it is converted as a closed circuit.')
    elif lane_open or cfg.get('pointToPoint'):
        if not cfg.get('pointToPoint'):
            warn(f'{name} runs from one place to another (the ends of its AI lane are {gap / 1000:.1f} km apart): it is '
                 'converted as a run from a start to a finish, which the game lists as a hill climb.')
            cfg['pointToPoint'] = True
            cfg['type'] = 'hillclimb'
            for k, v in ac_mod_entry.HILLCLIMB.items():
                cfg.setdefault(k, v)
        cfg['_laneGates'] = ac_mod_lane.lane_end_gates(xz, y) if lane_open else None
        if gates:
            cfg['_gates'] = gates
        elif not cfg.get('markersKn5'):
            cfg['_gates'] = cfg['_laneGates']
            log('  start and finish: the models mark no gates; 60 m in from each end of the AI lane')
    if ex is not None:
        lane_min = float(cfg.get('laneMinWidthM', 6.0))
        if not ac_mod_lane.sides_usable(ex, lane_min, float(cfg.get('maxWidthM', 22.0))):
            log(f'  AI lane: {cfg["_lane"]} gives no road width; the width is measured on the road')
            ex = None
    return pts, ex, road_map


def mod_p2p_loop(cfg, base, lane_xz, lane_w, lane_y, R, road, T_road):
    """p2p_loop for a mod's run: when the gates its models mark aren't in order along its lane, gates near the lane's
    ends instead; when the dead stretch that closes the run into a loop passes too close to the road (a mountain road
    folded on itself), nearer and shorter ones"""
    last = None
    gate_sets = [cfg.get('_gates')]
    if cfg.get('_laneGates') is not None and cfg.get('_gates') is not cfg['_laneGates']:
        gate_sets.append(cfg['_laneGates'])
    for gi, gates in enumerate(gate_sets):
        for over in ({}, {'deadLegClearM': 90.0, 'deadLegLeadM': 50.0}, {'deadLegClearM': 60.0, 'deadLegLeadM': 40.0}):
            try:
                out = p2p_loop({**cfg, **over, '_gates': gates}, base, lane_xz, lane_w, lane_y, R, road, T_road)
            except (SystemExit, KeyError, ValueError, IndexError) as e:
                last = e
                log(f'  run: {e}')
                if 'dead stretch' not in str(e):
                    break
                continue
            if gi:
                warn(f'The start and finish gates in the models of "{cfg["layout"]}" don\'t lie along its AI lane in '
                     'order: its run is timed from near the lane\'s start to near its end instead.')
            return out
    raise SystemExit('it runs from one place to another, and there is no room round its road to close the run into '
                     f'the loop the game drives ({last})')


def build_ac_track(tid, cfg, args):
    base = cfg['base_dir']
    layout_sub = cfg['layout_dir']
    layout_path = ac_mod_entry.resolve_track_path(base, layout_sub, 'layout_dir', allow_empty=True)
    data_dir = os.path.join(layout_path, 'data')
    kn5_files = get_kn5_list(cfg)
    if '_auto' not in cfg:
        log(f'\n=== Building {tid} ({cfg["name"]} — {cfg["layout"]}) ===')
    log('  KN5 files:', kn5_files)

    # 1. Read KN5 files and separate physics vs visual geometry
    tex_pool = {}
    materials = []
    seen_mat_names = {}
    visual_items = []
    phys_tris = {k: [] for k in ('road', 'kerb', 'runoff', 'gravel', 'grass', 'wall', 'pit')}
    phys_names = {k: [] for k in phys_tris}
    # A mod's meshes named as physics surfaces (1<KEY>...) whose key no surface names: the road its lane may run on
    # (mod_lane_course)
    unlisted = ([], [])
    road_mat_names = set()
    # `notRoadMaterials`: a mod's own materials kept off the asphalt shader, e.g. terrain drawn over ROAD physics meshes
    non_road_mat_re = re.compile(
        r'grass|gravel|sand|wall|fence|kerb|curb|rmbl|rumble|line|stripe|skid|groove|sign|glass|water'
        + (f"|{cfg['notRoadMaterials']}" if cfg.get('notRoadMaterials') else ''),
        re.I,
    )

    kn5_transforms = get_kn5_transforms(cfg)
    # A mod's models its models INI moves or turns (`kn5Placements`): each drawn where the game puts it, as often as the
    # INI places it, and driven where it is a physics surface, as the game drives it
    placed = {}
    for pl in cfg.get('kn5Placements', ()):
        rel = ac_mod_entry.track_path(base, pl['file'])
        if rel is None:
            raise ac_mod_entry.EntryError(f"kn5Placements: {pl['file']!r} is outside the track folder")
        placed.setdefault(rel, []).append(ac_model_matrix(pl['position'], pl['rotation']))
    placed_phys = {}
    # A mod's AC_* markers (start and finish gates, the grid), wherever in its models they are: its course is decided
    # from them and its lane (mod_lane_course)
    markers = {}
    for kf in kn5_files + [f for f in placed if f not in kn5_files]:
        kpath = ac_mod_entry.resolve_track_path(base, kf, 'kn5_files')
        t_dict, mats, nodes = read_kn5_full(kpath)
        m_ini = kn5_transforms.get(kf.lower())
        if m_ini is not None:
            log(f'  {kf}: applying models.ini transform offset {m_ini[:3, 3].round(2).tolist()}')
            for nd in nodes:
                nd['world'] = m_ini @ nd['world']
        # Where its meshes are drawn: where they were modelled, when the list loads the file as it is, and every place
        # the INI moves it to
        places = ([None] if kf in kn5_files else []) + placed.get(kf, [])
        if '_auto' in cfg:
            for place in places:
                markers.update({nd['name']: np.asarray((nd['world'] if place is None else place @ nd['world'])[:3, 3], float)
                                for nd in nodes if nd['name'].startswith('AC_')})
        # ksGrass is mostly 3D grass (small upright blade cards, left out below), but some mods also draw their grass
        # ground with it: Grobnik's verges between the road and the barriers (01GRASS..) and its terrain tiles. Left out,
        # that ground was invisible while still driving as grass. A ksGrass material whose faces lie flat in large
        # triangles is ground: it is drawn as a plain opaque material
        grass_stats = {}
        for nd in nodes:
            m = nd['mesh']
            if m is None or mats[m['mat']]['shader'].lower() != 'ksgrass':
                continue
            w = nd['world']
            t3 = ((m['pos'] @ w[:3, :3].T) + w[:3, 3])[m['idx'].reshape(-1, 3)]
            cr = np.cross(t3[:, 1] - t3[:, 0], t3[:, 2] - t3[:, 0])
            a2 = np.linalg.norm(cr, axis=1)
            st = grass_stats.setdefault(m['mat'], [0.0, 0.0, 0])
            st[0] += float(a2.sum()) / 2
            st[1] += float(np.abs(cr[:, 1]).sum()) / 2
            st[2] += len(a2)
        for mi, (area, flat_area, ntri) in grass_stats.items():
            if area > 0 and flat_area / area > 0.8 and area / max(ntri, 1) > 2.0:
                mats[mi].update(shader='ksPerPixel', alpha_tested=False, blend=0)
                log(f'  ksGrass ground drawn opaque: {mats[mi]["name"]} ({area:.0f} m2, {ntri} tris)')
        # An unblended ksGrass material on kerb meshes is a kerb, not grass blades: VIR draws its FIA kerbs (KERB2 and
        # FIA Kurb Blank on 01KERB..) with it, in small triangles, and they went undrawn while still driving as kerbs. A
        # blended one is an overlay (Norisring's dirt on 20CURB_curbe) and stays left out
        kerb_grass = {nd['mesh']['mat'] for nd in nodes
                      if nd['mesh'] is not None and classify_physics_node(nd['name']) == 'kerb'
                      and mats[nd['mesh']['mat']]['shader'].lower() == 'ksgrass'
                      and mats[nd['mesh']['mat']]['blend'] == 0}
        for mi in sorted(kerb_grass):
            mats[mi].update(shader='ksPerPixel', alpha_tested=False, blend=0)
            log(f'  ksGrass kerb drawn opaque: {mats[mi]["name"]}')
        mat_offset = merge_kn5_assets(t_dict, mats, kf, tex_pool, materials, seen_mat_names)
        # `physicsFiles`: the KN5 files that hold only physics meshes (SpeedVegas's walls.kn5 also draws its tyre walls)
        is_phys_file = kf.lower() in cfg.get('physicsFiles', ('physical.kn5', 'walls.kn5'))

        for place, nd in ((place, nd) for place in places for nd in nodes):
            m = nd['mesh']
            if m is None:
                continue
            name = nd['name']
            w = nd['world'] if place is None else place @ nd['world']
            pos_w = (m['pos'] @ w[:3, :3].T) + w[:3, 3]
            nrm_w = m['nrm'] @ w[:3, :3].T
            nlen = np.linalg.norm(nrm_w, axis=1, keepdims=True)
            nrm_w = np.where(nlen > 1e-9, nrm_w / np.maximum(nlen, 1e-9), np.array([0.0, 1.0, 0.0], np.float32))
            tris = pos_w[m['idx'].reshape(-1, 3)]
            mat_info = mats[m['mat']]
            mat_name = mat_info['name']
            # `physicsNodeOverrides`: [(regex, category)] for a mod's own surface keys the shared names miss (or, with
            # `physicsOverridesFirst`, read differently from them). `physicsMaterialOverrides` overrides by material
            # name when unrelated barriers or props share a road mesh prefix (e.g. str_seb.kn5's 1ROAD* guardrails)
            pover = next((c for rx, c in cfg.get('physicsNodeOverrides', ()) if re.match(rx, name, re.I)), None)
            if cfg.get('physicsOverridesFirst') and pover is not None:
                pcat = pover
            else:
                pcat = classify_physics_node(name)
                if pcat is None:
                    pcat = pover
            if pcat is not None:
                mcat = next((c for rx, c in cfg.get('physicsMaterialOverrides', ()) if re.search(rx, mat_name, re.I)), None)
                if mcat is not None:
                    pcat = mcat
            sh_name = mat_info['shader'].lower()
            is_opaque_mat = (
                not mat_info['alpha_tested']
                and mat_info['blend'] == 0
                and 'perpixelalpha' not in sh_name
                and 'perpixelat' not in sh_name
                and 'tree' not in sh_name
                and 'grass' not in sh_name
            )
            # The material the mesh gives the road's list when it is driven as road
            as_road = (
                not is_phys_file
                and nd['active']
                and m['visible']
                and m['renderable']
                and is_opaque_mat
                and not non_road_mat_re.search(mat_name)
            )
            if pcat is not None:
                # `physicsSinkNodes`: [(node regex, m)]: a surface the mod lays a few millimetres over the road, lowered
                # to lie under it where the two overlap
                sink = next((float(d) for rx, d in cfg.get('physicsSinkNodes', ()) if re.match(rx, name, re.I)), 0.0)
                phys_tris[pcat].append(tris - np.array([0.0, sink, 0.0]) if sink else tris)
                phys_names[pcat].append((name, mat_name if as_road else None))
                if pcat == 'road' and as_road:
                    road_mat_names.add(mat_name)
                if place is not None:
                    placed_phys.setdefault(kf, {}).setdefault(pcat, 0)
                    placed_phys[kf][pcat] += 1
            elif '_auto' in cfg and re.match(r'^\d', name):
                unlisted[0].append(tris)
                unlisted[1].append((name, mat_name if as_road else None))

            is_vis = (
                not is_phys_file
                and nd['active']
                and m['visible']
                and m['renderable']
                and mat_name.lower() != 'node'
                and sh_name != 'ksgrass'
                and not is_ac_editor_marker(name)
                and not (
                    cfg.get('hideMaterials')
                    and kf in cfg.get('hideMaterialsIn', [kf])
                    and re.search(cfg['hideMaterials'], mat_name, re.I)
                )
                # `hideNodes`: meshes with these names are left out
                and not (cfg.get('hideNodes') and re.search(cfg['hideNodes'], name, re.I))
                # `backCopyFiles`: files holding the mod's back faces, copies with their normals turned over. Cut-outs
                # are drawn two-sided here, so their copies are left out: lit from the other side, they showed black
                and not (kf in cfg.get('backCopyFiles', ()) and ac_alpha_masked(mat_info, sh_name, cfg))
                # `hideTextures`: meshes drawn with these diffuse textures are left out
                and not (
                    cfg.get('hideTextures')
                    and re.search(cfg['hideTextures'], mat_info['maps'].get('txDiffuse', ''), re.I)
                )
            )
            if is_vis:
                # `roadMaterialsByTexture`: a mod whose material names don't say what they are (Grobnik names hundreds of
                # props `roada<n>`, cars and glass among them) is matched by its diffuse texture's name instead. With
                # the asphalt shader on those props the frame went black in blocks around the car (bloom spreading a
                # NaN, most likely from the shader's UV-derived tangents on the props' solid-colour `blank_*` textures,
                # whose UVs collapse to a point); taking them off the road list ended it
                road_key = mat_info['maps'].get('txDiffuse', '') if cfg.get('roadMaterialsByTexture') else mat_name
                if (
                    is_opaque_mat
                    and re.search(r'asph|road|track|tarmac', road_key, re.I)
                    and not non_road_mat_re.search(mat_name)
                    and not non_road_mat_re.search(road_key)
                ):
                    road_mat_names.add(mat_name)
                visual_items.append({
                    'name': name,
                    'pos': pos_w.astype(np.float32),
                    'nrm': nrm_w.astype(np.float32),
                    'uv': m['uv'].astype(np.float32),
                    'idx': m['idx'],
                    'mat': m['mat'] + mat_offset,
                    'transparent': m['transparent'],
                    'physics': pcat,
                    'matName': mat_name,
                })

    if placed:
        n = sum(len(v) for v in placed.values())
        log(f'  placed by its models INI: {n} model{"s" if n > 1 else ""} ('
            + ', '.join(f'{f} x{len(v)}' if len(v) > 1 else f for f, v in placed.items())
            + '), drawn where it moves and turns them')
        if placed_phys:
            log('  their physics surfaces are driven and collided with, as the game does: '
                + '; '.join(f'{f}: ' + ', '.join(f'{c} {cat} mesh{"es" if c > 1 else ""}' for cat, c in sorted(cats.items()))
                            for f, cats in placed_phys.items()))
        else:
            log('  none of them is a physics surface (a wall, road or kerb): they are drawn only')

    # Drawn only, never physics: props from another of the mod's models and the objects drifting over the circuit
    visual_items += extra_model_items(cfg, tex_pool, materials, seen_mat_names)
    if cfg.get('driftingObjects'):
        visual_items += drifting_object_items(cfg, tex_pool, materials, seen_mat_names)

    # `skinDir`: the mod's active track skin replaces KN5 textures by file name (case-insensitive, as AC reads it)
    if cfg.get('skinDir'):
        skin_rel = ac_mod_entry.track_path(base, cfg['skinDir'])
        if skin_rel is None:
            raise ac_mod_entry.EntryError(f"skinDir: {cfg['skinDir']!r} is outside the track folder")
        skin_dir = os.path.join(base, skin_rel)
        by_lower = {k.lower(): k for k in tex_pool}
        n_skin = 0
        for fn in sorted(os.listdir(skin_dir)):
            key = by_lower.get(fn.lower())
            if key and fn.lower().endswith(('.dds', '.png', '.jpg')):
                skin_file = ac_mod_entry.resolve_track_path(base, f'{skin_rel}/{fn}', 'skinDir')
                tex_pool[key] = open(skin_file, 'rb').read()
                n_skin += 1
        log(f'  skin {cfg["skinDir"]}: {n_skin} textures replaced')

    apply_texture_patches(cfg, tex_pool)

    stage(0.3, 'finding its course')
    # 2. Extract centreline & AI racing line from fast_lane.ai
    if '_auto' in cfg:
        # A mod's: the first of its lane files that is usable, else a course traced on its road; a lap or a run
        pts_ai, ex_ai, road_map = mod_lane_course(cfg, base, layout_path, phys_tris, phys_names, unlisted, road_mat_names, markers)
    else:
        ai_path = os.path.join(layout_path, 'ai', 'fast_lane.ai')
        pts_ai, ex_ai = read_ai_lane(ai_path)
    xz_ai = np.stack([pts_ai['x'], pts_ai['z']], 1).astype(float)
    y_ai = pts_ai['y'].astype(float)
    rgt_ai = cl.rights(cl.tangents(xz_ai))
    n_ai = len(xz_ai)
    min_w = float(cfg.get('minWidthM', 8.5))
    if cfg.get('fixedWidthM'):
        sh_ai = np.zeros(n_ai)
        w_ai = np.full(n_ai, float(cfg['fixedWidthM']))
    elif (ex_ai is None and '_auto' in cfg) or cfg.get('laneSidesFromRoad'):
        # A mod's lane with no side distances of its own (Content Manager's ideal line, a traced course): the road's.
        # `laneSidesFromRoad`: the road's too for a lane whose side distances don't follow the road (Lusail's run 6-9 m
        # where the road is 12-14 m, and put the road's middle up to 3.5 m to one side)
        if '_auto' not in cfg:
            road_map = ac_mod_lane.RoadMap(np.concatenate(phys_tris['road'], 0))
        fmode = 'nearest' if cfg.get('pointToPoint') else 'wrap'
        sh_ai, w_ai = ac_mod_lane.lane_widths(xz_ai, road_map, fmode)
        # `laneSidesStopAtKerbs`: a kerb ends the road where the asphalt carries on past it (Korea's pit exit road)
        if cfg.get('laneSidesStopAtKerbs'):
            cut = road_to_kerbs(np.concatenate(phys_tris['road'], 0), np.concatenate(phys_tris['kerb'], 0),
                                cfg.get('roadCutLines', ()))
            sh_cut, w_cut = ac_mod_lane.lane_widths(xz_ai, cut, fmode)
            # where the lane itself runs off that road (the Short lane over the green strip) it has no width to read:
            # the whole road's stands there, and for as far as the smoothing reaches
            off = cl.edge_distances(cut.R, cut.road, xz_ai, cl.rights(cl.tangents(xz_ai)), max_m=15.0).sum(1) < 1.0
            off = ndimage.maximum_filter1d(off, 41, mode=fmode)
            sh_ai, w_ai = np.where(off, sh_ai, sh_cut), np.where(off, w_ai, w_cut)
    else:
        sl = ex_ai[:, 5].astype(float)
        sr = ex_ai[:, 6].astype(float)
        w_raw = sl + sr
        # `laneMinWidthM`: the narrowest believable lane width (a hill climb's road is 5-6 m)
        lane_min = float(cfg.get('laneMinWidthM', 6.0))
        # `maxWidthM` / `maxWidthRatio`: widen the road-width cap for circuits whose real track widens well past its
        # median (Chang's Turn 1 exit is ~19.5 m and Turn 3 entry ~25 m against a 12.8 m median)
        max_w = float(cfg.get('maxWidthM', 22.0))
        max_w_ratio = float(cfg.get('maxWidthRatio', 1.45))
        # A point-to-point course's lane is open: its ends do not wrap round to each other
        fmode, period = ('nearest', None) if cfg.get('pointToPoint') else ('wrap', n_ai)
        w_med = float(np.median(w_raw[(w_raw >= lane_min) & (w_raw <= max_w)]))
        valid = (sl >= 0.2) & (sr >= 0.2) & (w_raw >= lane_min) & (w_raw <= min(max_w, max_w_ratio * w_med))
        sh_ai = np.where(valid, 0.5 * (sr - sl), np.nan)
        w_ai = np.where(valid, w_raw, np.nan)
        idx_a = np.arange(n_ai)
        sh_ai = np.interp(idx_a, idx_a[valid], sh_ai[valid], period=period)
        w_ai = np.interp(idx_a, idx_a[valid], w_ai[valid], period=period)
        sh_ai = ndimage.gaussian_filter1d(ndimage.median_filter(sh_ai, 15, mode=fmode), 6.0, mode=fmode)
        w_ai = ndimage.gaussian_filter1d(ndimage.median_filter(w_ai, 15, mode=fmode), 4.0, mode=fmode)

    xz0 = xz_ai + rgt_ai * sh_ai[:, None]
    start_pt = xz0[0].copy()
    ahead_pt = xz0[min(12, len(xz0) - 1)].copy()

    src = {
        'kind': 'ac',
        'phys_tris': phys_tris,
        'road_mat_names': road_mat_names,
        'xz0': xz0,
        'w_ai': w_ai,
        'y_ai': y_ai,
        'start_pt': start_pt,
        'ahead_pt': ahead_pt,
        'base': base,
        'visual_items': visual_items,
        'layout_path': layout_path,
        'data_dir': data_dir,
        'write_glb': lambda off, extra, glb_out: write_ac_glb(
            visual_items, tex_pool, materials, parse_groove_ini(data_dir), 1.0, off, extra, glb_out,
            double_sided_re=cfg.get('doubleSidedMaterials'),
            bake_masks=bool(cfg.get('bakeMultilayerMasks')), skip_bake=road_mat_names, cfg=cfg,
        ),
    }
    return build_from_sources(tid, cfg, args, src)


# `modRoadSurface`: the other surfaces follow the mod's road where they meet it, in full within this far past the road's
# edge and fading out by this far (m)
MOD_ROAD_FIT_FULL_M = 1.0
MOD_ROAD_FIT_FADE_M = 5.0


def _soup_top(soup, x, z, y_ref, window):
    """The highest surface of `soup` under (x, z) within `window` of `y_ref`, or None (what a wheel's ray finds)"""
    best = None
    for h, _, _ in soup.hits(x, z):
        if abs(h - y_ref) <= window and (best is None or h > best):
            best = h
    return best


def use_mod_road_surface(extra, road_tris, off, xz, rgt, width):
    """`modRoadSurface`: the cars drive on the mod's own road, as the game it was made for does, rather than on the road
    built from the samples. A mod with a dense road mesh models the road's own bumps (a dedicated physics road, often
    subdivided and given a centimetre or two of noise), which the samples' 5 m rows and the profile smoothing leave out
    while adding kinks of their own at every row. `Track_Surface_Road` becomes the mod's road triangles that lie over
    the built road (its paddock, service roads and other layouts' stretches stay run-off as they were), and every other
    surface and the road collider are moved up or down by how far the mod's road lies from the built one at the
    nearest point of the road: in full within MOD_ROAD_FIT_FULL_M of its edge, fading out by MOD_ROAD_FIT_FADE_M, so
    kerbs, run-off and grass meet it without a step. `xz`, `rgt`, `width`: the rows the colliders were built from
    (source world). A mod with a coarse or untidy road is better served by finer rows (`colliderRowsPerSample`)"""
    i_road = next((i for i, e in enumerate(extra) if e[0] == 'Track_Surface_Road'), None)
    if i_road is None or not road_tris:
        log('  mod road surface: no built road or no mod road, left as built')
        return
    _, P, F, ex_road = extra[i_road]
    P = np.asarray(P, np.float64)
    F = np.asarray(F, np.int64).reshape(-1, 3)
    ours = srf.TriSoup(P[F], np.zeros(len(F), np.int32), np.zeros((len(F), 3), np.uint8))
    T = np.concatenate(road_tris, 0).astype(np.float64) - np.asarray(off, np.float64)
    nrm = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
    ln = np.linalg.norm(nrm, axis=1)
    flat = (ln > 1e-9) & (np.abs(nrm[:, 1]) > 0.35 * np.maximum(ln, 1e-12))
    cen = T.mean(1)
    over = np.zeros(len(T), bool)
    for t in np.nonzero(flat)[0]:
        h = _soup_top(ours, cen[t, 0], cen[t, 2], cen[t, 1], 0.5)
        over[t] = h is not None
    T = T[over]
    if not len(T):
        log('  mod road surface: none of the mod road lies over the built road, left as built')
        return
    mod = srf.TriSoup(T, np.zeros(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    # welded at 0.1 mm, each vertex where the mod has it
    _, first, inv = np.unique(np.round(T.reshape(-1, 3) * 1e4).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    V = T.reshape(-1, 3)[first]
    idx = inv.reshape(-1).astype(np.uint32)

    # Where the mod's road lies from the built one, at points across the rows
    xz_g = np.asarray(xz, np.float64) - np.asarray(off, np.float64)[[0, 2]]
    rgt = np.asarray(rgt, np.float64)
    tan = np.stack([rgt[:, 1], -rgt[:, 0]], 1)
    hw = np.asarray(width, np.float64) / 2
    tree = cKDTree(xz_g)
    cache = {}

    def delta_at(qx, qz, y_ref):
        key = (round(qx * 4), round(qz * 4))
        if key not in cache:
            ho = _soup_top(ours, qx, qz, y_ref, 1.0)
            hm = _soup_top(mod, qx, qz, ho, 0.3) if ho is not None else None
            cache[key] = None if hm is None else hm - ho
        return cache[key]

    def shift(v):
        _, i = tree.query(v[[0, 2]])
        d = v[[0, 2]] - xz_g[i]
        lat = float(d @ rgt[i])
        along = float(d @ tan[i])
        out = max(0.0, abs(lat) - hw[i])
        if out >= MOD_ROAD_FIT_FADE_M:
            return 0.0
        w = 1.0 if out <= MOD_ROAD_FIT_FULL_M else 1.0 - (out - MOD_ROAD_FIT_FULL_M) / (MOD_ROAD_FIT_FADE_M - MOD_ROAD_FIT_FULL_M)
        # the nearest point on the road, stepping in from its edge where the mod's road stops short of the built one
        for inset in (0.1, 0.6, 1.2, 2.0):
            lc = float(np.clip(lat, -(hw[i] - inset), hw[i] - inset))
            q = xz_g[i] + tan[i] * along + rgt[i] * lc
            dlt = delta_at(q[0], q[1], v[1])
            if dlt is not None:
                return w * dlt
        return 0.0

    moved = {}
    for k, (name, pos, ind, ex) in enumerate(extra):
        if k == i_road or not len(ind) or not (name.startswith('Track_Surface_') or name == 'Track_Collider_Road'):
            continue
        if ex.get('_visible') or ex.get('_material') is not None:
            continue
        pos = np.array(pos, np.float64)
        dy = np.array([shift(v) for v in pos])
        pos[:, 1] += dy
        extra[k] = (name, pos, ind, ex)
        moved[name] = float(np.abs(dy).max()) if len(dy) else 0.0
    extra[i_road] = ('Track_Surface_Road', V, idx, ex_road)

    # How much of the built road the mod's covers, and how far apart the two lie, across the rows
    gaps, diffs, n = 0, [], 0
    for i in range(0, len(xz_g), 2):
        for f in np.linspace(-0.9, 0.9, 7):
            q = xz_g[i] + rgt[i] * f * hw[i]
            ho = _soup_top(ours, q[0], q[1], 1e9, 2e9)
            if ho is None:
                continue
            n += 1
            hm = _soup_top(mod, q[0], q[1], ho, 0.3)
            if hm is None:
                gaps += 1
            else:
                diffs.append(abs(hm - ho))
    diffs = np.array(diffs) if diffs else np.zeros(1)
    log(f'  mod road surface: {len(F)} built road triangles -> {len(idx) // 3} of the mod\'s; it covers '
        f'{100 * (1 - gaps / max(n, 1)):.1f} % of the built road (the road collider fills the rest), lying '
        f'{1000 * np.median(diffs):.0f} mm from it (p95 {1000 * np.percentile(diffs, 95):.0f} mm); moved to meet it: '
        + ', '.join(f'{k[len("Track_"):]} ≤{1000 * v:.0f} mm' for k, v in moved.items()))


# `modRoadSurface: 'rows'`: spans across each row of the road; the creases a row may have a point on, the least
# change in slope across (over MOD_ROAD_CREASE_HALF_M either side) taken for one, how far apart across two must be
# and how near the road's edge one may be (m); how far off the built road the mod's road is looked for (m); how
# smoothly a crease's point drifts along the lap (m)
MOD_ROAD_ROWS_SPANS = 12
MOD_ROAD_CREASES = 2
MOD_ROAD_CREASE_MIN = 0.15
MOD_ROAD_CREASE_HALF_M = 0.3
MOD_ROAD_CREASE_SEP_M = 0.5
MOD_ROAD_CREASE_EDGE_M = 0.15
MOD_ROAD_ROWS_WINDOW_M = 0.35
MOD_ROAD_CREASE_SMOOTH_M = 3.0
# a crease missed in a row is carried along the lap from the rows that found it, this far (m)
MOD_ROAD_CREASE_GAP_M = 20.0
# `modRoadSmooth`: smoothing the passes along the lap are iterated for, to settle within the tolerance
MOD_ROAD_SMOOTH_ITERS = 40
# `scanRunoff`: the scan's own run-off, gravel and grass take the smoothing's change at the road's edge fading out
# over this far from it (m)
MOD_ROAD_SCAN_FADE_M = 2.0


def smooth_along_lap(D, ds, facet_m=0.0, wave_m=0.0, tol_m=0.0, round_m=None):
    """`modRoadSmooth`: heights (rows x points, closed along the lap, `ds` m apart) smoothed along the lap: a Gaussian
    of sigma `facet_m` (the mod's facets: a banking's flat triangles turn the slope along it every metre or two), then
    one of sigma `wave_m` held within `tol_m` of that (dips and waves over 10-30 m), iterated until it settles, and
    one of sigma `round_m` (default `facet_m`): where the long one meets its bounds it takes their corners (a dip's
    sharp floor, 2-4 g at 270 km/h), and this rounds them, a centimetre or two past the bounds at most"""
    out = np.asarray(D, np.float64)
    if facet_m:
        out = ndimage.gaussian_filter1d(out, facet_m / ds, axis=0, mode='wrap')
    if wave_m and tol_m:
        lo, hi = out - tol_m, out + tol_m
        w = out.copy()
        for _ in range(MOD_ROAD_SMOOTH_ITERS):
            w = np.clip(ndimage.gaussian_filter1d(w, wave_m / ds, axis=0, mode='wrap'), lo, hi)
        round_m = facet_m if round_m is None else round_m
        out = ndimage.gaussian_filter1d(w, round_m / ds, axis=0, mode='wrap') if round_m else w
    return out


def follow_mod_road_rows(extra, road_tris, off, xz, rgt, width, step=0.1, scan_surfaces=False, smooth=None, kerbs_seated=False):
    """`modRoadSurface: 'rows'`: the road keeps its rows (1 m apart with `colliderRowsPerSample`) but takes its
    heights from the mod's road, for a road the 9-point profile cannot follow. An oval's flat apron meeting its 31°
    banking is a crease along the lap that the profile's fixed points (±2.5 m, ±5 m...) cut by up to 26 cm, and
    Daytona's has two a metre apart: apron, a narrow transition strip (16-21°), banking.
    Each row is cut into MOD_ROAD_ROWS_SPANS spans across with up to MOD_ROAD_CREASES of its points on creases: the
    largest changes in the mod's slope across, at least MOD_ROAD_CREASE_MIN and MOD_ROAD_CREASE_SEP_M apart, sought
    every `step` m (on the mod's road just past the edges too, so a crease near an edge is found). Where a row lacks
    one its point lies where the rows about it found it (within MOD_ROAD_CREASE_GAP_M), else at its share of the
    width, so the spans stay even; each drifts along the lap over MOD_ROAD_CREASE_SMOOTH_M. Every point takes the
    height of the mod's road (`road_tris`: its paved run-off too) under it, found by marching across the row from its
    middle (row_profile); one off it moves as its row's nearest points on it. `smooth` (`modRoadSmooth`: facetM,
    waveM, toleranceM, roundM): how far the road moved onto the mod's is smoothed along the lap (smooth_along_lap),
    the built road's own curves along it kept. Across the road the road collider takes the road's own points; the
    other surfaces and the collider's edges are moved by how far the road moved at the nearest point of the road, in
    full within MOD_ROAD_FIT_FULL_M of its edge and fading out by MOD_ROAD_FIT_FADE_M, as use_mod_road_surface moves
    them.
    `scan_surfaces` (`scanRunoff`): the run-off, gravel and grass already lie on the mod's own heights from the edge
    out (collider_meshes' blend_surfaces off) and move only by the smoothing's change at the edge, fading out over
    MOD_ROAD_SCAN_FADE_M: that change is the bumps taken out of the road's edge, and carried a metre out in full it
    put them on the apron beside it (a metre past Daytona's edge on its T3-T4 banking, 0.56 g rms at 270 km/h against
    the mod's 0.18; 0.27 with the fade).
    `kerbs_seated`: the modelled kerbs already stand at the mod's own heights too (build_modelled_kerb_mesh's
    `own_heights`) and move with that ground.
    `xz`, `rgt`, `width`: the rows the colliders were built from (source world)"""
    i_road = next((i for i, e in enumerate(extra) if e[0] == 'Track_Surface_Road'), None)
    n = len(xz)
    if i_road is None or not road_tris:
        log('  mod road rows: no built road or no mod road, left as built')
        return
    _, P, F, ex_road = extra[i_road]
    P = np.asarray(P, np.float64)
    F = np.asarray(F, np.int64).reshape(-1)
    if len(P) != n * 7:
        log(f'  mod road rows: the built road is not 7 points a row ({len(P)} points, {n} rows), left as built')
        return
    G = P.reshape(n, 7, 3)
    T = np.concatenate(road_tris, 0).astype(np.float64) - np.asarray(off, np.float64)
    mod = srf.TriSoup(T, np.zeros(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    hw = np.asarray(width, np.float64) / 2
    rgt = np.asarray(rgt, np.float64)
    a_xz, b_xz = G[:, 0, :][:, [0, 2]], G[:, 6, :][:, [0, 2]]
    cols7 = np.arange(7)

    def at(i, lat):
        """(x, z) of the point `lat` m across row i and the built road's height there"""
        f = (lat + hw[i]) / (2 * hw[i])
        return a_xz[i] + (b_xz[i] - a_xz[i]) * f, float(np.interp(f * 6, cols7, G[i, :, 1]))

    def row_profile(i):
        """The mod's road across row i every `step` m, from MOD_ROAD_CREASE_HALF_M past one edge to as far past the
        other (NaN off it): marched out from the middle, each point sought near the line through the two before it
        (the built road's height is off the mod's by more than MOD_ROAD_ROWS_WINDOW_M on a banking's edge)"""
        lats = np.arange(-hw[i] - MOD_ROAD_CREASE_HALF_M, hw[i] + MOD_ROAD_CREASE_HALF_M + 1e-9, step)
        h = np.full(len(lats), np.nan)
        c0 = int(np.argmin(np.abs(lats)))
        for rng in (range(c0, len(lats)), range(c0, -1, -1)):
            prev = []
            for jj in rng:
                q, y0 = at(i, lats[jj])
                ref = y0 if not prev else prev[-1] if len(prev) == 1 else 2 * prev[-1] - prev[-2]
                r = _soup_top(mod, q[0], q[1], ref, MOD_ROAD_ROWS_WINDOW_M)
                if r is None and prev:
                    r = _soup_top(mod, q[0], q[1], y0, MOD_ROAD_ROWS_WINDOW_M)
                    prev = []
                if r is not None:
                    h[jj] = r
                    prev = (prev + [r])[-2:]
        return lats, h

    # The creases: the largest changes in slope across each row
    k = max(1, int(round(MOD_ROAD_CREASE_HALF_M / step)))
    sep = int(round(MOD_ROAD_CREASE_SEP_M / step))
    found = []      # per row: the creases' fractions across, lowest first
    sizes = []
    profiles = []
    for i in range(n):
        lats, h = row_profile(i)
        profiles.append((lats, h))
        d = np.abs(((h[2 * k:] - h[k:-k]) - (h[k:-k] - h[:-2 * k])) / (k * step))
        lc = lats[k:-k]
        d[(np.abs(lc) > hw[i] - MOD_ROAD_CREASE_EDGE_M) | np.isnan(d)] = 0.0
        row = []
        for _ in range(MOD_ROAD_CREASES):
            m = int(np.argmax(d))
            if d[m] < MOD_ROAD_CREASE_MIN:
                break
            row.append((lc[m] + hw[i]) / (2 * hw[i]))
            sizes.append(d[m])
            d[max(0, m - sep):m + sep + 1] = 0.0
        found.append(sorted(row))
    n_two = sum(len(r) == 2 for r in found)
    n_any = sum(len(r) > 0 for r in found)
    if not n_any:
        log('  mod road rows: the mod\'s road has no crease across the rows, left as built')
        return
    ds_row = float(np.mean(np.linalg.norm(np.roll(xz, -1, 0) - xz, axis=1)))
    # the creases' columns: where they lie across the rows that have two (or the one), the rest keeping their share
    if n_two:
        m_lo = float(np.median([r[0] for r in found if len(r) == 2]))
        m_hi = float(np.median([r[1] for r in found if len(r) == 2]))
    else:
        m_lo = float(np.median([r[0] for r in found if r]))
        m_hi = None
    nc = MOD_ROAD_ROWS_SPANS + 1
    k_cols = [int(np.clip(round(MOD_ROAD_ROWS_SPANS * m_lo), 1, MOD_ROAD_ROWS_SPANS - 1))]
    if m_hi is not None:
        k_cols.append(int(np.clip(round(MOD_ROAD_ROWS_SPANS * m_hi), k_cols[0] + 1, MOD_ROAD_ROWS_SPANS - 1)))
        k_cols[0] = min(k_cols[0], k_cols[1] - 1)
    rows_i = np.arange(n)
    gap = MOD_ROAD_CREASE_GAP_M / ds_row

    def along(idx, vals):
        """Values at every row, interpolated round the lap from the rows `idx`; NaN further than `gap` from all"""
        if not len(idx):
            return np.full(n, np.nan)
        idx = np.asarray(idx)
        out = np.interp(rows_i, idx, vals, period=n)
        nxt = np.searchsorted(idx, rows_i)
        far = np.minimum((rows_i - idx[(nxt - 1) % len(idx)]) % n, (idx[nxt % len(idx)] - rows_i) % n)
        out[far > gap] = np.nan
        return out

    # A row that has every crease says which is which; a row with fewer gives each to the column whose crease lies
    # nearest in the rows about it (else the lap's median), and a column's crease is carried along the lap from the
    # rows that found it to those that did not (a crease a few centimetres from the road's edge is found in one row
    # and not the next): with fixed shares between, a crease's point swapped columns there, a bump across the lap
    full = [i for i, r in enumerate(found) if len(r) == len(k_cols)]
    near = [along(full, [found[i][c] for i in full]) for c in range(len(k_cols))]
    med = [m_lo] if m_hi is None else [m_lo, m_hi]
    obs = [dict() for _ in k_cols]
    for i, r in enumerate(found):
        if len(r) == len(k_cols):
            for c, u in enumerate(r):
                obs[c][i] = u
            continue
        for u in r:
            ref = [near[c][i] if np.isfinite(near[c][i]) else med[c] for c in range(len(k_cols))]
            c = int(np.argmin([abs(u - x) for x in ref]))
            obs[c].setdefault(i, u)
    U = np.zeros((n, len(k_cols)))
    for c, kc in enumerate(k_cols):
        idx = sorted(obs[c])
        u = along(idx, [obs[c][i] for i in idx])
        U[:, c] = ndimage.gaussian_filter1d(np.where(np.isnan(u), kc / MOD_ROAD_ROWS_SPANS, u),
                                            MOD_ROAD_CREASE_SMOOTH_M / ds_row, mode='wrap')
    edge_u = MOD_ROAD_CREASE_EDGE_M / (2 * hw)
    U[:, 0] = np.clip(U[:, 0], edge_u, 1 - edge_u)
    for c in range(1, len(k_cols)):
        U[:, c] = np.clip(U[:, c], U[:, c - 1] + edge_u, 1 - edge_u)
        U[:, c - 1] = np.minimum(U[:, c - 1], U[:, c] - edge_u)

    # The rows cut at their creases, each point at the mod's height
    V = np.zeros((n, nc, 3))
    D = np.full((n, nc), np.nan)
    LAT = np.zeros((n, nc))
    knots = [0] + k_cols + [nc - 1]
    for i in range(n):
        at_k = [-hw[i]] + list(-hw[i] + 2 * hw[i] * U[i]) + [hw[i]]
        LAT[i] = np.concatenate([np.linspace(at_k[j], at_k[j + 1], knots[j + 1] - knots[j] + 1)[(1 if j else 0):]
                                 for j in range(len(knots) - 1)])
        lats, h = profiles[i]
        ok = ~np.isnan(h)
        for c in range(nc):
            q, y0 = at(i, LAT[i, c])
            V[i, c] = (q[0], y0, q[1])
            ref = float(np.interp(LAT[i, c], lats[ok], h[ok])) if ok.any() else y0
            ym = _soup_top(mod, q[0], q[1], ref, MOD_ROAD_ROWS_WINDOW_M)
            if ym is not None:
                D[i, c] = ym - y0
    # a point off the mod's road (its edge falling short of the built road's) moves as its row's nearest points on it
    missed = int(np.isnan(D).sum())
    for i in range(n):
        ok = ~np.isnan(D[i])
        D[i] = np.interp(LAT[i], LAT[i][ok], D[i][ok]) if ok.any() else 0.0
    D_mod = D.copy()
    smooth_note = ''
    if smooth:
        D = smooth_along_lap(D, ds_row, float(smooth.get('facetM', 0.0)), float(smooth.get('waveM', 0.0)),
                             float(smooth.get('toleranceM', 0.0)), smooth.get('roundM'))
        dd = np.abs(D - D_mod)
        smooth_note = (f'; smoothed along the lap ({smooth}): {1000 * np.median(dd):.1f} mm median from the mod\'s, '
                       f'p95 {1000 * np.percentile(dd, 95):.0f}, max {1000 * dd.max():.0f} mm')
    V[:, :, 1] += D
    pairs = np.unique(np.stack([F[0::6] // 7, F[1::6] // 7], 1), axis=0)
    Fn = []
    for i, i1 in pairs:
        for c in range(nc - 1):
            v00, v01, v10, v11 = i * nc + c, i * nc + c + 1, i1 * nc + c, i1 * nc + c + 1
            Fn += [v00, v10, v01, v01, v10, v11]

    # The other surfaces meet it
    cen = G[:, 3, :][:, [0, 2]]
    tree = cKDTree(cen)
    scan_names = ('Track_Surface_Runoff', 'Track_Surface_Gravel', 'Track_Surface_Grass') + (('Track_Surface_Kerb',) if kerbs_seated else ())

    def shift(pos, Dx, full_m=MOD_ROAD_FIT_FULL_M, fade_m=MOD_ROAD_FIT_FADE_M):
        _, ii = tree.query(pos[:, [0, 2]])
        lat = np.einsum('ij,ij->i', pos[:, [0, 2]] - cen[ii], rgt[ii])
        out = np.maximum(0.0, np.abs(lat) - hw[ii])
        w = np.clip(1.0 - (out - full_m) / (fade_m - full_m), 0.0, 1.0)
        lc = np.clip(lat, -hw[ii], hw[ii])
        L = LAT[ii]
        f = np.clip((lc[:, None] - L[:, :-1]) / np.maximum(L[:, 1:] - L[:, :-1], 1e-9), 0.0, 1.0).sum(1)
        c0 = np.minimum(np.floor(f).astype(int), nc - 2)
        t = f - c0
        return w * (Dx[ii, c0] * (1 - t) + Dx[ii, c0 + 1] * t)

    moved = {}
    for j, (name, pos, ind, ex) in enumerate(extra):
        if j == i_road or not len(ind) or not (name.startswith('Track_Surface_') or name == 'Track_Collider_Road'):
            continue
        if ex.get('_visible') or ex.get('_material') is not None:
            continue
        pos = np.array(pos, np.float64)
        dy = (shift(pos, D - D_mod, 0.0, MOD_ROAD_SCAN_FADE_M) if (scan_surfaces and name in scan_names)
              else shift(pos, D))
        pos[:, 1] += dy
        extra[j] = (name, pos, ind, ex)
        moved[name] = float(np.abs(dy).max()) if len(dy) else 0.0
    extra[i_road] = ('Track_Surface_Road', V.reshape(-1, 3), np.array(Fn, np.uint32), ex_road)
    # The road collider's three points across the road are a chord over the crease (up to 0.9 m above it at Daytona,
    # which the ground query takes for a road under a bridge and drives on): across the road it becomes the road's
    # own rows. Built jointed at the edges (collider_meshes' edge_blend_m): its 2, 3 and 2 point strips one after another
    col_note = 'the road collider left as built'
    i_col = next((j for j, e in enumerate(extra) if e[0] == 'Track_Collider_Road'), None)
    if i_col is not None:
        name, cpos, cind, cex = extra[i_col]
        cpos = np.asarray(cpos, np.float64)
        cind = np.asarray(cind, np.int64).reshape(-1, 3)
        if len(cpos) == 7 * n:
            lo, hi = 2 * n, 5 * n
            left, right = np.all(cind < lo, axis=1), np.all(cind >= hi, axis=1)
            mid = np.asarray(Fn, np.int64).reshape(-1, 3) + lo
            pos = np.concatenate([cpos[:lo], V.reshape(-1, 3), cpos[hi:]])
            ind = np.concatenate([cind[left], mid, cind[right] + (lo + n * nc - hi)])
            extra[i_col] = (name, pos, ind.reshape(-1).astype(np.uint32), cex)
            col_note = f'the road collider {nc} points across the road instead of 3'
    ad = np.abs(D_mod)
    log(f'  mod road rows: {n} rows of {nc} points, a crease in {100 * n_any / n:.0f} % of them, two in '
        f'{100 * n_two / n:.0f} % (slope change median {np.median(sizes):.2f}, points {", ".join(map(str, k_cols))} of '
        f'{nc}); the road moved {1000 * np.median(ad):.0f} mm median, p95 {1000 * np.percentile(ad, 95):.0f}, max '
        f'{1000 * ad.max():.0f} mm onto the mod\'s, {missed} points off it moved with their row{smooth_note}; moved to '
        'meet it: ' + ', '.join(f'{k[len("Track_"):]} ≤{1000 * v:.0f} mm' for k, v in moved.items()) + f'; {col_note}')


# `pavingEdges`: the paving beside the lap is measured out to this far past its edge (m), carried across gaps in it
# up to PAVING_EDGE_GAP_M (a seam, a strip of paint between two pieces of it)
PAVING_EDGE_MAX_M = 25.0
PAVING_EDGE_GAP_M = 0.75
# `pavingEdges`: the road widens under the paving's far edge only as far as its centre line, moved by half the
# widening, bends by at most PAVING_EDGE_BEND (1/m, a 50 m radius) and leans off its course by at most
# PAVING_EDGE_LEAN (m a metre): a centre line kinked round the paving's corner folds the collider's rows across a road
# 25-30 m wide
PAVING_EDGE_BEND = 0.02
PAVING_EDGE_LEAN = 0.25
# `edgeLines`: the painted line's far edge is looked for this far either side of the lap's built edge (m, `reachM`),
# among the line's points within EDGE_LINE_ALONG_M of a sample along the lap; a sample with none there takes the
# edge from its neighbours across a gap up to EDGE_LINE_GAP_M long, and keeps its own edge in a longer one
EDGE_LINE_REACH_M = 2.0
EDGE_LINE_ALONG_M = 1.0
EDGE_LINE_GAP_M = 60.0
# `pavedOffLap` / `pavingEdges`: a run-off, gravel or grass face over two kinds of the mod's ground is cut down to
# pieces this long (m), this long where one of them is the apron (the track's limit)
GROUND_KIND_PIECE_M = 1.0
GROUND_KIND_APRON_PIECE_M = 0.5
# a point with none of the mod's ground under it (a painted line lies in a gap in the tarmac, Daytona's yellow line
# round the oval) takes the kind most of the ground this far round it has (m)
GROUND_KIND_GAP_M = 0.6
# `fillGround`: the mod's ground is cut where a surface covers part of a triangle, down to pieces this long (m); the
# pieces lie this far under the mod's height, so where one and a surface overlap at their edges the surface is the
# ground; the surfaces' cover is measured on a grid this fine (m)
FILL_GROUND_PIECE_M = 1.0
FILL_GROUND_SINK_M = 0.02
FILL_GROUND_CELL_M = 0.25
# `fillGround`: a face of the mod's ground standing this far or more over another (m) is the top of a wall or a post
# the mod's drivable meshes have (Daytona's SAFER barrier 0.9 m up, its posts 4.7 m), not ground
FILL_GROUND_OVER_M = 0.3
# `ownGround`: the ground under a kerb lies at least this far under it (m), and the bands swept along the lap are kept
# this far beside the model's own ground (m), behind the barriers it ends at
KERB_BASE_CLEAR_M = 0.003
OWN_GROUND_BESIDE_M = 4.0
ROAD_EDGE_M = 0.8


def indexed_tris(V):
    """Triangles laid out one after the other (V, (3m, 3)) as shared points and indices: (points, uint32 indices)"""
    _, first, inv = np.unique(np.round(V * 1e4).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    return V[first], inv.reshape(-1).astype(np.uint32)


def paving_edges(zones, soup, paving, xz, rgt, width, yc, bank, ds):
    """`pavingEdges`: [{"from": s0, "to": s1, "side": "left" | "right"}] (m along the lap): stretches where the paving
    beside the lap is track out to its far edge, a side road merging into the course that drivers run out onto (past
    Daytona's International Horseshoe, over the yellow kerb of the gore between them). Per sample and side (n, 2):
    how far past the lap's edge that paving reaches along the side's normal, over the mod's road, kerbs and paved
    run-off (`paving`), gaps up to PAVING_EDGE_GAP_M carried across; 0 outside the stretches"""
    n = len(xz)
    far = np.zeros((n, 2))
    s = np.arange(n) * ds
    for z in zones:
        si = 0 if z['side'] == 'left' else 1
        side = 2.0 * si - 1.0
        reach = float(z.get('maxM', PAVING_EDGE_MAX_M))
        for i in np.where((s >= z['from']) & (s <= z['to']))[0]:
            edge = width[i] / 2
            y = yc[i] - side * math.sin(bank[i]) * edge
            last = 0.0
            for d in np.arange(0.25, reach + 1e-6, 0.25):
                if d - last > PAVING_EDGE_GAP_M:
                    break
                p = xz[i] + rgt[i] * side * (edge + d)
                h = soup.height_near(p[0], p[1], y, 1.5)
                if h is not None:
                    y = h[0]
                    if h[1] in paving:
                        last = d
            far[i, si] = max(far[i, si], last)
    return far


def edge_lines(lines, xz, rgt, width, ds):
    """`edgeLines`: [{"material": regex, "side": "left" | "right", "reachM"?}]: a painted line that is the lap's edge
    on its side, the line itself track (an oval's double yellow line: a car with all four wheels below it, on the
    apron, is off). `lines`: [{side, points (m, 3), reachM}] (build_blender_track.model_sources: the points of the
    model's meshes of that material). Per sample and side (n, 2): how far the edge moves out (in, negative) to the
    line's far edge, smoothed over a sample; and where the line was found (n, 2)"""
    n = len(xz)
    move = np.zeros((n, 2))
    found = np.zeros((n, 2), bool)
    tan = np.stack([rgt[:, 1], -rgt[:, 0]], 1)
    gap = max(1, int(round(EDGE_LINE_GAP_M / ds)))
    for z in lines:
        si = 0 if z['side'] == 'left' else 1
        side = 2.0 * si - 1.0
        reach = float(z.get('reachM') or EDGE_LINE_REACH_M)
        P = np.asarray(z['points'], float)[:, [0, 2]]
        tree = cKDTree(P)
        far = np.full(n, np.nan)
        for i in range(n):
            hw = width[i] / 2
            k = tree.query_ball_point(xz[i], hw + reach + EDGE_LINE_ALONG_M)
            if not k:
                continue
            q = P[k] - xz[i]
            lat = side * (q @ rgt[i])
            sel = (np.abs(q @ tan[i]) <= EDGE_LINE_ALONG_M) & (lat >= hw - reach) & (lat <= hw + reach)
            if sel.any():
                far[i] = lat[sel].max() - hw
        ok = np.isfinite(far)
        found[:, si] = ok
        if not ok.any():
            continue
        # gaps in the line (a crossing, the pit lane's mouth): its neighbours' edge across a short one, the built
        # edge (no move) in a long one
        m = far.copy()
        for run in bt.circ_runs(~ok):
            if len(run) <= gap:
                a0, a1 = (run[0] - 1) % n, (run[-1] + 1) % n
                f = np.arange(1, len(run) + 1) / (len(run) + 1)
                m[run] = far[a0] * (1 - f) + far[a1] * f
            else:
                m[run] = 0.0
        move[:, si] = ndimage.gaussian_filter1d(m, 1.0, mode='wrap')
    return move, found


# `paintedEdges`: how far from the built edge the painted line may lie (m)
PAINTED_EDGE_REACH_M = 12.0


def painted_edges(edges, xz, rgt, width):
    """`paintedEdges`: (("left" | "right", ((x, z), ...)), ...): the lap's edge on that side between the line's two
    ends, raw model coordinates, where the road's own triangles give none (a link drawn across a wide apron, a lane
    beside the paint). Per sample and side (n, 2): how far the edge moves out (in, negative) to where the sample's
    normal crosses the line; and where it does (n, 2)"""
    n = len(xz)
    move = np.zeros((n, 2))
    found = np.zeros((n, 2), bool)
    for side, line in edges:
        si = ('left', 'right').index(side)
        a = np.asarray(line, float)
        e = a[1:] - a[:-1]
        for i in range(n):
            d = (2.0 * si - 1.0) * rgt[i]
            den = d[0] * e[:, 1] - d[1] * e[:, 0]
            w = a[:-1] - xz[i]
            ok = np.abs(den) > 1e-9
            den = np.where(ok, den, 1.0)
            t = (w[:, 0] * e[:, 1] - w[:, 1] * e[:, 0]) / den
            u = (w[:, 0] * d[1] - w[:, 1] * d[0]) / den
            off = np.abs(t - width[i] / 2)
            ok &= (u >= 0) & (u <= 1) & (t > 0) & (off < PAINTED_EDGE_REACH_M)
            if ok.any():
                move[i, si] = t[ok][np.argmin(off[ok])] - width[i] / 2
                found[i, si] = True
    return move, found


def paving_widen(far, ds):
    """How far the road widens (n, 2) under the paving's far edge (paving_edges): as far as it can while its centre
    line, moved by half of it, bends by under PAVING_EDGE_BEND and leans under PAVING_EDGE_LEAN (a linear programme
    over each run of samples with paving beside them, nothing at either end); the paving past that stays track as
    the apron (ground_kinds)"""
    from scipy.optimize import linprog
    n = len(far)
    out = np.zeros_like(far)
    b2 = 2.0 * PAVING_EDGE_BEND * ds * ds
    b1 = 2.0 * PAVING_EDGE_LEAN * ds
    for si in range(2):
        for run in bt.circ_runs(far[:, si] > 0):
            idx = np.r_[(run[0] - 1) % n, run, (run[-1] + 1) % n]
            m = len(idx)
            ub = far[idx, si].copy()
            ub[0] = ub[-1] = 0.0
            D2 = np.zeros((m - 2, m))
            for r in range(m - 2):
                D2[r, r:r + 3] = (1.0, -2.0, 1.0)
            D1 = np.zeros((m - 1, m))
            for r in range(m - 1):
                D1[r, r:r + 2] = (-1.0, 1.0)
            res = linprog(-np.ones(m), A_ub=np.vstack([D2, -D2, D1, -D1]),
                          b_ub=np.r_[np.full(2 * (m - 2), b2), np.full(2 * (m - 1), b1)],
                          bounds=list(zip(np.zeros(m), ub)), method='highs')
            if not res.success:
                raise RuntimeError(f'pavingEdges: no widening found for samples {idx[0]}..{idx[-1]}: {res.message}')
            out[idx, si] = np.clip(res.x, 0.0, ub)
    return out


def lap_spline_dense(P, k):
    """Points on the closed spline through a lap's samples `P` (n, 2) as the game draws it (bt.lap_spline_derivatives),
    `k` per sample: point j at sample parameter j / k"""
    n = len(P)
    D = bt.lap_spline_derivatives(P)
    f = np.arange(n * k) / k
    i0 = np.floor(f).astype(int)
    i1 = (i0 + 1) % n
    t = (f - i0)[:, None]
    t2, t3 = t * t, t * t * t
    return (2 * t3 - 3 * t2 + 1) * P[i0] + (t3 - 2 * t2 + t) * D[i0] + (-2 * t3 + 3 * t2) * P[i1] + (t3 - t2) * D[i1]


def ray_meets_polyline(o, d, E, j, span):
    """Where the line o + t d meets the closed polyline E within `span` points of its point j: the t nearest 0, or
    None"""
    ids = np.arange(j - span, j + span) % len(E)
    qa, qb = E[ids], E[(ids + 1) % len(E)]
    e = qb - qa
    den = d[0] * e[:, 1] - d[1] * e[:, 0]
    ok = np.abs(den) > 1e-9
    den = np.where(ok, den, 1.0)
    w = qa - o
    tt = (w[:, 0] * e[:, 1] - w[:, 1] * e[:, 0]) / den
    v = (w[:, 0] * d[1] - w[:, 1] * d[0]) / den
    ok &= (v >= -1e-9) & (v <= 1 + 1e-9)
    if not ok.any():
        return None
    return float(tt[ok][np.argmin(np.abs(tt[ok]))])


def widen_lap_edges(xz, width, widen, carry, iters=4, k=8):
    """The lap with its edges moved out by `widen` (n, 2: left, right; m) along its samples' normals and its edges
    elsewhere where they were: each sample's centre the middle of the two edges across its own normal, the edges as
    the game draws them (across the spline through the samples, bt.lap_spline_derivatives), and the samples spaced
    evenly again. The centre moved by half the widening alone turns, and the far edge across its turned normal swings
    by up to half the width times the turn (40 cm across Daytona's 30 m). Returns xz, width, the lap's length and
    `carry` (n, ...) at the new samples"""
    n = len(xz)

    def spline(P):
        D = bt.lap_spline_derivatives(P)
        T = D / np.linalg.norm(D, axis=1, keepdims=True)
        return np.stack([-T[:, 1], T[:, 0]], 1)

    D = bt.lap_spline_derivatives(xz)
    f = np.arange(n * k) / k
    i0 = np.floor(f).astype(int)
    i1 = (i0 + 1) % n
    t = (f - i0)[:, None]
    t2, t3 = t * t, t * t * t
    c = (2 * t3 - 3 * t2 + 1) * xz[i0] + (t3 - 2 * t2 + t) * D[i0] + (-2 * t3 + 3 * t2) * xz[i1] + (t3 - t2) * D[i1]
    tan = (6 * t2 - 6 * t) * xz[i0] + (3 * t2 - 4 * t + 1) * D[i0] + (-6 * t2 + 6 * t) * xz[i1] + (3 * t2 - 2 * t) * D[i1]
    tan /= np.linalg.norm(tan, axis=1, keepdims=True)
    r = np.stack([-tan[:, 1], tan[:, 0]], 1)

    def lin(a):
        return a[i0] * (1 - t[:, 0]) + a[i1] * t[:, 0]

    edges = (c - r * (lin(width / 2) + lin(widen[:, 0]))[:, None], c + r * (lin(width / 2) + lin(widen[:, 1]))[:, None])
    # an edge moved in (edgeLines) moves its samples too
    near = ndimage.maximum_filter1d(np.abs(widen).sum(1), 7, mode='wrap') > 0
    P = xz + spline(xz) * ((widen[:, 1] - widen[:, 0]) / 2)[:, None]
    W = width + widen.sum(1)
    u = np.arange(n, dtype=float)
    C = np.asarray(carry, float).reshape(n, -1)

    for _ in range(iters):
        R = spline(P)
        for i in np.where(near)[0]:
            j = int(round(u[i] * k)) % (n * k)
            tl = ray_meets_polyline(P[i], R[i], edges[0], j, 6 * k)
            tr = ray_meets_polyline(P[i], R[i], edges[1], j, 6 * k)
            if tl is None or tr is None:
                continue
            P[i] = P[i] + R[i] * (tl + tr) / 2
            W[i] = tr - tl
        # evenly spaced again along the spline through them, from the first sample on (the start line, never
        # widened): spaced along straight lines between them instead, every pass drew the samples in onto the chords,
        # the whole lap 6-12 cm into its bends
        Dp = bt.lap_spline_derivatives(P)
        c = (2 * t3 - 3 * t2 + 1) * P[i0] + (t3 - 2 * t2 + t) * Dp[i0] + (-2 * t3 + 3 * t2) * P[i1] + (t3 - t2) * Dp[i1]
        Q = np.vstack([c, c[:1]])
        s_cum = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))])
        f_new = np.interp(np.linspace(0.0, s_cum[-1], n, endpoint=False), s_cum, np.r_[f, n])
        a0 = np.floor(f_new).astype(int) % n
        a1 = (a0 + 1) % n
        ta = f_new - np.floor(f_new)
        P = np.column_stack([np.interp(f_new, np.r_[f, n], Q[:, m]) for m in range(2)])
        W = W[a0] * (1 - ta) + W[a1] * ta
        u = u[a0] * (1 - ta) + np.where(a1 == 0, u[0] + n, u[a1]) * ta
        C = C[a0] * (1 - ta)[:, None] + C[a1] * ta[:, None]
        near = ndimage.maximum_filter1d(np.interp(u, np.arange(n), np.abs(widen).sum(1), period=n), 7, mode='wrap') > 0
    # the lap's length as the converter measures it, along straight lines between the samples
    L = float(np.linalg.norm(np.roll(P, -1, 0) - P, axis=1).sum())
    return P, W, L, C.reshape((n,) + np.asarray(carry).shape[1:])


def ground_kinds(extra, soup, off, xz, rgt, width, paved_extra=(), apron=None):
    """`pavedOffLap` / `pavingEdges`: the run-off, gravel and grass faces take the kind of the mod's ground under
    them, piece by piece: run-off over its paved run-off and, with `paved_extra` (pavedOffLap: its road and kerbs),
    over those, which off the lap's road are a side road or a loop the layout doesn't use and drove as grass there
    (collider_meshes keeps a band's kind over them, judged by a face's middle, a face up to 5 m across); grass over its
    grass, gravel over its gravel (a point in a gap in it the kind round it, GROUND_KIND_GAP_M), the band's kind
    over nothing. With `apron` ((rows, 2), pavingEdges: how far past the lap's edge the paving beside it is track),
    pieces over the mod's road, kerbs or paving within it are Track_Surface_Apron, road. A face over two kinds is cut
    (its longest edge halved, the heights straight between its corners, so the surface stays as it was) down to
    GROUND_KIND_PIECE_M (GROUND_KIND_APRON_PIECE_M at the apron's edge), each piece the kind under its middle.
    `xz`, `rgt`, `width`: the collider's rows (source space, as `soup`); the faces are in final space (`off`)"""
    band_of = {'Track_Surface_Runoff': 1, 'Track_Surface_Grass': 2, 'Track_Surface_Gravel': 3}
    out_of = {1: ('Track_Surface_Runoff', {'surface': 'runoff'}), 2: ('Track_Surface_Grass', {'surface': 'grass'}),
              3: ('Track_Surface_Gravel', {'surface': 'gravel'}),
              4: ('Track_Surface_Apron', {'surface': 'road', 'grip': 1.0})}
    paving = {MAT_ROAD, MAT_KERB, MAT_RUNOFF}
    paved = {MAT_RUNOFF} | set(paved_extra)
    tree = cKDTree(xz)
    hw = width / 2
    cache = {}

    def kinds(V):
        """the kind of the mod's ground under each point (source space): 0 none (the band's), 1 run-off, 2 grass,
        3 gravel, 4 apron"""
        keys = np.round(V * 1000).astype(np.int64)
        out = np.zeros(len(V), np.int8)
        todo = []
        for j, kk in enumerate(map(tuple, keys)):
            got = cache.get(kk)
            if got is None:
                todo.append(j)
            else:
                out[j] = got
        if todo:
            todo = np.array(todo)
            mats = np.full(len(todo), -1)
            ring = GROUND_KIND_GAP_M * np.array([(math.cos(a), math.sin(a)) for a in np.arange(8) * math.pi / 4])
            for a, j in enumerate(todo):
                h = soup.height_near(V[j, 0], V[j, 2], V[j, 1], 1.0)
                if h is not None:
                    mats[a] = h[1]
                    continue
                round_ = [g[1] for g in (soup.height_near(V[j, 0] + dx, V[j, 2] + dz, V[j, 1], 1.0) for dx, dz in ring)
                          if g is not None]
                if round_:
                    mats[a] = max(set(round_), key=round_.count)
            got = np.zeros(len(todo), np.int8)
            got[np.isin(mats, list(paved))] = 1
            got[mats == MAT_GRASS] = 2
            got[mats == MAT_GRAVEL] = 3
            if apron is not None:
                _, ii = tree.query(V[todo][:, [0, 2]])
                lat = np.einsum('ij,ij->i', V[todo][:, [0, 2]] - xz[ii], rgt[ii])
                si = (lat > 0).astype(int)
                beyond = np.abs(lat) - hw[ii]
                lim = apron[ii, si]
                got[np.isin(mats, list(paving)) & (lim > 0) & (beyond > -0.25) & (beyond <= lim + 0.25)] = 4
            out[todo] = got
            for j, g in zip(todo, got):
                cache[tuple(keys[j])] = g
        return out

    rest, tris, band = [], [], []
    for name, P, F, extras in extra:
        if name in band_of:
            T = np.asarray(P, float)[np.asarray(F, np.int64).reshape(-1, 3)] + off
            tris.append(T)
            band.append(np.full(len(T), band_of[name], np.int8))
        else:
            rest.append((name, P, F, extras))
    T = np.concatenate(tris)
    B = np.concatenate(band)
    n_in = len(T)
    pools = {kk: [] for kk in out_of}
    moved = {}
    cut = 0
    while len(T):
        Kv = kinds(T.reshape(-1, 3)).reshape(-1, 3)
        Kc = kinds(T.mean(1))
        Kv = np.where(Kv == 0, B[:, None], Kv)
        Kc = np.where(Kc == 0, B, Kc)
        e = np.stack([np.linalg.norm(T[:, a, [0, 2]] - T[:, b, [0, 2]], axis=1) for a, b in ((0, 1), (1, 2), (2, 0))], 1)
        piece = np.where((Kv == 4).any(1) | (Kc == 4), GROUND_KIND_APRON_PIECE_M, GROUND_KIND_PIECE_M)
        done = (Kv == Kc[:, None]).all(1) | (e.max(1) <= piece)
        for kk in out_of:
            sel = done & (Kc == kk)
            if sel.any():
                pools[kk].append(T[sel])
                for b0 in np.unique(B[sel]):
                    if b0 != kk:
                        moved[(int(b0), kk)] = moved.get((int(b0), kk), 0) + int((sel & (B == b0)).sum())
        T, B, e = T[~done], B[~done], e[~done]
        if not len(T):
            break
        cut += len(T)
        lk = e.argmax(1)
        a_, b_, c_ = [T[np.arange(len(T)), (lk + j) % 3] for j in range(3)]
        m_ = (a_ + b_) / 2
        T = np.concatenate([np.stack([a_, m_, c_], 1), np.stack([m_, b_, c_], 1)])
        B = np.concatenate([B, B])
    names = {1: 'run-off', 2: 'grass', 3: 'gravel', 4: 'apron'}
    for kk, (name, extras) in out_of.items():
        if pools[kk]:
            rest.append((name, *indexed_tris(np.concatenate(pools[kk]).reshape(-1, 3) - off), dict(extras)))
    log(f'  ground kinds: {n_in} run-off/gravel/grass faces, {cut} cut where the mod\'s ground under them changes, '
        f'{sum(len(np.concatenate(v)) if v else 0 for v in pools.values())} pieces; moved: '
        + ', '.join(f'{names[a]} to {names[b]} {v}' for (a, b), v in sorted(moved.items())))
    return rest


def road_edges(rest, own_road, off, xz, width):
    """`ownGround`, at the road's edge. The lap's road surface is swept to the edge its rows carry, a few centimetres
    to half a metre inside the model's own (the white line's strip, a widened corner), and between the two only the
    road collider's margin held the wheels. The model's road faces that surface leaves open are laid beside it: road
    within ROAD_EDGE_M of it, run-off further out. Then the margin goes where the model's ground lies: it is the road's
    plane carried on, felt as asphalt, and stood up to 0.6 m over a ditch or a side road's edge."""
    def tris(names):
        return [np.asarray(P, np.float64)[np.asarray(F, np.int64).reshape(-1, 3)] for name, P, F, _ in rest
                if name in names and len(F)]

    def covered(T, by):
        """the faces of T that `by` covers at their corners, along their sides and inside"""
        by = np.concatenate(by)
        soup = srf.TriSoup(by, np.zeros(len(by), np.int32), np.zeros((len(by), 1), np.uint8), cell=1.0)
        at = np.array([[1, 1, 1], [48, 1, 1], [1, 48, 1], [1, 1, 48], [24, 24, 1], [1, 24, 24], [24, 1, 24],
                       [4, 1, 1], [1, 4, 1], [1, 1, 4]], float)
        at = np.einsum('ij,mjk->mik', at / at.sum(1, keepdims=True), T)
        return soup.covers(at.reshape(-1, 3), 1.0).reshape(-1, len(at[0])).all(1)

    T = np.concatenate([np.asarray(a, np.float64).reshape(-1, 3, 3) for a in own_road]) - off
    up = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
    size = np.linalg.norm(up, axis=1)
    T, up = T[size > 1e-9], up[size > 1e-9]
    T[up[:, 1] < 0] = T[up[:, 1] < 0][:, ::-1]
    T = T[~covered(T, tris(('Track_Surface_Road', 'Track_Surface_Runoff')))]
    tree = cKDTree(np.asarray(xz) - off[[0, 2]])
    d, i = tree.query(T[:, :, [0, 2]].reshape(-1, 2))
    beside = (d - np.asarray(width)[i] / 2).reshape(-1, 3).max(1) < ROAD_EDGE_M
    for name, add in (('Track_Surface_Road', T[beside]), ('Track_Surface_Runoff', T[~beside])):
        k = next((k for k, e in enumerate(rest) if e[0] == name), None)
        if k is None or not len(add):
            continue
        _, P, F, ex = rest[k]
        P2, F2 = indexed_tris(add.reshape(-1, 3))[:2]
        rest[k] = (name, np.concatenate([np.asarray(P, np.float64), P2]),
                   np.concatenate([np.asarray(F, np.int64).reshape(-1), np.asarray(F2, np.int64).reshape(-1) + len(P)]), ex)
    log(f"  the road's own edge: {int(beside.sum())} faces beside the lap's road surface, {int((~beside).sum())} further out")
    i_col = next((k for k, e in enumerate(rest) if e[0] == 'Track_Collider_Road' and len(e[2])), None)
    if i_col is not None:
        name, P, F, ex = rest[i_col]
        F = np.asarray(F).reshape(-1, 3)
        clear = covered(np.asarray(P, np.float64)[F], tris([e[0] for e in rest if e[0].startswith('Track_Surface_')]))
        if clear.any() and not clear.all():
            rest[i_col] = (name, P, F[~clear].reshape(-1), ex)
            log(f"  the road collider's margin: {int(clear.sum())} of {len(F)} faces lie on that ground and go")
    return rest


def own_ground(extra, phys_tris, off, xz, width):
    """`ownGround`: the model's own run-off, gravel and grass faces as the physics ground, instead of the bands swept
    along the lap and laid on them: for a model whose road, kerbs and ground share their corners. A band's rows are a
    metre apart and its columns further, so it cuts through the ground between them: on the Nordschleife it lay 3 cm
    under the grass drawn behind the kerbs, and up to 8 cm over the hollows of the kerbs themselves, which it carried
    the wheels over. The bands stay where the model has no ground of its own (behind the barriers), cut as `fillGround`
    cuts the model's. Under a kerb the ground is the kerb's own faces laid flat: level with the road's edge beside
    them, or KERB_BASE_CLEAR_M under a kerb that lies lower, so a kerb's rise (its `maxRiseM`, the height the AI drives
    round) is how far it stands over the road. `xz`, `width`: the collider's rows (source space)"""
    names = {'runoff': ('Track_Surface_Runoff', MAT_RUNOFF), 'gravel': ('Track_Surface_Gravel', MAT_GRAVEL),
             'grass': ('Track_Surface_Grass', MAT_GRASS)}
    mat_of = dict(names.values())
    bands = [(np.asarray(P, np.float64)[np.asarray(F, np.int64).reshape(-1, 3)] + off, mat_of[name])
             for name, P, F, _ in extra if name in mat_of and len(F)]
    rest = [e for e in extra if e[0] not in mat_of]
    road = next(e for e in rest if e[0] == 'Track_Surface_Road')
    kerb = next((e for e in rest if e[0] == 'Track_Surface_Kerb' and len(e[2])), None)
    under = []
    if kerb is not None:
        K = np.asarray(kerb[1], np.float64)
        # the road's edge beside each point: along the line between the two corners of it nearest the point
        F = np.asarray(road[2], np.int64).reshape(-1, 3)
        sides, uses = np.unique(np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), axis=1), axis=0,
                                return_counts=True)
        R = np.asarray(road[1], np.float64)[np.unique(sides[uses == 1])]
        _, near = cKDTree(R[:, [0, 2]]).query(K[:, [0, 2]], k=2)
        a, b = R[near[:, 0]], R[near[:, 1]]
        ab = (b - a)[:, [0, 2]]
        f = np.clip(((K - a)[:, [0, 2]] * ab).sum(1) / np.maximum((ab * ab).sum(1), 1e-9), 0.0, 1.0)
        edge = a[:, 1] + f * (b[:, 1] - a[:, 1])
        K = np.column_stack([K[:, 0], np.minimum(edge, K[:, 1] - KERB_BASE_CLEAR_M), K[:, 2]])
        under = [K[np.asarray(kerb[2], np.int64).reshape(-1, 3)] + off]
    counts = []
    for kind, (name, _) in names.items():
        own = phys_tris[kind] + (phys_tris['pit'] if kind == 'runoff' else [])
        T = [np.asarray(a, np.float64).reshape(-1, 3, 3) for a in own] + (under if kind == 'runoff' else [])
        if not T:
            continue
        T = np.concatenate(T)
        up = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
        size = np.linalg.norm(up, axis=1)
        T, up = T[size > 1e-9], up[size > 1e-9]
        T[up[:, 1] < 0] = T[up[:, 1] < 0][:, ::-1]
        rest.append((name, *indexed_tris(T.reshape(-1, 3) - off), {'surface': kind}))
        counts.append(f'{kind} {len(T)}')
    log(f"  the model's own ground: {', '.join(counts)} faces")
    rest = road_edges(rest, phys_tris['road'], off, xz, width)
    if bands:
        T = np.concatenate([a for a, _ in bands])
        mats = np.concatenate([np.full(len(a), m) for a, m in bands])
        own = np.concatenate([np.asarray(P, np.float64)[:, [0, 2]] + off[[0, 2]] for name, P, F, _ in rest if name in mat_of])
        near = cKDTree(own).query(T.mean(1)[:, [0, 2]], distance_upper_bound=OWN_GROUND_BESIDE_M)[0] < OWN_GROUND_BESIDE_M
        soup = srf.TriSoup(T[near], mats[near], np.zeros((int(near.sum()), 1), np.uint8))
        rest = fill_ground(rest, soup, off, xz, width, math.inf)
    return rest


def fill_ground(extra, soup, off, xz, width, reach_m):
    """`fillGround`: the mod's ground within `reach_m` of the lap's edge that no physics surface covers, physics ground
    of its own kind: run-off over its road, kerbs and paving (off the lap's road, as pavedOffLap has it), grass,
    gravel. The bands reach only so far: inside a bend they stop short of its turning radius (a loop inside a hairpin
    had none, with a hole 4 m across in it), elsewhere 12 m behind a barrier or 23-40 m out where there is none. The
    mod's triangles as they are, cut where a surface covers part of one (its longest edge halved) down to
    FILL_GROUND_PIECE_M, a piece at a surface's edge kept (FILL_GROUND_SINK_M under the mod's height: the surface over
    it is the ground) so no gap opens between them; not the tops of walls and posts (FILL_GROUND_OVER_M). `xz`,
    `width`: the collider's rows (source space)"""
    cell = FILL_GROUND_CELL_M
    kind_of = {1: 'Track_Surface_Runoff', 2: 'Track_Surface_Grass', 3: 'Track_Surface_Gravel'}
    surf = [np.asarray(P, float)[np.asarray(F, np.int64).reshape(-1, 3)] + off for name, P, F, _ in extra
            if (name.startswith('Track_Surface_') or name == 'Track_Collider_Road') and len(F)]
    Ts = np.concatenate(surf)[:, :, [0, 2]]
    # the mod's ground near the lap: a triangle with a corner or its middle within reach of the lap's edge
    T = soup.t.astype(float)
    mats = soup.mat
    tree = cKDTree(xz)
    near = np.zeros(len(T), bool)
    for pts in (T[:, 0], T[:, 1], T[:, 2], T.mean(1)):
        d, ii = tree.query(pts[:, [0, 2]])
        near |= d - width[ii] / 2 <= reach_m
    T, mats = T[near], mats[near]
    lo = np.minimum(Ts.reshape(-1, 2).min(0), T[:, :, [0, 2]].reshape(-1, 2).min(0)) - 2.0
    hi = np.maximum(Ts.reshape(-1, 2).max(0), T[:, :, [0, 2]].reshape(-1, 2).max(0)) + 2.0
    W, H = int((hi[0] - lo[0]) / cell) + 1, int((hi[1] - lo[1]) / cell) + 1
    cov = np.zeros((H, W), np.uint8)
    for q in np.round((Ts - lo) / cell).astype(np.int32):
        cv2.fillConvexPoly(cov, q, 1)
    # a cell at a surface's edge counts as open: the pieces there are kept, under the surface, rather than left out
    cov = cv2.erode(cov, np.ones((3, 3), np.uint8))

    def open_cells(tri):
        """cells inside the triangle (x, z), and of them not covered"""
        q = (tri - lo) / cell
        x0, z0 = np.floor(q.min(0)).astype(int)
        x1, z1 = np.ceil(q.max(0)).astype(int)
        x0, z0, x1, z1 = max(x0, 0), max(z0, 0), min(x1, W - 1), min(z1, H - 1)
        loc = np.zeros((z1 - z0 + 1, x1 - x0 + 1), np.uint8)
        cv2.fillConvexPoly(loc, np.round(q - (x0, z0)).astype(np.int32), 1)
        inside = loc.astype(bool)
        n_in = int(inside.sum())
        if n_in == 0:
            c = np.round(q.mean(0)).astype(int)
            return 1, int(not cov[min(max(c[1], 0), H - 1), min(max(c[0], 0), W - 1)])
        return n_in, int((inside & (cov[z0:z1 + 1, x0:x1 + 1] == 0)).sum())

    kinds = np.zeros(len(T), np.int8)
    kinds[np.isin(mats, [MAT_RUNOFF, MAT_ROAD, MAT_KERB])] = 1
    kinds[mats == MAT_GRASS] = 2
    kinds[mats == MAT_GRAVEL] = 3
    pools = {kk: [] for kk in kind_of}
    whole = cut = 0
    tops = 0
    for tri, kk in zip(T, kinds):
        if not kk:
            continue
        mid = tri.mean(0)
        if any(h[0] < mid[1] - FILL_GROUND_OVER_M for h in soup.hits(mid[0], mid[2])):
            tops += 1
            continue
        stack = [tri]
        while stack:
            t3 = stack.pop()
            n_in, n_open = open_cells(t3[:, [0, 2]])
            if n_open == 0:
                continue
            e = np.linalg.norm(t3[[1, 2, 0]][:, [0, 2]] - t3[:, [0, 2]], axis=1)
            if n_open == n_in or e.max() <= FILL_GROUND_PIECE_M:
                pools[kk].append(t3)
                whole += n_open == n_in and t3 is tri
                continue
            cut += 1
            j = int(e.argmax())
            a_, b_, c_ = t3[j], t3[(j + 1) % 3], t3[(j + 2) % 3]
            m_ = (a_ + b_) / 2
            stack += [np.stack([a_, m_, c_]), np.stack([m_, b_, c_])]
    added = {}
    out = []
    for name, P, F, extras in extra:
        kk = next((k for k, v in kind_of.items() if v == name), None)
        if kk and pools[kk]:
            V = np.concatenate(pools[kk]).reshape(-1, 3) - off
            V[:, 1] -= FILL_GROUND_SINK_M
            # faces up
            Tv = V.reshape(-1, 3, 3)
            fn = np.cross(Tv[:, 1] - Tv[:, 0], Tv[:, 2] - Tv[:, 0])
            Tv[fn[:, 1] < 0] = Tv[fn[:, 1] < 0][:, ::-1]
            Vi, Fi = indexed_tris(Tv.reshape(-1, 3))
            P2 = np.concatenate([np.asarray(P, float), Vi])
            F2 = np.concatenate([np.asarray(F, np.uint32), Fi + len(P)])
            out.append((name, P2, F2, extras))
            ab, ac = Tv[:, 1] - Tv[:, 0], Tv[:, 2] - Tv[:, 0]
            a = 0.5 * np.abs(ab[:, 0] * ac[:, 2] - ab[:, 2] * ac[:, 0]).sum()
            added[name] = (len(Tv), a)
            pools[kk] = []
        else:
            out.append((name, P, F, extras))
    for kk, v in pools.items():
        if v:
            V = np.concatenate(v).reshape(-1, 3) - off
            V[:, 1] -= FILL_GROUND_SINK_M
            out.append((kind_of[kk], *indexed_tris(V), {'surface': kind_of[kk].split('_')[-1].lower()}))
            added[kind_of[kk]] = (len(V) // 3, 0.0)
    log(f'  ground filled within {reach_m:.0f} m of the lap\'s edge: {whole} of the mod\'s triangles whole, {cut} cut, '
        f'{tops} tops of walls and posts left out; '
        + ', '.join(f'{k[len("Track_Surface_"):]} {n} faces {a / 1000:.1f}k m²' for k, (n, a) in added.items()))
    return out


def write_physics_glb(extra_meshes, out_path):
    """`--physics-only`: the circuit's hidden physics meshes alone, laid out as write_ac_glb appends them, for
    scripts/tracks/swap-track-physics.mjs to put into its built model in place of the ones it has"""
    from glbwrite import _normals
    out_buf = bytearray()
    views, accessors, meshes, nodes = [], [], [], []

    def put_acc(arr, comp, typ, target, minmax=False):
        while len(out_buf) % 4:
            out_buf.append(0)
        views.append({'buffer': 0, 'byteOffset': len(out_buf), 'byteLength': arr.nbytes, 'target': target})
        out_buf.extend(arr.tobytes())
        a = {'bufferView': len(views) - 1, 'componentType': comp, 'count': int(arr.shape[0]), 'type': typ}
        if minmax:
            a['min'] = arr.min(0).astype(float).tolist()
            a['max'] = arr.max(0).astype(float).tolist()
        accessors.append(a)
        return len(accessors) - 1

    for name, pos, idx, extras in extra_meshes:
        if len(idx) == 0 or name == 'Track_Kerbs_Visual' or extras.get('_visible') or extras.get('_material') is not None:
            continue
        pos = np.asarray(pos, np.float32)
        idx = np.asarray(idx, np.uint32)
        nrm = _normals(pos.astype(np.float64), idx).astype(np.float32)
        attrs = {'POSITION': put_acc(pos, 5126, 'VEC3', 34962, minmax=True), 'NORMAL': put_acc(nrm, 5126, 'VEC3', 34962)}
        if extras.get('_uv') is not None:
            attrs['TEXCOORD_0'] = put_acc(np.asarray(extras['_uv'], np.float32), 5126, 'VEC2', 34962)
        meshes.append({'name': name, 'primitives': [{'attributes': attrs, 'indices': put_acc(idx, 5125, 'SCALAR', 34963)}]})
        node_extras = {k: v for k, v in extras.items() if not k.startswith('_')}
        node_extras['hidden'] = True
        nodes.append({'name': name, 'mesh': len(meshes) - 1, 'extras': node_extras})
    j = {
        'asset': {'version': '2.0', 'generator': 'scripts/tracks/port_ac_track.py --physics-only'},
        'scene': 0,
        'scenes': [{'nodes': list(range(len(nodes)))}],
        'nodes': nodes,
        'meshes': meshes,
        'accessors': accessors,
        'bufferViews': views,
        'buffers': [{'byteLength': len(out_buf)}],
    }
    js = json.dumps(j, separators=(',', ':')).encode('utf-8')
    js += b' ' * ((4 - len(js) % 4) % 4)
    bn = bytes(out_buf) + b'\0' * ((4 - len(out_buf) % 4) % 4)
    with open(out_path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bn)))
        f.write(struct.pack('<II', len(js), 0x4E4F534A))
        f.write(js)
        f.write(struct.pack('<II', len(bn), 0x004E4942))
        f.write(bn)
    log(f'  wrote {out_path}: {", ".join(n["name"][len("Track_"):] for n in nodes)}')


def shipped_sample_rows(json_out):
    """`--shipped-samples`: the rows the shipped track data was built from (its centreline, heights across, widths,
    banking, kerbs, run-off, gravel and walls) and its model offset, for a physics rebuild that keeps to them where
    this porter no longer finds the same ones (Grobnik's centreline lies 8 cm from today's, at most 22 cm; Riverside's
    lap is 6 m longer today, round Turn 9's banking, one sample more). The shipped rounding (a millimetre, a
    centimetre for widths) is all that sets the two apart"""
    with open(json_out, encoding='utf-8') as f:
        d = json.load(f)
    S = d['samples']
    off = -np.array(d['metadata']['modelOffset'], float)
    p = np.array([s['p'] for s in S], float) + off
    L = float(d['metadata']['lengthMeters'])
    return {
        'xz': p[:, [0, 2]],
        'yc': p[:, 1],
        'yprof': np.array([s['yProf'] for s in S], float) + off[1],
        'width': np.array([s['w'] for s in S], float),
        'bank': np.array([s['b'] for s in S], float),
        'kerbL': np.array([bool(s['kL']) for s in S]),
        'kerbR': np.array([bool(s['kR']) for s in S]),
        'run': np.array([[s['rL'], s['rR']] for s in S], float),
        'grav': np.array([[s['gL'], s['gR']] for s in S], float),
        'wall': np.array([[s['wL'], s['wR']] for s in S], float),
        'L': L,
        'off': off,
    }


EDGE_ROW_KEYS = ('rL', 'rR', 'gL', 'gR', 'wL', 'wR')


def write_remeasured_edges(json_out, data, remeasured):
    """`--physics-only --shipped-samples` with `remeasureEdgesAt`: the track data's run-off, gravel and wall rows (rL/rR,
    gL/gR, wL/wR) in those stretches take the ones measured again, so the track data describes the walls its physics
    has (the AI keeps its room to them, the marshals and flag panels stand behind them). Nothing else in it changes. The
    file is written as Python writes JSON (docs/PORTING-TRACKS.md: re-serialise it as the game's tools write it)"""
    with open(json_out, encoding='utf-8') as f:
        shipped = json.load(f)
    S, new = shipped['samples'], data['samples']
    for i in np.where(remeasured)[0]:
        for k in EDGE_ROW_KEYS:
            S[i][k] = new[i][k]
    with open(json_out, 'w', encoding='utf-8') as f:
        json.dump(shipped, f, separators=(',', ':'), ensure_ascii=False)
    log(f'  physics only: {json_out}: run-off, gravel and wall rows of {int(remeasured.sum())} samples measured again')


def compare_shipped_samples(json_out, data):
    """`--physics-only` leaves the circuit's track data as it is: its physics must come from the same samples, or the
    road the cars drive on would no longer be the one the track data describes. Says how far the two lie apart"""
    if not os.path.exists(json_out):
        log(f'  physics only: no {json_out} to compare the samples with')
        return
    with open(json_out, encoding='utf-8') as f:
        shipped = json.load(f).get('samples', [])
    new = data.get('samples', [])
    if len(shipped) != len(new):
        log(f'  physics only: WARNING {len(new)} samples against the shipped {len(shipped)}: not the same course')
        return
    dp = max((max(abs(a - b) for a, b in zip(s['p'], t['p'])) for s, t in zip(shipped, new)), default=0.0)
    dy = max((max(abs(a - b) for a, b in zip(s.get('yProf', []), t.get('yProf', []))) for s, t in zip(shipped, new)), default=0.0)
    dw = max((abs(s.get('w', 0) - t.get('w', 0)) for s, t in zip(shipped, new)), default=0.0)
    warn = 'WARNING ' if max(dp, dy, dw) > 0.002 else ''
    log(f'  physics only: {warn}samples against the shipped track data: position {1000 * dp:.1f} mm, profile '
        f'{1000 * dy:.1f} mm, width {1000 * dw:.1f} mm at most')
    if warn:
        # Where they part: the stretches (sample ranges) whose samples differ by more than 2 mm
        off = [i for i, (s, t) in enumerate(zip(shipped, new))
               if max(abs(a - b) for a, b in zip(s['p'] + s.get('yProf', []) + [s.get('w', 0)],
                                                 t['p'] + t.get('yProf', []) + [t.get('w', 0)])) > 0.002]
        runs = []
        for i in off:
            if runs and i == runs[-1][1] + 1:
                runs[-1][1] = i
            else:
                runs.append([i, i])
        log(f'  physics only: {len(off)} of {len(new)} samples differ, at ' +
            ', '.join(f'{a}-{b}' if a != b else f'{a}' for a, b in runs[:20]) + (' ...' if len(runs) > 20 else ''))


def build_from_sources(tid, cfg, args, src):
    """From the physics triangles by surface and a centreline on: the road's width, profile, kerbs, run-off and walls,
    track_data.json and the GLB. `src`: `kind` ('ac' for a mod, 'glb' for a model built in Blender, see
    build_blender_track.py), `phys_tris` {surface: [triangles (N, 3, 3)]}, `road_mat_names`, the centreline `xz0`
    (N, 2) with its lane widths `w_ai` and heights `y_ai`, `start_pt` / `ahead_pt` (the start line and a point past it),
    `base` / `layout_path` / `data_dir` (the mod's folders; missing for a model), optional `pit_points` (N, 3), and
    `write_glb(off, extra_meshes, path)` for the visual model"""
    phys_tris = src['phys_tris']
    road_mat_names = src['road_mat_names']
    xz0, w_ai, y_ai = src['xz0'], src['w_ai'], src['y_ai']
    start_pt, ahead_pt = src['start_pt'], src['ahead_pt']
    base, layout_path, data_dir = src['base'], src['layout_path'], src['data_dir']
    from_mod = src['kind'] == 'ac'
    min_w = float(cfg.get('minWidthM', 8.5))
    max_w = float(cfg.get('maxWidthM', 22.0))

    # Build 2D road raster from physics road triangles and cut along 1WALL* barrier faces (a face leaning over the road
    # by its foot, bt.wall_feet: Riverside's Turn 9 wall hangs its top 5 m in over the banking)
    T_road = np.concatenate(phys_tris['road'], 0)
    T_wall = np.concatenate(phys_tris['wall'], 0) if phys_tris['wall'] else np.zeros((0, 3, 3))
    T_wall_feet = bt.wall_feet(T_wall)
    R, trace, road = cl.build_masks(T_road, np.zeros(len(T_road), np.int32), [0], [])
    if len(T_wall):
        bt.cut_masks(R, trace, road, {}, 1.0, T_wall_feet)
    p2p = None
    if cfg.get('pointToPoint'):
        p2p, xz0, w_ai, y_ai = (mod_p2p_loop if '_auto' in cfg else p2p_loop)(cfg, base, xz0, w_ai, y_ai, R, road, T_road)
        start_pt, ahead_pt = p2p['start'], p2p['ahead']
    # `sampleSpacingM`: the samples' spacing, 5 m unless a circuit's bends are too tight for it (a kart track's 4 m
    # hairpins: the game's track is splined through these samples, so 5 m apart they cut across the hairpins)
    sample_ds = float(cfg.get('sampleSpacingM', bt.DS))
    xz, _ = cl.resample_closed(xz0, 1.0)
    xz = cl.smooth_closed_keep_radius(xz, 4.0)
    xz, L = cl.resample_closed(xz, sample_ds)
    if cfg.get('recentre', True):
        rc_kw = {}
        if 'maxWidthRatio' in cfg:
            r = float(cfg['maxWidthRatio'])
            rc_kw = {'max_width_ratio': r, 'max_local_ratio': r}
        xz = cl.recentre(R, road, xz, sample_ds, iters=2, max_shift=1.5, keep_radius=True, **rc_kw)
    xz = bt.roll_to_start(xz, start_pt, ahead_pt)
    xz, L = cl.resample_closed(xz, sample_ds)
    xz = bt.roll_to_start(xz, start_pt, ahead_pt)
    n = len(xz)
    ds = L / n

    # Map w_ai onto the resampled centreline xz
    tree_ai = cKDTree(xz0)
    _, ia = tree_ai.query(xz)
    width_ai = ndimage.gaussian_filter1d(w_ai[ia], 1.5, mode='wrap')

    tan2 = cl.tangents(xz)
    rgt2 = cl.rights(tan2)
    if cfg.get('fixedWidthM'):
        width = np.full(n, float(cfg['fixedWidthM']))
    else:
        ed = cl.edge_distances(R, road, xz, rgt2)
        hwL, hwR = ed[:, 0].copy(), ed[:, 1].copy()
        # `minHalfWidthM`: the narrowest believable half width (a hill climb's road is 5-6 m)
        min_hw = float(cfg.get('minHalfWidthM', 2.5))
        hw_loc_r = float(cfg['maxWidthRatio']) if 'maxWidthRatio' in cfg else 1.25
        hw_med_r = float(cfg['maxWidthRatio']) if 'maxWidthRatio' in cfg else 1.35
        for a in (hwL, hwR):
            typ = ndimage.median_filter(a, max(9, int(250 / ds) | 1), mode='wrap')
            bad = (a >= 19) | (a < min_hw) | (a > hw_loc_r * typ + 1.0) | (a > hw_med_r * np.median(a) + 0.5)
            a[bad] = np.nan
        w_rast = bt.periodic_interp_nan(hwL) + bt.periodic_interp_nan(hwR)
        w_rast = ndimage.median_filter(w_rast, 9, mode='wrap')
        # Use raster width where valid, blended with fast_lane.ai width where the mesh is narrow
        width = np.where(np.abs(w_rast - width_ai) < 3.0, w_rast, width_ai)
        width = np.clip(ndimage.gaussian_filter1d(width, 2.0, mode='wrap'), min_w, max_w)

    log(f'  centreline: {L:.1f} m ({n} samples, ds={ds:.3f} m), width median={np.median(width):.1f} m ({width.min():.1f}..{width.max():.1f} m)')

    stage(0.4, 'measuring its road, kerbs and walls')
    # 3. Assemble physics TriSoup from all horizontal physics meshes
    # Put 1KERB first with a +5 mm height bias so overlapping 1ROAD triangles beneath kerbs never hide MAT_KERB
    soup_tris, soup_mats, soup_cols = [], [], []
    for pcat, mat_id in (
        ('kerb', MAT_KERB),
        ('road', MAT_ROAD),
        ('runoff', MAT_RUNOFF),
        ('pit', MAT_RUNOFF),
        ('gravel', MAT_GRAVEL),
        ('grass', MAT_GRASS),
    ):
        if phys_tris[pcat]:
            t = np.concatenate(phys_tris[pcat], 0).copy()
            if pcat == 'kerb':
                t[:, :, 1] += 0.005
            soup_tris.append(t)
            soup_mats.append(np.full(len(t), mat_id, np.int32))
            soup_cols.append(np.tile(PHYS_COLOURS[mat_id], (len(t), 1)))
    T_soup = np.concatenate(soup_tris, 0)
    M_soup = np.concatenate(soup_mats, 0)
    C_soup = np.concatenate(soup_cols, 0)
    soup = srf.TriSoup(T_soup, M_soup, C_soup)
    road_set = {MAT_ROAD}
    kerb_mats = {MAT_KERB}
    paved_mats = {MAT_RUNOFF}
    grass_mats = {MAT_GRASS}

    # 4. Elevation, lateral profile & 2-pass kerb-aligned edge refinement + recentring
    # `maxCrossfall` / `roadResidualM`: an oval's banking past ~15° and its flat apron (sample_profile_and_bank)
    profile_kw = {'fall_max': float(cfg.get('maxCrossfall', 0.27)), 'residual': cfg.get('roadResidualM'),
                  'banked_start': 'maxCrossfall' in cfg}
    yc, yprof, bank = sample_profile_and_bank(soup, road_set, xz, rgt2, width, y_ai[ia], ds,
                                                crest_r=float(cfg.get('crestMinRadiusM', 400.0)),
                                                sigma=float(cfg.get('profileSmoothSamples', 1.5)), **profile_kw)
    wall_cap = float(cfg.get('wallCapM', bt.WALL_CAP_M))
    refine_wall_cap = min(wall_cap, max(11.5, 0.5 * max_w + 0.5))

    if cfg.get('refineEdges', True):
        r_passes = int(cfg.get('refinePasses', 2))
        r_med = int(cfg.get('refineMedianSamples', 7))
        r_sig = float(cfg.get('refineSmoothSamples', 1.8))
        r_sh_sig = float(cfg.get('refineShiftSmoothSamples', 1.5))
        for _ in range(r_passes):
            w3d_pass = raycast_walls_3d(T_wall, xz, rgt2, yc, bank, refine_wall_cap, min_d=1.8,
                                        banked=bool(cfg.get('bankedWalls')))
            width, eshift = refine_ac_width(
                soup, road_set, kerb_mats, xz, rgt2, yc, bank, width, min_w, max_w, w3d_pass,
                med_samples=r_med, smooth_sigma=r_sig, modelled_kerbs=bool(cfg.get('modelledKerbs')),
                cuts=cfg.get('roadCutLines', ()),
            )
            if cfg.get('recentre', True):
                sh = ndimage.gaussian_filter1d(0.5 * (eshift[:, 1] - eshift[:, 0]), r_sh_sig, mode='wrap')
                if p2p:
                    sh[p2p_marks(p2p, xz, L)[4]] = 0.0
                xz = xz + rgt2 * sh[:, None]
                seg = np.linalg.norm(np.roll(xz, -1, 0) - xz, axis=1)
                s_cum = np.concatenate([[0.0], np.cumsum(seg)])
                L = float(s_cum[-1])
                u_s = np.linspace(0.0, L, n, endpoint=False)
                P_cl = np.vstack([xz, xz[:1]])
                xz = np.column_stack([np.interp(u_s, s_cum, P_cl[:, 0]), np.interp(u_s, s_cum, P_cl[:, 1])])
                xz = bt.roll_to_start(xz, start_pt, ahead_pt)
                ds = L / n
                tan2 = cl.tangents(xz)
                rgt2 = cl.rights(tan2)
                _, ia = tree_ai.query(xz)
            yc, yprof, bank = sample_profile_and_bank(soup, road_set, xz, rgt2, width, y_ai[ia], ds,
                                                crest_r=float(cfg.get('crestMinRadiusM', 400.0)),
                                                sigma=float(cfg.get('profileSmoothSamples', 1.5)), **profile_kw)
        log(f'  refined width: median={np.median(width):.1f} m ({width.min():.1f}..{width.max():.1f} m)')
    log(f'  elevation: {yc.min():.1f}..{yc.max():.1f} m, closure={yc[-1] - yc[0]:+.2f} m')
    if p2p:
        # The dead stretch: the road's median width, flat, its height straight from the road's end to its start
        finS, endS, stS, splitS, dead = p2p_marks(p2p, xz, L)
        iE, iS = int(round(endS / ds)) % n, int(round(stS / ds)) % n
        k_dead = np.where(dead)[0]
        frac = (k_dead - iE) / max(1, iS - iE)
        yc[k_dead] = yc[iE] + (yc[iS] - yc[iE]) * frac
        yprof[k_dead] = yc[k_dead][:, None]
        bank[k_dead] = 0.0
        width[k_dead] = float(np.median(width[~dead]))
        log(f'  point to point: finish {finS:.0f} m, road to {endS:.0f} m and from {stS:.0f} m of {L:.0f} m, '
            f'splits {", ".join(f"{v:.0f}" for v in splitS) or "none"}')

    if cfg.get('edgeLines') and src.get('edge_lines') and not p2p:
        # a painted line beside the lap is its edge (an oval's double yellow line): the edge moves onto its far edge
        # and the centre line to the middle of the two edges (edge_lines, widen_lap_edges)
        move, found = edge_lines(src['edge_lines'], xz, rgt2, width, ds)
        xz, width, L, _ = widen_lap_edges(xz, width, move, np.zeros(n))
        ds = L / n
        tan2 = cl.tangents(xz)
        rgt2 = cl.rights(tan2)
        _, ia = tree_ai.query(xz)
        yc, yprof, bank = sample_profile_and_bank(soup, road_set, xz, rgt2, width, y_ai[ia], ds,
                                                    crest_r=float(cfg.get('crestMinRadiusM', 400.0)),
                                                    sigma=float(cfg.get('profileSmoothSamples', 1.5)), **profile_kw)
        for si, side in enumerate(('left', 'right')):
            if found[:, si].any():
                log(f'  edge lines, {side}: the line at {int(found[:, si].sum())} of {n} samples, the edge moved '
                    f'{move[:, si].min():+.2f}..{move[:, si].max():+.2f} m (median {np.median(move[:, si]):+.2f}); '
                    f'width now {width.min():.1f}..{width.max():.1f} m')

    if cfg.get('paintedEdges') and not p2p:
        move, found = painted_edges(cfg['paintedEdges'], xz, rgt2, width)
        xz, width, L, _ = widen_lap_edges(xz, width, move, np.zeros(n))
        ds = L / n
        tan2 = cl.tangents(xz)
        rgt2 = cl.rights(tan2)
        _, ia = tree_ai.query(xz)
        yc, yprof, bank = sample_profile_and_bank(soup, road_set, xz, rgt2, width, y_ai[ia], ds,
                                                    crest_r=float(cfg.get('crestMinRadiusM', 400.0)),
                                                    sigma=float(cfg.get('profileSmoothSamples', 1.5)), **profile_kw)
        for si, side in enumerate(('left', 'right')):
            if found[:, si].any():
                k = np.where(found[:, si])[0]
                log(f'  painted edges, {side}: {len(k)} samples moved {move[k, si].min():+.2f}..'
                    f'{move[k, si].max():+.2f} m; width now {width.min():.1f}..{width.max():.1f} m')

    paving_apron = None
    if cfg.get('pavingEdges') and not p2p:
        # stretches where the paving beside the lap is track to its far edge: the road widens under it as far as its
        # centre line can follow, the rest is apron (paving_edges, ground_kinds)
        far = paving_edges(cfg['pavingEdges'], soup, road_set | kerb_mats | paved_mats, xz, rgt2, width, yc, bank, ds)
        widen = paving_widen(far, ds)
        xz, width, L, paving_apron = widen_lap_edges(xz, width, widen, far - widen)
        ds = L / n
        tan2 = cl.tangents(xz)
        rgt2 = cl.rights(tan2)
        _, ia = tree_ai.query(xz)
        yc, yprof, bank = sample_profile_and_bank(soup, road_set, xz, rgt2, width, y_ai[ia], ds,
                                                    crest_r=float(cfg.get('crestMinRadiusM', 400.0)),
                                                    sigma=float(cfg.get('profileSmoothSamples', 1.5)), **profile_kw)
        for si, side in enumerate(('left', 'right')):
            on = far[:, si] > 0
            if on.any():
                k_on = np.where(on)[0]
                log(f'  paving edges, {side}: paving to {far[on, si].max():.1f} m past the edge over samples '
                    f'{k_on[0]}..{k_on[-1]} (median {np.median(far[on, si]):.1f} m), the road widened by up to '
                    f'{widen[:, si].max():.1f} m (median {np.median(widen[on, si]):.1f}), apron past it up to '
                    f'{paving_apron[:, si].max():.1f} m; width now to {width.max():.1f} m')

    shipped = None
    if getattr(args, 'shipped_samples', False):
        # The shipped rows in place of this build's: its kerbs, run-off, gravel and walls are measured on them below
        # (wall_open and closure, which the track data does not keep, with them), then the shipped ones take their place
        # except where the circuit's entry says to keep these (`remeasureEdgesAt`)
        shipped = shipped_sample_rows(os.path.join(ROOT, 'public', 'tracks', tid, 'track_data.json'))
        if len(shipped['xz']) != n and (p2p or paving_apron is not None):
            raise SystemExit(f'--shipped-samples: the shipped track data has {len(shipped["xz"])} samples, this build {n}')
        # each shipped sample's distance from this build's centreline (its nearest sample's segments either side)
        j = cKDTree(xz).query(shipped['xz'])[1]
        moved = np.full(len(j), np.inf)
        for a, b in ((j - 1) % n, j), (j, (j + 1) % n):
            ab = xz[b] - xz[a]
            u = np.clip(np.einsum('ij,ij->i', shipped['xz'] - xz[a], ab) / np.maximum(np.einsum('ij,ij->i', ab, ab), 1e-12), 0, 1)
            moved = np.minimum(moved, np.linalg.norm(shipped['xz'] - (xz[a] + ab * u[:, None]), axis=1))
        xz, yc, yprof, width, bank = shipped['xz'], shipped['yc'], shipped['yprof'], shipped['width'], shipped['bank']
        n = len(xz)
        L = shipped['L']
        ds = L / n
        tan2 = cl.tangents(xz)
        rgt2 = cl.rights(tan2)
        log(f'  shipped samples: the physics follow the shipped track data\'s rows (this build\'s centreline lay '
            f'{1000 * np.median(moved):.0f} mm from them, {1000 * moved.max():.0f} mm at most)')

    # 5. Kerbs, runoff, gravel, grass, walls
    walls = bt.wall_raster(R, T_wall_feet, np.zeros(len(T_wall_feet), np.int32), 0.35) if len(T_wall) else {
        'mask': np.zeros((R.H, R.W), bool),
        'ymin': np.full((R.H, R.W), np.inf),
        'ymax': np.full((R.H, R.W), -np.inf),
    }
    w3d = raycast_walls_3d(T_wall, xz, rgt2, yc, bank, wall_cap, min_d=0.8, banked=bool(cfg.get('bankedWalls')))
    kerbL = np.zeros(n, bool)
    kerbR = np.zeros(n, bool)
    run = np.zeros((n, 2))
    grav = np.zeros((n, 2))
    wall = w3d.copy()
    road_beyond = np.zeros((n, 2), bool)
    mouth = np.zeros((n, 2), bool)

    for i in range(n):
        for si, side in enumerate((-1.0, 1.0)):
            edge = width[i] / 2
            cls = []
            on_road = 0
            contig = 0
            contig_open = True
            y_follow = yc[i] - side * math.sin(bank[i]) * edge
            for d in np.arange(0.25, 40.0, 0.5):
                p = xz[i] + rgt2[i] * side * (edge + d)
                h = soup.height_near(p[0], p[1], y_follow, 1.5)
                if h is not None:
                    y_follow = h[0]
                cls.append(
                    'none' if h is None
                    else 'kerb' if h[1] in kerb_mats
                    else 'paved' if h[1] in paved_mats
                    else 'grass' if h[1] in grass_mats
                    else srf.classify_colour(h[2])
                )
                if d < 2.0 and h is not None and h[1] in road_set:
                    on_road += 1
                if contig_open:
                    if h is not None and h[1] in road_set:
                        contig += 1
                    elif d > 1.0:
                        contig_open = False
            road_beyond[i, si] = on_road >= 3
            mouth[i, si] = contig * 0.5 >= bt.BRANCH_MOUTH_M
            kh = 0
            for d in (-2.0, -1.4, -0.8, -0.3):
                p = xz[i] + rgt2[i] * side * (edge + d)
                h = soup.height_near(p[0], p[1], yc[i] - side * math.sin(bank[i]) * (edge + d), 0.6)
                kh += h is not None and h[1] in kerb_mats
            out_k = 0
            for d in np.arange(0.0, 2.76, 0.25):
                p = xz[i] + rgt2[i] * side * (edge + d)
                h = soup.height_near(p[0], p[1], yc[i] - side * math.sin(bank[i]) * (edge + d), 1.2)
                if h is None:
                    continue
                if h[1] in (MAT_GRASS, MAT_GRAVEL):
                    break
                out_k += h[1] in kerb_mats
            if si == 0:
                kerbL[i] = (kh + out_k) >= 2
            else:
                kerbR[i] = (kh + out_k) >= 2

            k = 0
            miss = 0
            while k < len(cls):
                if cls[k] in ('paved', 'kerb', 'other'):
                    miss = 0
                elif miss < 2:
                    miss += 1
                else:
                    break
                k += 1
            r_m = max(0.0, (k - miss) * 0.5)
            g0 = k - miss
            k = g0
            miss = 0
            while k < len(cls):
                if cls[k] == 'gravel':
                    miss = 0
                elif miss < 2:
                    miss += 1
                else:
                    break
                k += 1
            g_m = max(0.0, (k - miss - g0) * 0.5)
            run[i, si] = r_m
            grav[i, si] = g_m
            if wall[i, si] >= wall_cap - 0.05:
                for d in np.arange(max(2.0, edge - 0.6), wall_cap, 0.2):
                    p = xz[i] + rgt2[i] * side * d
                    q = np.round(R.to_px(p)).astype(int)
                    if not (0 <= q[0] < R.W and 0 <= q[1] < R.H):
                        break
                    if walls['mask'][q[1], q[0]]:
                        yb = yc[i] - side * math.sin(bank[i]) * d
                        if walls['ymax'][q[1], q[0]] > yb + 0.15 and walls['ymin'][q[1], q[0]] < yb + 1.5:
                            wall[i, si] = d
                            break

    for a in (run, grav):
        for si in range(2):
            a[:, si] = ndimage.median_filter(a[:, si], 5, mode='wrap')
    fill_short_wall_gaps(wall, wall_cap, max_gap=4)
    wall_gap = float(cfg.get('wallMinGapM', 1.2))
    wall_hit = wall < (wall_cap - 0.1)
    for si in range(2):
        w_med = ndimage.median_filter(wall[:, si], 3, mode='wrap')
        wall[:, si] = np.where(
            wall_hit[:, si],
            np.maximum(w_med, width / 2 - 0.05),
            np.maximum(w_med, width / 2 + wall_gap),
        )
    ks = ndimage.gaussian_filter1d(bt.curvature(xz, 2), 1.0, mode='wrap')
    wall_open = np.zeros((n, 2), bool)
    allow_open_walls = bool(cfg.get('openWalls', True))
    for si, sgn in ((0, -1.0), (1, 1.0)):
        k_in = ndimage.maximum_filter1d(np.clip(sgn * ks, 0, None), 17, mode='wrap')
        lim = np.maximum(0.85 / np.maximum(k_in, 1e-6), width / 2 + max(0.35, wall_gap))
        if allow_open_walls:
            wall_open[:, si] = (~wall_hit[:, si]) & (wall[:, si] > lim + 1.0)
        wall[:, si] = np.where(wall_hit[:, si], wall[:, si], np.minimum(wall[:, si], lim))
        run[:, si] = np.maximum(0.0, np.minimum(run[:, si], wall[:, si] - width / 2))
        grav[:, si] = np.maximum(0.0, np.minimum(grav[:, si], wall[:, si] - width / 2 - run[:, si]))

    closure = np.zeros((n, 2), bool)
    if cfg.get('closeBranches'):
        grow = max(1, int(round(bt.BRANCH_CLOSE_PAD_M / ds)))
        for si in range(2):
            m = ndimage.binary_opening(mouth[:, si], np.ones(max(2, int(round(2.0 / ds)))))
            closure[:, si] = ndimage.binary_dilation(m, np.ones(2 * grow + 1)) if m.any() else m
            wall[closure[:, si], si] = width[closure[:, si]] / 2 + bt.BRANCH_CLOSE_GAP_M
            run[:, si] = np.minimum(run[:, si], wall[:, si] - width / 2)
            grav[:, si] = np.minimum(grav[:, si], np.maximum(0, wall[:, si] - width / 2 - run[:, si]))
            wall_open[closure[:, si], si] = False
    # `openWallsAt`: [(s0, s1, 'L' | 'R')] stretches (m along the built line) with no barrier collider, for a lap that
    # passes close by another part of itself, where a barrier capped at `wallCapM` would stand across that road
    for s0, s1, side_ in cfg.get('openWallsAt', ()):
        si = 0 if side_ == 'L' else 1
        sm = np.arange(n) * ds
        sel = (sm >= s0) & (sm <= s1) if s0 <= s1 else (sm >= s0) | (sm <= s1)
        wall_open[sel, si] = True
        closure[sel, si] = False
        log(f'  walls opened {side_} {s0:.0f}..{s1:.0f} m ({int(sel.sum())} samples)')

    use_scan_kerbs =bool(phys_tris['kerb']) and bool(cfg.get('scanKerbs', True))
    kerbL = ndimage.binary_closing(kerbL, np.ones(3), border_value=0) & ndimage.binary_opening(kerbL | np.roll(kerbL, 1), np.ones(2))
    kerbR = ndimage.binary_closing(kerbR, np.ones(3), border_value=0) & ndimage.binary_opening(kerbR | np.roll(kerbR, 1), np.ones(2))
    road_beyond = ndimage.binary_opening(road_beyond, np.ones((3, 1)))
    if cfg.get('cornerKerbs', not use_scan_kerbs):
        kerbL, kerbR = bt.corner_kerbs(xz, ds, kerbL, kerbR, road_beyond, False)
    kerbL = bt.tidy_kerb_runs(kerbL, ds, road_beyond[:, 0])
    kerbR = bt.tidy_kerb_runs(kerbR, ds, road_beyond[:, 1])
    if p2p:
        # Nothing on the dead stretch: no kerbs, run-off or barriers, and no colliders (collider_meshes `skip`)
        kerbL[dead] = False
        kerbR[dead] = False
        run[dead] = 0.0
        grav[dead] = 0.0
        wall[dead] = (width[dead] / 2 + wall_cap)[:, None]
        wall_open[dead] = True
        closure[dead] = False
    log(f'  kerbs L={kerbL.mean():.2f} R={kerbR.mean():.2f} (scan_kerbs={use_scan_kerbs}), runoff med={np.median(run):.1f} m, gravel={np.mean(grav > 1):.2f}, wall med L={np.median(wall[:, 0]):.1f} R={np.median(wall[:, 1]):.1f} m')

    remeasured = None
    if shipped is not None:
        # The shipped kerbs, run-off, gravel and walls in place of the ones measured on its rows above, except in the
        # `remeasureEdgesAt` stretches
        remeasured = np.zeros(n, bool)
        sm = np.arange(n) * ds
        for s0, s1 in cfg.get('remeasureEdgesAt', ()):
            remeasured |= (sm >= s0) & (sm <= s1) if s0 <= s1 else (sm >= s0) | (sm <= s1)
        keep = ~remeasured[:, None]
        kerbL, kerbR = shipped['kerbL'], shipped['kerbR']
        run = np.where(keep, shipped['run'], run)
        grav = np.where(keep, shipped['grav'], grav)
        wall = np.where(keep, shipped['wall'], wall)
        if remeasured.any():
            moved = np.abs(wall - shipped['wall'])[remeasured]
            log(f'  shipped samples: run-off, gravel and walls measured again over {int(remeasured.sum())} samples '
                f'(remeasureEdgesAt): the walls moved by up to {moved[:, 0].max():.2f} m left, {moved[:, 1].max():.2f} m right')

    # 6. Assemble track_data.json
    off = np.array([
        0.5 * (xz[:, 0].min() + xz[:, 0].max()),
        float(yc.min()) - 5.0,
        0.5 * (xz[:, 1].min() + xz[:, 1].max()),
    ])
    if shipped is not None:
        off = shipped['off']
    pos3 = np.stack([xz[:, 0], yc, xz[:, 1]], 1) - off
    data = bt.assemble_track_json(tid, cfg, pos3, width, bank, yprof - off[1], kerbL, kerbR, run, grav, wall, L, 1.0)
    data['metadata']['modelOffset'] = [round(float(-v), 4) for v in off]
    data['metadata']['pitboxes'] = cfg.get('pitboxes', 24)
    data['metadata']['author'] = f"{cfg['credit']['author']} ({cfg['credit']['license']})"
    data['metadata']['credit'] = cfg['credit']
    data['metadata']['mesh']['roadMaterials'] = sorted(road_mat_names)
    # The sim fits these surfaces to the road at load and caps the block-modelled kerbs (TrackColliderQuery.ts)
    data['metadata']['mesh']['conformSurfaces'] = True
    if cfg.get('scanRunoff'):
        # the run-off, gravel and grass are the mod's own heights from the road's edge (collider_meshes'
        # blend_surfaces): the sim leaves them as they are rather than fitting them to the road's plane
        data['metadata']['mesh']['scanRunoff'] = True
    if cfg.get('ownGround'):
        # they are the model's own faces and meet its road at the edge: the sim cuts nothing off the road there
        data['metadata']['mesh']['ownGround'] = True
    if p2p:
        p2p_track_data(data, cfg, n, ds, L, finS, endS, stS, splitS, dead, pos3)
    surf_table = parse_surface_overrides(data_dir) or {}
    surf_table.setdefault('kerb', {})['maxRiseM'] = 0.026
    # The modelled kerbs' entry goes with the physics kerb build_modelled_kerb_mesh makes from the mod's kerb meshes: not
    # with the generated kerbs of a mod that has none (no use_scan_kerbs), nor once that build makes none (below)
    modelled_kerbs = use_scan_kerbs and bool(cfg.get('modelledKerbs'))
    kerb_surface = dict(surf_table['kerb'])
    if modelled_kerbs:
        # The kerbs keep the mod's modelled ridges and slots: no made-up ripple on top of them. They are driven as drawn,
        # so the rise cap (meant for block-modelled kerbs) only has to stop a wheel climbing something else: Willow's
        # stand 2.8-5.5 cm over the run-off and gravel at their outer edge, where the 2.6 cm cap sank the wheel into them
        surf_table['kerb']['bumpHeightM'] = 0.0
        surf_table['kerb']['maxRiseM'] = (
            round(float(cfg['kerbMaxRiseM']) + 0.015, 3) if cfg.get('kerbMaxRiseM')
            else float(cfg.get('modelledKerbMaxRiseM') or MODELLED_KERB_MAX_RISE_M)
        )
    data['metadata']['surfaceTable'] = surf_table

    # Ensure grid slots stay safely within narrow street/skill-course widths
    t3 = np.roll(pos3, -1, 0) - np.roll(pos3, 1, 0)
    t3 /= np.linalg.norm(t3, axis=1, keepdims=True)
    ac_slots = None
    if cfg.get('useAcStartGrid') and base and not p2p:
        mk_grid = {}
        kn5_candidates = ([('markersKn5', cfg['markersKn5'])] if cfg.get('markersKn5') else []) + [
            ('kn5_files', f) for f in (cfg.get('kn5_files') or [])
        ]
        for label, kn5_name in kn5_candidates:
            kn5_path = ac_mod_entry.resolve_track_path(base, kn5_name, label)
            if os.path.exists(kn5_path):
                mk_grid.update(read_ac_markers(kn5_path))
                if 'AC_START_0' in mk_grid:
                    break
        if 'AC_START_0' in mk_grid:
            ac_slots = []
            for k in range(20):
                key = f'AC_START_{k}'
                if key not in mk_grid:
                    break
                pt_xz = mk_grid[key][[0, 2]]
                idx_near = int(np.argmin(np.linalg.norm(xz - pt_xz, axis=1)))
                dp = pt_xz - xz[idx_near]
                ss_k = (idx_near * ds + float(np.dot(dp, tan2[idx_near]))) % L
                lat_k = float(np.dot(dp, rgt2[idx_near]))
                ac_slots.append((k + 1, ss_k, lat_k))
    spawn = []
    if ac_slots:
        for slot, ss, lat_raw in ac_slots:
            x = ss / ds
            i0 = int(math.floor(x)) % n
            i1 = (i0 + 1) % n
            a = x - math.floor(x)
            w_slot = float(width[i0] * (1 - a) + width[i1] * a)
            lat_limit = max(1.0, w_slot * 0.5 - 1.5)
            lat = round(float(np.clip(lat_raw, -lat_limit, lat_limit)), 2)
            c = pos3[i0] * (1 - a) + pos3[i1] * a
            rg = rgt2[i0] * (1 - a) + rgt2[i1] * a
            rg /= np.linalg.norm(rg)
            fw = t3[i0] * (1 - a) + t3[i1] * a
            fw /= np.linalg.norm(fw)
            bk = bank[i0] * (1 - a) + bank[i1] * a
            pos = c + np.array([rg[0] * lat, -math.sin(bk) * lat + 0.11, rg[1] * lat])
            spawn.append({
                'slot': slot,
                's': round(ss, 2),
                'lateral': lat,
                'position': [round(float(v), 3) for v in pos],
                'yawRad': round(math.atan2(fw[0], fw[2]), 4),
                'forward': [round(float(v), 5) for v in fw],
            })
    else:
        for slot in range(1, 21):
            ss = L - 11.6 - 8.0 * (slot - 1)
            if p2p:
                # One behind the other on the road before the start gate, the first 6 m short of it
                ss = L - 6.0 - 8.0 * (slot - 1)
                if ss < stS + 4.0:
                    break
            x = ss / ds
            i0 = int(math.floor(x)) % n
            i1 = (i0 + 1) % n
            a = x - math.floor(x)
            w_slot = float(width[i0] * (1 - a) + width[i1] * a)
            lat_mag = round(min(3.4, max(1.8, w_slot * 0.24)), 2)
            lat = 0.0 if p2p else lat_mag if slot % 2 == 1 else -lat_mag
            c = pos3[i0] * (1 - a) + pos3[i1] * a
            rg = rgt2[i0] * (1 - a) + rgt2[i1] * a
            rg /= np.linalg.norm(rg)
            fw = t3[i0] * (1 - a) + t3[i1] * a
            fw /= np.linalg.norm(fw)
            bk = bank[i0] * (1 - a) + bank[i1] * a
            pos = c + np.array([rg[0] * lat, -math.sin(bk) * lat + 0.11, rg[1] * lat])
            spawn.append({
                'slot': slot,
                's': round(ss, 2),
                'lateral': lat,
                'position': [round(float(v), 3) for v in pos],
                'yawRad': round(math.atan2(fw[0], fw[2]), 4),
                'forward': [round(float(v), 5) for v in fw],
            })
    data['spawnGrid'] = spawn

    # Populate turns, DRS zones, cameras, and pitLane from AC data
    s_arr = np.arange(n) * ds
    k_arr = ndimage.gaussian_filter1d(bt.curvature(xz, 3), 1.5, mode='wrap')
    # A point-to-point course's AC lap fractions are of its AI lane, which starts before the start gate
    to_s = (lambda f: (f * p2p['laneL'] - p2p['laneS0']) % L) if p2p else None
    data['turns'] = apply_turn_names(data['turns'], data_dir, L, cfg, to_s)
    drs = [] if p2p else parse_drs_zones(data_dir, s_arr, k_arr, L)
    # A model has no drs_zones.ini: it keeps the zones assemble_track_json finds on its straights
    data['drsZones'] = drs if from_mod or drs else data['drsZones']
    data['cameras'] = parse_cameras(data_dir, pos3, rgt2, width, wall, off, L, (lambda f: to_s(f) / L) if p2p else None)
    if src.get('pit_points') is not None:
        data['pitLane'] = pit_lane_from_points(src['pit_points'], xz, off, L, ds)
    else:
        data['pitLane'] = build_pit_lane(layout_path, xz, off, L, ds)

    stage(0.55, 'writing its track data')
    out_dir = os.path.join(ROOT, 'public', 'tracks', tid)
    os.makedirs(out_dir, exist_ok=True)
    json_out = os.path.join(out_dir, 'track_data.json')
    # The optimiser runs after a full build only: not with --no-line-opt, nor with --no-glb (it checks the GT3's line
    # on the GLB, which this build doesn't write). Without it the previous build's lines stay
    keep_lines = args.no_line_opt or args.no_glb
    physics_only = getattr(args, 'physics_only', False)
    if physics_only:
        compare_shipped_samples(json_out, data)
        if remeasured is not None and remeasured.any():
            write_remeasured_edges(json_out, data, remeasured)
    else:
        carried = keep_lines and carry_previous_lines(json_out, data)
        with open(json_out, 'w', encoding='utf-8') as f:
            json.dump(data, f, separators=(',', ':'), ensure_ascii=False)
        # Lines carried over already have the street hairpin margin: a second pass would blend and smooth them again
        if keep_lines and from_mod and not carried:
            apply_street_hairpin_margin(tid, cfg)
        log(f'  wrote {json_out} ({os.path.getsize(json_out) / 1e3:.0f} kB, {len(data["turns"])} turns, {len(data["cameras"])} cams, {len(data["pitLane"]["centerline"])} pit pts)')

    if not args.no_glb:
        rows = (xz, rgt2, yprof, width, bank, kerbL, kerbR, run, grav, wall, wall_open, closure)
        k_rows = int(cfg.get('colliderRowsPerSample', 1))
        if k_rows > 1 and not p2p:
            # the collider meshes from rows cut finer, their heights curved through the samples (upsample_rows)
            rows = bt.upsample_rows(k_rows, *rows)
            log(f'  collider rows: {len(xz)} -> {len(rows[0])}, heights curved between the samples')
        c_xz, c_rgt, c_yprof, c_width, c_bank, c_kL, c_kR, c_run, c_grav, c_wall, c_open, c_closure = rows
        c_apron = None
        if paving_apron is not None:
            f_r = np.arange(len(c_xz)) * (n / len(c_xz))
            i_r = np.floor(f_r).astype(int)
            t_r = (f_r - i_r)[:, None]
            c_apron = paving_apron[i_r] * (1 - t_r) + paving_apron[(i_r + 1) % n] * t_r
        pit_cl = data.get('pitLane', {}).get('centerline') or []
        pit_lane_xz = (np.array([[p[0] + off[0], p[2] + off[2]] for p in pit_cl], dtype=float) if len(pit_cl) >= 2 else None)
        extra = bt.collider_meshes(
            soup, road_set, kerb_mats, c_xz, c_rgt, c_yprof, c_width, c_bank,
            c_kL, c_kR, c_run, c_grav, c_wall, off,
            scan_kerbs=use_scan_kerbs,
            surface_mats=(paved_mats, grass_mats),
            edge_blend_m=(1.0, 4.0),
            blend_surfaces=not cfg.get('scanRunoff'),
            wall_open=c_open,
            valid_runoff=cfg.get('validRunoff'),
            closure=c_closure,
            skip=dead if p2p else None,
            road_twist_m=cfg.get('roadTwistM'),
            pit_lane_xz=pit_lane_xz,
        )
        if cfg.get('offroadOverRoad'):
            extra = offroad_over_road(extra, soup, road_set, off, xz, rgt2, width, ds)
        patches = cfg.get('physicsPatches', ())
        if patches is None:
            patches = ()
        if not isinstance(patches, (list, tuple)):
            raise ValueError('physicsPatches must be a list or tuple of relative paths')
        for rel in patches:
            # Before the kerbs: modelled kerbs are seated on the patched road and run-off. Their own table entries
            # are left out, as the kerb is built afresh
            resolve_physics_patch_path(rel)
            apply_physics_patch(extra, rel,
                                skip=('Track_Surface_Kerb',) if modelled_kerbs else ())
        kerbs_seated = modelled_kerbs and cfg.get('modRoadSurface') == 'rows' and bool(cfg.get('scanRunoff'))
        if modelled_kerbs:
            if not build_modelled_kerb_mesh(phys_tris['kerb'], phys_tris['road'], xz, tan2, rgt2, width, ds, off, extra,
                                            src.get('visual_items', ()), cfg=cfg, own_heights=kerbs_seated):
                kerbs_seated = False
                # No modelled kerb mesh after all: the kerb entry goes back to the one without the modelled kerbs'
                # settings, in the written file as it is now (apply_street_hairpin_margin may have rewritten it)
                data['metadata']['surfaceTable']['kerb'] = kerb_surface
                with open(json_out, encoding='utf-8') as f:
                    written = json.load(f)
                written['metadata']['surfaceTable']['kerb'] = kerb_surface
                with open(json_out, 'w', encoding='utf-8') as f:
                    json.dump(written, f, separators=(',', ':'), ensure_ascii=False)
                log('  modelled kerbs: none built, the kerb surface keeps its rise cap and ripple')
        elif use_scan_kerbs:
            build_ac_kerb_mesh(phys_tris['kerb'], xz, tan2, rgt2, yc, width, ds, off, extra)
        if cfg.get('modRoadSurface') == 'rows':
            # the mod's paved run-off too: a road's edge may lie on it (Daytona's apron, below the banking's crease)
            follow_mod_road_rows(extra, phys_tris['road'] + phys_tris['runoff'], off, c_xz, c_rgt, c_width,
                                 scan_surfaces=bool(cfg.get('scanRunoff')), smooth=cfg.get('modRoadSmooth'),
                                 kerbs_seated=kerbs_seated)
        elif cfg.get('modRoadSurface'):
            use_mod_road_surface(extra, phys_tris['road'], off, c_xz, c_rgt, c_width)
        if cfg.get('ownGround'):
            extra = own_ground(extra, phys_tris, off, c_xz, c_width)
        elif cfg.get('pavedOffLap') or c_apron is not None:
            # after the heights are final: the faces are only renamed and cut, their surface kept
            extra = ground_kinds(extra, soup, off, c_xz, c_rgt, c_width,
                                 (MAT_ROAD, MAT_KERB) if cfg.get('pavedOffLap') else (), c_apron)
        if cfg.get('fillGround'):
            extra = fill_ground(extra, soup, off, c_xz, c_width, float(cfg['fillGround']))
        if physics_only:
            write_physics_glb(extra, os.path.join(out_dir, f'{tid}.physics.glb'))
            return data
        glb_out = os.path.join(out_dir, f'{tid}.glb')
        stage(0.6, 'building its 3D model and textures')
        src['write_glb'](off, extra, glb_out)
        stage(0.85, 'compressing its 3D model')
        if cfg.get('simplifyMaterials'):
            r = subprocess.run(
                ['node', 'scripts/tracks/simplify-ac-glb.mjs', glb_out, json.dumps(cfg['simplifyMaterials'])],
                cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace',
            )
            log('  simplify:', (r.stdout.strip() or r.stderr.strip()))
            if r.returncode != 0:
                raise RuntimeError(f'simplify-ac-glb failed on {glb_out}: {r.stderr}')
        if cfg.get('splitChunksM'):
            r = subprocess.run(
                ['node', 'scripts/tracks/split-track-chunks.mjs', glb_out, glb_out, '--cell', str(cfg['splitChunksM'])],
                cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace',
            )
            log('  split:', (r.stdout.strip() or r.stderr.strip()))
            if r.returncode != 0:
                raise RuntimeError(f'split-track-chunks failed on {glb_out}: {r.stderr}')
        if not args.no_compress:
            r = subprocess.run(
                ['node', 'scripts/tracks/compress-track-glb.mjs', glb_out],
                cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace',
            )
            said = r.stdout.strip() or r.stderr.strip()
            if '_auto' in cfg:
                # A mod's import shows the player every line of it indented, as the detail it is; of a failure, only
                # its error line (the compressor's error can quote the whole model's description). Node's own errors
                # are a plain "Error [ERR_...]: ..." and its report ends with its version, which says nothing
                if r.returncode != 0:
                    lines = said.splitlines() or [f'exit code {r.returncode}']
                    said = next((ln for ln in lines if re.search(r'\b\w*Error\b', ln)), lines[-1])[:300]
                log('  compress:', said.replace('\n', '\n    '))
                if r.returncode != 0:
                    raise RuntimeError(f'compressing its 3D model failed ({said})')
            else:
                log('  compress:', said)
            if r.returncode != 0:
                raise RuntimeError(f'compress-track-glb failed on {glb_out}: {r.stderr}')

    return data


def p2p_track_data(data, cfg, n, ds, L, finS, endS, stS, splitS, dead, pos3):
    """A point-to-point course's track data: its sectors from the split gates (else thirds of the run), its corners
    on the run only, the run's elevation and direction, and `metadata.pointToPoint` for the game (track-data.ts)"""
    s_arr = np.arange(n) * ds
    b1, b2 = (splitS[0], splitS[1]) if len(splitS) >= 2 else (finS / 3, 2 * finS / 3)
    sec = np.where(s_arr < b1, 1, np.where(s_arr < b2, 2, 3))
    keep = [t for t in data['turns'] if 0 <= t['sApprox'] <= finS + 20]
    renum = {t['number']: i + 1 for i, t in enumerate(keep)}
    for t in keep:
        old, new = t['number'], renum[t['number']]
        t['number'] = new
        if t['name'] == f'Turn {old}':
            t['name'] = t['complexName'] = f'Turn {new}'
        t['sector'] = 1 if t['sApprox'] < b1 else 2 if t['sApprox'] < b2 else 3
    data['turns'] = keep
    for smp, q in zip(data['samples'], sec):
        smp['sec'] = int(q)
        smp['turn'] = renum.get(smp['turn'], 0)
    data['sectors'] = [{'id': 1, 'startS': 0.0, 'endS': round(b1, 2)}, {'id': 2, 'startS': round(b1, 2), 'endS': round(b2, 2)},
                       {'id': 3, 'startS': round(b2, 2), 'endS': round(finS, 2)}]
    road = ~dead
    m = data['metadata']
    m['pointToPoint'] = {'finishS': round(finS, 2), 'endS': round(endS, 2), 'startS': round(stS, 2)}
    i_fin = int(round(finS / ds)) % n
    m['direction'] = 'uphill' if pos3[i_fin, 1] >= pos3[0, 1] else 'downhill'
    m['elevationRangeM'] = [round(float(pos3[road, 1].min()), 1), round(float(pos3[road, 1].max()), 1)]
    w = np.array([smp['w'] for smp in data['samples']])[road]
    m['widthMeters'] = f'{np.percentile(w, 10):.0f}m-{np.percentile(w, 90):.0f}m'
    log(f'  run: {finS:.0f} m, {len(keep)} corners, sectors at {b1:.0f} / {b2:.0f} m, '
        f'{pos3[i_fin, 1] - pos3[0, 1]:+.0f} m start to finish')


def carry_previous_lines(json_out, data):
    """A build that skips the racing-line optimiser keeps the previous build's lines: its F1 and GT3 offsets and
    speeds (`ro`, `roGt3`, `r`, `v`, `bL`, `t`) and lap time, copied into `data` when the centreline has as many
    samples. Returns whether they were; if not, `data` keeps the minimum-curvature line"""
    if not os.path.exists(json_out):
        log('  racing lines: no previous track_data.json, the minimum-curvature line')
        return False
    try:
        old_data = json.load(open(json_out, encoding='utf-8'))
    except (OSError, ValueError) as e:
        log(f'  racing lines: previous track_data.json unreadable ({e}), the minimum-curvature line')
        return False
    old_samples = old_data.get('samples', [])
    if len(old_samples) != len(data['samples']):
        log(f'  racing lines: the centreline has {len(data["samples"])} samples, the previous build {len(old_samples)}: '
            'the minimum-curvature line')
        return False
    # where the centre line moved (`pavingEdges` widened the road, the lap grew and every sample after it slid along
    # the lap, Daytona's by up to 1.3 m): each line where it lay, read across the new sample's normal off the spline
    # through the old line's points. By its offsets alone the line moved with the centre, up to 5 m out; projected
    # from the old sample at the same index it wobbled by the line's drift across the road times the slide, 4 cm
    # at Daytona, and the GT3's plan lost 0.3 s to the kinks
    K = 16

    def rights(S):
        T = np.array([[q['t'][0], q['t'][2]] for q in S], float)
        T /= np.linalg.norm(T, axis=1, keepdims=True)
        return np.stack([-T[:, 1], T[:, 0]], 1)

    c_old = np.array([[q['p'][0], q['p'][2]] for q in old_samples], float)
    r_old = rights(old_samples)
    c_new = np.array([[q['p'][0], q['p'][2]] for q in data['samples']], float)
    r_new = rights(data['samples'])
    old_lines = {k_opt: lap_spline_dense(c_old + r_old * np.array([q[k_opt] for q in old_samples], float)[:, None], K)
                 for k_opt in ('ro', 'roGt3', 'roRoad') if all(k_opt in q for q in old_samples)}
    moved = 0
    for i, (p_new, p_old) in enumerate(zip(data['samples'], old_samples)):
        if (max(abs(a - b) for a, b in zip(p_new['p'], p_old['p'])) < 1e-3 and abs(p_new['w'] - p_old['w']) < 1e-3):
            for k_opt in ('ro', 'roGt3', 'r', 'v', 'bL', 't'):
                if k_opt in p_old:
                    p_new[k_opt] = p_old[k_opt]
            continue
        moved += 1
        for k_opt in ('v', 'bL'):
            if k_opt in p_old:
                p_new[k_opt] = p_old[k_opt]
        for k_opt in ('ro', 'roGt3', 'roRoad'):
            if k_opt not in p_old:
                continue
            e = None
            if k_opt in old_lines:
                e = ray_meets_polyline(c_new[i], r_new[i], old_lines[k_opt], i * K, 4 * K)
            if e is None:
                e = float(np.dot(c_old[i] + r_old[i] * p_old[k_opt] - c_new[i], r_new[i]))
            p_new[k_opt] = round(e, 3)
            if k_opt == 'ro':
                q = np.array(p_new['p']) + np.array([r_new[i, 0] * e, -math.tan(p_new['b']) * e, r_new[i, 1] * e])
                p_new['r'] = [round(float(v), 3) for v in q]
    if 'lapTime' in old_data.get('metadata', {}):
        data['metadata']['lapTime'] = old_data['metadata']['lapTime']
    log("  racing lines: kept the previous build's" + (f', {moved} samples whose centre moved carried where the lines '
                                                       'lay' if moved else ''))
    return True


def apply_lane_line(tid, cfg):
    """`laneLine` ({'edgeM', 'wallM'}): the circuit's racing lines are the author's own AI line (fast_lane.ai), the
    car's centre held `edgeM` inside the road's edges and `wallM` off the barriers. A kart track's: its author drew the
    line for karts, wide into a hairpin and out of it, and an F1 car or a GT3 can't lap it to optimise one. The elastic
    band's line hugs the inside of every bend there, its smoothing ±3 samples, a few metres at a kart track's spacing"""
    opts = cfg.get('laneLine')
    if not opts:
        return
    json_path = os.path.join(ROOT, 'public', 'tracks', tid, 'track_data.json')
    d = json.load(open(json_path, encoding='utf-8'))
    off = -np.array(d['metadata']['modelOffset'])
    S = d['samples']
    P = np.array([p['p'] for p in S])
    xz = P[:, [0, 2]] + off[[0, 2]]
    w = np.array([p['w'] for p in S])
    wL = np.array([p.get('wL', p['w'] / 2) for p in S])
    wR = np.array([p.get('wR', p['w'] / 2) for p in S])
    b = np.array([p['b'] for p in S])
    rgt = cl.rights(cl.tangents(xz))
    layout_path = ac_mod_entry.resolve_track_path(cfg['base_dir'], cfg['layout_dir'], 'layout_dir', allow_empty=True)
    pts_ai, _ = read_ai_lane(os.path.join(layout_path, 'ai', 'fast_lane.ai'))
    xz_ai = np.stack([pts_ai['x'], pts_ai['z']], 1).astype(float)
    _, ia = cKDTree(xz_ai).query(xz)
    ds = float(d['metadata'].get('sampleSpacingM', bt.DS))
    # smoothed over about 2 m: the lane's points are a metre or so apart and step a little side to side
    lane = ndimage.gaussian_filter1d(np.einsum('ij,ij->i', xz_ai[ia] - xz, rgt), 2.0 / ds, mode='wrap')
    edge_m, wall_m = float(opts['edgeM']), float(opts['wallM'])
    lo = -np.minimum(w / 2 - edge_m, wL - wall_m)
    hi = np.minimum(w / 2 - edge_m, wR - wall_m)
    ro = ndimage.gaussian_filter1d(np.clip(lane, lo, hi), 1.0 / ds, mode='wrap')
    held = int(np.sum((lane < lo) | (lane > hi)))
    for i, p in enumerate(S):
        e = float(ro[i])
        p['ro'] = round(e, 3)
        p['roGt3'] = round(e, 3)
        p.pop('roRoad', None)
        p['r'] = [round(float(v), 3) for v in P[i] + np.array([rgt[i, 0] * e, -math.tan(b[i]) * e, rgt[i, 1] * e])]
    d['metadata']['racingLine'] = {'method': "the author's AI line (fast_lane.ai), held off the edges and barriers"}
    with open(json_path, 'w', encoding='utf-8') as f:
        json.dump(d, f, separators=(',', ':'), ensure_ascii=False)
    log(f"  racing line: the author's AI line, {held} of {len(S)} samples held {edge_m} m inside the edges / "
        f"{wall_m} m off the barriers")


def apply_street_hairpin_margin(tid, cfg):
    """For narrow street circuits with <10 m hairpins (e.g. Monaco), blend the optimised racing line with the
    author's fast_lane.ai line through tight hairpins and enforce a 2.15 m clearance from flush Armco barriers."""
    if cfg.get('type') != 'street':
        return
    json_path = os.path.join(ROOT, 'public', 'tracks', tid, 'track_data.json')
    d = json.load(open(json_path, encoding='utf-8'))
    off = -np.array(d['metadata']['modelOffset'])
    P = np.array([p['p'] for p in d['samples']])
    xz = P[:, [0, 2]] + off[[0, 2]]
    w = np.array([p['w'] for p in d['samples']])
    wL = np.array([p['wL'] for p in d['samples']])
    wR = np.array([p['wR'] for p in d['samples']])
    b = np.array([p['b'] for p in d['samples']])
    rgt = cl.rights(cl.tangents(xz))

    if '_auto' in cfg:
        # A mod's lane as its build chose it; a course traced on the road is no author's line through the hairpins
        pts_ai = cfg.get('_lanePoints')
        if pts_ai is None or cfg.get('_lane') == 'traced':
            return
    else:
        layout_path = ac_mod_entry.resolve_track_path(cfg['base_dir'], cfg['layout_dir'], 'layout_dir', allow_empty=True)
        pts_ai, _ = read_ai_lane(os.path.join(layout_path, 'ai', 'fast_lane.ai'))
    xz_ai = np.stack([pts_ai['x'], pts_ai['z']], 1).astype(float)
    _, ia = cKDTree(xz_ai).query(xz)
    ro_ai = ndimage.gaussian_filter1d(np.einsum('ij,ij->i', xz_ai[ia] - xz, rgt), 1.5, mode='wrap')

    kc = np.abs(bt.curvature(xz, 2))
    hairpin_w = np.clip(ndimage.gaussian_filter1d((kc > 0.045).astype(float), 5.0, mode='wrap') * 2.5, 0.0, 1.0)
    lo = -np.minimum(w / 2 - 1.35, wL - 2.15)
    hi = np.minimum(w / 2 - 1.35, wR - 2.15)
    ro_f1 = np.array([p['ro'] for p in d['samples']])
    ro_gt3 = np.array([p.get('roGt3', p['ro']) for p in d['samples']])
    ro_f1 = ndimage.gaussian_filter1d(np.clip((1.0 - hairpin_w) * ro_f1 + hairpin_w * ro_ai, lo, hi), 1.2, mode='wrap')
    ro_gt3 = ndimage.gaussian_filter1d(np.clip((1.0 - hairpin_w) * ro_gt3 + hairpin_w * ro_ai, lo, hi), 1.2, mode='wrap')

    for i, p in enumerate(d['samples']):
        e_f1 = float(ro_f1[i])
        e_gt3 = float(ro_gt3[i])
        rp = P[i] + np.array([rgt[i, 0] * e_f1, -math.tan(b[i]) * e_f1, rgt[i, 1] * e_f1])
        p['ro'] = round(e_f1, 3)
        p['roGt3'] = round(e_gt3, 3)
        p['r'] = [round(float(v), 3) for v in rp]
    with open(json_path, 'w', encoding='utf-8') as f:
        json.dump(d, f, separators=(',', ':'), ensure_ascii=False)


def graft_extras(tid, cfg):
    """--extras-only: builds just the circuit's `extraModels` and `driftingObjects` meshes and grafts them into its
    existing GLB with scripts/tracks/graft-track-extras.mjs, which keeps every other byte of it. For a circuit whose full
    rebuild would also change what it ships (converter changes since it was built). The track data and index.json are
    left alone"""
    out_dir = os.path.join(ROOT, 'public', 'tracks', tid)
    glb = os.path.join(out_dir, f'{tid}.glb')
    if not os.path.exists(glb):
        raise SystemExit(f'{tid}: no {glb} to graft onto')
    if not (cfg.get('extraModels') or cfg.get('driftingObjects')):
        raise SystemExit(f'{tid}: no extraModels or driftingObjects to graft')
    log(f'\n=== Grafting the extras of {tid} ===')
    # The add-on's Track_Model takes the circuit model's own offset and scale
    raw = open(glb, 'rb').read()
    head = json.loads(raw[20:20 + struct.unpack('<I', raw[12:16])[0]])
    tm = next(n for n in head['nodes'] if n.get('name') == 'Track_Model')
    off = -np.array(tm.get('translation', [0.0, 0.0, 0.0]), np.float64)
    scale = float(tm.get('scale', [1.0])[0])
    tex_pool, materials, seen_mat_names = {}, [], {}
    items = extra_model_items(cfg, tex_pool, materials, seen_mat_names)
    if cfg.get('driftingObjects'):
        items += drifting_object_items(cfg, tex_pool, materials, seen_mat_names)
    addon = os.path.join(out_dir, f'{tid}.extras.glb')
    write_ac_glb(items, tex_pool, materials, {}, scale, off, [], addon, cfg=cfg)
    try:
        for cmd in (['node', 'scripts/tracks/compress-track-glb.mjs', addon], ['node', 'scripts/tracks/graft-track-extras.mjs', glb, addon]):
            r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace')
            log(f'  {os.path.basename(cmd[1])}:', r.stdout.strip() or r.stderr.strip())
            if r.returncode != 0:
                raise RuntimeError(f'{cmd[1]} failed: {r.stderr}')
    finally:
        if os.path.exists(addon):
            os.remove(addon)


def resolve_sources(ids, src_arg):
    """Each circuit's `base_dir`: the mod's track folder on this machine (see the module docstring)"""
    local = json.load(open(LOCAL_SOURCES, encoding='utf-8')) if os.path.exists(LOCAL_SOURCES) else {}
    root = os.environ.get('LIBRECORSA_AC_TRACKS')
    folders = {AC_TRACKS[tid]['folder'] for tid in ids}
    if src_arg and len(folders) > 1:
        raise SystemExit('--src is one track folder: port the layouts of one folder at a time with it')
    for tid in ids:
        cfg = AC_TRACKS[tid]
        path = src_arg or local.get(tid) or local.get(cfg['folder'])
        if not path and root:
            path = os.path.join(root, cfg['folder'])
        if not path:
            raise SystemExit(
                f"{tid}: where is the '{cfg['folder']}' track folder? Pass --src DIR, add it to {LOCAL_SOURCES} "
                'or set LIBRECORSA_AC_TRACKS to the folder holding it'
            )
        path = os.path.expanduser(path)
        if not os.path.isdir(path):
            raise SystemExit(f'{tid}: no track folder at {path}')
        cfg['base_dir'] = path


def mod_source(tid, args):
    """The track folder of a mod with no entry in AC_TRACKS: --src, or scripts/tracks/sources.local.json's"""
    local = json.load(open(LOCAL_SOURCES, encoding='utf-8')) if os.path.exists(LOCAL_SOURCES) else {}
    src = args.src or local.get(tid)
    if not src:
        raise SystemExit(f'{tid}: no such circuit in AC_TRACKS. A mod without an entry is read from its track folder: '
                         '--src DIR')
    return src


def game_circuit(cfg):
    """The game's own circuit from this layout of the mod, whose entry holds the permission it is hosted with"""
    hosted = next((h for h, c in AC_TRACKS.items()
                   if c['folder'].lower() == cfg['folder'].lower() and c['layout_dir'].lower() == cfg['layout_dir'].lower()), None)
    if hosted:
        cfg['_auto']['gameCircuit'] = {'id': hosted, 'author': AC_TRACKS[hosted]['credit']['author']}
    return cfg


def mod_entry(tid, args, layout=None):
    """The entry of a mod with none in AC_TRACKS, read from the mod (ac_mod_entry.py) with --settings merged over it,
    its folder from --src or scripts/tracks/sources.local.json"""
    if not re.fullmatch(r'[a-z0-9_]+', tid):
        raise SystemExit(f'{tid}: an id is lower case letters, digits and _ (it names the folder and the URL)')
    cfg = ac_mod_entry.auto_entry(tid, mod_source(tid, args), layout, args.settings, classify_physics_node)
    # An id the game lists is taken, unless it is this mod's own earlier build (sync_track_configs recorded its folder)
    idx_path = os.path.join(ROOT, 'public', 'tracks', 'index.json')
    listed = {e['id'] for e in json.load(open(idx_path, encoding='utf-8'))} if os.path.exists(idx_path) else set()
    tjson_path = os.path.join(HERE, 'tracks.json')
    built = json.load(open(tjson_path, encoding='utf-8')) if os.path.exists(tjson_path) else {}
    if tid.startswith('rwanda_official') or (tid in listed and built.get(tid, {}).get('folder') != cfg['folder']):
        raise SystemExit(f'{tid} is taken by a circuit the game already has: pick another id')
    return game_circuit(cfg)


def write_entries(path, tid, args):
    """--entries-only: every layout's entry read from the mod (or the one --layout names) as JSON, for the mod tools
    (ac_mod_entry.all_entries)"""
    layout = args.layout[0] if args.layout else None
    out = ac_mod_entry.all_entries(tid, mod_source(tid, args), layout, args.settings, classify_physics_node)
    for row in out['entries']:
        if row.get('entry'):
            game_circuit(row['entry'])
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, indent=2, ensure_ascii=False)
        f.write('\n')


def plain_failure(e):
    """What went wrong with a layout, in a sentence: a refusal or a plain error as it is, a crash as what failed"""
    if isinstance(e, SystemExit):
        return str(e.code if e.code is not None else e)
    if isinstance(e, MemoryError):
        return 'the computer ran out of memory converting it (it is very large)'
    if isinstance(e, OSError) and e.errno == errno.ENOSPC:
        return 'the disk is full: free some space, then convert it again'
    tb = e.__traceback__
    while tb is not None:
        if tb.tb_frame.f_code.co_name == 'read_kn5_full':
            return (f"its model {os.path.basename(tb.tb_frame.f_locals.get('path', ''))} is damaged ({e}): the mod's download "
                    "may have been cut short, so get it again")
        tb = tb.tb_next
    return f'the converter failed on it ({type(e).__name__}: {e})'


def step_prefixed(head):
    """A log that puts `head` (a layout's place among several) at the start of each step line it prints (`==> <step>`)"""
    def out(*a):
        if head and a and isinstance(a[0], str) and a[0].lstrip().startswith('==>'):
            a = (f'==> {head}{a[0].lstrip()[3:].lstrip()}',) + a[1:]
        print(*a, flush=True)
    return out


def mod_main(ids, args):
    """A mod with no AC_TRACKS entry (`<id>[,<id>...] --src DIR`): each id is one layout, the --layout given in the same
    order (one id with no --layout: the mod's only layout). Layouts are converted one after another, each on its own:
    one that fails is reported and the others go on, and the import fails only when none could be converted.
    `--results FILE` gets each layout's outcome as it finishes. A refusal (an encrypted model)
    stops it all"""
    global MOD_IMPORT, MOD_WEBP_CACHE, MOD_PROGRESS
    MOD_IMPORT = True
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except (AttributeError, ValueError):
            pass
    if args.entries_only or args.entry_only:
        if len(ids) > 1 or len(args.layout or []) > 1:
            raise SystemExit('--entries-only and --entry-only read one mod: one id, at most one --layout')
        if args.entries_only:
            write_entries(args.entries_only, ids[0], args)
        else:
            write_entry(args.entry_only, mod_entry(ids[0], args, (args.layout or [None])[0]))
        return
    if args.extras_only:
        raise SystemExit('--extras-only grafts onto a circuit with an AC_TRACKS entry')
    lays = args.layout or [None]
    if len(lays) != len(ids):
        raise SystemExit(f'{len(ids)} ids and {len(lays)} layouts: each layout is converted under an id of its own, '
                         'one --layout for each id, in the same order')
    if len(set(ids)) != len(ids):
        twice = sorted({tid for tid in ids if ids.count(tid) > 1})
        raise SystemExit(f'{", ".join(twice)}: the same id for two layouts; each layout is converted under an id of its '
                         'own')
    # Textures shared by the layouts are encoded once (mod_texture_webp)
    MOD_WEBP_CACHE = {}
    results, built = [], {}

    def save():
        if args.results:
            with open(args.results, 'w', encoding='utf-8') as f:
                json.dump(results, f, indent=2, ensure_ascii=False)
                f.write('\n')

    n = len(ids)
    folder = os.path.basename(os.path.normpath(args.src or ''))
    def layout_progress(frac, step):
        log(f'progress: {round(100 * frac)}% {step}')

    # Each layout's build is a step of its own, its progress that step's
    MOD_PROGRESS = layout_progress
    for k, (tid, lay) in enumerate(zip(ids, lays)):
        t0 = time.time()
        row = {'id': tid, 'layout': lay}
        # With several layouts, each one's steps (the optimiser's among them) start with its place and its name in the
        # list of layouts, so that the player's list of steps keeps them apart
        head = f'[{k + 1}/{n} {ac_mod_entry.layout_key(lay or "", folder)}] ' if n > 1 else ''
        title = layout_label = lay or folder
        stepped = False
        try:
            cfg = mod_entry(tid, args, lay)
            title = f'{cfg["name"]} — {cfg["layout"]}' if n > 1 else cfg['name']
            layout_label = cfg['layout']
            log(f'==> {head}Converting {title}')
            stepped = True
            row['name'], row['label'] = cfg['name'], cfg['layout']
            ac_mod_entry.report(cfg, log)
            log('progress: 0% reading its models')
            for attempt in range(2):
                try:
                    data = build_ac_track(tid, cfg, args)
                    break
                except MemoryError:
                    if attempt:
                        raise
                # Out of memory, most often because other programs held it at the same moment: once more, from a
                # fresh entry, with the first try's arrays freed (they are, once its traceback is gone)
                gc.collect()
                log('  it ran out of memory: trying it once more')
                cfg = mod_entry(tid, args, lay)
            if args.no_register:
                write_circuit_entry(tid, cfg, data)
            built[tid] = (cfg, data)
            row['ok'] = True
            row['type'] = cfg.get('type')
            row['lane'] = cfg.get('_lane')
        except BaseException as e:
            if isinstance(e, KeyboardInterrupt) or str(e).startswith('refused: '):
                raise
            row['ok'] = False
            row['error'] = plain_failure(e)
            if not stepped:
                log(f'==> {head}Converting {title}')
            log(f'warning: {"The layout " + repr(lay or tid) if n > 1 else "The circuit"} could not be converted: '
                f'{row["error"]}')
            if not isinstance(e, SystemExit):
                import traceback
                log('  ' + traceback.format_exc().replace('\n', '\n  ').rstrip())
        row['seconds'] = round(time.time() - t0, 1)
        results.append(row)
        save()
        if not row['ok'] or args.no_glb or args.no_line_opt:
            continue
        try:
            stage(0.9, 'next, its racing lines')
            # The optimiser prints its own steps (one for each car class's line), through build_track's log
            log_was, bt.log = bt.log, step_prefixed(head)
            try:
                bt.optimise_lines(tid, built[tid][0].get('lineMarginM'), light=args.light_lines)
            finally:
                bt.log = log_was
            # A step of its own, so that what comes after the optimiser doesn't show in its last step
            log(f'==> {head}Finishing {title}')
            apply_street_hairpin_margin(tid, built[tid][0])
        except BaseException as e:
            # Whatever stops the optimiser (a SystemExit among them) stops it for this layout only
            if isinstance(e, KeyboardInterrupt):
                raise
            row.setdefault('warnings', []).append(f'its racing lines could not be worked out ({plain_failure(e)})')
            log(f'warning: The racing lines of {layout_label!r} could not be worked out: the AI drives the '
                'minimum-curvature line, a little slower.')
        row['seconds'] = round(time.time() - t0, 1)
        save()
    log('progress: 100% converted')
    if built and not args.no_register:
        sync_track_configs(built)
    if not built:
        reasons = '\n'.join(f'  {r["layout"] or r["id"]}: {r["error"]}' for r in results)
        if n == 1:
            raise SystemExit(results[0]['error'])
        raise SystemExit(f'None of the {n} layouts could be converted:\n{reasons}')


def write_entry(path, cfg):
    """--entry-only: a circuit's entry as JSON, for the mod tools"""
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, indent=2, ensure_ascii=False)
        f.write('\n')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('id', help='track id, comma-separated ids, or "all"')
    ap.add_argument('--src', help="the mod's track folder (the one holding models*.ini, data/ and the layouts)")
    ap.add_argument('--no-glb', action='store_true')
    ap.add_argument('--no-line-opt', action='store_true')
    ap.add_argument('--light-lines', action='store_true',
                    help="one optimiser sweep, no optimal-control start: a mod's import (build_track.py optimise_lines)")
    ap.add_argument('--no-compress', action='store_true')
    ap.add_argument('--physics-only', action='store_true',
                    help="build just the circuit's physics meshes into public/tracks/<id>/<id>.physics.glb, leaving its "
                         "track data and model alone (scripts/tracks/swap-track-physics.mjs puts them into the model)")
    ap.add_argument('--shipped-samples', action='store_true',
                    help="with --physics-only: build the physics on the shipped track data's rows (centreline, "
                         "profile, widths, kerbs, run-off, walls), where this porter no longer finds the same ones")
    ap.add_argument('--extras-only', action='store_true',
                    help="graft just the circuit's extraModels and driftingObjects into its existing GLB")
    ap.add_argument('--no-register', action='store_true',
                    help="leave the game's circuit lists alone: write public/tracks/<id>/circuit.json for a mod package")
    ap.add_argument('--layout', action='append',
                    help='a mod without an AC_TRACKS entry: the layout to convert (its folder, or its name); with several '
                         'ids, one --layout for each, in the same order')
    ap.add_argument('--settings', help='a mod without an AC_TRACKS entry: a JSON file of settings merged over the ones '
                                       'read from the mod')
    ap.add_argument('--entry-only', metavar='FILE',
                    help="write the circuit's entry (AC_TRACKS's, or the one read from the mod) to FILE as JSON and stop")
    ap.add_argument('--max-tex', type=int, default=MAX_TEX, help=f'texture size cap in px (default {MAX_TEX}; 4096 for a desktop 4K build)')
    ap.add_argument('--entries-only', metavar='FILE',
                    help="a mod without an AC_TRACKS entry: every layout's entry (or the --layout one) to FILE as JSON")
    ap.add_argument('--results', metavar='FILE',
                    help='a mod without an AC_TRACKS entry: each layout\'s outcome to FILE as JSON, as each finishes')
    args = ap.parse_args()
    if args.shipped_samples and not args.physics_only:
        ap.error('--shipped-samples goes with --physics-only: the track data stays as it is')
    globals()['MAX_TEX'] = args.max_tex

    ids = list(AC_TRACKS.keys()) if args.id == 'all' else [x.strip() for x in args.id.split(',')]
    new = [tid for tid in ids if tid not in AC_TRACKS]
    if new and len(new) < len(ids):
        raise SystemExit(f'{", ".join(new)}: not in AC_TRACKS. A mod without an entry is converted on its own: '
                         '<id> --src DIR')
    if new:
        return mod_main(ids, args)
    if args.entries_only or args.results:
        raise SystemExit('--entries-only and --results are for a mod without an AC_TRACKS entry')
    if not new and (args.layout is not None or args.settings):
        raise SystemExit('--layout and --settings are for a mod without an AC_TRACKS entry: edit its entry instead')
    if args.entry_only and len(ids) > 1:
        raise SystemExit('--entry-only writes one circuit\'s entry')
    entries = {tid: AC_TRACKS[tid] for tid in ids}
    if args.entry_only:
        # A hand-written entry as it is, without looking for its folder
        write_entry(args.entry_only, entries[ids[0]])
        return
    resolve_sources(ids, args.src)
    if args.extras_only:
        for tid in ids:
            graft_extras(tid, entries[tid])
        return
    built = {}
    for tid in ids:
        cfg = entries[tid]
        data = build_ac_track(tid, cfg, args)
        built[tid] = (cfg, data)
    if args.physics_only:
        return

    if args.no_register:
        for tid, (cfg, data) in built.items():
            write_circuit_entry(tid, cfg, data)
    else:
        sync_track_configs(built)

    for tid in ids:
        apply_lane_line(tid, entries[tid])
    if not args.no_glb and not args.no_line_opt:
        for tid in ids:
            if entries[tid].get('laneLine'):
                continue
            log(f'  optimising F1 and GT3 racing lines for {tid}...')
            # A hill climb's run is timed from rest at the start line to the finish (the optimiser reads pointToPoint)
            bt.optimise_lines(tid, entries[tid].get('lineMarginM'), light=args.light_lines)
            apply_street_hairpin_margin(tid, entries[tid])


if __name__ == '__main__':
    main()
