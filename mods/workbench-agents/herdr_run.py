#!/usr/bin/env python3
"""herdr-run entry point (linked into ~/.local/bin). See herdr_services/cli.py."""
import os
import sys

# Installed under Herdr's app folder: keep it free of __pycache__.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from herdr_services.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
