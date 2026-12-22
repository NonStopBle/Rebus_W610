# Modbus engine on the W610 (2026-12-15)

What runs, where it sits, and how it was tested. Rules for new builds are in `firmware_skill.md`.

## Parts

| Part | Where | What |
|---|---|---|
| `src/jobs.h` | included by the block and the PC tests | job table (64), request frames, reply checks, grouping of neighbouring reads, value storing, USR packet. No firmware calls, no writable statics |
| `src/modbus.c` | flash block at `0x9c118800 - 0x2000` (8192 bytes, `modbus.ld`) | reads the jobs, polls over the data UART, collects replies, sends one packet when every job has a new value. Entered once from the poll thread; never returns |
| `src/poll_join.c` | RAM, the old heartbeat function | waits for the data UART and 5 s, reads the settings (`init.c`), jumps into the block when Debug COM is on |
| `stub_rx` in `src/hooks.S` | RAM | tap on the stock serial thread (see below) |
| `to_net` | main flash block, slot 9 (offset 76) | sends to the network: same code as the stock heartbeat |

The block sits in the free bytes between the end of the compressed firmware and the SAE flash code. The build checks the gap
(`free before Modbus block` in the output; 233 bytes left on 2026-12-15).

## The serial tap

The stock `uart_thread` (entry `0x80023900`) reads the serial port and calls `0x800207d8(buf, len)` to send the bytes to the network.
A second reader cannot work: the stock thread takes every byte first (seen: replies arrived on TCP 8899, our engine got nothing).
`stub_rx` replaces the first two instructions of `0x800207d8`. While the engine is active (word 0 of `rxb`, `0x8001a3d8`) and the
caller is inside `uart_thread`, it copies the bytes into a 128-byte ring (`rxb + 16`, counter at `rxb + 4`) and returns without
sending. In every other case it runs the two replaced instructions and continues in the stock function (AT replies etc.).
A read request must therefore get a reply of at most 128 bytes: `MAX_SPAN` is 50 registers.

## Jobs

Application page, panel "Modbus Polling" (in the style of the USR web page; `src/mb_ui.html` and `src/mb_ui.js`). The switch
"Modbus Polling" (stock setting M2M_MODPOLL) is independent of the heartbeat: no Debug COM box and no heartbeat needed. If both
Modbus polling and the heartbeat are on, Modbus polling runs (one thread; the heartbeat waits). The panel saves "Modbus Polling
Time" (stock setting M2M_MODPOLLT, nothing else uses it) as `<ms> <jobs>`:

`slave,func,addr,count,type[,every];...`, `L<job>,<slave>[,every]` and `G<first>,<count>,<every>,<slave>[,<slave>...]`
* compact form (2026-12-16): an empty slave, function, count or type repeats the job before, so `13,3,3203,4,7;,,3059,2,9;,,3083` is three jobs of slave 13. Old texts have no empty fields there and read as before. Tested on the board. This is what lets a whole original Rebus file fit the 255 characters (194 for the 8-device file `rebus_config_..._building_j_e.json`).
* import/export: Modbus panel `Jobs Config` IMPORT/EXPORT and Device page `Device Configuration` FETCH/IMPORT/EXPORT/COPY/APPLY (src/webui/w610.js). Reads own files and original Rebus files (BATCH jobs with `sub`, `linkedTo` followers -> G tokens, XOR-hex passwords); job and register names, logger, MQTT maps, LoRa, RTC and mesh are not stored on this board and are skipped. Test: tools/test/ui_io.js.

* the panel: one card per slave with a table of jobs (function, address, quantity, type, every); "Copy" on a card makes a new slave
  whose jobs are `L` links to the jobs of that card ("Copy Registers From"); the line under the table shows the saved text and its length
* decimal numbers; `func` 1-4 (read coils, discrete inputs, holding, input registers); `type` is the USR number
  (0 INT8, 1 INT16, 2 INT32, 3 INT64, 4 UINT8, 5 UINT16, 6 UINT32, 7 UINT64, 8 FLOAT16, 9 FLOAT32, 10 FLOAT64)
* `<ms>` is the default interval; `every` is in 10 ms ticks (the panel shows ms), default the `<ms>` in front
* `L2,3` = same function, address, count and type as job 2 (counting from 0), for slave 3
* `G0,14,,2,3,4` = **Copy Registers From** (2026-12-16, the Rebus feature): the read jobs 0-13 (one whole device, counting from 0) again for slaves 2, 3 and 4.
  An empty `every` keeps the intervals of the source, a number (10 ms ticks) replaces them. The saved text holds the 14 registers once plus about
  3 characters a meter; the engine expands it into the job table (`job_copy_dev`, `src/jobs.h`). Rules, as in Rebus: a follower of a follower is refused,
  a unit id that is not 1-247, equal to the source's, or already following that job is skipped, writes are not copied, the table must have room for the
  whole device or none is added. A follower sends **the register id of its source** under its own unit id (`mjob.src`; `job_pack` and `vals.html`);
  the Node-RED registry keys values by `regId:unitId`, so the decoder tells the meters apart. Test: `tests/test_jobs.c`, `tests/test_modbus.c`
