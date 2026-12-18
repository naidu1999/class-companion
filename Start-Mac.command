#!/bin/bash
cd "$(dirname "$0")" || exit 1

if [ ! -f "node_modules/electron/package.json" ] || [ ! -x "python/.venv/bin/python" ]; then
  echo "Class Companion is not installed yet."
  echo "Double-click Install-Mac.command first, then run this file again."
  echo
  read -r -p "Press Return to close this window..." _ || true
  exit 1
fi

npm start
status=$?
if [ "$status" -ne 0 ]; then
  echo
  echo "Class Companion closed with an error. Read the lines above for the reason."
  echo "See the Troubleshooting part of README.md if you need help."
  echo
  read -r -p "Press Return to close this window..." _ || true
fi
exit "$status"
