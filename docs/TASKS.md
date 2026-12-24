# Main tasks

`[X]` = implemented and seen working on the board. `[ ]` = not done; "partial" or "needs test" `[*]` = skipped, not done or not tested (reason on the line).
says how far it is. Compared with the USR sources on 2026-12-14.

## Goal 1 (main): WPA3

- [X] Read, write and recover the flash over SPI
- [X] Upload patched firmware from the web page
- [X] Run our own code, including from flash
- [X] SAE handshake, checked against hostap
- [X] Join a WPA3-only network
- [X] Join a WPA2/WPA3 mixed network
- [X] WPA3 and WPA2/WPA3 choices on the web page
- [X] Site survey shows WPA3
- [X] Fix WPA3 ping jitter
- [X] PMF: SA Query, protected deauth/disassoc
- [X] Unprotected deauth/disassoc: ask the router with SA Query first (forged ones are ignored, 2026-12-15)
- [*] PMF: IGTK (broadcast protection). Skipped on purpose: stock already ignores broadcast deauth/disassoc, see docs/firmware_skill.md 5.4
- [X] Fix the restart after repeated unanswered logins (WPA3 setting, WPA2-only router): the fallback to stock login was refused because the algorithm stayed 3
- [X] Router restart and group rekey tests
- [X] Hand-off guide: docs/firmware_skill.md
- [*] Not tested yet: phone hotspot, heartbeat NET direction, Apply pressed in a real browser
- [*] Power cycle test on the current build (needs unplugging the board)
- [*] Rare hang from 2026-12-14: not seen again, cause unknown

## Goal 2: behave like USR

### Foundation
- [X] Room for our code (little is left)
- [ ] Our own threads (partial: only the replaced heartbeat thread)
- [ ] Find stock functions: serial receive, sockets, settings, web requests (partial)
- [ ] Debug output (partial: telnet and status codes; UDP log unconfirmed)

### Modbus engine
- [X] Poll one fixed request, up to 100 Hz, interval from the web page
- [X] Debug COM switch between polling and normal heartbeat
- [ ] Receive replies with timeout and CRC check (built, not working)
- [ ] Multiple jobs with their own intervals, batch reads
- [ ] Register linking
- [ ] Decode INT/UINT/FLOAT 8 to 64 bit, byte order (partial: PC only)
- [ ] Power meter reset (PM2200/PM5500)

### Modes and outputs
- [ ] Transparent TCP/UDP to serial (partial: stock feature, UDP not tested)
- [ ] Modbus TCP to Modbus RTU mode
- [ ] Switch cleanly between transparent, Modbus TCP and polling
- [ ] Aggregated data packet over TCP/UDP, same format as USR
- [ ] MQTT publish and subscribe with topic mapping

### Configuration and web page
- [ ] Save jobs, device names and groups to flash
- [ ] Web API for jobs and settings, with login
- [ ] Web pages for jobs and device cards
- [ ] Live register values on the web page
- [ ] Monitors: connection, MQTT, serial
- [ ] Config export and import
- [ ] User password and accounts (partial: stock login only)

### Extras
- [ ] Time sync for timestamps
- [ ] Data logger with CSV download
- [ ] Online log over UDP
- [ ] LAN discovery
- [ ] Firmware update with signature check
- [ ] Factory reset and reboot from the web (partial: stock reboot)

### Needs extra hardware
- [ ] Board photos: chips, spare UART/SPI pads
- [ ] LoRaWAN join and uplink
- [ ] LoRaWAN downlink, config page, send test, monitor
- [ ] LoRa mesh
- [ ] OLED status display

## Modbus like USR: step list (started 2026-12-15)

Tested on the board with a simulated Modbus RTU slave (slaves 1-3) on the TTL adapter at the data UART
(`tools/test/modbus_slave.py`) and a packet decoder on TCP 8899 (`tools/test/usr_rx.py`).
Image: `build/wpa3_full_patch.img`. Code layout and the serial tap: `docs/MODBUS.md`.

