#!/bin/bash
# Boot a W610 firmware image in the emulator. ./run.sh -h for options.
D="$(dirname "$(readlink -f "$0")")"
[ -x "$D"/work/build/qemu-system-mipsel ] || { echo "not built yet: run ./install.sh first"; exit 1; }
exec "$D/work/venv/bin/python" -I "$D/run.py" "$@"
