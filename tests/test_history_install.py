import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('history_install', ROOT / 'scripts/install-opencode-history.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class HistoryInstallTests(unittest.TestCase):
    def test_install_is_repeatable_and_preserves_cli_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'config/opencode/cli.json'
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps({'theme':{'name':'mine'},'plugins':['other-plugin']}))
            with patch.object(Path, 'home', return_value=root):
                destination = installer.install(root / 'config', root / 'app')
                first = config.read_text()
                installer.install(root / 'config', root / 'app')
            self.assertEqual(config.read_text(),first)
            self.assertEqual(json.loads(first)['theme'],{'name':'mine'})
            self.assertEqual(json.loads(first)['plugins'],['other-plugin',str(destination)])
            self.assertTrue((destination / 'tui.js').exists())
            self.assertEqual(json.loads(config.with_name('cli.json.before-workbench-history').read_text())['plugins'],['other-plugin'])

    def test_invalid_config_is_left_intact(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            config=root / 'config/opencode/cli.json'
            config.parent.mkdir(parents=True)
            config.write_text('{broken')
            with self.assertRaises(ValueError):
                installer.install(root / 'config',root / 'app')
            self.assertEqual(config.read_text(),'{broken')
            self.assertFalse((root / 'app').exists())
