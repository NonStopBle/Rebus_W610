# Firmware skill: how to patch the USR-W610 firmware (hand-off guide)

This is the "how we do it" document. It explains every technique used in this project, why it
works, how to repeat it, which mistakes cost us days, and how to get the board back when a patch
goes wrong. Someone who has never seen the project (or a future version of us who forgot
everything) should be able to read this top to bottom and then add a patch safely.

Other documents answer other questions:

| Document | Answers |
|---|---|
| `README.md` | What the project is, install, results |
| `docs/WPA3.md` | Dated log of every experiment, address and measurement (the "lab notebook") |
| `docs/NOTES.md`, `docs/FOUNDATION.md`, `docs/POLL_V3.md` | Early analysis, the boot-loop investigation, polling results |
| `docs/TASKS.md` | What is done and what is open |
| **this file** | **The method.** How to analyse, patch, build, upload, test and recover |

Everything here was learned on one board (USR-W610, stock firmware 7.03T). Addresses are valid
for that firmware only. Statements marked *(not proven)* are explanations we believe but did not
prove. Statements without a mark were observed on the board or are read directly from code.

---------------------------------------------------------------------------------------------

## 0. The rules, in one page

Read these first. Every one of them is a scar.

1. **Back up the whole flash over SPI before anything else**, and trust a dump only when two reads
   are byte-identical. `dumps/backup_good.bin` is the master copy. The build patches *this file*,
   so never overwrite it. (`dumps/bak1.bin` is a known bad read.)
2. **The image's own unpacker must have its limits patched, and the unpacker simulation must pass.**
   The stub at the start of the uImage data has the stock compressed stream end built in; a longer
   stream is cut off and corrupted (that was every early boot loop, not the unpacked size).
   `tools/build/loader.py` moves the limits to the real image end and `simulate()` replays the unpacker
   on the PC; `patch_join.py` and `mkupload_join.py` assert it. The unpacked image may grow, up to
   0x80400000 (asserted). Old rule, now retired: "unpacked size equal to stock" (section 9.4).
3. **The uploaded image must stay under `0xCE000` bytes** (web upload limit). The build asserts it.
4. **Our big code does not live in RAM.** It sits after the compressed firmware and runs straight
   from flash (execute in place, "XIP"). Only about 1.1 KB of hooks/stubs live in RAM, over the old
   heartbeat function. Planned (task 7, built, not yet flashed): hot Modbus code moves to a 128 KB
   RAM area at 0x802CD700 above the stock BSS (section 9.5); setup code, web handlers and tables stay in flash.
5. **Code running from flash must not run while flash is being written.** Upload firmware or save
   settings with the Wi-Fi network the board uses *off* (or the board set to WPA2PSK), so none of
   our hooks execute during the write.
6. **Flash code has no writable data.** No `.data`, no `.bss`, no globals you write to. State goes
   in a heap block or in the small `struct ram` at `0x8001a470`. `check_flash.py` checks this.
7. **Never use the U-Boot upload form.** Only `update_firmware.html`. The stock page does no CRC or
   signature check, so a wrong file is written as is.
8. **Change one thing, then restart-test it** (at least 10 software restarts, and a real power
   cycle). Never combine two untested changes. When a build loops you must know which change did it.
9. **Run every flash/SPI operation inside `tmux`**, tee to a log, and tell the user the
   `tmux attach -t <name>` command. (User's standing instruction.)
10. **Do not move bytes the web server writes into.** The server inserts values at fixed byte
    offsets in the unpacked pages (for example `var slanV="" ` gets `en`). Edit pages only with
    length-preserving changes.
11. **Test WPA3 against the ESP32 access point, never by switching the PC's Wi-Fi.** The PC must stay
    on its normal network (it also carries the session). All checks are done by the ESP32 or over
    the board's wired port. (User's standing instruction, 2026-12-15.)
12. **Every new build must be checked against the boot-loop history** (section 9) and keep SPI
    recovery ready (section 10).
13. **Write down failures too.** Most rules above came from failed attempts.

---------------------------------------------------------------------------------------------

## 1. The hardware and how you reach it

| Item | Value |
|---|---|
| CPU | MIPS32 little-endian (24Kc class), eCos RTOS. Probably MediaTek MT7628 family (guessed from GPIO register addresses; not confirmed by a marking) |
| Flash | 2 MB SPI NOR, `GD25Q16(B)` |
| Wired side | Web page `http://192.168.2.100/`, login `admin`/`admin`, telnet 23, serial data on TCP 8899 |
| Data UART | 57600 baud on the board's serial pins (`/dev/ttyUSB0` on the dev PC, a Prolific adapter) |
| Debug console | There is **no** serial boot console we could reach. Debugging channels are listed in section 8 |

### 1.1 Flash map (never write outside fwA)

| Range | Name | Rule |
|---|---|---|
| `0x000000-0x02ffff` | uboot | Never write. `0x25000-0x25fff` inside it holds the web settings and changes in normal use, so exclude it when comparing dumps |
| `0x030000-0x03ffff` | env | Leave |
| `0x040000-0x04ffff` | factory | Never write (calibration, MAC) |
| `0x050000-0x14ffff` | **fwA** | **The only region we write** |
| `0x150000-0x1fffff` | fwB | Not touched. The bootloader seems to have dual-image logic (`Image1Try` counter) that we never understood; we only ever use A |

`tools/spi/layout.txt` is the flashrom layout file with these names.

### 1.2 SPI programmer (the recovery path)

An ESP32 DevKit running the `serprog` firmware (`tools/spi/esp32_programmer`, PlatformIO env
`serprog`) acts as a flash programmer for `flashrom`.

| ESP32 pin | Flash signal |
|---|---|
| GPIO18 | SCK |
| GPIO19 | MISO |
| GPIO23 | MOSI |
| GPIO5 | CS |
| GND | GND |

The flash is soldered on the Wi-Fi module; the pads are on the module's underside (README fig. 5).
Power the board normally while reading; keep wires short.

```sh
P=serprog:dev=/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0:921600,spispeed=500k
flashrom -p $P -c 'GD25Q16(B)' -r dumps/read1.bin
flashrom -p $P -c 'GD25Q16(B)' -r dumps/read2.bin
cmp dumps/read1.bin dumps/read2.bin && cp dumps/read1.bin dumps/backup_good.bin
```

Hard-won details:

* **Use 500 kHz.** One read at 1 MHz returned 73 000 wrong bytes. `restore.py --fast` uses 1 MHz
  but demands three identical reads, then retries slowly.
