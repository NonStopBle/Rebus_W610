# main_task: Rebus UI on the USR-W610 (patching plan)

Goal: the board's whole web UI is the Rebus UI. No old USR pages stay reachable. The backend (stock settings handlers, our Modbus engine)
is not renewed: Rebus pages talk to the existing settings storage. Speed matters: the old USR UI loads a new HTML page for every menu
entry, ours loads **one** HTML + JS + CSS once and switches panels in the browser.

Priority reminder: WPA3 is the main goal, Rebus features are secondary (see memory `w610-priority`).
Status of 2026-12-15 (evening): nothing below has been committed; the board test of the build is in "Board test" at the end. "Tested" means PC tests (`./build.sh test`), jsdom against
`tools/test/fake_board.js`, or a look in Chrome at the fake board, never the real board, unless it says so.

## Done

| Item | Checked how |
|---|---|
| Modbus engine on the board (jobs, SINGLE/BATCH, writes 05/06/0F/10, Transparent, Live) | earlier sessions, on the board |
| Aggregated packet = Rebus `f` frame: `# dec_mode(0) f len16 \| [type unit regId16 value]* \| flip \| unix time u64 \| CRC16 \| CR LF`, regId = job index + 1 (`src/jobs.h` `job_pack`) | unit tests; not on the board; the time comes from `fw_time`, which may not be a real clock |
| One-load UI: `tools/build/ui/mkui.js` inlines HTML + JS + CSS (unused CSS purged) into one page; old pages blanked, old landing pages redirect | built; page unpacked from the finished image equals `usr_ui.html` |
| hfwds + XIP loader: `/EN/hfwds.html` is now `/EN/usr.html`, flags 9, page pointer = the UI as LZMA in flash (length word before it), handler `ui_page` (`src/uipage.c`, in the Modbus block) unpacks it per request. `/index.htm` redirects. Technique written up in `docs/firmware_skill.md` | image CRC, `check_flash.py`, offline unpack. **The handler never ran on the board**; a bug there breaks every page load |
| Node-RED decoder + mapping generator like Rebus (`src/webui/nodered.js`), Rebus `?` button and modal | decoder run in Node with real packet bytes (values, device time, CRC reject); not in a real Node-RED |
| LAN panel (port role, DHCP server, IP, mask, pool, connected address, stored Wi-Fi IP) | fake board |
| TCP/UDP Configuration (Socket A): mode, protocol, port, address, backup domain IP, max clients, timeout, password; Socket Distribution. Show/hide follows the stock page | jsdom + Chrome look |
| Registration Packet (off / MAC / cloud / custom, first / every, cloud id + password, custom text), Heartbeat Packet (on/off, NET/COM, hex data, interval), Serial AutoFrame (enable, time, length), all with the stock limits | jsdom (saves the right stock keys, refuses bad values) + Chrome look |
| Application Settings: Pulling Interval and Same Interval restored (default `<ms>` of the job text; Same YES = every card uses it, NO = per-card interval). Polling row removed from Low Level; saving the serial port no longer posts the app setting | jsdom |
| Compact sends: only changed ids; saves for the same page and command in the same tick are one POST (socket save 2 -> 1) | jsdom |
| Save status and restart badges like Rebus (`effect` = live / reconnect / restart, badge next to every panel title). On the W610 **every** setting needs a restart: the stock pages and our Modbus engine read their settings once at boot (`modbus_run` reads `M2M_MODPOLLT` only at its start). The port wrongly returned `reboot` (unknown to the badge code, so nothing showed) and called Modbus and polling saves "Live". Now all saves return `restart`, all badges say "Restart Required", the pending state is kept in the browser (`localStorage usr_restart_pending`) across reloads and cleared when the page restarts the board. Rebus keeps the flag in the firmware (`restart_required`, status byte 14); the stock W610 has no such flag | jsdom: badge after save, still there after reload, gone after the restart button |
| **D. Live Values** (Rebus "Live Values: Off / 5 s / 10 s / 30 s" + RELOAD above the register cards, Value column filled). The engine publishes its job table in RAM word `0x8001a3e0` (serial ring header +8); `/EN/set_lang_zhcn.html` is now `/EN/vals.html` (flags 9, XIP handler `vals_page` in `src/uipage.c`) and prints `E` / `R,seq,unit,result` / `J,id,unit,type,ok,hex` lines; the page decodes them with the type table; row id = job index, packet id = index + 1 | jsdom against the fake board (`tools/test/ui_vals.js`); handler never ran on the board |
| **B. Power Meter reset** (panel "Modbus Power Meter": unit, brand, model, RESET). The page writes `seq << 8 \| unit` to the stock key `SYS_RM_PORT` (page name `RMPORT`, id 0x01090100, a number nothing in the firmware uses) through `do_cmd`; the engine reads it about once a second (`cfg_get`), runs `pm_reset` (read register 5679, write [2021, semaphore] to 4999-5000) between two polls, and keeps the result in RAM word `0x8001a3e4` (`seq << 16 \| unit << 8 \| result`) which `vals.html` prints; the page polls it up to 15 s. A value present at engine start does nothing (no repeat after reboot). The stock `cfg_set` was NOT needed | `test_modbus` (FC03 5679 then FC16 4999 data, results 1/2, no repeat at start); jsdom. Needs a saved job and polling on |
| **G, H, I, J panels** (`src/webui/extras.js`, one table): Low Level Stock Settings (Data Transfor Mode = the polling switch, 485 mode `m2m_udlx`, baud adaptive `m2m_aabr`, 485 selector switch `trxen_en`, delay `trxt_Time` 1-350 us); HTTPD Client Mode (mode long/short `httpdscmode_en`, write-only timeout id 0x113e0200, header mode new/old, server, port, type, path, Connection / User-Agent / Content-type for old, Custom HTTP Header for new, read through `httpd_client.html`, saved with CMD `WIRELESS_BASIC`); Timeout Reboot + Reboot Time (60-65535 s, 1-720 h), Remote Upgrade + Remote Monitor (`management.html`); Port Mapping (UPnP, 0-65535 ports, 0-1000 s). The Administrator Account panel was removed on request (User Management stays). Names `httpd_mode`, `httpd_head`, `monitor_to` are found by id when the handler prints another name | jsdom against the fake board (`tools/test/ui_extras.js`): panels exist, dependent rows hide, bad values refused, saves reach the stock ids. **Not checked on the board:** that the real pages print these names and accept the ids |
| Copy Registers From (2026-12-16, like Rebus) | a device follows another device above it: the card has no registers of its own, shows a read-only mirror, has its own Unit ID; saved as `G<first>,<count>,<every>,<slave>,...` after the jobs; the engine expands it (`job_copy_dev`), a follower sends the source's register ids under its own unit id; no chains, the followed device cannot be deleted. The per-register `L` link of the first version is still read by the engine. **RAM: one 28-byte job per follower register, not a shared pool as in Rebus. Job text limit is 255 characters (measured on the board; the UI `JOBTEXT_MAX`, tests lower it to 80 on purpose)** | `tests/test_jobs.c`, `tests/test_modbus.c`, jsdom `tools/test/ui_copy.js` (fake board runs the same loader); never on the board |
| Logout button + old pages | Logout posts wrong credentials to `/EN/management.html` so the browser forgets the Basic login, then reloads. No login page: the board's Basic login is used. Blanked old pages now redirect to `/` instead of showing nothing | built; not run on the board |
| Mojibake (`â`, `âœ•`) fixed: buttons are `DUP` / `REM` like the current Rebus UI | built page scanned |
| Layout: the page had no `.field-desc` CSS, so hints overlapped the next row. Rule ported from Rebus `style.css`; every class used by the page now has CSS (check: `missingcss.js` idea, list classes used without a rule) | Chrome screenshot |

