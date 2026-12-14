# SAE (WPA3-Personal) client, step 1 (2026-12-14)
`sae.c` + `sha256.c` + micro-ecc: group 19, hunting-and-pecking, no libc. Not on the board yet.
- `make test`: interop with hostap's own `sae.c` (needs libssl-dev). Passed: 500 handshakes, 20 wrong passwords.
- `make size`: MIPS build, 14532 bytes (code + constants). Never executed on MIPS.
- Stack: worst path about 1.2 KB (estimate from -fstack-usage).
- Sources in `ext/` (not ours): git clone https://w1.fi/hostap.git, https://github.com/kmackay/micro-ecc (13d27b5).
Limits: no H2E, no anti-clogging token, arithmetic not constant time in the PWE loop.
Open: random source on the device, code space (needs to run from flash, see ../w610_xip), frame hooks, PMF.
