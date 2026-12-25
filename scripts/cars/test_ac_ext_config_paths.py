"""Unit tests for canonical path containment in AC ext_config and port_ac_car file lookups."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ac_ext_config  # noqa: E402
import port_ac_car  # noqa: E402


class TestAcExtConfigPathContainment(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix='ac-ext-contain-')
        self.tmp_root = self._tmp.name
        # Mimic an AC installation layout: <ac_root>/content/cars/my_car
        self.ac_root = os.path.join(self.tmp_root, 'ac_install')
        self.car_dir = os.path.join(self.ac_root, 'content', 'cars', 'my_car')
        # Sibling directory with matching prefix to catch naive startswith checks
        self.sibling_dir = os.path.join(self.ac_root, 'content', 'cars', 'my_car_secret')
        self.outside_dir = os.path.join(self.tmp_root, 'outside')

        for d in (
            os.path.join(self.car_dir, 'extension', 'config'),
            os.path.join(self.car_dir, 'extension', 'textures'),
            os.path.join(self.car_dir, 'skins', 'red'),
            os.path.join(self.car_dir, 'animations'),
            os.path.join(self.ac_root, 'extension', 'config', 'cars'),
            os.path.join(self.ac_root, 'extension', 'textures', 'cars'),
            self.sibling_dir,
            self.outside_dir,
        ):
            os.makedirs(d, exist_ok=True)

        # Outside canary files
        self.canary_ini = os.path.join(self.outside_dir, 'canary.ini')
        with open(self.canary_ini, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nCANARY_KEY = INERT_CANARY_INI_VALUE\n')

        self.canary_tex = os.path.join(self.outside_dir, 'canary.dds')
        with open(self.canary_tex, 'wb') as f:
            f.write(b'INERT_CANARY_TEXTURE_BYTES_12345')

        self.canary_kn5 = os.path.join(self.outside_dir, 'canary.kn5')
        with open(self.canary_kn5, 'wb') as f:
            f.write(b'sc6969CANARY')

        self.canary_ksanim = os.path.join(self.outside_dir, 'canary.ksanim')
        with open(self.canary_ksanim, 'wb') as f:
            f.write(b'\x02\x00\x00\x00\x00\x00\x00\x00')

        self.canary_zip = os.path.join(self.outside_dir, 'canary.zip')
        with zipfile.ZipFile(self.canary_zip, 'w') as z:
            z.writestr('secret.dds', b'INERT_CANARY_ZIP_BYTES')

        self.sibling_file = os.path.join(self.sibling_dir, 'sib.ini')
        with open(self.sibling_file, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nSIBLING_KEY = SIBLING_LEAK\n')

        # Valid files inside car_dir
        self.local_inc = os.path.join(self.car_dir, 'extension', 'local_inc.ini')
        with open(self.local_inc, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nLOCAL_KEY = LOCAL_OK\n')

        self.local_cfg_inc = os.path.join(self.car_dir, 'extension', 'config', 'cfg_inc.ini')
        with open(self.local_cfg_inc, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nCFG_KEY = CFG_OK\n')

        self.local_tex = os.path.join(self.car_dir, 'extension', 'local_tex.dds')
        with open(self.local_tex, 'wb') as f:
            f.write(b'LOCAL_TEX_BYTES')

        self.local_skin_kn5 = os.path.join(self.car_dir, 'skins', 'red', 'wing.kn5')
        with open(self.local_skin_kn5, 'wb') as f:
            f.write(b'LOCAL_SKIN_KN5')

        self.local_ext_kn5 = os.path.join(self.car_dir, 'extension', 'spoiler.kn5')
        with open(self.local_ext_kn5, 'wb') as f:
            f.write(b'LOCAL_EXT_KN5')

        self.local_ksanim = os.path.join(self.car_dir, 'animations', 'Rear_Wing.ksanim')
        with open(self.local_ksanim, 'wb') as f:
            f.write(b'\x02\x00\x00\x00\x00\x00\x00\x00')

        self.local_zip = os.path.join(self.car_dir, 'extension', 'textures', 'pack.zip')
        with zipfile.ZipFile(self.local_zip, 'w') as z:
            z.writestr('valid.dds', b'LOCAL_ZIP_TEX')
            z.writestr('sub/nested.dds', b'LOCAL_NESTED_ZIP_TEX')
            z.writestr('../escape.dds', b'ESCAPE_MEMBER_BYTES')
            z.writestr('/abs.dds', b'ABS_MEMBER_BYTES')

        # Files in ac_root (3 levels above car_dir: the game folder, or the top of a mod archive)
        self.ac_shared_ini = os.path.join(self.ac_root, 'extension', 'config', 'cars', 'shared.ini')
        with open(self.ac_shared_ini, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nAC_SHARED_KEY = AC_SHARED_OK\n')

        self.ac_common_ini = os.path.join(self.ac_root, 'extension', 'config', 'common.ini')
        with open(self.ac_common_ini, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nAC_COMMON_KEY = AC_COMMON_OK\n')

        self.ac_cfg_tex = os.path.join(self.ac_root, 'extension', 'config', 'cars', 'cfg_tex.dds')
        with open(self.ac_cfg_tex, 'wb') as f:
            f.write(b'AC_CFG_TEX_BYTES')

        self.ac_shared_zip = os.path.join(self.ac_root, 'extension', 'textures', 'cars', 'shared.zip')
        with zipfile.ZipFile(self.ac_shared_zip, 'w') as z:
            z.writestr('tread.dds', b'AC_SHARED_ZIP_TEX')

        self.ac_loose_tex = os.path.join(self.ac_root, 'extension', 'textures', 'cars', 'loose.dds')
        with open(self.ac_loose_tex, 'wb') as f:
            f.write(b'AC_LOOSE_TEX_BYTES')

        # In the archive/game folder but in none of the allowed roots: its top level, and an extension/ folder other
        # than config/ and textures/
        self.ac_top_secret = os.path.join(self.ac_root, 'top_secret.dds')
        with open(self.ac_top_secret, 'wb') as f:
            f.write(b'AC_TOP_SECRET_BYTES')
        os.makedirs(os.path.join(self.ac_root, 'extension', 'other'), exist_ok=True)
        self.ac_other = os.path.join(self.ac_root, 'extension', 'other', 'other.ini')
        with open(self.ac_other, 'w', encoding='utf-8') as f:
            f.write('[DEFAULTS]\nAC_OTHER_KEY = AC_OTHER_LEAK\n')

        # Symlinks inside car_dir pointing outside / to sibling prefix dir
        self.sym_ini = os.path.join(self.car_dir, 'extension', 'sym_outside.ini')
        os.symlink(self.canary_ini, self.sym_ini)

        self.sym_sib = os.path.join(self.car_dir, 'extension', 'sym_sibling.ini')
        os.symlink(self.sibling_file, self.sym_sib)

        self.sym_dir = os.path.join(self.car_dir, 'extension', 'sym_dir')
        os.symlink(self.outside_dir, self.sym_dir)

        self.sym_tex = os.path.join(self.car_dir, 'extension', 'sym_tex.dds')
        os.symlink(self.canary_tex, self.sym_tex)

        self.sym_kn5 = os.path.join(self.car_dir, 'extension', 'sym_outside.kn5')
        os.symlink(self.canary_kn5, self.sym_kn5)

        self.sym_ksanim = os.path.join(self.car_dir, 'animations', 'Sym_Escape.ksanim')
        os.symlink(self.canary_ksanim, self.sym_ksanim)

        self.sym_zip = os.path.join(self.car_dir, 'extension', 'textures', 'sym_pack.zip')
        os.symlink(self.canary_zip, self.sym_zip)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_resolve_contained_file_rejects_unsafe_paths(self) -> None:
        rel_to_canary = os.path.relpath(self.canary_ini, self.car_dir)
        for bad in (
            '',
            '   ',
            '""',
            '.',
            './',
            'local_inc.ini\x00.txt',
            self.canary_ini,
            '/etc/passwd',
            '\\\\server\\share\\file.ini',
            'C:\\Windows\\win.ini',
            'c:/secret.ini',
            'D:relative.ini',
            rel_to_canary,
            '../my_car_secret/sib.ini',
            '..\\my_car_secret\\sib.ini',
            'extension/sym_outside.ini',
            'extension/sym_sibling.ini',
            'extension/sym_dir/canary.ini',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(ac_ext_config.resolve_contained_file(self.car_dir, bad))

        # Base dir outside root is also rejected
        self.assertIsNone(
            ac_ext_config.resolve_contained_file(self.car_dir, 'canary.ini', base_dir=self.outside_dir)
        )
        # Valid relative path with backslash or slash succeeds
        self.assertEqual(
            ac_ext_config.resolve_contained_file(self.car_dir, 'extension\\local_inc.ini'),
            os.path.realpath(self.local_inc),
        )
        # A '..' that stays inside the root is resolved, not refused
        for ok in ('skins/../extension/local_inc.ini', 'extension\\config\\..\\local_inc.ini',
                   '../my_car/extension/local_inc.ini'):
            with self.subTest(ok=ok):
                self.assertEqual(ac_ext_config.resolve_contained_file(self.car_dir, ok), os.path.realpath(self.local_inc))
        # With several roots, a file inside any of them is accepted, and one outside all of them is not
        roots = [self.car_dir, os.path.join(self.ac_root, 'extension', 'config')]
        self.assertEqual(
            ac_ext_config.resolve_contained_file(roots, '../../../extension/config/cars/shared.ini'),
            os.path.realpath(self.ac_shared_ini),
        )
        self.assertIsNone(ac_ext_config.resolve_contained_file(roots, '../../../extension/other/other.ini'))
        self.assertIsNone(ac_ext_config.resolve_contained_file(roots, '../../../../outside/canary.ini'))

    def test_resolve_include_path(self) -> None:
        ext_dir = os.path.join(self.car_dir, 'extension')
        rel_canary = os.path.relpath(self.canary_ini, ext_dir)

        # Valid local includes
        self.assertEqual(
            ac_ext_config._resolve_include_path('local_inc.ini', ext_dir, self.car_dir),
            os.path.realpath(self.local_inc),
        )
        self.assertEqual(
            ac_ext_config._resolve_include_path('cfg_inc.ini', ext_dir, self.car_dir),
            os.path.realpath(self.local_cfg_inc),
        )

        # Unsafe paths rejected
        for bad in (
            '',
            self.canary_ini,
            rel_canary,
            '../../../outside/canary.ini',
            'C:\\canary.ini',
            'local_inc.ini\x00',
            'sym_outside.ini',
            'sym_sibling.ini',
            'sym_dir/canary.ini',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(ac_ext_config._resolve_include_path(bad, ext_dir, self.car_dir))

        # The archive-root extension/config/cars and extension/config folders (car_dir/../../../extension/...) are
        # searched by default, as before
        self.assertEqual(
            ac_ext_config._resolve_include_path('shared.ini', ext_dir, self.car_dir),
            os.path.realpath(self.ac_shared_ini),
        )
        self.assertEqual(
            ac_ext_config._resolve_include_path('common.ini', ext_dir, self.car_dir),
            os.path.realpath(self.ac_common_ini),
        )
        # '..' that lands inside the car folder or one of the archive's extension folders is accepted
        for ok, want in (
            ('config/../local_inc.ini', self.local_inc),
            ('../extension/config/cfg_inc.ini', self.local_cfg_inc),
            ('../../../../extension/config/cars/shared.ini', self.ac_shared_ini),
            ('cars/../common.ini', self.ac_common_ini),
            ('../../content/cars/my_car/extension/local_inc.ini', self.local_inc),
        ):
            with self.subTest(ok=ok):
                self.assertEqual(ac_ext_config._resolve_include_path(ok, ext_dir, self.car_dir), os.path.realpath(want))
        # An include from a file in the archive's extension/config/cars resolves against that folder too
        ac_cars_dir = os.path.dirname(self.ac_shared_ini)
        self.assertEqual(
            ac_ext_config._resolve_include_path('../common.ini', ac_cars_dir, self.car_dir),
            os.path.realpath(self.ac_common_ini),
        )
        # '..' that leads out of every allowed root is refused, from any of the bases
        for bad in (
            '../../../../outside/canary.ini',
            '../../../outside/canary.ini',
            '../other/other.ini',
            '../../extension/other/other.ini',
            '../../../my_car_secret/sib.ini',
            '../../../../content/cars/my_car_secret/sib.ini',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(ac_ext_config._resolve_include_path(bad, ext_dir, self.car_dir))
                self.assertIsNone(ac_ext_config._resolve_include_path(bad, ac_cars_dir, self.car_dir))

    def test_parse_model_replacement_section(self) -> None:
        ext_dir = os.path.join(self.car_dir, 'extension')
        rel_canary = os.path.relpath(self.canary_kn5, ext_dir)

        def make_sec(insert_val: str, source_dir: str = ext_dir) -> ac_ext_config.ExtSection:
            return ac_ext_config.ExtSection(
                raw_name='MODEL_REPLACEMENT_0',
                name='MODEL_REPLACEMENT_0',
                upper='MODEL_REPLACEMENT_0',
                items=[('FILE', 'car.kn5'), ('HIDE', 'WING'), ('INSERT', insert_val)],
                kv={'FILE': 'car.kn5', 'HIDE': 'WING', 'INSERT': insert_val},
                source_dir=source_dir,
            )

        # Valid inserts in extension/ and skins/<skin>/
        ok_ext = ac_ext_config._parse_model_replacement_section(make_sec('spoiler.kn5'), self.car_dir, 'car.kn5')
        self.assertIsNotNone(ok_ext)
        self.assertEqual(ok_ext['insert'], os.path.realpath(self.local_ext_kn5))

        ok_skin = ac_ext_config._parse_model_replacement_section(
            make_sec('wing.kn5'), self.car_dir, 'car.kn5', skin='red'
        )
        self.assertIsNotNone(ok_skin)
        self.assertEqual(ok_skin['insert'], os.path.realpath(self.local_skin_kn5))

        # Unsafe insert paths rejected (returning None so HIDE is not applied)
        for bad in (
            self.canary_kn5,
            rel_canary,
            '../../outside/canary.kn5',
            'C:\\canary.kn5',
            'spoiler.kn5\x00',
            'sym_outside.kn5',
            'sym_dir/canary.kn5',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(
                    ac_ext_config._parse_model_replacement_section(make_sec(bad), self.car_dir, 'car.kn5')
                )

        # Traversal in skin argument is rejected
        self.assertIsNone(
            ac_ext_config._parse_model_replacement_section(
                make_sec('canary.kn5'), self.car_dir, 'car.kn5', skin='../../../../outside'
            )
        )

    def test_load_ext_texture(self) -> None:
        ext_dir = os.path.join(self.car_dir, 'extension')
        rel_canary = os.path.relpath(self.canary_tex, ext_dir)

        # Valid local texture
        self.assertEqual(
            ac_ext_config._load_ext_texture(self.car_dir, ext_dir, 'local_tex.dds', port_ac_car.extension_texture),
            b'LOCAL_TEX_BYTES',
        )

        # Unsafe paths rejected
        for bad in (
            '',
            self.canary_tex,
            rel_canary,
            '../../../outside/canary.dds',
            'C:\\canary.dds',
            'local_tex.dds\x00',
            'sym_tex.dds',
            'sym_dir/canary.dds',
            f'{self.canary_zip}::secret.dds',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(
                    ac_ext_config._load_ext_texture(self.car_dir, ext_dir, bad, port_ac_car.extension_texture)
                )

    def test_find_ksanim(self) -> None:
        rel_canary = os.path.relpath(self.canary_ksanim, os.path.join(self.car_dir, 'animations'))

        # Valid exact and case-insensitive matches inside animations/
        self.assertEqual(
            ac_ext_config._find_ksanim(self.car_dir, 'Rear_Wing.ksanim'),
            os.path.realpath(self.local_ksanim),
        )
        self.assertEqual(
            ac_ext_config._find_ksanim(self.car_dir, 'rear_wing.ksanim'),
            os.path.realpath(self.local_ksanim),
        )

        # Unsafe paths rejected (including absolute path whose basename matches a valid file!)
        for bad in (
            '',
            self.canary_ksanim,
            '/abs/path/Rear_Wing.ksanim',
            rel_canary,
            '../../outside/canary.ksanim',
            'C:\\canary.ksanim',
            'Rear_Wing.ksanim\x00',
            'Sym_Escape.ksanim',
            'sym_escape.ksanim',
            'sym_dir/canary.ksanim',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(ac_ext_config._find_ksanim(self.car_dir, bad))

    def test_extension_texture(self) -> None:
        rel_zip = os.path.relpath(self.canary_zip, os.path.join(self.car_dir, 'extension', 'textures'))

        # Valid local zip::member and loose file inside car_dir/extension
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'pack.zip::valid.dds'), b'LOCAL_ZIP_TEX')
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'pack.zip::SUB\\NESTED.DDS'), b'LOCAL_NESTED_ZIP_TEX')
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'local_tex.dds'), b'LOCAL_TEX_BYTES')

        # Unsafe archive paths, loose paths, symlinks, and zip::member traversal rejected
        for bad in (
            '',
            self.canary_tex,
            f'{self.canary_zip}::secret.dds',
            f'{rel_zip}::secret.dds',
            '../../outside/canary.dds',
            'C:\\canary.zip::secret.dds',
            'C:\\canary.dds',
            'pack.zip\x00::valid.dds',
            'pack.zip::valid.dds\x00',
            'sym_pack.zip::secret.dds',
            'sym_tex.dds',
            'pack.zip::../escape.dds',
            'pack.zip::/abs.dds',
            'pack.zip::C:\\secret.dds',
            'pack.zip::',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(port_ac_car.extension_texture(self.car_dir, bad))

        # The archive-root extension/textures (car_dir/../../../extension/textures) is searched by default, as before
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'cars\\shared.zip::tread.dds'), b'AC_SHARED_ZIP_TEX')

    def test_archive_root_extension_textures(self) -> None:
        """Tyre textures that mods ship in an extension/ folder at the archive root keep importing, with no extra
        argument: in-root '..' is accepted, and a reference escaping every allowed root is refused."""
        ext_dir = os.path.join(self.car_dir, 'extension')

        # Found by the production lookups: directly, and through _load_ext_texture's extension texture fallback
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'cars\\shared.zip::tread.dds'), b'AC_SHARED_ZIP_TEX')
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'cars/shared.zip::TREAD.DDS'), b'AC_SHARED_ZIP_TEX')
        self.assertEqual(port_ac_car.extension_texture(self.car_dir, 'cars\\loose.dds'), b'AC_LOOSE_TEX_BYTES')
        self.assertEqual(
            ac_ext_config._load_ext_texture(self.car_dir, ext_dir, 'cars\\shared.zip::tread.dds',
                                            port_ac_car.extension_texture),
            b'AC_SHARED_ZIP_TEX',
        )

        # '..' that stays inside the archive's extension/textures (or crosses into another allowed root) is accepted
        for ok, want in (
            ('cars\\..\\cars\\shared.zip::tread.dds', b'AC_SHARED_ZIP_TEX'),
            ('./cars/../cars/loose.dds', b'AC_LOOSE_TEX_BYTES'),
            ('../config/cars/cfg_tex.dds', b'AC_CFG_TEX_BYTES'),
            ('../../../../content/cars/my_car/extension/local_tex.dds', b'LOCAL_TEX_BYTES'),
        ):
            with self.subTest(ok=ok):
                self.assertEqual(port_ac_car.extension_texture(self.car_dir, ok), want)

        # '..' that leads out of every allowed root is refused
        for bad in (
            '..\\..\\..\\outside\\canary.zip::secret.dds',
            '../../../outside/canary.dds',
            '../../top_secret.dds',
            '../other/other.ini',
            '../../../../content/cars/my_car_secret/sib.ini',
            'cars/../../../../outside/canary.dds',
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(port_ac_car.extension_texture(self.car_dir, bad))
                self.assertIsNone(
                    ac_ext_config._load_ext_texture(self.car_dir, ext_dir, bad, port_ac_car.extension_texture)
                )

    def test_archive_root_extension_link_out_is_not_a_root(self) -> None:
        """An archive whose extension/config or extension/textures is a link out of the archive gets no such root."""
        evil_root = os.path.join(self.tmp_root, 'evil_archive')
        evil_car = os.path.join(evil_root, 'content', 'cars', 'evil_car')
        os.makedirs(os.path.join(evil_car, 'extension'))
        os.makedirs(os.path.join(evil_root, 'extension'))
        try:
            os.symlink(self.outside_dir, os.path.join(evil_root, 'extension', 'config'), target_is_directory=True)
            os.symlink(self.outside_dir, os.path.join(evil_root, 'extension', 'textures'), target_is_directory=True)
        except (OSError, NotImplementedError) as e:
            self.skipTest(f'symlinks unavailable here: {e}')

        self.assertEqual(ac_ext_config.archive_extension_roots(evil_car), {})
        self.assertEqual(ac_ext_config.allowed_roots(evil_car), [evil_car])
        self.assertIsNone(port_ac_car.extension_texture(evil_car, 'canary.dds'))
        self.assertIsNone(port_ac_car.extension_texture(evil_car, 'canary.zip::secret.dds'))
        self.assertIsNone(
            ac_ext_config._resolve_include_path('canary.ini', os.path.join(evil_car, 'extension'), evil_car)
        )
        # The same layout with real folders is searched
        self.assertEqual(
            set(ac_ext_config.archive_extension_roots(self.car_dir)),
            {'config/cars', 'config', 'textures'},
        )

    def test_archive_root_configs_load_by_default(self) -> None:
        """End to end, with no extra argument: a car's ext_config includes a CSP config from the archive's
        extension/config/cars, which includes its neighbour through '..'; its textures resolve next to it and in the
        archive's extension/textures; nothing outside the allowed roots is read."""
        with open(os.path.join(self.ac_root, 'extension', 'config', 'cars', 'archive_inc.ini'), 'w', encoding='utf-8') as f:
            f.write(
                '[INCLUDE: ../common.ini, ../../../../outside/canary.ini, ../../other/other.ini]\n'
                '[SHADER_REPLACEMENT_1]\n'
                'MATERIALS = MAT_TYRE\n'
                'RESOURCE_0 = txDiffuse, cars\\shared.zip::tread.dds\n'
                'RESOURCE_1 = txNormal, cfg_tex.dds\n'
                'RESOURCE_2 = txDetail, ../../../../outside/canary.dds\n'
            )
        with open(os.path.join(self.car_dir, 'extension', 'ext_config.ini'), 'w', encoding='utf-8') as f:
            f.write('[INCLUDE: archive_inc.ini]\n')

        cfg = ac_ext_config.load_car_ext_config(self.car_dir)
        self.assertEqual(cfg.defaults.get('AC_COMMON_KEY'), 'AC_COMMON_OK')
        self.assertNotIn('CANARY_KEY', cfg.defaults)
        self.assertNotIn('AC_OTHER_KEY', cfg.defaults)

        textures: dict[str, bytes] = {}
        materials = [{'name': 'MAT_TYRE', 'shader': 'ksPerPixel', 'maps': {}, 'props': {}}]
        ac_ext_config.apply_shader_replacements(cfg, self.car_dir, textures, materials, [], port_ac_car.extension_texture)
        self.assertIn(b'AC_SHARED_ZIP_TEX', textures.values())
        self.assertIn(b'AC_CFG_TEX_BYTES', textures.values())
        self.assertNotIn(b'INERT_CANARY_TEXTURE_BYTES_12345', textures.values())

    def test_end_to_end_canary_proof(self) -> None:
        """Matches the acceptance-criteria proof check against outside canary files."""
        rel_ini = os.path.relpath(self.canary_ini, os.path.join(self.car_dir, 'extension'))
        rel_tex = os.path.relpath(self.canary_tex, os.path.join(self.car_dir, 'extension'))
        with open(os.path.join(self.car_dir, 'extension', 'ext_config.ini'), 'w', encoding='utf-8') as f:
            f.write(
                f'[INCLUDE: {self.canary_ini}, {rel_ini}, local_inc.ini]\n'
                f'[SHADER_REPLACEMENT_0]\n'
                f'MATERIALS = MAT_BODY\n'
                f'RESOURCE_0 = txDiffuse, {self.canary_tex}\n'
                f'RESOURCE_1 = txNormal, {rel_tex}\n'
                f'RESOURCE_2 = txDetail, local_tex.dds\n'
            )

        cfg = ac_ext_config.load_car_ext_config(self.car_dir)
        self.assertNotEqual(cfg.defaults.get('CANARY_KEY'), 'INERT_CANARY_INI_VALUE')
        self.assertEqual(cfg.defaults.get('LOCAL_KEY'), 'LOCAL_OK')

        textures: dict[str, bytes] = {}
        materials = [{'name': 'MAT_BODY', 'shader': 'ksPerPixel', 'maps': {}, 'props': {}}]
        ac_ext_config.apply_shader_replacements(
            cfg, self.car_dir, textures, materials, [], port_ac_car.extension_texture
        )
        self.assertNotIn(b'INERT_CANARY_TEXTURE_BYTES_12345', textures.values())
        self.assertIn(b'LOCAL_TEX_BYTES', textures.values())

        self.assertIsNone(port_ac_car.extension_texture(self.car_dir, f'{self.canary_zip}::secret.dds'))
        self.assertIsNone(ac_ext_config._find_ksanim(self.car_dir, self.canary_ksanim))


if __name__ == '__main__':
    unittest.main()