Socket B is **never shown or written** by the panels: it is reserved for Discovery (user decision).

## Board test 2026-12-16 (real board, build with MAC line)
`/`, `usr.html` and `vals.html` (job values and `M,<mac>`) work on the board; `ui_real.js` ALL PASSED and restores the job text; `ui_modbus.js` polled 11 simulated slaves. Stock `M2M_MODPOLLT` holds 255 characters (`JOBTEXT_MAX` 255). Still open: C Discovery, web server parallel-load test, dropping old pages, shared RAM pool, live reload.

## Not built yet

### C. Discovery page and firmware
**Status 2026-12-16: built, PC-tested, NOT flashed.** `src/disc.c` (recv hook `disc_recv` via `stub_disc` at 0x80028c38, beacon `disc_beacon` once a second from `pm_check`, peers in `struct gw`, shown as `D,<age>,<beacon text>` lines of `vals.html`); the beacon has the board's IP as an 8th field (stock `recv` hides the sender). Discovery is on when `M2M_NET2_PORT` is `5501` (read at engine start; the stock key names `M2M_NET2_*` for Socket B are from the config key list, `SYS_NAME` for the name is a guess). The Modbus block grew to 12288 bytes (base 0x9c115800, the UI blob moved down). Page: `src/webui/disc.js` + section in `rebus/index.html` (graph + table from the real Rebus UI; a click opens the peer); `tools/test/ui_disc.js` passes (the canvas graph itself cannot run in jsdom). Open: board test (needs socket B = UDP 5501 broadcast, which replaces the current socket B setting), whether the stock UDP client binds its local port, `SYS_NAME`, a Discovery on/off row, lat/lon.
Rebus: every device broadcasts UDP `AEI_DISC|name|mac|fw|lat|lon|port` to 5501 every 1 s and listens on 5501; peers are kept 60 s after the last beacon, "active" for 5 s; the page has graph + table, a click opens the peer.
**User decisions 2026-12-15:** use a separate UDP instance, not the user's socket: **Socket B** is the discovery socket; the beacon prefix is **`AEI_DISC_USR`** (`AEI_DISC_USR|name|mac|fw|lat|lon|80`), so Rebus devices do not list the USR board; the page lists `AEI_DISC_USR` peers.
Found in the firmware:
- Socket B thread `udpc_tcpb_thread`, entry near 0x80028bd4 (created at 0x8001ed48 with `cyg_thread_create` 0x8019f5c4). Its loop calls `recv` = 0x80017858(sock = word 0x8023eb68, buf, 4096) at **0x80028c38**, handles the data and writes it to the data UART (0x800241ec); a return of -1 retries.
- Send: stock `extra_send` 0x80017618(sock, data, len) on the same word, guarded by `extra_on()` 0x80018ec4 and flag byte 0x80265df4 (see `to_net` in `src/beat.c`).
Plan:
1. Hook the `jal 0x80017858` at 0x80028c38 with a wrapper in the flash block: call the real `recv`; if the data starts with `AEI_DISC_USR|`, store the peer (name, mac, fw, lat, lon, ip, time) and return -1; otherwise pass the data on. The wrapper must forward untouched when Discovery is off.
2. Beacon every 1 s from the poll thread with `extra_send` (name = setting `HN`, MAC from the stock config).
3. Discovery on/off = Socket B itself: `netb_mode` 1, `netb_protocol` UDP, `netb_port` 5501, `netb_ip` 255.255.255.255. The engine reads these keys; no extra setting. Takes effect after a reboot.
4. Peer list for the page: a free table entry with an XIP handler like `ui_page`. `/EN/uboot.html` (entry 57, 2,203 bytes, unused) can be renamed in place to `/EN/disc.html`. It prints text lines: `S|ip|name|mac|fw|lat|lon` for this board, then `P|ip|name|mac|fw|lat|lon|age_s|active` per peer.
5. Page: nav item "Discovery Devices", section with Graph / Table / Rescan like Rebus (CSS `.disc-*` is in Rebus `style.css` lines 1343-1441), poll the endpoint every 2 s, a click opens `http://<peer ip>/`; a Discovery on/off row; location fields (lat/lon) for the beacon need a stock key (not chosen).
- **Shared RAM:** the handlers (flash) must find data made by the engine/hook. All of our 40-byte RAM struct (`join.h`) is used, but the serial ring header `rxb` (0x8001a3d8, see `stub_rx` in `src/hooks.S`) only uses `+0` and `+4`; **words `+8` and `+12` (0x8001a3e0, 0x8001a3e4) are free**: one for the discovery table pointer, one for the job table pointer (see D). Allocate the blocks with `fw_malloc` once.
- **Open question:** does the stock UDP client bind its local port to `netb_port`? It must, to receive broadcasts on 5501. Only the board can answer (ESP32 bench + a Rebus device on the LAN).
- Risk: highest of all items (patches the stock Socket B thread). Keep the wrapper a pure pass-through when off.