1. [X] Host job engine `src/jobs.h`, tests `tests/test_jobs.c`, `tests/test_modbus.c`: 64-job table, per-job intervals, request frames, reply checks, USR data types
2. [X] Receive on the board: tap on the stock serial thread (`stub_rx`), timeout, CRC check
3. [X] Job table on the board: scheduler, batch reads of neighbouring registers of one slave (seen on the slave: one read for two jobs)
4. [X] Register linking ("Copy Registers From"): `L2,3` copies job 2 for slave 3. 2026-12-16 (user tested `build/wpa3_full_patch.img` on the board): whole-device link `G0,14,,2,3,4` like Rebus (followers send the source's register ids under their own unit id), UI link + mirror + rules, 200 jobs; PC tests and jsdom pass; job text up to 255 characters (stock setting measured on the board 2026-12-16, 255 stored, 256 refused)
5. [X] Aggregated USR packet to TCP 8899 (all jobs updated -> one packet, 94 packets in 45 s, none bad); not yet tried over UDP or the second socket
6. [*] Jobs from the web page: the "Heartbeat Packet Data" box (80 characters, about 7 jobs) in Debug COM mode. Not yet: save to its own flash area, job page, live values, login
7. [X] Write functions 05/06/0F/10, Unit ID per device, SINGLE/BATCH, Live tag, Transparent Package: built, PC tests and panel in Chrome pass; user tested the image on the board 2026-12-16 (see docs/MODBUS.md). Parked by the user: MQTT, LoRaWAN, LoRa Mesh, AES-256
8. [X] 2026-12-16: 64 devices x 14 registers (`JOBS_MAX` 900, `G` slave ranges like `G0,14,,2-64`): PC tests and jsdom pass; on the board `vals.html` lists 896 jobs and the web server stays up (no real slaves 12-64, so only the table was checked)
9. [X] 2026-12-16 Live apply (engine re-reads the job text once a second; `b` flag and the Live Apply row block it; `P`/`U` lines of `vals.html`; the browser drops "Restart Required" when the uptime shows a restart): PC tests and `./build.sh` pass; user tested the image on the board. Mobile layout, Power Meter panel, Quick Low Level Data Transfor Mode row: Chrome checks only.
13. [X] 2026-12-16 UDP server access control on Socket A (Rebus "IP Access Control", Reply To, leave payload, KICK): `src/udpacl.c` (rules, `tests/test_udpacl.c` passes), `src/udpsock.c` (hooks on the stock receive at 0x800201b8 and send at 0x800177f4, told apart by the return address in `cm_dispatch`), setting text in the stock key `M2M_REMOTE_HRTPAT` (id 0x11310200, no code reads it), KICK as `;seq*256+slot` after the text (the first build used `SYS_RM_EN` 0x01070100, which the stock web server reads: it switched off the web page on the Wi-Fi side; fixed 2026-12-16, see MODBUS.md). Page: Socket A rows, Allowed IPs list, KICK per client in the Connection Monitor (`tools/test/ui_udpacl.js` passes). Modbus block grew to 16384 bytes (base 0x9c114800). Flashed by web OTA 2026-12-16 (`logs/flash_udpacl.log`), no boot loop; `tools/test/udp_acl_board.py` ALL PASSED on the board (Auto, Specify drop and accept, serial port quiet for dropped data, leave payload, Reply To device port, KICK). Two client IPs at once (PC wired + Wi-Fi) and the full 10-address text (157 characters) were tested on the board 2026-12-16 with `tools/test/udp_acl_two_ip.py`: ALL PASSED (run `rebus_sim.py <jobs.json> /dev/ttyUSB0 57600`: the data UART is 57600 baud). The first datagram after a restart is handled by the stock code (its thread is already blocked in the stock receive). Socket A restored to TCP server 8899, setting text back to the stock default `Heartpkt`.
10. [ ] Next task, another time (user): use the flash of the old, unused USR pages as spare space for more features (flash holds code, constants and data read at start; the job, value and packet tables stay in RAM). See docs/main_task.md "Next task"
8. [ ] Power meter reset (PM2200/PM5500), MQTT, data logger: no room left in the image (233 bytes), needs space first

## USR web UI on the W610 (added 2026-12-15, in progress)

Wanted by the user: ONE USR page (`USR_Adapter_Firmware/index.html.gz` 10,325 bytes + `script.js.gz` 18,033 bytes) that replaces ALL stock W610 web pages. No old page is kept.
It is rerouted to the W610 settings, with a small backend for Application settings only (no network settings). Also script generation and device discovery.

Measured 2026-12-15 (LZMA, comments and indentation stripped): `index.html` 87,748 -> 8,199 bytes, `script.js` 72,171 -> 13,483 bytes, about 21.7 KB together.
Space: the 41 page slots of the image add up to 93,964 bytes (the biggest single slot is 7,604), so freeing them all gives about four times what the UI needs.
The problem is not the total but that no single slot is big enough. Many slots are back to back (e.g. 2042984 + 1927 = 2044911), so merging a run of them into one is the way to try.

Rule from the user: no splitting into many pages like the old firmware. ONE file, `index.html`, with the CSS and the script inside it (one request, one decompress).
Merging slots is only how the one file is stored, never several pages.
Concept: the USR way, fully. A single page that stays loaded; settings and live values go by background requests, no form submit and no page reload
(the stock `subForm` posts a hidden form to `do_cmd.html`, which reloads the page; that is the old concept and is not used).

**Session division**: MAIN does steps 1, 2, 5, 6. SUB does steps 3, 4 (USR page under `src/webui/`).  MAIN keeps stock login.

### Server analysis (MAIN)

1. [X] Web server reverse-engineered: string table at ~0x1b7f20, linear scan lookup, per-slot LZMA sub-streams with 5-byte headers, insertion offsets preserved by same-size compression. POST to `do_cmd.html` via `CMD=...&GO=...&SET0=id=val`. See `docs/WEBUI.md`.
2. [X] Slot-merging strategy documented: merge contiguous slots 11-12 (mb.html + fast.html = 5,672 bytes) or extend to include slot 9 (index.html) -> 8,011 bytes. USR compressed should fit in 5.7-8.6 KB. See `docs/WEBUI.md` section 4.
3. [ ] Cut the USR files down (SUB): remove login, network, WiFi scan, WebSocket and test panels; keep UART, Application, Socket, Jobs, device cards.
4. [ ] Reroute shim (SUB): USR REST calls to stock `getCfg` / `form2Cfg` / `subForm('do_cmd.html')`. Fake board + Chrome tests.
5. [ ] Generate scripts: build the job text and the cards from the USR device list. Extend `patch_join.py` to insert new page and remove old ones. Make `./build.sh` pass.
6. [ ] Update TASKS.md (mark done [X], untested = [*]) and firmware_skill.md (explain every technique).

### Interim only (dropped)

7. [ ] Wi-Fi (station, WPA3), network and system settings have no page any more: decide how they are set (telnet `os` menu, or keep them in the USR page later). Keep a way back: SPI restore
8. [ ] Must still pass: server insert offsets (378, 23281) are only needed by the old Application page and can go with it, but check what else the server writes into pages; boot loop check; `./build.sh`
9. [*] USR-style cards on the stock Application page (CSS in `src/mb_ui.html`, built, not flashed; tmux `epg_ui` stopped 2026-12-15). The stock page stays on the old concept

### Near the end (added 2026-12-15)

10. [*] 2026-12-16 first step done: 16 stock test and frame pages blanked (`BL` in `tools/build/patch_join.py`, 14,974 bytes compressed, sizes and offsets unchanged; build 843,588 bytes, 36,307 bytes free before the UI); flashed by web OTA, no boot loop in 4 minutes, kept pages load. `/log.html` and `/EN/opmode.html` still return text (not blank). Rollback image: `firmware/rebus_patch.img`. Not done: power cycle test, `ui_real.js`/`ui_modbus.js` on this build, dropping more pages. One UI, not many pages: ship only the USR UI as `index.html` + one CSS + one JS (like the USR firmware) and drop the stock pages and their slots, to free flash and heap. First test every stock page's features in the USR UI (`tools/test/ui_real.js`, real board), list pages safe to drop, then remove them. Keep insert offsets, the unpacker check (`loader.py` simulate) and the 7.03T.90 boot-loop check.
11. [*] 2026-12-16 not reproduced: stepped load 1 to 8 parallel requests (`vals.html` and `/`, fresh connections, Python) all answered, slowest 0.3 s, board still up after. Earlier hang was seen with browser traffic, so keep-alive or open sockets may matter; browser-side test not done. Original note: the server stops answering (ping works, port 80 and telnet accept but are silent) after parallel load; stock firmware has it too. 4 parallel requests to `vals.html` already fail. Find the cause (heap or sockets), fix it in our handlers, and make the UI send one request at a time. Test with the stepped load test up to 8 parallel. **Update 2026-12-16 evening:** wired stalls were the 128-entry socket zone (closed connections hold a socket + tcpcb about 12 s): `maxsockets` is now 256 (+157 KB heap of 1477 KB free), wired 3 and 6 parallel loads all answered, slowest 1.4 s. The UI is a core page + a second script loaded on first use (`/EN/usr2.html`), both gzip + base64 (page 173,024 -> about 53 KB). Over Wi-Fi the stock driver sometimes writes a segment's own Ethernet/IP/TCP header over its first 66 payload bytes (7% of 53 KB loads, stock pages too, never wired), so the page checks the gzip CRC and reloads itself; other large Wi-Fi reads are not protected. Root cause in the stock Wi-Fi send path not found. Free clusters settle at 995,328 at idle (not a leak).
12. [X] 2026-12-16 Real tests of Modbus configuration, polling and Copy Registers against simulated slaves (`rtu_sim14.py` on /dev/ttyUSB0), driven through the real UI in Chrome: `tools/test/ui_modbus.js` ALL PASSED (11 devices saved, board restarted, slaves 1-11 polled and 12-14 not, `vals.html` and Live Values match, job text restored)

## Image and flash knowledge (infra, started 2026-12-22)

Goal: know exactly why bigger images boot looped, remove the limit, and use the full flash and RAM.

Known (2026-12-22, disassembly + PC simulation):
* U-Boot copies the uImage data (no U-Boot compression) to 0x80500000 and jumps there. The image's own unpacker (first 9280 bytes) LZMA-decodes the stream at 0x80502440 into 0x80000400; its stack grows down from 0x80500000.
* The stock unpacker has the stock stream end built in: input end 0x805c93cf, its 8-byte BSS at 0x805c93d0, LZMA work area 0x805ca3e0 + 64 KB. A longer compressed stream is cut off and 8 of its bytes are overwritten. **This, not the unpacked size, caused the early boot loops** (`upload_modbus`, `upload_pad`, `upload_step2`, `upload_s2` all fail the simulation; every image that booted passes, except `upload_title`, which loses its last 3 KB of data and still booted).
* The unpacker prints `Z` / `z` / `OK` / `E` to 0xB0000C04, a register of the UART Lite block (0x10000C00, probably UART0). So a serial boot console exists; the pins are not found yet.
* RAM 8 MB (MT7628KN): firmware 0x80000000-0x8023EA00, zeroed at start up to 0x802CD6E0, heap up to 0x805D6000.
* Flash 2 MB: uboot 0x000000, fwA 0x050000, fwB 0x150000-0x1FFFFF (unused, `Image1Try` logic not understood). Web upload limit 0xCE000.

Tasks:
1. [*] (PC only) Find every unpacker instruction that holds the stock end (15 sites) and write `tools/build/loader.py` (patch + simulate). Patched stock == stock byte for byte.
2. [*] (PC only) Build patches the unpacker to the image end (`patch_join.py`) and checks it with the simulation (`mkupload_join.py`). `./build.sh` passes. Not flashed.
3. [X] Board proof: web-upload the old `upload_pad` image with only the unpacker patched. If it boots, the cause is proven and the moved work area (now ends at 0x805deef0, stock 0x805da3e0) is safe. **2026-12-22: booted and stayed up** (ping and web for minutes; fwA header read with telnet `os` / `reg r BC050000..1C` matches the image: header CRC e669d431, data CRC 96357f74). The stock unpacker looped on this same image, so the cause is proven. `/EN/usr.html` 404 is expected: this old build has no `usr.html`. Log `logs/flash_proofpad.log`. Restart and power cycle not yet tested.
4. [X] Flash the current build with the patched unpacker; restart and power cycle test. **2026-12-22:** `build/upload_join.img` web-uploaded (`logs/flash_task4.log`), board restarted and web came back; power cycle (`logs/powercycle_task4.log`): ping back, fwA header words at 0xBC050004/0C/18 match the image, no boot loop.
5. [ ] Serial boot console: find TXD0 on the board, 3.3 V USB-TTL, 57600 (or 115200). Shows U-Boot, the unpacker `OK`/`E` and eCos crashes.
6. [X] Allow a bigger unpacked image: new RAM code from 0x802CD6E0 up, raise the heap base, drop the "unpacked size equal to stock" check. Boot test. **2026-12-22 PC part done:** zero padding over the BSS to 0x802CD700, 128 KB RAM area (`src/ram.c` "RAM1" header; linked by `src/modbus.ld` since task 7), heap base 0x802CD6E0 -> 0x802ED700 (words 0x801a3784/0x801a378c); `mkupload_join.py` checks padding, RAM area and heap words; unpacker simulation passes; `./build.sh` passes (`upload_join.img` 843,540 bytes). Same layout as the proven `p_upload_pad`. Boot test = web upload, restart + power cycle; RAM check = `U` line of `/EN/vals.html` (telnet `reg r` cannot read RAM). **2026-12-22 board: passed** with the task 7 image (first boot, restart, power cycle; U = 4 after the power cycle, then counted up every 10 s; fwA header words match; `/EN/usr.html` 200). Logs `logs/flash_task7.log`, `restart_task7.log`, `powercycle_task7.log`. Task 7 puts the hot Modbus code there.
7. [X] Move code in the flash tail that runs often into RAM; leave setup code and tables in flash. **2026-12-22 PC part done:** the Modbus block is one link with two places (`src/modbus.ld`, all files `-mlong-calls`): RAM area 0x802CD700 holds `modbus.c` (engine, `gw_write`), `udpsock.c`, `udpacl.c`, `conmon.c`, `disc.c`, `cm_dispatch`/trampolines and libgcc (`ram.bin` 14,320 bytes); flash 0x9c114000 keeps the entry words, two far jumps (`mb_far`, `cm_far`), the web handlers (`uipage.c`, `jobs_up.c`) and all `.rodata` (`modbus.bin` 3,696 of 18,432 bytes). Callers unchanged (poll thread -> block+4, `stub_disc` -> block+12). `check_flash.py` follows the far jumps; no `j`/`jal` crosses flash/RAM; `./build.sh` passes. SAE flash block (`flash.bin`) left in flash: runs only at join. **2026-12-22 board: boot test passed** (see task 6). Modbus polling (`ui_modbus.js`, 11 simulated slaves) **passed 2026-12-22**, all 15 checks (`logs/ui_modbus_task7.log`). UDP ACL (`udp_acl_board.py`, Socket A set to UDP server 2102, 3-slave job image, `rebus_sim.py` at 57600) **passed 2026-12-22**, all 14 checks (`logs/udp_acl_task7.log`); Socket A, `Heartpkt` and the empty job image restored after. Discovery **passed 2026-12-22**: 6 beacons in 6 s, a fake peer beacon shows as a `D,` line in `vals.html`.
8. [ ] Bootloader and fwB: does U-Boot read the last sector (0x1FF000, binary jobs) or fwB? Understand `Image1Try`; then decide if fwB (1 MB) can be used. **2026-12-22 PC part done (U-Boot disassembly, `docs/firmware_skill.md` 9.6):** U-Boot never reads 0x1FF000; it touches only the env block 0x30000, fwA and fwB. fwB (0x150000, stock USR V3.1.1.0 of 2016, CRC good, ends 0x1FE4C4) is the **recovery image**: booted when Reload is held at power-on, or when `bootm 0xbc050000` fails (bad magic/header/data CRC). A boot loop with good CRCs does not fall back. `Image1Try` is counted up and saved (64 KB env block erased and rewritten) on every `bootm` unless `Image1Stable=1`; nothing reads it back, and eCos never touches the env. Decision proposed: keep fwB as the recovery image; do not use it for code. Open (needs the board, read-only): does `Image1Try` grow per boot (telnet `reg r BC030000..`), and does fwB's web upload write fwA.
9. [X] Update `docs/firmware_skill.md`: replace the rule "unpacked size equal to stock" with "unpacker limits patched, simulation passes", and explain the unpacker. **2026-12-22 done (PC, docs only):** rule 2 of section 0 replaced; new section 9.4 (stub disassembly table, the bug, `loader.py` patch/simulate, limits left, proof); section 2 diagram, 4.6, build table and 9.1 recipe updated.

## Suggested order

1. Fix or bound the hang.
2. Receive replies, then jobs and decoding.
3. Aggregated packet: the first point where the W610 sends data like USR.
4. Saving and web editing of jobs.
5. MQTT, logger and the rest.
