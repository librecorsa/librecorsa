"""Unit tests for driver3d.ini path validation and confinement in scripts/cars/ac_driver.py."""
import os
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ac_driver  # noqa: E402
import port_ac_car as pac  # noqa: E402


def _assert_setup_confined(testcase, setup, drivers_dir, anim_dir, car_dir):
    if setup is None:
        return
    real_drivers = os.path.realpath(drivers_dir)
    real_anim = os.path.realpath(anim_dir)
    real_car = os.path.realpath(car_dir)
    testcase.assertEqual(os.path.commonpath([os.path.realpath(setup['kn5']), real_drivers]), real_drivers)
    if setup.get('lod'):
        testcase.assertEqual(os.path.commonpath([os.path.realpath(setup['lod']), real_drivers]), real_drivers)
    if setup.get('steer'):
        testcase.assertEqual(os.path.commonpath([os.path.realpath(setup['steer']), real_anim]), real_anim)
    if setup.get('knh'):
        testcase.assertEqual(os.path.commonpath([os.path.realpath(setup['knh']), real_car]), real_car)
    if setup.get('shift_up'):
        testcase.assertEqual(os.path.commonpath([os.path.realpath(setup['shift_up']), real_anim]), real_anim)
    if setup.get('shift_dw'):
        testcase.assertEqual(os.path.commonpath([os.path.realpath(setup['shift_dw']), real_anim]), real_anim)


class SafeChildPathTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = os.path.join(self.tmp.name, 'base')
        self.outside = os.path.join(self.tmp.name, 'outside')
        os.makedirs(self.base)
        os.makedirs(self.outside)
        self.valid_file = os.path.join(self.base, 'driver_80.kn5')
        with open(self.valid_file, 'wb') as f:
            f.write(b'ok')
        self.outside_file = os.path.join(self.outside, 'secret.kn5')
        with open(self.outside_file, 'wb') as f:
            f.write(b'secret')

    def tearDown(self):
        self.tmp.cleanup()

    def test_accepts_plain_child_filename(self):
        got = ac_driver._safe_child_path(self.base, 'driver_80.kn5')
        self.assertEqual(got, os.path.realpath(self.valid_file))

    def test_rejects_invalid_and_traversal_names(self):
        bad = [
            '',
            None,
            '.',
            '..',
            '/etc/passwd',
            self.outside_file,
            '../outside/secret.kn5',
            '..\\outside\\secret.kn5',
            'sub/driver.kn5',
            'sub\\driver.kn5',
            'C:driver.kn5',
            'C:\\Windows\\win.ini',
            'driver\x00.kn5',
        ]
        for name in bad:
            with self.subTest(name=name):
                self.assertIsNone(ac_driver._safe_child_path(self.base, name))

    def test_rejects_symlinks_escaping_base_or_pointing_to_base(self):
        escape_link = os.path.join(self.base, 'escape.kn5')
        os.symlink(self.outside_file, escape_link)
        self.assertIsNone(ac_driver._safe_child_path(self.base, 'escape.kn5'))

        self_link = os.path.join(self.base, 'self_dir')
        os.symlink(self.base, self_link)
        self.assertIsNone(ac_driver._safe_child_path(self.base, 'self_dir'))


class DriverSetupConfinementTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.outside_dir = os.path.join(self.root, 'outside')
        self.content_dir = os.path.join(self.root, 'ac', 'content')
        self.drivers_dir = os.path.join(self.content_dir, 'driver')
        self.car_dir = os.path.join(self.content_dir, 'cars', 'test_car')
        self.anim_dir = os.path.join(self.car_dir, 'animations')
        os.makedirs(self.outside_dir)
        os.makedirs(self.drivers_dir)
        os.makedirs(self.anim_dir)

        self.canary_driver = os.path.join(self.outside_dir, 'canary_driver.kn5')
        self.canary_lod = os.path.join(self.outside_dir, 'canary_driver_B.kn5')
        self.canary_steer = os.path.join(self.outside_dir, 'canary_steer.txt')
        self.canary_knh = os.path.join(self.outside_dir, 'canary.knh')
        self.canary_shift = os.path.join(self.outside_dir, 'canary_shift.ksanim')
        for p in (self.canary_driver, self.canary_lod, self.canary_steer, self.canary_knh, self.canary_shift):
            with open(p, 'wb') as f:
                f.write(b'CANARY')

    def tearDown(self):
        self.tmp.cleanup()

    def _install_driver(self, name='driver', with_lod=False):
        path = os.path.join(self.drivers_dir, f'{name}.kn5')
        with open(path, 'wb') as f:
            f.write(b'DRIVER')
        if with_lod:
            with open(os.path.join(self.drivers_dir, f'{name}_B.kn5'), 'wb') as f:
                f.write(b'LOD')
        return path

    def _run_add_driver_recording_opens(self, data):
        opened = []
        real_open = open

        def spy_open(file, *args, **kwargs):
            if isinstance(file, (str, bytes, os.PathLike)):
                opened.append(os.path.realpath(os.fspath(file)))
            return real_open(file, *args, **kwargs)

        def fake_read_kn5(path):
            opened.append(os.path.realpath(path))
            return {}, [], []

        with mock.patch('builtins.open', side_effect=spy_open), mock.patch.object(pac, 'read_kn5', side_effect=fake_read_kn5):
            ac_driver.add_driver(pac, None, None, self.car_dir, data, np.zeros(3), np.eye(4), None)

        real_outside = os.path.realpath(self.outside_dir)
        escaped = [p for p in opened if os.path.commonpath([p, real_outside]) == real_outside]
        self.assertEqual(escaped, [], f'Opened files in outside_dir: {escaped}')

    def test_traversal_absolute_relative_and_backslash_without_stand_in(self):
        cases = [
            ('absolute', f'{self.outside_dir}/canary_driver', f'{self.outside_dir}/canary_steer.txt'),
            ('relative', '../../../outside/canary_driver', '../../../../../outside/canary_steer.txt'),
            ('backslash', '..\\..\\..\\outside\\canary_driver', '..\\..\\..\\..\\outside\\canary_steer.txt'),
        ]
        for label, model_name, steer_name in cases:
            with self.subTest(case=label):
                data = {
                    'driver3d.ini': f'[MODEL]\nNAME={model_name}\n[STEER_ANIMATION]\nNAME={steer_name}\n'
                }
                setup = ac_driver.driver_setup(pac, self.car_dir, data, quiet=True)
                self.assertIsNone(setup)
                _assert_setup_confined(self, setup, self.drivers_dir, self.anim_dir, self.car_dir)
                self._run_add_driver_recording_opens(data)

    def test_traversal_falls_back_to_stand_in_and_skips_invalid_steer(self):
        self._install_driver('driver')
        cases = [
            ('absolute', f'{self.outside_dir}/canary_driver', f'{self.outside_dir}/canary_steer.txt'),
            ('relative', '../../../outside/canary_driver', '../../../../../outside/canary_steer.txt'),
            ('backslash', '..\\..\\..\\outside\\canary_driver', '..\\..\\..\\..\\outside\\canary_steer.txt'),
        ]
        for label, model_name, steer_name in cases:
            with self.subTest(case=label):
                data = {
                    'driver3d.ini': f'[MODEL]\nNAME={model_name}\n[STEER_ANIMATION]\nNAME={steer_name}\n'
                }
                setup = ac_driver.driver_setup(pac, self.car_dir, data, quiet=True)
                self.assertIsNotNone(setup)
                self.assertEqual(setup['name'], 'driver')
                self.assertIsNone(setup['steer'])
                _assert_setup_confined(self, setup, self.drivers_dir, self.anim_dir, self.car_dir)
                self._run_add_driver_recording_opens(data)

    def test_symlinks_escaping_driver_and_car_dirs_are_rejected(self):
        self._install_driver('driver_80')
        os.symlink(self.canary_driver, os.path.join(self.drivers_dir, 'evil_driver.kn5'))
        os.symlink(self.canary_lod, os.path.join(self.drivers_dir, 'driver_80_B.kn5'))
        os.symlink(self.canary_steer, os.path.join(self.anim_dir, 'evil_steer.ksanim'))
        os.symlink(self.canary_knh, os.path.join(self.car_dir, 'driver_base_pos.knh'))
        os.symlink(self.canary_shift, os.path.join(self.anim_dir, 'shift_up.ksanim'))
        os.symlink(self.canary_shift, os.path.join(self.anim_dir, 'shift_dw.ksanim'))

        # Symlinked model escapes content/driver -> rejected (no Kunos stand-in installed, so None)
        evil_data = {'driver3d.ini': '[MODEL]\nNAME=evil_driver\n[STEER_ANIMATION]\nNAME=evil_steer.ksanim\n'}
        self.assertIsNone(ac_driver.driver_setup(pac, self.car_dir, evil_data, quiet=True))
        self._run_add_driver_recording_opens(evil_data)

        # Legitimate model with symlinked LOD, steer, knh, shift animations -> all escaping paths become None
        mixed_data = {
            'driver3d.ini': (
                '[MODEL]\nNAME=driver_80\n'
                '[STEER_ANIMATION]\nNAME=evil_steer.ksanim\n'
                '[SHIFT_ANIMATION]\nBLEND_TIME=100\n'
            )
        }
        setup = ac_driver.driver_setup(pac, self.car_dir, mixed_data, quiet=True)
        self.assertIsNotNone(setup)
        self.assertEqual(setup['name'], 'driver_80')
        self.assertIsNone(setup['lod'])
        self.assertIsNone(setup['steer'])
        self.assertIsNone(setup['knh'])
        self.assertIsNone(setup['shift_up'])
        self.assertIsNone(setup['shift_dw'])
        _assert_setup_confined(self, setup, self.drivers_dir, self.anim_dir, self.car_dir)
        self._run_add_driver_recording_opens(mixed_data)

    def test_symlinked_stand_in_driver_is_rejected(self):
        os.symlink(self.canary_driver, os.path.join(self.drivers_dir, 'driver.kn5'))
        data = {'driver3d.ini': '[MODEL]\nNAME=missing_mod_driver\n'}
        setup = ac_driver.driver_setup(pac, self.car_dir, data, quiet=True)
        self.assertIsNone(setup)

    def test_symlinked_animations_dir_is_rejected(self):
        self._install_driver('driver_80')
        os.rmdir(self.anim_dir)
        os.symlink(self.outside_dir, self.anim_dir)
        data = {'driver3d.ini': '[MODEL]\nNAME=driver_80\n[STEER_ANIMATION]\nNAME=canary_steer.txt\n'}
        setup = ac_driver.driver_setup(pac, self.car_dir, data, quiet=True)
        self.assertIsNotNone(setup)
        self.assertIsNone(setup['steer'])
        self.assertIsNone(setup['shift_up'])
        self.assertIsNone(setup['shift_dw'])
        self._run_add_driver_recording_opens(data)

    def test_empty_steer_animation_name_does_not_raise_type_error(self):
        self._install_driver('driver_80')
        data = {'driver3d.ini': '[MODEL]\nNAME=driver_80\n[STEER_ANIMATION]\nNAME=\n'}
        setup = ac_driver.driver_setup(pac, self.car_dir, data, quiet=True)
        self.assertIsNotNone(setup)
        self.assertIsNone(setup['steer'])
        self._run_add_driver_recording_opens(data)

    def test_legitimate_driver_and_animations_work_unchanged(self):
        self._install_driver('driver_80', with_lod=True)
        steer_path = os.path.join(self.anim_dir, 'steer.ksanim')
        with open(steer_path, 'wb') as f:
            f.write(b'STEER')
        data = {'driver3d.ini': '[MODEL]\nNAME=driver_80\n[STEER_ANIMATION]\nNAME=steer.ksanim\n'}
        setup = ac_driver.driver_setup(pac, self.car_dir, data, quiet=True)
        self.assertIsNotNone(setup)
        self.assertEqual(setup['name'], 'driver_80')
        self.assertEqual(setup['kn5'], os.path.realpath(os.path.join(self.drivers_dir, 'driver_80.kn5')))
        self.assertEqual(setup['lod'], os.path.realpath(os.path.join(self.drivers_dir, 'driver_80_B.kn5')))
        self.assertEqual(setup['steer'], os.path.realpath(steer_path))
        _assert_setup_confined(self, setup, self.drivers_dir, self.anim_dir, self.car_dir)


if __name__ == '__main__':
    unittest.main()