### E. Also parked or left out on purpose
- HTTP client mode (`httpdscmode_en` long/short): its time field `Httpdscmode_Time` is not in `ids.json`, so it cannot be written. Needs the id first.
- 485 switch (`trxen_en`): the W610 has no RS485 pin. Flow control: the page maps only on/off; the stock has none / hardware / software.
- Output Method (the W610 only does TCP/UDP), App Mode (the Modbus Polling switch replaces it), AES-256 encryption, MQTT, LoRaWAN, LoRa Mesh.
- True binary requests: not possible with the stock `do_cmd` handler; the user chose the compact text protocol instead.

### F. Live apply (optional, later)
Rebus applies Modbus job changes live ("Live" badge). The W610 engine reads `M2M_MODPOLLT` once at start, so a changed job list needs a restart. To get "Live" like Rebus: re-read the key about once a second in the main loop and reload the jobs when it changes (the same once-a-second check planned for the Power Meter trigger in B). Then the Modbus panel can say "Active Now".

## Next steps (in this order)
1. Flash `build/upload_join.img` with the web OTA (inside tmux, see the rules) and check: the UI loads at `/` (the `ui_page` handler has never run), login behaviour of `/EN/usr.html`, the panels read and save, a Modbus packet decodes in Node-RED, the packet time.
2. D and B are built (see Done); the board must confirm that `do_cmd` accepts `RMPORT` and that `vals.html` answers.
3. C (Discovery): hook + beacon + page, then the board test with the ESP32 bench.
4. Update `docs/firmware_skill.md` with each new technique (shared RAM words, `cfg_set`, the recv hook).

