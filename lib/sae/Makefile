H = ext/hostap/src
U = ext/micro-ecc
DEFS = -DuECC_ENABLE_VLI_API=1 -DuECC_CONSTANT_TIME=1 -DuECC_SUPPORTS_secp160r1=0 -DuECC_SUPPORTS_secp192r1=0 \
       -DuECC_SUPPORTS_secp224r1=0 -DuECC_SUPPORTS_secp256k1=0 -DuECC_WORD_SIZE=4
PEER = $(H)/common/sae.c $(H)/common/dragonfly.c $(H)/crypto/crypto_openssl.c $(H)/crypto/sha256-prf.c \
       $(H)/utils/common.c $(H)/utils/wpabuf.c $(H)/utils/wpa_debug.c $(H)/utils/os_unix.c
MIPS = mipsel-linux-gnu-
MFLAGS = -Os -march=24kc -mabi=eabi -mgp32 -msoft-float -mno-abicalls -fno-pic -G0 -ffreestanding \
         -fno-jump-tables -fno-builtin -ffunction-sections -fdata-sections -DuECC_POSIX=0 -U__linux__ -U__unix__ -U__unix -Uunix

test: sae.c sha256.c test_host.c
	gcc -O2 -w $(DEFS) -DCONFIG_SAE -DCONFIG_ECC -DCONFIG_SHA256 -I$(H) -I$(H)/utils -I$(U) -I. test_host.c sae.c sha256.c \
	    $(U)/uECC.c $(PEER) -lcrypto -o test_host && ./test_host

size: sae.c sha256.c mem.c
	$(MIPS)gcc $(MFLAGS) $(DEFS) -I$(U) -nostdlib -static -Wl,--gc-sections -Wl,--build-id=none \
	    -Wl,-e,entry -T mips.ld sae.c sha256.c mem.c $(U)/uECC.c -lgcc -o sae_mips.elf
	$(MIPS)size -A sae_mips.elf