* With the programmer wires attached, post-write reads sometimes disagree (the board loads the bus).
  Remove the wires (or just the programmer's power) and compare again before declaring failure.
* Write only the region you mean: `-l tools/spi/layout.txt -i fwA -N -w image`. Never write `uboot`
  or `factory`.
* This board's serial adapters appear as `ttyUSB0` (Prolific, board data UART) and `ttyUSB1`
  (CP2102, ESP32). Use `/dev/serial/by-id/...` for the programmer so the names cannot swap.
* A flashrom write can stall on a block. `tools/spi/restore.py` erases/writes fwA block by block
  (16 blocks of 64 KB), retries each at 500 kHz, and re-reads to compare.

### 1.3 Live access without flashing

* **Telnet** (`telnet 192.168.2.100`, `admin`/`admin`) prints the driver's debug output. The `os`
  menu has `reg r <hex>` and `reg w <hex> <val>`, which only reach the `0xB0xxxxxx` register window,
  not RAM. GPIO38 toggles with `reg w B0000634 40` (set) and `reg w B0000644 40` (clear).
* **Reading flash through memory:** the flash is mapped, flash offset `X` reads at `0xBC000000+X`
  (uncached). `reg r BC050000` returns the first uImage word. This is how we proved the flash
  alias exists.
* **Web setting writes** via `do_cmd.html` (section 7.6).

---------------------------------------------------------------------------------------------

## 2. The firmware container

fwA lives at flash `0x50000`, region size `0x100000`.

```
0x50000  uImage header (64 bytes)
         [12:16] data size (big endian)     [4:8] header CRC32     [24:28] data CRC32
0x50040  9280-byte unpacker stub (stock except 15 limit fields; build checks it, section 9.4)
         then LZMA "alone" stream (props 0x5d, dict 8 MB, lc3 lp0 pb2) -> unpacked firmware
         then (our addition) 0xFF padding up to the flash code, then our flash code
```

* Unpack: `tools/analyse/unpack.py DIR` writes `DIR/fw.raw` (the unpacked firmware, 2352640 bytes) and
  `DIR/pages/` (every LZMA-compressed web page found inside it).
* **Address rule:** runtime address = offset in `fw.raw` + `0x80000400`. The firmware loads at
  `0x80000400` and runs in kseg0 (cached). `gp = 0x802469f0`.
* Header rule when you repack: set size, set data CRC32, zero the header CRC field, CRC the header,
  store it back. `mkupload_join.py` and `patch_join.py` do this and verify by unpacking again.
* LZMA rule: the stream must keep the original properties byte (`0x5d`), and the uncompressed
  length field (bytes 5..12) must be rewritten to the real size.
* Web upload (`update_firmware.html`, handler `0x80012f98`, field `files`): length `< 0xce000`; word
  at image offset 64 must be the expected jump; `image[136:156]` must equal an ID at `0x80216260`
  (so the loader stub must be unchanged). No CRC/signature check was seen before writing.

### 2.1 Where our image uses the space

| Part | Where |
|---|---|
| RAM hooks + poll thread | `0x8001a00c-0x8001a498` (the replaced heartbeat function, max 1124 bytes, build prints "1124 of 1164") |
| Flash code ("flash.bin") | flash `0x118800` (run it at `0x9c118800`, cached alias) |
| Flash code limit | `0xce000 - 0xc8800 = 0x5800` bytes minus 64 header = `22464`. Current size is printed by `check_flash.py` (22172 on 2026-12-15, 292 bytes spare) |
| Compressed firmware limit | must end before `0xc8800 - 64` (`AT` in `patch_join.py`; the build prints "free before flash code") |

Space is the scarcest resource. The build gains compressed space by blanking comments in web pages
(length-preserving, section 7.5).

---------------------------------------------------------------------------------------------

## 3. Reverse-engineering workflow

### 3.1 Tools

```sh
python3 tools/analyse/unpack.py /tmp/w610           # fw.raw and pages/
cd /tmp/w610
python3 -i /path/to/tools/analyse/d.py              # loads xref.py, gives dis(a, b)
>>> dis(0x800a3acc, 0x800a3b40)                     # disassembly with string-reference notes
```

* `xref.py` scans `fw.raw` for `lui`+`addiu/ori` pairs (data/string references, table `refs`) and `jal`
  targets (table `calls`). `refs[addr]` = places that build that address; `calls[fn]` = callers.
* `d.py` wraps `mipsel-linux-gnu-objdump -D -b binary -mmips -EL --adjust-vma=0x80000400` and adds the
  string a `lui/addiu` pair points to.
* Quick one-off: `mipsel-linux-gnu-objdump -D -b binary -mmips -EL --adjust-vma=0x80000400 --start-address=A --stop-address=B fw.raw`.

### 3.2 How we find things (recipes that worked)

1. **Start from strings.** Debug strings like `"APCLI AUTH - MlmeAuthReqAction() sanity check failed"`
   or `"Pairwise key expansion"` name the function and its purpose. `refs[string_va]` lists the code
   that prints/uses it. The function that references the string is your anchor.
2. **Walk callers.** `calls[fn]` lists every `jal fn`. Registration tables (handlers stored as
   `lui a3,hi; addiu a3,a3,lo` before a call) show which function is called through a pointer.
3. **Read both sides of an interface.** For a function you want to call, read two stock callers
   to learn the argument meaning. Example: `0x801294b8(pAd, &ptr, size)` looked like Ralink's
   `MlmeAllocateMemory` (fixed size). Reading it showed it ends in `0x80152730(size, 94, 1)`, a
   size-aware allocator, so asking for 8 KB is fine. We nearly "fixed" a non-bug.
4. **Calling convention is EABI** (`-mabi=eabi`): arguments 1-4 in `a0-a3`, arguments 5-8 in
   `t0-t3`, more on the stack. This differs from the usual O32 where args 5+ go on the stack. If a
   call from your C code seems to pass garbage in argument 5+, check you built with EABI.
5. **MIPS details that bite when patching:** the instruction after a branch/jump (delay slot)
   always executes; `jal` clobbers `ra`; a `jr $t9` stub must not disturb `a0-a3`, `sp`, `ra` or
   whatever the stock code expects live; `lui`/`ori` pairs build 32-bit addresses; `0x9c...` is the
   cached alias of flash, `0xbc...` the uncached one.
6. **Struct offsets are found by use.** The Wi-Fi driver's big structure is `pAd`. Per client
   interface `i` (stride `0x558a8`) the fields we use are in `join.c`:
   state `pAd+0x688e8`, timer `+0x687d8`, passphrase `+0x68910`, its length `+0x68974`, PMK `+0x68975`,
   BSSID `+0x1543a`, auth algorithm `+0x15462`, RSN IE body `+0x68b01`, its length `+0x68c00`.
   The doc `WPA3.md` has the correction history: interface 0 is *element halfword 0*; halfword 64+ is a
   repeater entry. A wrong halfword silently does nothing.

### 3.3 Stock addresses we depend on

(Complete list with arguments is in `src/fw.h`, `src/join.c`, and `docs/WPA3.md`.)

| Function | Address | Use |
|---|---|---|
| allocate / free buffer | `0x801294b8` / `0x80128f3c` | `(pAd, &ptr, size)`, `(pAd, ptr)`; returns 0 on success |
| 802.11 header builder | `0x8009b00c` | `(pAd, buf, subtype, toDS, DA, BSSID, ifidx)`, SA = own MAC of `ifidx` |
| send management frame | `0x800bd3d0` | `(pAd, queue=0, buf, len)`; len ≤ 1600 |
| arm / cancel timer | `0x800bf598` / `0x800bf208` | `(timer, ms)` / `(timer, &flag)` |
| queue message to MLME machine | `0x800b355c` | `(pAd, 22, 2, 10, msg, halfword)` to report auth done |
| AES block routine | `0x800b0b38` | encrypt one 16-byte block; used for CCMP and CMAC |
| stock auth sender / handler | `0x800a3acc` / `0x800a2bec` | `(pAd, elem)`; we hook both |
| PTK derivation | `0x800db574` | called from `0x800ddf6c`; we replace with SHA-256 KDF |
| read a setting | `0x80017228` | `cfg_get(name, buf)` |
| write to data UART | `0x80016b4c` | under mutex `0x802c47e4`, handle `0x8023eb10` |
| delay (10 ms ticks) | `0x8019f4c0` | `thread_delay(ticks, 0)` |
| uptime (seconds) | `0x801acbf0` | `fw_uptime(0)` |
| classifier of received management frames | `0x8009c664` | `(pAd?, frame, &machine, &msgtype)`; jump table at `0x801e261c`, one word per subtype |

---------------------------------------------------------------------------------------------

## 4. Patching techniques (the catalogue)

Each entry: what it is, why it is safe or not, the code in this repo that demonstrates it.

### 4.1 Word patch with a check (`put()` in `tools/build/patch_join.py`)

Replace one 32-bit instruction or table word. **The helper asserts the old value** so a patch cannot
land on the wrong build of the firmware or be applied twice. Every patched address must also be in
the `words` allowlist of `tools/build/mkupload_join.py`, which fails the build on any unexpected
difference between stock and patched images (this catches accidents like a regex touching a
different page).

```python
put(0x801e2644, 0x8009c744, 0x9c118800 + 60)   # table word: was stock case, now our entry
```

Checklist for a new word patch: (1) read the old value from `fw.raw`; (2) add `put(...)`;
(3) add the address to `words` in `mkupload_join.py`; (4) build.

### 4.2 Jump-table and registered-handler hooks

Stock dispatches through tables of function addresses. Replacing one *data word* redirects a whole
class of events with no code patch.

* **Management-frame classifier table** at `0x801e261c`: one word per 802.11 management subtype.
  `0x801e2644` = subtype 10 (disassoc), `0x801e2648` = 11 (auth), `0x801e264c` = 12 (deauth),
  `0x801e2650` = 13 (action). The classifier jumps to the word; it expects `v0 = 1` and `*a2 = machine`,
  `*a3 = msgtype` when the frame is accepted, or `v0 = 0` to drop (the stock "drop" tail is
  `0x8009c6ec`, "accept" tail is `0x8009c6f0`).
* **Registered handlers**: the code loads a handler address with `lui a3,hi; addiu a3,a3,lo` before
  calling a registration function (`0x800a2424/30` auth request, `0x800a248c/94` auth response).
  Patching those two instructions swaps the handler (`reg()` in `patch_join.py`).

Pattern for "filter first, then stock" (used for action, deauth, disassoc): the new table word points
at a stub that saves `a1,a2,a3,ra`, calls a C function with the frame, restores them, then either
jumps to the stock case or to the stock drop tail. See `sae_action` and the `leave` macro in
`src/entry.S`. Keep `sp` balanced: the stock case runs in the classifier's own frame, so the stub must
have restored everything before `jr`.

### 4.3 Replace a stock function in place (RAM)

The old heartbeat function (`0x8001a00c-0x8001a498`, 1160 bytes) is overwritten by `poll_join.c` +
`hooks.S`. Rules baked into `src/poll.ld`:

* entry symbol must sit at exactly `0x8001a00c`;
* `SIZEOF(.text) <= 1120` and no writable globals (`SIZEOF(.data) == 0`), otherwise the link fails;
* the last bytes `0x8001a46c-0x8001a498` are *data*: `batx_slot` (sender pointer) at `0x8001a46c`, then
  `struct ram` (`0x8001a470`: `enabled, ctx, wr, rd, log[8], sae, scan`). The image is checked so these
  start as zero.
* The replacement thread follows the boot-loop recipe: wait until `DATA_UART` is non-zero, wait 5 s,
  then act. (Section 9.)
* The real stock heartbeat now runs from flash (`beat.c`'s `stock_heartbeat`, a C rewrite) and is
  called when "Debug COM" is off, so the heartbeat feature still works.

### 4.4 RAM stubs that jump into flash code (`src/hooks.S`)

RAM has no space for real code, so each hook is a few instructions that test a flag and `jr` into flash:

```asm
hook_auth_req:
    lui   $v0, 0x8002
    lw    $v0, -23440($v0)      # 0x8001a470 = struct ram .enabled
    beqz  $v0, 1f               # hooks off -> stock
    lui   $t9, 0x9c11
    ori   $t9, $t9, 0x8804      # flash entry sae_send
    jr    $t9
    nop
1:  lui   $t9, 0x800a
    ori   $t9, $t9, 0x3acc      # stock function
    jr    $t9
    nop
```

* Use `$t9` (and `$t8`) as scratch; do not touch `a0-a3`, `sp`, `ra` unless you restore them.
* The `enabled` flag is zero at boot and set by `poll_init` (in flash) ~5 s after polling starts and
  only if the saved client mode starts with `WPA3`. That is the "hooks off until ready" safety.
* All stubs must lie in `0x8001a00c..0x8001a46c`; `check_flash.py` asserts it.

### 4.5 Flash code (execute in place)

Flash code is ordinary C compiled freestanding and linked at `0x9c118800` (`src/flash.ld`):

```
CFLAGS = -Os -march=24kc -mno-abicalls -fno-pic -G0 -ffreestanding -fno-jump-tables
         -nostdlib -static -mabi=eabi -mgp32 -msoft-float
```

* **Entry table.** The image starts with magic `LONG(0x58495033)` ("XIP3") then 8-byte slots
  `j target; nop`, in order (`src/entry.S`, `flash.ld` KEEP order). Offset of slot *n* = `4 + 8n`:

  | Slot | Offset | Target | Called by |
  |---|---|---|---|
  | 0 | 4 | `sae_send` | `hook_auth_req` |
  | 1 | 12 | `sae_rx` | `hook_auth_rsp` |
  | 2 | 20 | `sae_ptk` | `stub_ptk` |
  | 3 | 28 | `poll_init` | poll thread |
  | 4 | 36 | `sae_scan` | `stub_scan` |
  | 5 | 44 | `sae_mgmt_tx` | `batx_slot` (written by `sae_ptk`; `MGMT_TX_ENTRY` in `join.c` must equal `0x9c118800+44`, the build asserts it) |
  | 6 | 52 | `sae_action` | classifier table word, action frames |
  | 7 | 60 | `sae_disassoc` | classifier table word, subtype 10 |
  | 8 | 68 | `sae_deauth` | classifier table word, subtype 12 |

  RAM stubs and `patch_join.py` use these numbers. **Append new slots at the end** so older offsets
  never move, and update `check_flash.py` and the `put()` that points at them.
* **No libc.** `mem.c` provides `memcpy`/`memset`. Everything else is ours or the stock firmware's.
* **No writable statics.** uECC's `g_rng_function` is the one static; it is kept as zero in the image
  and `check_flash.py` verifies it (`uECC_set_rng` must never be linked).
* **Stack.** The stock threads have small stacks. SAE needs ~1.2 KB+; we run it on a private 8 KB
  stack allocated from the heap: `call_on(pAd, elem, fn, stack_top)` in `entry.S` swaps `sp`, calls
  `fn`, swaps back. Functions called from classifier hooks (`action_rx`, `leave_rx`) run on the
  receiving thread's stack and are kept small (AES blocks only).
* **Persistent state** lives in a heap block (`struct ctx`, allocated once with `fw_alloc` and kept in
  `RAM->ctx`).
* **Cache.** Flash is read-only so the cached alias `0x9c...` is coherent. Execution speed from flash
  is slower than RAM; SAE commit + process-commit take about 45 ms.
* **Never run while flash is written** (rule 5). A flash erase stalls instruction fetches or returns
  garbage.

### 4.6 Space tricks

* *Growing the unpacked firmware is allowed now* (unpacker patched, 9.4; RAM area 9.5), but RAM space costs heap, so still prefer replacing dead or unused code. *(Old rule: do not grow it.)* Candidate dead blocks
  (not used): `0x8001a498-0x8001bc2c` (6036 B) and `0x8001f508-0x8001fd28` (2080 B) belonging to the
  FTP-upgrade and remote-monitor threads (see `FOUNDATION.md`, not built into the current image).
* *Shrink the compressed image* by blanking comments in all web pages (replace with spaces, same
  length), recompressing each page into **its own slot** with the same LZMA props, and zero-filling the
  slack (the outer LZMA squeezes zeros to nothing). `patch_join.py` does this ("other pages blanked
  40 saved 5308").
* *Use the flash tail.* Anything after the compressed stream, up to `0xce000`, is free for code.

### 4.7 Calling a stock function from our code

1. Find it and read two callers for argument meaning (3.2 rule 3).
2. Declare it with the `FW(ret, addr, args...)` macro in `join.c`/`fw.h`.
3. For PC tests, stub it in `tests/test_join.c` and assert the arguments (see how `fw_arm` asserts
   `ms == 300 || ms == 2000`, and `stock_req` asserts the algorithm field).
4. Keep a note of its argument meaning in section 3.3 or `WPA3.md`.

### 4.8 Reporting from inside the board (the telemetry ring)

No console, so `say(code)` writes a 16-bit code into an 8-entry ring in `struct ram`. The poll thread
(Debug COM on) puts the next code into the **register-address field of its Modbus request** at
57600 baud on the data UART (`01 03 <code hi> <code lo> 00 01 crc`). A PC reads `ttyUSB0` with
`tools/test/watch.py`, which prints each change. One code per poll (10 ms), so at most 100 codes/s;
the ring holds 8 (older ones are dropped if the reader lags).

Code table (extend it when you add one; print it in `join.c` header comment and README):

| Code | Meaning |
|---|---|
| `5ae0` | hooks enabled (WPA3 mode saved) |
| `0b00` | our auth-request sender was called (low byte = element halfword; `00` = client interface 0) |
| `5ae1` | SAE commit sent |
| `5ae2` | router commit accepted, confirm sent |
| `600d` | router confirm verified, association proceeds |
| `4a01` | pairwise key derived (4-way message 1 handled) |
| `5a9e` | SA Query request from the router answered |
| `5a0d` | unprotected deauth/disassoc held, SA Query sent to the router |
| `5a0c` | router answered our SA Query (the frame was forged) |
| `5a0f` | no answer to our SA Query, a later deauth is obeyed |
| `e001` | password length not 8..63 |
| `e002` / `e003` / `e004` | commit failed / bad router commit / bad router confirm |
| `e005` | out of memory |
| `e006` | three attempts failed, falling back to stock authentication (SAE retried after 5 s) |
| `e007` | association RSN element not in the expected form |
| `e1xx` | router answered auth with status `xx` (decimal status in hex) |
| `0eee` | flash code missing (magic word not found) |

### 4.9 Web page edits

The web UI is stored as LZMA pages inside the unpacked firmware (found by the `5d 00 00` signature in
`unpack.py`). The pages are English; there are three we edit (application page `0x2024c1`, station page
`0x20ab54`, quick-configure page `0x2049b4`). The rules:

* Edit the *decompressed* text, recompress with the same props, require the result to fit the old slot
  (`assert len(pc) <= slot`) and zero the unused tail. The build prints the spare bytes
  (`app page spare bytes 119`, `sta 302`, `quick 631`).
* **Keep insertion offsets fixed.** The server writes the language code into four `var slanV=""`
  occurrences at fixed offsets, and settings/MAC at fixed offsets of the quick page. `patch_join.py`
  trims whitespace *between* these anchors only, pads back to the exact offset, and asserts the anchors
  did not move (`assert [...] == was`). Breaking this once killed the whole station page script.
* **Verify the served page, not only the built file.** Insert `en` at the offsets, run the script in
  `node`, and fetch the page from the board (`curl .../sta_config.html`) to see it parse.
* Settings appear as `addCfg('NAME',0xID,'value')` in the page. The ID is what `do_cmd.html` needs.
* Blanking `<!-- -->`, `/* */` and `//` comments (never inside `slanV` regions) is how we recover
  compressed space.

### 4.10 Changing settings from the PC

`tools/device/set_sta.py`, `set_mode.py`, `set_hb.py`, `set_ba.py`, `set_dhcp.py` all use one pattern:

```
POST /EN/do_cmd.html   CMD=LAN  GO=sta_config.html  SET0=<decimal id>=<value>  SET1=...
```

* IDs are **decimal** (`int('0x04df0200', 16)`); hex IDs are silently ignored.
* The save is verified by re-reading the page. Always do it, the board answers 200 either way.
* Settings are applied by a restart (`restart.html`, `CMD=SYS_CONF GO=management.htm CCMD=0`).
* Hidden settings with no web page exist (`WLN_HT_AutoBA` = ID `0x04620200`, `WLN_HT_BADecline` = `0x04650200`).
  Know them: they changed behaviour and are not in any backup of the web pages.

---------------------------------------------------------------------------------------------

## 5. How the WPA3 patch works (so you can modify it)

### 5.1 What the stock firmware cannot do

As a client (station), stock 7.03T knows WPA2-PSK only. Joining a WPA3 router needs, in order:
(1) SAE authentication frames, (2) RSN IE with AKM 8 and PMF capability, (3) a 4-way handshake that
derives keys from the SAE key with SHA-256 and uses AES-CMAC, (4) protected management frames (PMF).

### 5.2 Join path and hooks

```
scan -> auth request  -> hook_auth_req  -> sae_send   (commit frame, state=1, arm timer 2000 ms)
router commit         -> classifier word 0x801e2648 -> stub_classify (accept alg 3, seq 1)
                      -> hook_auth_rsp -> sae_rx -> do_response (verify commit, send confirm)
router confirm        -> do_response (verify) -> queue "auth done" -> set RSN IE AKM 8, MFPC
association request   (uses the RSN IE we edited)
4-way msg 1           -> stub_ptk -> sae_ptk  (SHA-256 KDF with the SAE PMK, 48 bytes of PTK)
msg 2 sent with key descriptor version 0 + AES-CMAC (stub_keyver)
msg 3 received        -> version 0 accepted (word 0x800dec24), AES-unwrap key data (0x800dc168-70)
keys installed by stock (it parses the GTK; IGTK KDE is skipped by the stock parser)
```

* **SAE**: group 19 (NIST P-256), "hunting and pecking" password element, **no H2E, no anti-clogging token**.
  Library: `lib/sae` + `micro-ecc`. Checked on the PC against hostap's `sae.c` (50 handshakes in
  `tests/test_join.c`, 500 in the library tests, refusals, bad input).
* **Wait time**: `SAE_WAIT 2000` ms per reply. The stock 300 ms was too short for an ESP32 AP
  (3 commits and `e006`, never joined). Slow APs need the longer wait.
* **Randomness**: no hardware RNG is known; `rng()` = HMAC-SHA256(password, CP0 cycle counter,
  uptime, counter). Fine for a lab, **not** for a product. Say so if you ship it.
* **RSN IE**: `rsne_set(pAd, 1)` flips AKM to 8 and sets the MFPC bit after a good SAE, and `sae_send`
  restores AKM 2 / no MFPC before every new login so a WPA2 login is not damaged. `RAM->sae` tracks it.
* **Mode names**: "WPA3SAE" and "WPA3MIX" are saved as the security mode. Stubs `stub_strcmp` /
  `stub_casecmp` make those two strings compare equal to "WPA2PSK" so the stock driver sets up a
  normal WPA2 client, while the saved setting keeps the chosen name. `stub_akm` makes the AKM check
  accept 8. This is why a WPA2-only AP still works with the board set to WPA3 (fallback path).

### 5.3 The fallback path and the bug we found on 2026-12-15 (read this one)

If three SAE attempts get no answer, `sae_send` logs `e006` and calls the stock sender
`0x800a3acc` for an *open-system* login (works on WPA2 APs; also what MIXED mode relies on).
**It silently failed.** The control state machine builds the auth request message from the
client's algorithm field. After our SAE attempts that field still said `3` (we write it in
`do_request`: `ALG(pAd) = 3`). The stock sender runs `PeerAuthSanity`-like checking at `0x800c4f9c`:
the algorithm must be < 2, otherwise it prints `APCLI AUTH - MlmeAuthReqAction() sanity check
failed. BUG!!!!!` and returns **without telling the state machine**. The machine then waits for a
result that never comes. Symptoms: no reconnect to a WPA2 AP for 60+ s, and, in 2 of 7 trials, the
board restarted by itself about 65 s after the AP changed to WPA2 (we did not prove that this
mechanism *causes* the restart, but the restart disappeared with the fix: 0 restarts in 10+10 trials).

The fix (`stock_login` in `join.c`): before calling the stock sender, set the message algorithm
(`elem+6`) and `ALG(pAd)` to 0. A PC test now asserts it (`stock_req` fails if the algorithm is
2 or more). How it was found: the telnet console printed the "sanity check failed" line exactly at each
`e006`. **Lesson: when a fallback "does nothing", read the stock function's error branches and
watch the telnet console for its messages.**

### 5.4 Protected management frames (PMF)

With WPA3 the AP requires PMF (IEEE 802.11w): after the 4-way handshake, unicast robust management
frames (deauth, disassoc, action frames such as Block Ack and SA Query) are encrypted with the
pairwise key (CCMP). The Rx hardware decrypts them for us and leaves the Protected bit (`f[1] & 0x40`)
set; frames with a bad MIC are dropped by the hardware (observed: junk marked protected had no
effect). Transmit is *not* automatic for our own frames, so we build CCMP ourselves.

**CCMP for a management frame** (`ccmp_mgmt` in `join.c`, compared with hostap's `ccmp_encrypt` in the PC
test for lengths 25..80):

* key = PTK bytes 32..47 (the TK), taken in `sae_ptk`, new key resets the packet number (PN);
* CCMP header (8 bytes): `PN0 PN1 00 20 PN2 PN3 PN4 PN5` (`0x20` = Ext IV bit, key id 0);
* nonce (13 bytes) = priority byte `0x10` (management), transmitter address A2, PN big-endian (6 bytes);
* B0 block = flags `0x59` (Adata, M=8, L=2), nonce, 2-byte message length;
* AAD = 22 bytes: frame control with retry/power-management/more-data cleared and Protected set
  (`(h[1] & 0xc7) | 0x40`), A1, A2, A3, sequence control with the sequence number cleared (only the
  4-bit fragment number stays); prefixed by a 2-byte length (22);
* CBC-MAC over B0, AAD (zero padded), payload; CTR encryption with counters 1..n; MIC = first 8
  bytes of CBC-MAC XOR counter-0 keystream;
* output = header(8) + ciphertext + MIC(8), and set Protected in the frame control (`b[1] |= 0x40`).

Everything uses one AES block primitive, the stock `0x800b0b38`.

**What we protect (what each hook does)**

| Feature | Hook | Behaviour |
|---|---|---|
| Block Ack response/request/DELBA | `stub_batx` at `0x8011d688`, `0x800b8d00`, `0x800b8908` (all were `jal 0x800bd3d0`) route through `batx_slot`; `sae_ptk` points the slot at `sae_mgmt_tx` | Encrypts unicast Block Ack action frames to our router during a WPA3 session, everything else goes to the stock sender unchanged. Fixed the WPA3 ping jitter (27 % → 2.1 % of replies slower than 60 ms) |
| SA Query request from the AP | classifier word `0x801e2650` → `sae_action` → `action_rx` | Answers with a protected SA Query response carrying the same 2-byte id (`5a9e`) |
| Unprotected deauth/disassoc | words `0x801e264c` / `0x801e2644` → `sae_deauth` / `sae_disassoc` → `leave_rx` | See below |

**Unprotected deauth/disassoc, the policy** (`leave_rx`; 802.11w client SA Query procedure):

* Applies only while `RAM->sae` is set, more than 2 s after the pairwise key was derived (the 4-way
  handshake may still produce legitimate unprotected frames), for frames addressed to us from our BSSID
  without the Protected bit. Everything else goes to stock (group-addressed frames are ignored by stock;
  we measured it).
* First such frame: **drop it and send the AP a protected SA Query request** (`5a0d`). A real
  connection answers (`5a0c`), a forged frame is thereby shown to be forged.
* If another unprotected frame arrives ≥ 2 s later and the question is still open (and not older than
  30 s), **obey it** (`5a0f`). This covers an AP that rebooted and lost our keys: it answers our data frames
  with deauth reason 6/7 but cannot answer a protected question.
* A protected deauth/disassoc is believed at once (passes to stock). A forged frame can never clear
  the question; only a correctly protected response with the right id does.

**Why we did not implement IGTK / BIP** (decision, 2026-12-15): IGTK protects group-addressed robust
management frames. We measured that stock already ignores group-addressed deauth/disassoc (6 forged
frames, board stayed). Verifying a BIP-protected broadcast would therefore add nothing against forged
disconnects unless we also *started obeying* real broadcast deauths, which stock never did.
Remaining exposure: forged group-addressed action frames (e.g. channel switch), which beacons can
spoof anyway. If you want full compliance, the work is: extract the IGTK KDE (`dd len 00-0f-ac 09 keyid
ipn[6] igtk[16]`) from msg 3 and group-key msg 1 (needs a hook at the key-data parser `0x800dabbc`, which
skips unknown KDEs), implement AES-128-CMAC (BIP), verify the MME (`id 76 len 16`, keyid, IPN > last) on
broadcast frames. Hook the group frames at the same classifier words.

### 5.5 Site survey and web UI names

`sae_scan` (called from `stub_scan` at `0x800d20d8`, per survey row) reads the RSN IE of the beacon
and writes `WPA3SAE/AES` or `WPA3MIX/AES` (AKM 8 only / 8 and 2). `stub_survey` at `0x80012864` stops the
web table from showing every unknown name as `WPA2PSK`. The pages map those names to the Security Mode
select.

---------------------------------------------------------------------------------------------

## 6. The build, step by step

```sh
./build.sh          # PC tests, compile, patch, check the image  -> build/upload_join.img
./build.sh test     # PC tests only
./build.sh clean
```

| Step | What happens | If it fails |
|---|---|---|
| PC tests | `tests/test_join.c` compiles `join.c` on the PC (`-DHOST`) with the firmware calls stubbed and hostap's `sae.c` as the router. It checks SAE both ways, the PTK against hostap's KDF (both address/nonce orders), CCMP against hostap's `ccmp_encrypt`, SA Query, the deauth policy, fallback, bad input, site survey renaming | Fix the code. **Write the failing test first**; for the 2026-12-15 bugs it failed before the fix |
| flash code | cross-compile with `mipsel-linux-gnu-gcc` per section 4.5 | check for libc use, writable data |
| RAM code | `poll_join.c` + `hooks.S` linked by `poll.ld` | `ASSERT` messages: too big, entry address, writable data |
| `check_flash.py` | zero `g_rng_function`, entry magic, every slot targets the right symbol, flash code `< 0x5800 - 64`, stubs inside `0x8001a00c..0x8001a470`, `MGMT_TX_ENTRY` equals slot 5 | read the assertion text |
| `patch_join.py` | unpack stock `dumps/backup_good.bin`, apply every `put()`, edit pages, recompress | an assertion shows the old word differs (wrong firmware) or a page does not fit |
| `mkupload_join.py` | repack, CRCs, verify unpacked = stock + zero BSS padding + RAM area (heap base words checked), unpacker = stock except the 15 limit fields and `simulate()` gives exactly the intended bytes, verify **only expected bytes differ** (allowlist), loader/ID unchanged, size under `0xce000` | "unexpected change" lists the address: add it to the allowlist only if intended |

The build is reproducible: `firmware/usr_w610_wpa3.img` must be byte-identical to what `./build.sh`
makes from the same sources (hash in `firmware/SHA256SUMS`). Update the file and the sum when you
release a new image.

### 6.1 Adding a new hook (checklist)

1. Disassemble the stock site; write down the registers live at the hook and what the stock code
   needs afterwards.
2. Write the C function in `join.c` (flash). State in `struct ctx`, not statics. Add a telemetry code.
3. If it is a *data word* hook (table), add an entry slot **at the end** of `entry.S` and `flash.ld`
   (`KEEP(*(.entryN))`), and a stub in `entry.S` if registers must be preserved.
4. Add the `put(...)` to `patch_join.py` and the address to the `words` list in `mkupload_join.py`.
5. Add the slot check to `check_flash.py`.
6. Write the PC test first (stubs in `test_join.c`), see it fail, then make it pass.
7. `./build.sh` and read the size lines (flash bytes spare, compressed space, "diff" range).
8. Upload with the AP off, then run `tools/test/esp_suite.sh` (section 8).
9. Record the result in `docs/WPA3.md` with the date, what was *not* tested, and update `TASKS.md`.

---------------------------------------------------------------------------------------------

## 7. Uploading and recovering

### 7.1 Upload (normal path)

```sh
cd tools/device
python3 set_mode.py WPA2PSK                 # or turn the AP off; no SAE code may run during the write
python3 upload.py ../../build/upload_join.img
```

`upload.py` reboots the board, posts the file (`CMD=SYS_UPG`, `GO=management.htm`, field `files`) and waits
for the web page to go down and come back. Do it inside tmux if it is a flash/upload job (rule 9):
`tmux new -d -s flash "python3 tools/device/upload.py IMAGE > flash.log 2>&1"`.

With the ESP32 test AP simply send `off` to it first.

### 7.2 After the upload

* Wait for the board (`ping` on the wired port). Expect: web down ~6 s, up ~5 s later.
* Heartbeat/polling starts 5 s after the UART is ready. If Debug COM is on you see requests on
  `ttyUSB0` within about 10 s.
* Only then switch the AP on and watch for `0b00 5ae1 5ae2 600d 4a01`.
* Check the web page shows the WPA3 choices and the survey names.

### 7.3 Recovery ladder (use the first that works)

1. **Web-upload the previous image** (`firmware/usr_w610_wpa3_previous.img` or the stock
   `firmware/usr_w610_stock.img`) with the AP off. Fine if the web page answers.
2. **Unplug and replug power** once. A rare hang (see 9.2) clears like this.
3. **SPI restore** (needs the programmer wired): inside tmux,
   `tmux new -s flash; python3 tools/spi/restore.py [--fast]`. It writes the stock fwA from
   `dumps/backup_good.bin`, verifying `uboot`, `factory`, `fwB` unchanged before writing and three
   matching reads (fast mode) after. Then web-upload the build you want.
4. **Last resort**: write the full dump of a known state (`dumps/backup_2026-12-14/dump/read1.bin`)
   region by region with `flashrom -l layout -i fwA -N -w`. Do **not** write `uboot`. Its notes are
   in `dumps/backup_2026-12-14/ROLLBACK.md`. That dump contains passwords: never publish it.

### 7.4 What we always keep

`dumps/backup_good.bin` (stock), `firmware/usr_w610_stock.img`, the previous good build, and the
programmer wires/ESP32 within reach. The `dumps/`, `archive/` folders and some logs hold factory data,
passwords or session keys; they are git-ignored and must be checked before publishing.

---------------------------------------------------------------------------------------------

## 8. The test bench and how we test

### 8.1 Layout

```
 PC (wired 192.168.2.x)  --Ethernet-->  W610 (192.168.2.100: web, telnet, serial TCP 8899)
 PC USB ttyUSB0 (Prolific) ----------->  W610 data UART  (status codes)
 PC USB ttyUSB1 (CP2102)   ----------->  ESP32 test access point "W610TEST" (Wi-Fi 192.168.4.1)
 W610 Wi-Fi client  <~~~~~~ WPA3/WPA2 ~~~~~~>  ESP32 AP        (the PC NEVER joins this network)
```

The ESP32 is the access point *and* the measuring instrument: it pings the board, answers DHCP,
counts joins, sends SA Query, forges frames and renews group keys. The PC only watches the board
over the cable and reads the ESP32's USB log.

Why not use a phone/laptop hotspot: switching the PC's Wi-Fi drops the PC's internet (and this
session). The ESP32 AP has no internet. So **never join the PC to W610TEST**, and do not change the PC's
SSID.

### 8.2 The ESP32 AP sketch (`tools/test/esp32_wpa3_ap/`)

* PlatformIO, arduino-esp32 3.3.12 (pioarduino `55.03.312`), classic ESP32 only. Build flag
  `-Wl,-zmuldefs` (see forging below). Upload speed **115200** (faster stalled). Upload:
  `cd tools/test/esp32_wpa3_ap && pio run -t upload --upload-port /dev/ttyUSB1`.
* `pass.h` is **not committed**. Create it: `#define AP_PASS "your-test-password"`. Set the same password on the
  board with `tools/device/set_sta.py W610TEST <password>`, then `set_mode.py WPA3SAE`.
* The AP starts WPA3-only (SAE, PMF required, `sae_pwe_h2e = BOTH` so our hunting-and-pecking SAE is accepted) on channel 6, SSID `W610TEST`.
* `esp_console.py` keeps the USB port open and gives a command pipe (opening the port resets the ESP32, so
  do not use `screen`/`cat` while a test runs). Start it in tmux:
  `tmux new -d -s esp "python3 tools/test/esp_console.py /tmp/w610_test"`; send `echo 'ping 20' > /tmp/w610_test/esp.fifo`;
  read `/tmp/w610_test/esp.log`.

| Command | Does | Expected board behaviour |
|---|---|---|
| `mode wpa3` (or `mixed`, `wpa2`) | restart the AP in that mode | WPA3/mixed join with SAE; on `wpa2` the board falls back (`e006`) and joins with stock open auth |
| `on` / `off` | start / stop the AP (stop sends goodbye frames) | `off` before uploading firmware |
| `saq` | send a real SA Query | answered (`5a9e`), board stays |
| `saqbad` | SA Query whose id is spoiled after each send | board must be **removed** (proves the test can fail) |
| `deauth`, `disassoc` | send a real (protected) deauth/disassoc to the board | board leaves and rejoins |
| `forge deauth/disassoc uni/bc/prot` | raw frame from the AP's own address: unprotected unicast, broadcast without MIC, or marked protected with junk | `uni`: board asks (`5a0d`), AP answers (`5a0c`), board stays. `bc`, `prot`: ignored |
| `reboot` | clean ESP restart (stations get a protected goodbye) | board rejoins |
| `vanish` | **crash** (`abort()`, no goodbye), come back without an AP, send two forged deauths 2.5 s apart | `5a0d` then `5a0f`, board leaves and rejoins when the AP is `on` |
| `ping N` | ping the board (default `192.168.4.2`) | `PING N: <ok> replies, <lost> lost, <slow> over 60 ms, max <ms> ms` |
| `bcast` | USR discovery broadcast `www.usr.cn` on UDP 48899, 5 times | answered = board decrypts group traffic |
| `rekey S` | group key renewal every `S` seconds (0 = off) | broadcasts still answered |
| `list` | station present? | |

How the ESP32 tricks work (reusable):

* **Forged raw frames:** `esp_wifi_80211_tx()` refuses deauth/disassoc. The sketch defines
  `ieee80211_raw_frame_sanity_check()` returning 0; `-Wl,-zmuldefs` lets the sketch's definition win over
  the library's. The frame is built by hand with the AP's own MAC as transmitter and BSSID.
* **SA Query from the AP:** `cnx_node_search(mac)` and `ap_try_sa_query_process(node)` are internals of libnet80211
  (declared `extern "C"`). The retry counter and expected id sit at node offsets `+0x300` / `+0x2fe`
  (valid for this library build only). `saqbad` overwrites the expected id so the board's correct answer
  cannot match, and the AP then disconnects it.
* **AP forgets the station without a goodbye:** `abort()`. `ESP.restart()` shuts Wi-Fi down cleanly and
  sends a protected deauth, which hides the interesting case.

### 8.3 The regression suite

```sh
tmux new -d -s esp "python3 tools/test/esp_console.py /tmp/w610_test"
tmux new -d -s uart "python3 -u tools/test/watch.py | tee /tmp/w610_test/uart.log"      # optional codes
tmux new -d -s suite "bash tools/test/esp_suite.sh /tmp/w610_test 2>&1 | tee /tmp/w610_test/suite.log"   # about 40 minutes
```

It does, in order: **A** 20 board restarts over the wired port (each must join the ESP32 again);
**B** `saq` and `saqbad`; **C** the six forged frames (board stays: ping after); **D** three AP crashes
with unanswerable forged deauths; **E** a mixed-mode AP and group key renewal every 20 s with broadcasts;
**F** 20 times WPA3 AP → WPA2-only AP while the board stays set to WPA3 (must rejoin, wired web must
keep answering = no restart). A `NOT ...` line or "wired web not answering" line is a failure.

Scripts in `tools/test/` and what they do:

| Script | Purpose |
|---|---|
| `esp_console.py`, `esp_lib.sh`, `esp_suite.sh` | the ESP32 bench above |
| `watch.py` | print each new status code from the data UART (read only) |
| `reboot_test.py` | N restarts, ping the board's Wi-Fi IP *from the PC* (needs the PC on that Wi-Fi, so it is the old hotspot method; prefer `esp_suite.sh`) |
| `watch_boot.py` | timestamped wired web, ping and telnet console across restarts |
| `serial_log.py` | count polls and heartbeats per 10 s |
| `measure.py`, `wifi_test.sh` | jitter measurement and a laptop Wi-Fi join test (**these switch the PC's Wi-Fi: only use them when allowed**) |

### 8.4 Finding a flaky bug (method that found the 2026-12-15 fix)

1. Make it happen on demand (loop the trigger; for the restart: WPA3 AP → WPA2-only AP, 7 cycles gave 2 restarts).
2. Run three loggers with timestamps at once: status codes (`watch.py`), telnet console, wired web
   up/down (`curl` every 2 s). A restart shows as "web DOWN" with no console message.
3. Compare a **failing** cycle with a **passing** one line by line. Here, failing cycles showed
   `MlmeAuthReqAction() sanity check failed` and passing ones did not.
4. Read the stock function named in the message and find the input that violates its check.
5. Write a PC test that fails for the same reason, fix, build, upload, and repeat the loop at least
   10 times; the old failure rate (2/7) must go to 0/10 or better.

### 8.5 Test results of the current build (2026-12-15, ESP32 AP, one board)

Image sha256 `f7827f49e5cef374ad600ebe6ce0839955599c641922dcd7828271a2ce7fe64a` (843420 bytes), on the board
since 13:00. Full figures: `docs/WPA3.md` ("Restart fix, forged deauth handling, ESP32 test bench"); summary in `README.md`.

| Test | Result |
|---|---|
| 20 board restarts | 20 of 20 joined (22-44 s) |
| SA Query real / wrong id | answered / board removed (test can fail) |
| Forged unprotected unicast deauth+disassoc | board stays (asks the AP first) |
| Forged broadcast, forged "protected" junk | ignored |
| AP crash + 2 forged deauths | board obeys the second (5a0f), rejoins |
| Mixed AP, rekey every 20 s | ping 10 of 10, broadcasts 5 of 5 |
| WPA3 AP -> WPA2-only AP, board on WPA3 | 10 of 10 rejoined (14-26 s), no restart. Before the fix: 2 restarts in 7 |
| `esp_suite.sh quick` (repo script, N=3) | every part passed |
| **Not done** | power cycle (needs unplugging), phone hotspot, heartbeat NET direction, Apply in a real browser |

---------------------------------------------------------------------------------------------

## 9. Boot loops and the rare hang (history, so you do not repeat it)

### 9.1 Boot loops during development (all resolved by the rules in section 0)

| Build | Result | Lesson |
|---|---|---|
| Added thread + code in a reserved area above the heap | boot loop (~8 s period) | Do not add code or raise the heap base |
| Same, but the poll thread waited for the UART | still looped | The wait was not the cause |
| Control image: stock + title text edit only | boots | Web upload itself works; the loop is in how code is added |
| `upload_pad`: only zero padding to `0x802ed700` + raised heap, no thread | looped on first boot | Then read as "growing the unpacked image loops". Real cause (9.4): its stream ran past the unpacker's built-in end. Boots with the unpacker patched |
| Heartbeat function replaced in place, same size (poll_v2 ... v5) | stable (several restarts and power cycles) | **This is the recipe**: in-place replacement, wait for UART, wait before acting |
| Flash-resident code after the compressed stream | stable | Room for big code without growing the image |

Recipe for any new build: unpacker limits patched and simulation passes (9.4); replace in place where you can; wait until `DATA_UART` is non-zero
then 5 s; take the UART mutex around `uart_write`; send only when the web setting allows and TX is not blocked;
no added threads; no page text edits that move bytes; host test first; keep SPI restore ready.
*(Root cause found 2026-12-22, see 9.4 and 9.5: the "unpacked size equal to stock" rule is replaced by "unpacker limits patched, simulation passes".)*

### 9.2 The rare hang

On 2026-12-14 one restart in 22 left the board dead (web, telnet and Wi-Fi) until power was removed, and
once it was unreachable after a power cycle. It happened with the Block Ack hook build, after `e006`. We
could not reproduce it again in 30 + 15 restarts, then in 20 restarts and 20 cycles on 2026-12-15.
The `e006` fallback bug (5.3) is the strongest suspect for a *restart* but a *hang* is not proven to
be the same. **Open.** Keep doing restart tests on every build; do the **power cycle test** (below).

### 9.3 Power-cycle test (needs a human or a relay)

Unplug the board's power for 5 s, replug, wait for ping/web, check the Wi-Fi join, repeat at least
five times. It has not been done on the 2026-12-15 build. Say so in the log until it is.

### 9.4 The image's own unpacker, and why the size rule is gone (2026-12-22)

**What runs at boot.** U-Boot checks the uImage CRCs, copies the data (not compressed for U-Boot) to its load
address 0x80500000 and jumps there. The first 9280 bytes of the data are a small unpacker (the "stub"); the LZMA
"alone" stream follows at 0x80502440. The stub, read with
`objdump -D -b binary -m mips:isa32r2 -EL --adjust-vma=0x80500000` on `backup_good.bin[0x50040:]`:

| Address | What it does |
|---|---|
| 0x80500000 | `j 0x80500040`, then a small header (load 0x80000400, a word 0xc93d0 = length of the whole uImage data, stub + stream, same as the uImage header size, version text); not read by the code below, left stock |
| 0x80500060 | saves sp/ra/gp under 0x80500000, sets sp = 0x804ffff0 (stack grows **down** from the stub) |
| 0x80500078-a0 | clears its own BSS: 0x805c93d0..0x805c93d8 (two words) |
| 0x805000b0 | `a0` = work area base 0x805ca3e0 (= BSS + 0x1010), calls main 0x8050020c |
| 0x8050020c | prints `Z` on the UART-lite TX 0xB0000C04 (`putc` 0x80500118, busy-wait after each byte) |
| 0x80500238/44 | input end = 0x805c93cf (`lui a1,0x805d; addiu a1,-27697`); length = end - 0x80502440 |
| 0x80500250-64 | stores work base at BSS+0 and work end (base + 64 KB) at BSS+4 |
| 0x80500190 | LZMA decode (decoder 0x805022b0) into the output pointer from the table at 0x80502428 |
| after decode | prints `z`; success: `O` `K`, cache flush (0x805000d8), `\n`, `jalr` to the entry from that table; failure: `E`, returns to U-Boot |
| 0x80500138 | bump allocator for the LZMA state: reads/advances the pointer word at BSS+0 |

**The bug.** Input end, BSS and work area are constants that match the stock stream exactly (stock stream ends at
0x805c93cf, BSS right after). Our images add bytes to the stream, so: (1) the decoder is told the stream is shorter
than it is, and (2) the BSS clear and the two stored words land *inside* our stream, 8 bytes overwritten, and the
LZMA state (64 KB) is built over the next part of it. Whether that loops depends on where the stream ends: if the
overwrite hits compressed data the decode goes wrong (bad code or `E` and U-Boot resets, which looked like a "boot
loop at size X"); if the stream only just passes the end, the cut loses the last few KB of `.data` and it may still
boot. The table in 9.1 is exactly that: every looping image had its stream end past 0x805c93cf, and the
simulation reproduces each one (upload_modbus decode error; upload_pad, step2, split s2 corrupt bytes).
So the limit was the **compressed stream length**, not the unpacked size. "Equal unpacked size" only worked because it
kept the stream short.

**The fix (`tools/build/loader.py`).** `SITES` lists 15 instruction halves (`lui` high half or 16-bit low half of an
`addiu`/`lw`/`sw`) that build those three addresses. `patch(body)` first checks every one still holds the stock value
(`check_stock`, so a different stub is refused), then sets BSS = image end rounded up to 16, input end = BSS - 1,
work area = BSS + 0x1010 (stock spacing), using `_hi(v) = (v + 0x8000) >> 16` because the low half is
sign-extended. Nothing else in the stub changes; patching the stock image gives the stock image back byte for byte.
`simulate(body)` builds the RAM the stub sees (the body, the two BSS words, a 64 KB work area filled with 0xA5),
cuts the stream at the input end the stub will use, and LZMA-decodes it; it raises if the output is short.
`patch_join.py` patches and asserts `simulate(body) == unpacked`; `mkupload_join.py` checks again on the final
image (stub = stock except the sites, simulation = the intended unpacked bytes). Run it by hand on any image:
`python3 tools/build/loader.py some.img` (prints `as is: OK` or `FAILS`), or
`python3 tools/build/loader.py old.img fixed.img` to patch and fix the CRCs.

**Limits that remain.**
* Web upload length `< 0xce000` (section 2). The decoder writes below 0x80400000 and the work area sits above
  the image end at 0x805..., so they cannot meet; the real limit is that the work area end (BSS + 0x1010 + 64 KB)
  stays inside RAM. With current builds the work area ends 0x805deef0 (stock 0x805da3e0): proven free on the board
  (task 3, p_upload_pad; task 4 current build, restart + power cycle).
* The unpacked image is written from 0x80000400 upward and must end below 0x80400000, under the stub's stack
  (asserted). The RAM area and heap base rules are in 9.5.
* The stub header word 0xc93d0 (uImage data length, stub + stream; the stream alone is 0xc6f90) is not updated; nothing in the boot path was seen to read it. If a future stub
  differs, `check_stock` stops the build: redo this analysis, do not force it.

**How it was proven.** The old `upload_pad` image looped with the stock stub; the same image with only the 15
fields patched (`build/proof/p_upload_pad.img`) booted and stayed up, and telnet `reg r BC050000` showed its CRCs in
fwA. One changed thing, loop gone: the cause is proven (`logs/flash_proofpad.log`).

### 9.5 The real cause, and the RAM area above the BSS (2026-12-22)

Cause and fix of the early loops: see 9.4.

With that, the unpacked image may grow. How the RAM area works (`src/modbus.ld`, `src/ram.c`, `patch_join.py`):
* Stock RAM: code and data 0x80000400-0x8023EA00, BSS cleared at start up to 0x802CD6DC, heap 0x802CD6E0-0x805D6000
  (start-up at 0x801a3784 builds base with `lui a1,0x802d` / `addiu a1,-10528`; end `0x805d6000`; size = end - base).
* The build pads the unpacked image with zeros over the BSS up to `RAM_BASE` 0x802CD700 (zeros compress to almost
  nothing; the BSS clear zeroes them again), appends `ram.bin` (128 KB `RAM_RES`), and moves the heap base to
  0x802ED700 by patching those two words. Heap loses 128 KB (about 1.3 MB was free).
* The unpacker writes from 0x80000400 upward and its stack grows down from 0x80500000, so the build asserts the
  unpacked end stays below 0x80400000.
* Code in the RAM area runs from RAM, not over SPI (flash code at 0x9C.. is cached but each cache miss reads SPI).
* Image task 7 (2026-12-22): `src/modbus.ld` links the Modbus block once into two places: FLASH 0x9c114000 (entry
  words, far jumps `mb_far`/`cm_far`, web handlers `uipage.c`/`jobs_up.c`, every `.rodata`) and RAM 0x802cd700
  (`ram.c` header first, then `modbus.c`, `udpsock.c`, `udpacl.c`, `conmon.c`, `disc.c`, `cm_dispatch`, libgcc).
  `build.sh` compiles each file to `mb_<name>.o` (the linker script picks flash files by that name) with
  `-mlong-calls`, so calls between flash and RAM are `jalr`. A `j`/`jal` only reaches inside its own 256 MB segment
  (0x8.. vs 0x9..): that is why the entry words at block+4 and block+12 jump to a 4-instruction far jump
  (`lui t9; addiu t9; jr t9; nop`) in flash, which `check_flash.py` decodes and checks against the symbols.
  Callers (poll thread MB_RUN, `stub_disc`, the `gw_write` trampoline in `ui_slot.py`) did not change.
  To move another file to flash, add `*mb_<name>.o(.text*)` to the FLASH `.text` line; everything else lands in RAM.
* Check on the board: telnet `reg r 802CD700` cannot read RAM (it only reaches the 0xB0.. register window, see the telnet note above). Read line `U,<s>` of `/EN/vals.html` instead: the Modbus engine that counts it runs from the RAM area, so a `U` that is small after a boot and grows by 10 every 10 s proves the RAM code runs. 2026-12-22 task 7 build: U = 4 at 09:45:08 after a power cycle, then 8, 18, 28, 38 (`logs/powercycle_task7.log`).
* `RAM_BASE`/`RAM_RES` appear in `modbus.ld`, `ram.c`, `patch_join.py`, `mkupload_join.py`, `check_flash.py`: change them together.

### 9.6 U-Boot, fwB and Image1Try (2026-12-22, PC disassembly of dumps/uboot.bin)

How it was read: U-Boot 1.1.3 runs from flash at 0xBC000000 as PIC code; `gp` = 0xBC016150 (word at 0xBC000B58),
and every call or string goes through the GOT (`lw t9,k(gp)` = word at gp+k; strings are GOT page 0xBC010000 + the
following `addiu`). Disassemble with `objdump -b binary -m mips:isa32r2 -EL --adjust-vma=0xbc000000`.

* Flash use: U-Boot 0x000000, env 0x030000 (4 KB of data with CRC inside a 64 KB block; saveenv reads the block,
  erases 64 KB, writes it back; constant at 0xBC015880), fwA 0x050000, fwB 0x150000. Nothing reads or writes
  0x1F0000-0x1FFFFF beyond the fwB image, so the binary job sector 0x1FF000 is safe from U-Boot.
* Default boot (menu choice 3 after `bootdelay`, code 0xBC0022B4): `bootm 0xbc050000`. If `bootm` returns (bad
  magic, header CRC or data CRC), it runs `bootm 0xbc150000` = fwB. An image that passes the CRCs but crashes or
  loops later does NOT fall back.
* Reload button: read once at start (GPIO data 0xB0000624 bit 2 low, prints "Reload button pressed!"), stored in the
  byte at 0xBC016744. `do_bootm` (0xBC00A3B4) then boots 0xbc150000 (fwB) whatever address it was given.
  So **holding Reload while powering on boots the stock fwB**: a recovery path without SPI when fwA boot loops.
* `Image1Try`: in `do_bootm`, unless env `Image1Stable` is "1", it sets `Image1Try` to 1 or its value + 1 and saves
  the env (a 64 KB erase on every boot). No code reads the count to choose an image, and the eCos firmware
  contains no `Image1`/env strings, so nothing resets it. The dumps hold `Image1Try=4` (not yet checked on the board
  whether it grows: telnet `os`, `reg r BC030000` onward, before and after a restart).
* fwB: stock USR image "zxrouter", V3.1.1.0, built 2016-12-05, 713,924 bytes, CRC good, ends at 0x1FE4C4.
* Decision (proposed): keep fwB untouched as the recovery image (Reload at power-on, or fwA CRC failure); it is
  worth more than the 704 KB. Use the free tail 0x1FF000 only. Not known yet: whether fwB's own web upload writes
  to fwA (0x050000), which would make Reload + web upload a full SPI-free recovery.

---------------------------------------------------------------------------------------------

## 10. Case studies (symptom, cause, fix)

| Symptom | Cause | Fix | How it was found |
|---|---|---|---|
| Station page buttons dead after our edit | Page edit shifted the fixed `var slanV=""` offsets so the server wrote `en` into the wrong place | Length-preserving edits with anchors asserted | Opened the served page and ran its script in node |
| 27 % of pings slow on WPA3, 12 % on WPA2 | The router kept re-sending its Block Ack request; stock sent the response unencrypted and PMF routers drop it | Encrypt the Block Ack action (CCMP) via `batx_slot` | The telnet console printed `Rcv Wcid(1) AddBAReq` continuously; it stopped after the fix |
| Never joined the ESP32 AP | SAE reply wait of 300 ms, ESP32 needs longer | `SAE_WAIT 2000` | Logs showed 3 commits and `e006` |
| ESP32 disconnects the board a few minutes after joining | The AP's SA Query ("are you still there?") was never answered | `action_rx`/`sa_query_send` | `saqbad` proved the test can fail; `saq` answered |
| Fallback to WPA2 never connected; sometimes restart | Auth message algorithm left at 3, stock sender refuses it silently | `stock_login()` resets it to 0 | `sanity check failed. BUG!!!!!` in the telnet console at every `e006` |
| Forged unprotected deauth disconnected the board | Stock obeys any deauth from the BSSID | `leave_rx` (SA Query policy, 5.4) | `forge deauth uni` baseline measured before the fix |
| Pings from the ESP32 failed after it rebooted | The ESP32 forgot the board's IP (the board does not re-request DHCP) | Default the sketch's `staIp`/`sta` to the board's IP/MAC | Counters "0 ok 20 lost" and no IP event in the log |
| `vanish` test did not exercise the "obey" path | `ESP.restart()` sends a clean protected deauth first | `abort()` | The board's link went down before the forged frames were sent |

---------------------------------------------------------------------------------------------

## 11. Known gaps and how to continue

| Item | State | Notes |
|---|---|---|
| IGTK / BIP verification | not implemented, decision in 5.4 | Stock ignores broadcast deauth anyway |
| Power cycle test on current build | **not done** | needs unplugging; do 5 cycles and record |
| H2E (`sae_pwe` hash-to-element) | not implemented | Routers that require H2E (WPA3-only with H2E mandatory) will not work. Needs the SSWU hash-to-curve in `lib/sae` |
| SAE anti-clogging token | not implemented | Needed under load or on APs that demand a token |
| Better RNG | not done | Find a hardware source (MT7628 has a random register? unchecked) or collect more entropy |
| Rare hang | open (9.2) | |
| Non-English web pages | not patched | Only the English pages carry the WPA3 choices |
| Other firmware versions | untested | Addresses are for 7.03T. Re-derive with section 3 |
| Auto Block Ack (own AddBA request) | `AutoBA` set to 0 on our board | Only the response is protected; if enabled, the board's own request would go out unencrypted |
| USR features (Goal 2) | see `TASKS.md` | One fixed Modbus request is the current state |

### 11.1 If you are handing this to someone new, tell them

1. Read sections 0 and 7 before touching the board.
2. Run `./build.sh test` (needs `gcc-mipsel-linux-gnu`, `libssl-dev`, and the `lib/hostap` and `lib/micro-ecc` clones from README).
3. Make a backup, verify it twice (section 1.2).
4. Reproduce the current state: `./build.sh`, upload, run the suite.
5. Make **one** change (section 6.1), test it, record it in `docs/WPA3.md`.

---------------------------------------------------------------------------------------------

## 12. Glossary

| Term | Meaning |
|---|---|
| SAE | Simultaneous Authentication of Equals, the WPA3-Personal login (a password-based key exchange) |
| PMK / PTK / TK | Pairwise master key (from SAE) / pairwise transient key (from the 4-way handshake) / the 16-byte encryption key inside it (bytes 32..47) |
| 4-way handshake | EAPOL exchange after association that derives the PTK and delivers the group key |
| PMF / 802.11w | Protected management frames |
| SA Query | Request/response that lets an AP check a station is still there before it believes an unprotected disconnect |
| IGTK / BIP | Group key for protecting broadcast management frames / the integrity method (AES-CMAC) |
| CCMP | AES-CCM encryption used for unicast frames |
| H2E | Hash-to-element, the newer way to derive the SAE password element |
| XIP | Execute in place: running code directly from memory-mapped flash |
| uImage | U-Boot image container (64-byte header + data) |
| eCos | The real-time OS in the board |
| `pAd` | The Wi-Fi driver's main structure (Ralink/MediaTek style) |
| MLME | The driver's management state machines (auth, assoc) running on one thread |
| EABI | Embedded ABI calling convention: arguments 5-8 in registers `t0-t3` |
| Telemetry ring | The 8-entry code buffer reported through the polled Modbus register address |

## Serving a page from flash (XIP page, 2026-12-15)

Goal: a web page bigger than the stock slots, without growing the unpacked image.

1. **Read the loader first.** The page loader 0x800098c0 treats a file-table entry (28 bytes, see docs/WEBUI.md s7) by its flags halfword (+12):
   bit 0 = LZMA page, bit 3 = "ready". With flags 9 and a non-zero page pointer in word 4 (+16) the loader returns the entry untouched, and the
   release function 0x80009868 does not free a page whose bit 3 is set. So the page pointer can be any readable address, including flash
   (memory-mapped uncached at 0xBC000000 + flash offset).
2. **The serve step** (0x80009d88) calls `entry[1](ctx, entry[4])`. A handler that sends data uses `0x8000beac(ctx, data, start, length)`, which is a plain send.
3. **Handler in flash** (`src/uipage.c`, linked into the Modbus block): the pointer is an LZMA stream with its byte length in the word before it; it
   allocates (0x801a32e4) the unpacked size (0x8014f540), unpacks with 0x8014f56c, sends, frees (0x801a3500).
4. **Table patch** (`tools/build/ui_slot.py`): entry /EN/hfwds.html renamed in place to /EN/usr.html, flags 9, word 4 = flash address of the stream,
   word 1 = handler address (from `nm modbus.elf`). Sizes stay, so no other page moves. `/index.htm` becomes a one-line redirect.
5. **Check offline** by walking the new table in the finished image, following the pointer into the uImage and unpacking it (must equal the built page).
   The handler itself can only be proven on the board.

Settings written as one request: the shim batches saves for the same page and command in the same tick (`S()` in `src/webui/w610.js`), and only changed ids are sent.


## Engine values and requests without a new endpoint (2026-12-15)

* **Shared RAM:** the serial ring header (`rxb`, 0x8001a3d8) has two free words. `+8` = pointer to the engine's job table (0 = engine not running), `+12` = state of the last Power Meter reset (`seq << 16 | unit << 8 | result`). Flash handlers read them; nothing else is needed because both sides run in the same address space. Allocate once with `fw_malloc`.
* **Text page from flash:** same trick as `ui_page`: a table entry with flags 9 and a page pointer (any valid address) plus a handler address in the flash block. The handler builds text in a `fw_alloc` buffer and calls `send_page(ctx, buf, 0, len)`, then `fw_free`. `/EN/set_lang_zhcn.html` became `/EN/vals.html` this way (name rewritten in place; the whitelist in `mkupload_join.py` allows the 16 bytes).
* **Request from the page to the engine:** write a stock key that nothing uses. `RMPORT` (`SYS_RM_PORT`, type 1 = number; `cfg_get` returns it as a decimal string) is written by the page through `do_cmd` like any setting; the engine polls it with `cfg_get` once a second. Pick keys by counting code references to the key string (lui/addiu pairs): `SYS_RM_IP` and `SYS_RM_PORT` have none, `UPNP_*` are used by a UPnP thread.


## Copy Registers From, long job text (2026-12-16)

* **Link in the job text, not a copy.** `G<first>,<count>,<every>,<slave>,...` after the jobs; `load()` in `src/modbus.c` hands each slave to `job_copy_dev` (`src/jobs.h`), which adds the read jobs `first .. first+count-1` again for that slave and sets `mjob.src = source job + 1` (the byte sits in the old padding, the struct stays 28 bytes). `job_pack` and `vals_page` (`src/uipage.c`) print `src` as the register id when it is set, so a follower sends the source's register id under its own unit id (the Rebus rule; the Node-RED registry keys `regId:unitId`). Refused, all or nothing: a follower of a follower, unit id outside 1-247 or equal to the source's, a unit that already follows that job, no room in the table.
* **`cfg_get` has no length argument.** It copies whatever the stock store holds, so a stack `char cfg[85]` is only safe for short settings. The job text goes to a heap block (`fw_malloc(CFGMAX)`, 600 bytes, in `init.c` and `modbus_run`). Do this before raising the 80-character limit of `M2M_MODPOLLT`: a longer saved value would overflow the old buffers at the next boot (the boot-loop risk).
* **What is NOT done:** a separate flash area for the text (needs a flash-write path that runs from RAM, only provable on the board) and the shared definition pool of Rebus (`_defPool`/`_valuePool`). The follower's definition is copied into the 28-byte job.
* **Slave ranges (2026-12-16):** the slave list of `G` takes ranges, `G0,14,,2-64` = slaves 2 to 64. `load()` expands a range into the same single-slave calls, so the refusal rules above apply to each unit. `JOBS_MAX` is 900 (64 devices x 14 registers); on the board `vals.html` listed 896 jobs and the web server stayed up. Memory per job: 28 bytes (table) + 12 (packet) + 36 (`vals.html`) + `got`.
* Old note, job table was 200 jobs (`JOBS_MAX`): `got` (values seen since the last packet) is sized from it, the packet buffer is 12 bytes a job, `vals.html` 36 bytes a job (`struct gw`, heap).

## Live apply and the restart flag (2026-12-16)

* **Live apply:** `modbus_run` keeps a copy (`cur`) of the job text it runs. About once a second (the `chk` counter, 100 ticks) it reads `M2M_MODPOLLT` again; if the text differs it parses the header with `hdr()` (`<ms>[s][t][g][b]`), clears the job table and `got`, and calls `load()` again, with no restart. `b` in the running or the new text blocks it; `g` (bridge) or 0 ms also wait for a restart. Then `g->pend` = 1 and `vals.html` has the line `P`. Not flashed yet: check on the board that `cfg_get` once a second does not disturb the web server.
* **Restart flag that survives a hardware restart:** the browser cannot see a power cycle, so the engine counts seconds (`g->up`, line `U,<s>` of `vals.html`). The page stores the uptime with the flag and drops the flag when the uptime does not grow like the clock (`checkRestarted` in `src/webui/rebus/script.js`; tolerance 15 s + 10 %). Test: `tools/test/ui_restart.js`. The engine counts also when polling is off or no job is saved (the idle loops), so `U` is there in every mode; only a board whose engine thread never started has no `U` line, and then the flag stays until Reboot from the page.
* **Live Apply switch:** the Modbus panel row `a_live` (Allowed / Blocked) writes or removes the `b` flag in the job text header (`jobsText`, `jobsGet` in `w610.js`); the other header flags are kept when it is saved.

### Telling two hooks apart by the return address (UDP server access control, 2026-12-16)
The RAM area for hook stubs is full (1124 of 1124 bytes). Two more stock `jal` calls were pointed at the existing `stub_disc` and `cm_dispatch` (Modbus block) checks `$ra` first: after the `jal recvfrom` at 0x800201b8 it is 0x800201c0, after the `jal sendto` at 0x800177f4 it is 0x800177fc. Replacing a `jal` keeps its delay slot, so the C hook gets the same eabi arguments (a0-a3, t0, t1) as the stock function and can call the real one (`recvfrom_stock`, `sendto_stock`). Pass the stock call through whenever the feature is not active. Settings of a new feature go into a stock key that no code reads (count the lui/addiu references of its name string; the `(id, name)` table at 0x802172xx gives its id), the page reads them back from `vals.html`, and a "request" such as KICK is a number with a new sequence in a second unused key that the engine polls once a second. Struct copies in the Modbus block need no `memcpy` (not linked): copy by hand.
* **Binary jobs, step 1 of 4 (2026-12-21, PC-tested, not wired into the engine, not flashed):** the format is the Rebus `packJobsBinary` one, byte for byte (little-endian: count u16; per entry batch u8, id u16, name len-u8+bytes, interval u32 ms; a single: device_id u16, device_name, uid, fc, addr u16, qty u16, type; a batch: uid, fc, start u16, qty u16, regs u16, independentPoll u8, then per register id u16, name, off u16, qty u16, type, fc; regs 0 with qty != 0 is a link to the batch whose id is qty = "Copy Registers From"). `job_load_bin` (`src/jobs.h`) makes one job per register (address start + off, slave = uid, register id = the register's id, stored in `mdef.rid` so a follower shares it like Rebus' `_defPool`), links after all other entries, names skipped (the page keeps them in the blob). `packJobsBinary`/`unpackJobsBinary` in `src/webui/w610.js`. Tests: `tests/test_bin.c` loads a blob made by the Rebus packer from the building_j_e config (72 jobs from 20 definitions, 511 bytes), `tools/test/bin_jobs.js` checks the page packer gives the same bytes as the Rebus Python packer. Not in this format: write jobs, live jobs (W610 extras of the text path). Next: the upload handler and flash area (step 2), then the page (step 3).
* **Job table as pools, sized to the config (2026-12-21, PC-tested, not flashed):** like Rebus (`modbus_job.h`: `_defPool`, `_valuePool`) the table is three pools in one heap block (`struct mtab`, `src/jobs.h`): `mdef` (what to read: function, address, count, type, interval; 12 bytes, a follower shares its source's), `mjob` (slave, definition index, due time, flags, offset of its value; 16 bytes), and value bytes (the size of the type, 4 for a write). `modbus_run` loads the text once into a full-size scratch table (`JOBS_MAX` 900, `DEFS_MAX` 256, `VALS_MAX` 6144), frees it (`fw_free` 0x801a3500), allocates a table with half as much again as the config needs (+16 jobs) and loads the text again. The packet buffer (`pack_max(jmax)`) and the `vals.html` buffer (`VBUF_SZ(jmax)`, now a pointer in `struct gw`) are sized from the same count. 11 meters x 14 float registers: about 17 KB instead of 68 KB; 896 jobs (`G0,14,,2-64`) 16 KB for the table instead of 25 KB. A live change that needs more than that table holds (`mtab.full`) keeps the old jobs and shows "restart needed" (`pend`); one that fits is loaded as before. The engine block is 16256 of 16384 bytes: little room left.

## Binary job image in its own flash sector (step 2, 2026-12-21, PC-tested and built, NOT flashed)
The text key `M2M_MODPOLLT` is no longer read by the engine. Jobs, poll interval and flags live in an **image** in the last flash sector (flash offset `0x1ff000`, read at `0xBC1FF000`; the sector was all 0xFF and is outside fwA and fwB's CRC range, still to confirm with the bootloader, see open points).
* **Format** (`src/jobs.h`, `jimg_len`, `job_load_img`), little-endian: `"JBIN"`, crc u16 (`mb_crc` of bytes 6..end), seq u16, ms u16, flags u8 (1 single, 2 transparent, 4 bridge, 8 live apply blocked, 16 Debug COM), next u8, bloblen u16, then the Rebus blob (step 1), then `next` x 14 bytes: slave, func, addr u16, count u16, type, live, every u16 (ms), value u32. The extra entries carry what the Rebus format has no field for: write jobs (func 5, 6, 15, 16) and live jobs. The crc covers everything after it, so a flipped bit or half-written sector is refused (`jimg_len` returns 0, tested for every byte and every cut in `tests/test_bin.c`).
* **Engine** (`modbus.c`): starts from the image; no valid image = idle (serial data goes on to the network). Once a second it compares the 14-byte header with the one it runs; a different header that checks is loaded live (table snapshot on the heap, put back when the new image does not fit, then `pend` = "restart needed"). A sector that does not check (erase in progress) is ignored. `init.c` takes the interval from byte 8 of the image. Old text jobs are NOT migrated: the page must upload them again.
* **Upload** (`src/jobs_up.c`, `jobs_upload`): do_cmd command `JOBS_BIN`, multipart field `jobs` holding the image. The stock dispatcher (0x80015a2c) walks a table of `{name pointer, handler}` at `0x8021816c` (14 entries); `tools/build/ui_slot.py` renames the `LOAD_CERT` entry to `JOBS_BIN` and points it at `jobs_upload` (`mkupload_join.py` whitelists those bytes). The handler finds the field like the stock upload (`0x80005614`), checks the image, switches the SAE hooks off (`struct ram.enabled`), calls the stock `erase(0x1ff000, 0x1000)` and `write(0x1ff000, buf, len)` (same calls as the stock U-Boot setting backup at 0x80012f08; results are ignored there too) and reads the sector back through `0xBC1FF000`; returns 0 or -6. Not tested on a board.
* **Space:** the Modbus block grew from 16384 to 18432 bytes (`MB = 0x4800`, origin `0x9c114000`, in modbus.ld, poll_join.c, check_flash.py, patch_join.py, ui_slot.py, mkupload_join.py); the compressed image still has 24250 bytes free. The SAE flash block cannot grow (web upload limit `0x5800`).
* **Tests:** `tests/test_bin.c` (image, bad bytes, cuts), `tests/test_modbus.c` turns its text jobs into an image (`jimg_get`), so the engine runs the board path.
* **Open before flashing:** bootloader and fwB check of the last sector; the return value 0 of the command handler (the dispatcher continues on a value >= 0, a negative one stops); the page (step 3) that builds and posts the image; ask the user before flashing ([[builds-must-address-bootloop]]).

## The page builds and posts the job image (step 3, 2026-12-21, PC-tested and built, NOT flashed)
* **Page** (`src/webui/w610.js`): `jimgBuild(jobs, o)` makes the image from the page's flat jobs (`{uid,fc,addr,qty,type,interval,val,src}`), `jimgParse(bytes)` reads it back; `mbCrc` is the engine's `mb_crc`. The text job code (`jobsParse`, `jobsText`, `G`/`L` tokens, 255 characters) is gone from the page. Mapping: the read jobs of one (slave, interval) are one **batch** of the Rebus blob (header fc/start = first/lowest, each register `off`, `qty`, `type`, `fc`, register id = its place in the board's list + 1); a follower ("Copy Registers From") is one **link** entry per (own slave, interval, followed batch); write jobs are 14-byte extra entries (`live` is kept if a job has it). The board lists the jobs as: reads by batch (the order of the first job of each slave and interval), then followers, then writes, so a saved list can come back in another order (reads and writes of one slave are separated, same slave with two intervals is two batches). `JIMG_MAX` 4096 bytes and `JOBS_MAX` 900 jobs are the only limits; the capacity bar shows bytes. Build errors (a follower of a job that is itself a follower, over 4096 bytes) are shown instead of saved.
* **Upload** (`jobsSet`): a multipart body built by hand (fields `CMD=JOBS_BIN`, `GO=app_config.html`, `jobs` = the image; `FormData` is not used because the PC tests run in jsdom) posted to `/EN/do_cmd.html`; then the page **reads the image back** from `/EN/jobs.html` and compares every byte (the stock handler's status says little: it ignores the flash results), then writes the stock switch `modbuspoll_en`. A different image is reported as a failed save.
* **Read back** (`jobs_page` in `src/jobs_up.c`): `/EN/jobs.html` is a dead entry (index 1 of the 31 merged Chinese pages, `tools/build/ui_slot.py`) given the name back, flags 9, page pointer = the flash sector, handler `jobs_page`: sends the image (`jimg_len` checked) straight from `0xBC1FF000`, or the 4 bytes `NONE`. The name string of that entry is a new whitelist range in `mkupload_join.py` (`0x1b7f04`, 14 bytes).
* **Tests:** `tools/test/jimg.js` (round trip, every flipped byte and every cut refused, size limit; writes `tests/data/page.jimg` with an argument), `tests/test_bin.c` loads that file with the C engine (7 jobs, links share definitions, write value), `./build.sh` runs both. `tools/test/fake_board.js` keeps the image, accepts the multipart post, serves `/EN/jobs.html`; `ModbusPoll_Time` there is only a text view of the image for the tests (`F<job>,<slave>,<ms/10>` = follower), and a text written to it is turned into an image. PC-only tests changed to the image: `ui_copy.js`, `ui_extras.js`, `ui_io.js`; `ui_udpacl.js` now loads the lazy script. The tests that drive the real board (`ui_modbus.js`, `ui_real.js`, `ui_interval.js`, `board_stress.py`, `restart_modbus.py`, `fake_w610.py`) still read and write `ModbusPoll_Time` and are NOT updated: they need the image path before they are used again.
* **Board result 2026-12-21 (flashed, works):** (2) `do_cmd` reads `CMD` only from the urlencoded text after `?` (dispatcher 0x80015a38 -> lookup 0x8000c190 -> parser 0x8000bfa4 splits `req+44` on `&` and `=`), so the page posts to `/EN/do_cmd.html?CMD=JOBS_BIN&GO=app_config.html` with the multipart body for field `jobs`; proven on the board: the handler runs and `/EN/jobs.html` shows the image. (3) a flash page sent from `0xBC1FF000` through `send_page` works. **Flash write rule:** the stock wrappers `0x80071088` (erase) and `0x80071608` (write) refuse everything but erase 0x20000..0x2ffff and write below 0x30000 / at 0x40000 (assert, return -1, found by disassembly); `jobs_upload` therefore calls the unchecked `0x8007032c(off,len)` / `0x800713d8(off,buf,len)` (commit f4ffc66). Still open: (1) the bootloader and fwB check of the last sector; 4 KB capacity against 896 jobs; the real-board test scripts.
