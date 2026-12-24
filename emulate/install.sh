#!/bin/bash
# Build the W610 emulator (QEMU + board/w610.c) into emulate/work. No sudo, nothing installed system-wide.
# usage: ./install.sh          build (run it again after editing board/w610.c: only that file is recompiled)
#        ./install.sh clean    remove emulate/work
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
V=9.2.4
SHA=f3cc1c4eabfdb288218ac3e33763dbe9e276d8bc890b867a2335d58de2ddd39a
if [ "${1:-}" = clean ]; then rm -rf work; exit; fi

for t in gcc make pkg-config python3 curl git xz; do
    command -v $t >/dev/null || { echo "missing: $t   ->  sudo apt install build-essential pkg-config python3-venv curl git xz-utils"; exit 1; }
done
pkg-config --exists glib-2.0 zlib || { echo "missing headers  ->  sudo apt install libglib2.0-dev zlib1g-dev"; exit 1; }

mkdir -p work; cd work
S=qemu-$V
if [ ! -f $S/.unpacked ]; then
    [ -f $S.tar.xz ] || { echo "== download QEMU $V (129 MB)"; curl -fL --progress-bar -o $S.tar.xz.part https://download.qemu.org/$S.tar.xz; mv $S.tar.xz.part $S.tar.xz; }
    echo "$SHA  $S.tar.xz" | sha256sum -c -
    echo "== unpack"
    rm -rf $S build
    xz -T0 -dc $S.tar.xz | tar xf - --exclude="$S/roms/*/*"
    touch $S/.unpacked
fi
[ -x venv/bin/ninja ] || python3 -m venv venv
venv/bin/python -c 'import cryptography' 2>/dev/null && [ -x venv/bin/ninja ] || venv/bin/pip install -q ninja cryptography
export PATH="$PWD/venv/bin:$PATH"

# add our board to the source tree
cmp -s ../board/w610.c $S/hw/mips/w610.c || cp ../board/w610.c $S/hw/mips/w610.c
grep -q '^config W610' $S/hw/mips/Kconfig || {
    printf '\nconfig W610\n    bool\n    depends on MIPS\n    select SERIAL_MM\n' >> $S/hw/mips/Kconfig
    sed -i "/^hw_arch/i mips_ss.add(when: 'CONFIG_W610', if_true: files('w610.c'))" $S/hw/mips/meson.build
    echo 'CONFIG_W610=y' >> $S/configs/devices/mipsel-softmmu/default.mak
}
if [ ! -f build/build.ninja ]; then
    echo "== configure"
    rm -rf build; mkdir build
    (cd build && ../$S/configure --target-list=mipsel-softmmu --without-default-features --without-default-devices \
        --enable-tcg --enable-slirp --enable-download --disable-docs --disable-werror --disable-tools > configure.log 2>&1) \
        || { tail -20 build/configure.log; exit 1; }
fi
echo "== compile"
J=$(( $(nproc) > 2 ? $(nproc) - 2 : 1 ))
nice venv/bin/ninja -C build -j$J qemu-system-mipsel > build/ninja.log 2>&1 || { grep -A15 -E "FAILED|error:" build/ninja.log | head -60; exit 1; }
rm -f $S.tar.xz
build/qemu-system-mipsel -M help | grep w610
echo "OK. Start it with: ./run.sh"