* the page (`src/webui/rebus/script.js`, `w610.js`): "Copy Registers From" on each card, a link and not a copy. The device follows a device above it
  (the text refers back to earlier jobs), shows a read-only mirror of its read registers with its own Unit ID and values, has no registers of its own,
  and edits of the followed device show at once. The followed device cannot be deleted while it has followers, no chains, unlinking leaves an empty
  device; the save is refused with the reason when a follower's Unit ID is the source's, a duplicate, or outside 1-247. Test: `tools/test/ui_copy.js`
* **RAM: the engine still holds one 28-byte job per follower register** (the definition is copied into the table); Rebus keeps one shared definition pool and
  only separate values. What is shared is the saved text and the register ids. The table grew from 64 to 200 jobs (`JOBS_MAX`, 5.6 KB; the packet and
  `vals.html` buffers grow with it, about 12 and 36 bytes a job). The job text is read into a 600-byte heap block (`CFGMAX`), not an 85-byte stack buffer
* **Text length: 255 characters.** Measured on the board 2026-12-16 (build with the 600-byte heap block): the stock `M2M_MODPOLLT` stored 255 characters and kept the old value for 256+ (silently); 216 survived a reboot. `JOBTEXT_MAX` is 255. 14 registers for 11 meters are 216 characters (`ui_copy.js`).
* at most 64 jobs; a job with a wrong field is dropped; with no valid job the engine idles and the serial data goes to the network as before
* length: 255 characters (measured, see above); the panel stops at 255
* example used in tests: `100 1,3,0,1,5,1;1,3,2,2,9,10;2,4,10,4,3,5;L2,3;1,1,3,1,4,10`
* the debug job that polled the WPA3 status codes is gone (it needed Debug COM)
* utils.js (shared by all pages) now holds the panel script; 30 helper functions that no page in the image uses were removed to make room

## Packet (same as USR)

`'#' 'f' len(2, little-endian)`, then per job the type byte and the value in little-endian, then a flip byte (0, 1, 0, ...), CRC16
(little-endian, over everything before it), CR LF. Decoder: `tools/test/usr_rx.py`.

## Tests

* PC: `./build.sh test` (`test_jobs`, `test_modbus` with a simulated serial ring and three slaves, `test_poll`)
* Board: `tools/test/modbus_slave.py` on the TTL adapter, then `tools/test/usr_rx.py 192.168.2.100 30`; restarts:
  `tools/test/restart_modbus.py 5` (5 of 5 passed, 17 s to the first packet)

## USR application page features (2026-12-15, built and PC/browser-tested, not flashed)

Job text, now `<ms>[s][t] slave,func,addr,count,type[,every[,value[,live]]];...`

| Feature | How it works |
|---|---|
| Write functions 05/06/0F/10 | `func` 5, 6, 15, 16 with `value` (decimal, up to 32 bit). 5: non-zero = on; 6: low 16 bits; 15: bits of the value, lowest = first coil (up to 32 coils); 16: value in the first one or two registers (up to 8 registers). `every` 0 = write once, otherwise repeated at that interval. Writes are not in the USR packet and cannot be linked ("Copy" skips them). Page: the Live/Once box means "once" on a write row |
| Unit ID per device | the number on each device card is the slave address of its jobs (label changed from Device to Unit ID) |
| SINGLE / BATCH | flag `s` after the interval: every job is its own request. No flag = BATCH (neighbouring registers merged, as before) |
| Transparent Package | flag `t`: the raw reply frame of each valid exchange goes to the network; no aggregated packet |
| Live | `live` 1 on a read job: its value is sent in its own USR packet as soon as it is read, and it is left out of the aggregated packet. This is our reading of "Live tag"; there is no live view in the browser yet |

Not done (parked by the user): MQTT, LoRaWAN, LoRa Mesh, AES-256.

Space made for this:

* The Chinese page set (14 pages with Chinese text, offsets in `ZH` in `patch_join.py`) is blanked to spaces; the English UI never loads
  them. Saves about 47 KB of the compressed image, so the Modbus block grew from 2944 to 8192 bytes (`0x9c116800`, now 3752 used)
