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

`slave,func,addr,count,type[,every];...` and `L<job>,<slave>[,every]`

* the panel: one card per slave with a table of jobs (function, address, quantity, type, every); "Copy" on a card makes a new slave
  whose jobs are `L` links to the jobs of that card ("Copy Registers From"); the line under the table shows the saved text and its length
* decimal numbers; `func` 1-4 (read coils, discrete inputs, holding, input registers); `type` is the USR number
  (0 INT8, 1 INT16, 2 INT32, 3 INT64, 4 UINT8, 5 UINT16, 6 UINT32, 7 UINT64, 8 FLOAT16, 9 FLOAT32, 10 FLOAT64)
* `<ms>` is the default interval; `every` is in 10 ms ticks (the panel shows ms), default the `<ms>` in front
* `L2,3` = same function, address, count and type as job 2 (counting from 0), for slave 3
* at most 64 jobs; a job with a wrong field is dropped; with no valid job the engine idles and the serial data goes to the network as before
* length: 80 characters (the limit of the stock text boxes). Longer values are not tested on the board, so the panel stops at 80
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
* Still the 80 character limit of the saved job text: about 5 jobs with writes. Raising it needs a test of the stock setting length on the board

Tests: `./build.sh test` (writes, SINGLE, Transparent, Live added to `test_modbus`, `test_jobs`); the panel script was run in Chrome with a stub of the
settings functions (14 checks: round trip of the saved text, write rows, Once, flags, Copy, value check, mode save).