## Near the end (added 2026-12-15)
1. **One UI instead of many pages.** Ship only the USR UI (`index.html` + one CSS + one JS, as the USR firmware does) and remove the stock pages and their slots, to free flash and heap. Order: test every stock page's features in the USR UI on the real board (`tools/test/ui_real.js`), list the pages that are safe to drop, then remove them. Keep the server insert offsets, the stock unpacked size and the 7.03T.90 boot-loop check.
2. **Web server hang.** The server stops answering after parallel load (ping works, port 80 and telnet accept but stay silent; only a power cycle helps). The stock firmware has it too. 4 parallel requests to `vals.html` already fail, which also returns an empty body. Find the cause (heap or sockets), fix it in our handlers, make the UI send one request at a time, and pass the stepped load test up to 8 parallel.
3. **Real tests of Modbus configuration, polling and Copy Registers** against `rtu_sim.py` (simulated slaves 1-3 on /dev/ttyUSB0), driven through the real UI.

## Board results 2026-12-16 (second session)
- `ui_modbus.js` ALL PASSED on the real board with `rtu_sim14.py` (11 slaves, Copy Registers links `L0,n`): save, reboot from the UI, every slave polled, vals.html and Live Values match, settings restored.
- Web server load (`step.py`-style, parallel GETs): no failures up to 8 parallel; 12 parallel 3% fail, 24+ parallel 30-60% fail (connections unanswered). The board answered normally afterwards each time, ping/web/telnet OK, no power cycle needed. No permanent hang reproduced. The UI queue (2 on the wire) stays under the limit.
- Mobile layout (`@media max-width:820px` in `mkui.js`): 2026-12-16 checked in Chrome at 390 px (page and device cards 312 = 312 px, no sideways scroll); Modbus register rows are a grid of labelled cells on a phone. usr_ui.html rebuilt, not flashed.
- 2026-12-16 later: JOBS_MAX 900 (64 devices x 14 registers), `G` slave lists accept ranges (`G0,14,,2-64`), flashed; see board result below.
- 2026-12-16 08:30: **Live apply built** (PC tests + `./build.sh` pass, not flashed): the engine re-reads `M2M_MODPOLLT` about once a second (`src/modbus.c`) and loads a changed text without a restart; `b` in the header (`100b`) blocks it, and a switch to bridge mode (`g`) or off waits for a restart. `vals.html` gets `P` (saved text is not the running one) and `U,<s>` (engine seconds). The page keeps "Restart Required" with the uptime at the save and drops it when the uptime shows the board restarted (power cycle or button), `checkRestarted` in `script.js`; the Modbus job save shows "Active Now" when the engine runs. The Modbus panel has a Live Apply row (Allowed / Blocked) for the `b` flag; `ui_restart.js` checks it.
- 2026-12-16: Power Meter panel redesigned (desktop and phone); Quick Configuration Low Level has the Data Transfor Mode row, kept in step with Communication Settings; brand name USR-W610; mobile Modbus register cards, Wi-Fi scan Refresh reachable.
- Still open: item 4 (remove stock pages), Discovery on/off + lat/lon, HTTP client time id, flashing and board test of all of the above.

## Next task (user, 2026-12-16): use the old USR pages as spare space
The blanked old pages free flash (49 KB). Find a way to use that flash as working space for more features. Flash is not RAM: tables the engine writes (jobs, values, packet) must stay in the heap, so the flash space can hold code, constants, the UI blob, or data read at start (a job list that does not fit the 255-character setting). Ideas to check: (1) a bigger job store in a blanked page, read by the engine at start; (2) more code in the Modbus block; (3) shrink RAM per job (28 bytes, `vbuf` 36 bytes a job) so 900 jobs need less heap. Needs the heap size of the board first.
**Heap measured 2026-12-16** (telnet `os` > `mem`, build with 11 devices polling, 29 threads): total 3106 KB, free 1474 KB, largest free block 1451 KB; network cluster pool 2000 KB, 1380 KB free; tcpcb 128 (122 free), socket 128 (115 free). 900 jobs cost about 28 + 36 + 12 = 76 bytes each = about 68 KB, so RAM is not the limit, flash (233 bytes left in the image) is. Idea (3) is not needed.

## Rules for every step
- Flash only inside tmux (memory `flash-in-tmux`); never change a page's compressed size or later pages move (memory `w610-web-page-offsets`)
- Keep the stock unpacked image size (memory `w610-padding-bootloop`); check each build against the 7.03T.90 boot loop (memory `builds-must-address-bootloop`)
- Update `docs/firmware_skill.md` with each new technique
- No attribution lines in commits (memory `no-claude-coauthor`)

## Board test log
(see the end of the session notes below; filled in as the test runs)
