"""Agent discovery uses fake sockets/HOME; never reads the developer's shell files."""
import importlib.util
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'mods/workbench-branches/git_environment.py'
spec = importlib.util.spec_from_file_location('git_environment', SOURCE)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class GitEnvironment(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='wb-env-')
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.agent = socket.socket(socket.AF_UNIX)
        self.addCleanup(self.agent.close)
        self.sock = str(self.home / 'agent')
        self.agent.bind(self.sock)
        self.agent.listen(10)
        self.patch = patch.dict(os.environ, {'HOME': str(self.home), 'ZDOTDIR': str(self.home),
                                           'SSH_AUTH_SOCK': '', 'SHELL': '/bin/zsh'}, clear=True)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def test_socket_must_be_owned_live_and_absolute(self):
        self.assertTrue(helper.valid_socket(self.sock))
        self.assertFalse(helper.valid_socket('agent'))
        self.assertFalse(helper.valid_socket(str(self.home)))
        self.assertFalse(helper.valid_socket(str(self.home / 'missing')))
        with patch.object(helper.os, 'getuid', return_value=-1):
            self.assertFalse(helper.valid_socket(self.sock))

    def test_working_inherited_agent_is_not_replaced(self):
        os.environ['SSH_AUTH_SOCK'] = self.sock
        with patch.object(helper, 'agent_has_keys', return_value=True), patch.object(helper, 'shell_socket') as shell:
            self.assertEqual(helper.resolve(), {'socket': self.sock, 'warning': None})
            shell.assert_not_called()

    def test_noisy_shell_returns_only_agent_socket(self):
        (self.home / '.zshrc').write_text('print "startup noise"\nexport SECRET_TEST=never-return-this\n'
                                        + 'export SSH_AUTH_SOCK=' + repr(self.sock) + '\n')
        with patch.object(helper, 'agent_has_keys', return_value=False):
            result = helper.resolve()
        self.assertEqual(result, {'socket': self.sock, 'warning': None})
        self.assertNotIn('SECRET_TEST', str(result))

    def test_failure_preserves_inherited_environment(self):
        for reason in ('timeout', 'unsupported shell'):
            with patch.object(helper, 'agent_has_keys', return_value=False), \
                 patch.object(helper, 'shell_socket', side_effect=ValueError(reason)):
                result = helper.resolve()
            self.assertIsNone(result['socket'])
            self.assertIn('inherited', result['warning'])

    def test_unavailable_discovered_socket_is_rejected(self):
        with patch.object(helper, 'agent_has_keys', return_value=False), \
             patch.object(helper, 'shell_socket', return_value=str(self.home / 'missing')):
            self.assertIsNone(helper.resolve()['socket'])

    def test_shell_timeout_and_unsupported_shell_are_bounded(self):
        (self.home / '.zshrc').write_text('/bin/sleep 20\n')
        with self.assertRaisesRegex(ValueError, 'timed out'):
            helper.shell_socket('/bin/zsh', timeout=0.1)
        with self.assertRaisesRegex(ValueError, 'Unsupported'):
            helper.shell_socket('/unknown/shell')


if __name__ == '__main__':
    unittest.main()
