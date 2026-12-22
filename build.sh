#!/bin/bash
# Build the patched W610 firmware into build/upload_join.img.
# usage: ./build.sh [test|clean]   (no argument = PC tests + firmware)
set -e
cd "$(dirname "$0")"
if [ "$1" = clean ]; then rm -rf build; exit; fi
mkdir -p build
cd build          # all outputs land here; the paths below are relative to it

CROSS=mipsel-linux-gnu-
S=../lib/sae U=../lib/micro-ecc H=../lib/hostap/src
CFLAGS="-Os -march=24kc -mno-abicalls -fno-pic -G0 -ffreestanding -fno-jump-tables -nostdlib -static -mabi=eabi -mgp32 -msoft-float"
DEFS="-DuECC_ENABLE_VLI_API=1 -DuECC_CONSTANT_TIME=1 -DuECC_SUPPORTS_secp160r1=0 -DuECC_SUPPORTS_secp192r1=0 -DuECC_SUPPORTS_secp224r1=0 -DuECC_SUPPORTS_secp256k1=0 -DuECC_WORD_SIZE=4"
FFLAGS="$CFLAGS $DEFS -fno-builtin -ffunction-sections -fdata-sections -fstack-usage -DuECC_POSIX=0 -U__linux__ -U__unix__ -U__unix -Uunix -I$S -I$U -I../src"
PEER="$H/common/sae.c $H/common/dragonfly.c $H/crypto/crypto_openssl.c $H/crypto/sha256-prf.c $H/utils/common.c $H/utils/wpabuf.c $H/utils/wpa_debug.c $H/utils/os_unix.c"

echo "== PC tests"
gcc -O1 -w $DEFS -DHOST -DCONFIG_SAE -DCONFIG_ECC -DCONFIG_SHA256 -I$H -I$H/utils -I$H/../wlantest -I$U -I$S -I../src \
    ../tests/test_join.c $H/../wlantest/ccmp.c $H/crypto/aes-ccm.c $S/sae.c $S/sha256.c $U/uECC.c $PEER -lcrypto -o test_join
./test_join
gcc -w -I../src ../tests/test_poll.c -o test_poll && ./test_poll
gcc -w -I../src ../tests/test_modbus.c -o test_modbus && ./test_modbus
gcc -w -I../src ../tests/test_beat.c -o test_beat && ./test_beat
gcc -Wall -I../src ../tests/test_jobs.c -o test_jobs && ./test_jobs
gcc -Wall -I../src ../tests/test_udpacl.c -o test_udpacl && ./test_udpacl
gcc -Wall -I../src ../tests/test_bin.c -o test_bin && ./test_bin
node ../tools/test/bin_jobs.js && node ../tools/test/jimg.js
[ "$1" = test ] && exit

echo "== flash code (SAE, 4-way handshake, protected frames)"
${CROSS}gcc $FFLAGS -Wl,--gc-sections -Wl,--build-id=none -Wl,-e,sae_send -T ../src/flash.ld \
    ../src/entry.S ../src/join.c ../src/init.c ../src/beat.c ../src/mem.c $S/sae.c $S/sha256.c $U/uECC.c -lgcc -o flash.elf
${CROSS}objcopy -O binary -j .text flash.elf flash.bin

echo "== Modbus block: flash 0x9c114000 (18432 bytes, web handlers + tables) and RAM area 0x802cd700 (hot code, heap moved up)"
for f in modbus_entry.S modbus.c uipage.c jobs_up.c disc.c conmon.c udpacl.c udpsock.c ram.c; do
    ${CROSS}gcc $CFLAGS -mlong-calls -ffunction-sections -fno-builtin -I../src -c ../src/$f -o mb_${f%.*}.o
done
${CROSS}gcc $CFLAGS -Wl,--build-id=none -Wl,-e,modbus_run -T ../src/modbus.ld mb_modbus_entry.o mb_modbus.o mb_uipage.o mb_jobs_up.o mb_disc.o mb_conmon.o mb_udpacl.o mb_udpsock.o mb_ram.o -lgcc -o modbus.elf
${CROSS}objcopy -O binary -j .text modbus.elf modbus.bin
${CROSS}objcopy -O binary -j .ram modbus.elf ram.bin

echo "== RAM code (poll thread and hook stubs)"
${CROSS}gcc $CFLAGS -I../src -Wl,--build-id=none -T ../src/poll.ld ../src/poll_join.c ../src/hooks.S -o poll_join.elf
${CROSS}objcopy -O binary poll_join.elf poll_join.bin

echo "== web UI (Rebus page + shim, one file)"
[ -d ../tools/build/ui/node_modules ] || (cd ../tools/build/ui && npm install --silent)
UIVER="USR-W610 v$(cat ../VERSION) $(date +%F)" node ../tools/build/ui/mkui.js usr_ui.html

echo "== patch stock firmware and check the image"
python3 -I ../tools/build/check_flash.py
python3 -I ../tools/build/patch_join.py
python3 -I ../tools/build/mkupload_join.py
sha256sum upload_join.img
cp upload_join.img wpa3_full_patch.img
