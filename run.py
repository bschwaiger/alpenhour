#!/usr/bin/env python3
"""Fetch current data and open Alpenhour in your browser.

Usage: python3 run.py
"""
import functools
import http.server
import subprocess
import sys
import venv
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PYTHON = ROOT / ".venv" / "bin" / "python"
PORT = 8765


def main():
    if sys.version_info < (3, 10):
        sys.exit("Alpenhour needs Python 3.10 or newer.")
    if not PYTHON.exists():
        print("First run: installing three packages into .venv")
        venv.create(ROOT / ".venv", with_pip=True)
    subprocess.check_call([PYTHON, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                           "-r", ROOT / "requirements.txt"])
    print("Fetching weather and road data (about 400 MB)")
    subprocess.check_call([PYTHON, ROOT / "tools" / "update.py"])
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT / "app")
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler) as server:
        url = f"http://127.0.0.1:{PORT}/"
        print(f"Alpenhour is at {url} (Ctrl+C to stop)")
        webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
