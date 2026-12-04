"""Bounded, one-shot client for the OpenCode TUI history companion."""
import hashlib
import json
import re
from pathlib import Path
import socket
import sys


def request(payload, directory=None):
    directory = Path(directory or Path.home() / '.cache/herdr-history')
    terminal = payload['terminal']
    if 'registration' in payload:
        name = payload['registration']
        if not re.fullmatch(r'[a-f0-9]{24}\.json', name):
            raise ValueError('Invalid history registration name')
        key = name[:-5]
    else:
        core = payload['core']
        key = hashlib.sha256(f'{core}\n{terminal}'.encode()).hexdigest()[:24]
    metadata = json.loads((directory / f'{key}.json').read_text())
    if metadata.get('protocol') != 1 or metadata.get('terminal') != terminal:
        raise ValueError('Invalid OpenCode history registration')
    expected = hashlib.sha256(f"{metadata.get('core')}\n{terminal}".encode()).hexdigest()[:24]
    if expected != key:
        raise ValueError('History registration identity does not match')
    endpoint = Path(metadata['socket'])
    if endpoint.parent != directory or not endpoint.name.startswith(key + '-'):
        raise ValueError('Invalid history socket')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(20)
        client.connect(str(endpoint))
        client.sendall((json.dumps(payload) + '\n').encode())
        data = bytearray()
        while b'\n' not in data:
            chunk = client.recv(65536)
            if not chunk:
                raise ValueError('OpenCode history connection closed')
            data.extend(chunk)
            if len(data) > 6 * 1024 * 1024:
                raise ValueError('History page is too large')
    return json.loads(data.split(b'\n', 1)[0])


if __name__ == '__main__':
    try:
        print(json.dumps(request(json.loads(sys.argv[1]))))
    except FileNotFoundError:
        print(json.dumps({'ok': False, 'error': 'OpenCode history is not connected. Load the companion plugin in this terminal.'}))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)}))