* The vendor "Registered Package Setting" form (cloud registration packet) and its script are removed from the application page
* 7 more unused helper functions are removed from utils.js
* Page slots cannot grow (the server finds pages by adding up their sizes), so the application page has 798 bytes and utils.js 106 bytes spare
* The saved job text is limited to 255 characters (the stock setting)

Tests: `./build.sh test` (writes, SINGLE, Transparent, Live added to `test_modbus`, `test_jobs`); the panel script was run in Chrome with a stub of the
settings functions (14 checks: round trip of the saved text, write rows, Once, flags, Copy, value check, mode save).

## Debug COM and the serial TX LED (2026-12-16)

* Debug COM = flag `d` in the job text header, switch "Debug COM" in Low Level Communication Configuration (saved by `dtmSave`, `src/webui/extras.js`). On: each new status code of the SAE ring goes out between two poll exchanges as a broadcast read (slave 0, register = code).
* The TX LED blinked with polling and Debug COM off: other devices broadcast `AEI_DISC|...` to UDP 5501 about once a second; `disc_recv` only swallowed `AEI_DISC_USR|`, so the stock Socket B thread wrote the rest to the serial port. Fixed in `src/disc.c`: every `AEI_DISC...` datagram is swallowed while Discovery is on. Not yet confirmed on the board (LED check).

## UDP server access control (Socket A, 2026-12-16, built, not flashed)

Stock behaviour measured on the board: Socket A as UDP server (port 2102) sends the USR packet only after a datagram came in, and only to the last sender (the receive thread at 0x80020198 lets `recvfrom` write the sender straight into the reply address 0x802baf98; the send function 0x80017798 does `sendto` to it). Packet gap 1.43 s, same as TCP.
Now (`src/udpacl.c`, `src/udpsock.c`): the call `recvfrom` at 0x800201b8 and the call `sendto` at 0x800177f4 jump through `stub_disc`; `cm_dispatch` tells them from the Connection Monitor hooks by the return address (0x800201c0, 0x800177fc) and goes to `udp_recv` / `udp_send`. They act only while Socket A is a UDP server (flag 0x802c41bd, socket 0x8023eac8) and the engine has read a setting; otherwise the stock call runs.
* Setting `M2M_REMOTE_HRTPAT` = `<A|S>,<S|D>[,ip...]`: Auto or Specify, reply to the client's Source port or This device's port (`M2M_NET_PORT`), up to 10 allowed IPs. Read once a second in `pm_check` (live).
* Receive: Specify drops every sender not in the list (it never reaches the serial port); Auto remembers the 10 most recent distinct IPs (the least recently heard is replaced). The 9-byte payload `#*!@#$%\r\n` is never forwarded: Auto frees the slot, Specify revokes it until the next restart or save.
* Send: one `sendto` per allowed client that has a port (a listed IP that never sent has none, unless Reply To is This Device's Port). With nobody to send to the call returns the length, so the stock loop ends.
* KICK: the page appends `;seq * 256 + slot` (255 = all) to the access control text (same key `M2M_REMOTE_HRTPAT`); a new seq removes the slot (Specify: revoked). **Never write `SYS_RM_EN` (0x01070100):** the stock web server reads it as "remote management enable" (with `RMIP` 0x01080300 and `RMPORT` 0x01090100) and starts its Wi-Fi-side listener on port 80 only if it is 1; the first KICK build wrote KICK numbers there and `http://<Wi-Fi IP>/` was refused (found 2026-12-16 in the stock code at 0x8000b0f0-0x8000b1e8, cured by writing 1 back). `vals.html`: `A,<text>` and `Q,<slot>,<ip>,<port>,<rx>,<tx>,<age>,<revoked>` lines.
* Race: the stock receive thread, the engine thread and the page handler touch the table without a lock; the worst case is one datagram dropped or one reply skipped while a setting is applied.
* Space: the Modbus block grew from 12288 to 16384 bytes (`modbus.ld`, `MB`, `stub_disc` target 0x480c); 14,832 used.

## Code in RAM (2026-12-22, image tasks 6 and 7)

The Modbus block is now one link with two places (`src/modbus.ld`): the engine (`modbus.c`), the socket hooks
(`udpsock.c`, `udpacl.c`, `conmon.c`, `disc.c`), `cm_dispatch` and libgcc run from the RAM area at 0x802CD700
(`ram.bin`, unpacked with the image, heap base moved to 0x802ED700). The flash block at 0x9c114000 keeps the entry
words, two far jumps into RAM, the web handlers (`uipage.c`, `jobs_up.c`) and all tables: 3,696 of 18,432 bytes,
so it has room again. Details: `docs/firmware_skill.md` 9.5. Not flashed yet.
