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
4. [X] Register linking ("Copy Registers From"): `L2,3` copies job 2 for slave 3. [*] 2026-12-16: whole-device link `G0,14,,2,3,4` like Rebus (followers send the source's register ids under their own unit id), UI link + mirror + rules, 200 jobs; PC tests and jsdom pass, not flashed; text over 80 characters needs the stock setting measured (docs/MODBUS.md)
5. [X] Aggregated USR packet to TCP 8899 (all jobs updated -> one packet, 94 packets in 45 s, none bad); not yet tried over UDP or the second socket
6. [*] Jobs from the web page: the "Heartbeat Packet Data" box (80 characters, about 7 jobs) in Debug COM mode. Not yet: save to its own flash area, job page, live values, login
7. [*] Write functions 05/06/0F/10, Unit ID per device, SINGLE/BATCH, Live tag, Transparent Package: built, PC tests and panel in Chrome pass; not flashed, not tried on the board (see docs/MODBUS.md). Parked by the user: MQTT, LoRaWAN, LoRa Mesh, AES-256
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

10. [ ] One UI, not many pages: ship only the USR UI as `index.html` + one CSS + one JS (like the USR firmware) and drop the stock pages and their slots, to free flash and heap. First test every stock page's features in the USR UI (`tools/test/ui_real.js`, real board), list pages safe to drop, then remove them. Keep insert offsets, unpacked size and the 7.03T.90 boot-loop check.
11. [ ] Web server hang: the server stops answering (ping works, port 80 and telnet accept but are silent) after parallel load; stock firmware has it too. 4 parallel requests to `vals.html` already fail. Find the cause (heap or sockets), fix it in our handlers, and make the UI send one request at a time. Test with the stepped load test up to 8 parallel.
12. [ ] Real tests of Modbus configuration, polling and Copy Registers against `rtu_sim.py` (simulated slaves on /dev/ttyUSB0), driven through the real UI.

## Suggested order

1. Fix or bound the hang.
2. Receive replies, then jobs and decoding.
3. Aggregated packet: the first point where the W610 sends data like USR.
4. Saving and web editing of jobs.
5. MQTT, logger and the rest.
