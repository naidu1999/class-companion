#!/bin/bash
cd "$(dirname "$0")" || exit 1

if [ ! -f "node_modules/electron/package.json" ] || [ ! -x "python/.venv/bin/python" ]; then
  echo "Class Companion is not installed yet. Run: bash install-linux.sh"
  exit 1
fi

# If Electron fails with a sandbox error on a Linux desktop, try:
#   bash start-linux.sh --no-sandbox
if [ "${1:-}" = "--no-sandbox" ]; then
  echo "Starting without the Chromium sandbox. Use this only if the normal start fails."
  npm start -- --no-sandbox
else
  npm start
fi
