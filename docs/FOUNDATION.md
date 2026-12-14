# Foundation status (2026-12-13)

## Code in the reserved area is NOT reliable (task 1 and 2)
- In-place builds (v2-v5, image size same as stock) have not boot looped.
- Builds that pad the image to 0x802ed700 and raise the heap: some ran (boot test, upload_thread), others
  looped (w610_modbus, w610_step2, w610_split s2; s1 failed to show its version). Loops had ~8 s period,
  i.e. before the added code's delay had passed, and s2 booted once by hand but looped on another upload.
- Static check: BSS clear ends at 0x802cd6dc; no real firmware reference into 0x802cd6e0-0x802f0000 found
  besides the heap base (other lui/addiu matches were false positives).
- Hypothesis (unproven): the padding/heap change itself makes boot intermittently fail.

## Next test
`w610_found/upload_pad.img` = v5 + padding + raised heap + label stub, no added thread code. Upload, then run
`w610_poll/reboot_test.py` many times, plus power cycles. SPI restore must be ready.
If it loops: stop using the reserve; place code over unused stock functions instead.

Result 2026-12-13: `upload_pad.img` boot looped on its first boot (web upload; confirmed by the user). No added thread code in it, so padding + raised heap is enough to cause the loop (one trial). Do not use the reserve. Restore with `w610_modbus/restore.py --fast` in tmux, then web-upload v5.

## Reusing stock code (2026-12-14, `w610_space/`, not yet run on the board)
Keeps unpacked size equal to stock. The FTP upgrade and remote monitor threads are not needed for Rebus.
- Dead blocks: 0x8001a498-0x8001bc2c (6036 B) and 0x8001f508-0x8001fd28 (2080 B), 8116 B in total.
- `build.py` = v5 + those five threads not created + blocks filled with `break`. It checks that no static
  jump, branch, address or data word points into the blocks; the thread handles have no other users.
  Indirect calls computed at run time would not be caught, hence the `break` test.
- Modbus engine compiles to about 3 KB, so it fits.
- Pass: boots, web page and polling work, `reboot_test.py` many times plus power cycles.
  If it loops: SPI restore (`w610_modbus/restore.py`).
- Loses: the stock FTP self-upgrade and remote monitor features. Web upload is separate and stays.
