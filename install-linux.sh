#!/bin/bash
set -u
cd "$(dirname "$0")" || exit 1

echo
echo "Class Companion - one-time setup"
echo "================================="
echo

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Install Node.js 22 LTS first, for example:"
  echo "  sudo apt install nodejs npm    (or use https://nodejs.org)"
  echo "Then run: bash install-linux.sh"
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node.js 22 or newer is needed. Your version is $(node --version)."
  echo "Install the current LTS from https://nodejs.org and run: bash install-linux.sh"
  exit 1
fi

PY=""
for candidate in python3.12 python3.11 python3.10 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    if "$candidate" -c 'import sys; raise SystemExit(0 if (3,10) <= sys.version_info[:2] <= (3,12) else 1)' >/dev/null 2>&1; then
      PY="$candidate"
      break
    fi
  fi
done
if [ -z "$PY" ]; then
  echo "Python 3.10, 3.11, or 3.12 is missing. On Ubuntu/Debian:"
  echo "  sudo apt install python3 python3-venv python3-pip"
  echo "Then run: bash install-linux.sh"
  exit 1
fi

echo "[1/4] Creating the local Python environment..."
if [ ! -x "python/.venv/bin/python" ]; then
  "$PY" -m venv "python/.venv" || {
    echo "Could not create the Python environment. On Ubuntu/Debian, install python3-venv:"
    echo "  sudo apt install python3-venv"
    echo "Then run: bash install-linux.sh"
    exit 1
  }
fi

echo "[2/4] Installing the speech-to-text components. This can take a few minutes..."
"python/.venv/bin/python" -m pip install --upgrade pip || exit 1
"python/.venv/bin/python" -m pip install -r "python/requirements.txt" || {
  echo "Could not install the speech-to-text components. Check your internet connection and try again."
  exit 1
}

echo "[3/4] Installing the desktop app..."
npm install --omit=dev --no-audit --no-fund || {
  echo "Could not install the desktop app. Check your internet connection and try again."
  exit 1
}

echo "[4/4] Downloading the desktop runtime. This can take a minute..."
node node_modules/electron/install.js || {
  echo "Could not download the desktop runtime. Check your internet connection and run: bash install-linux.sh"
  exit 1
}

echo
echo "Install complete. Start the app with:  bash start-linux.sh"
echo "The first class downloads the Whisper speech model once."
