<div align="center">

<img src="asset/w610_case.png" width="300" alt="USR-W610 serial-to-WiFi converter">

# USR_W610/Universal_Converter

A study on adding on-device Modbus polling and WPA3 to the USR-W610 by
patching its stock firmware.

![C](https://img.shields.io/badge/C-MIPS32-blue)
![Python](https://img.shields.io/badge/Python-3-blue)
![Firmware](https://img.shields.io/badge/stock%20firmware-7.03T-orange)
![Wi-Fi](https://img.shields.io/badge/Wi--Fi-WPA3--SAE-brightgreen)
![Status](https://img.shields.io/badge/status-experimental-lightgrey)

Creative by **Rezier Labs**.

</div>

---

## Abstract

The USR-W610 is an older serial-to-WiFi converter that has no Modbus polling of
its own. In our setup the server had to send every request over the network and
wait for each reply, and we saw high latency and jitter. Our aim is to move the
polling into the converter itself and to manage it there, following the design
of our ESP32-based USR Converter.

No source code or SDK was available, so we worked on the binary. We read the
flash over SPI, analysed the firmware and patched our own code into it. We found
that enlarging the unpacked image causes a boot loop, which led us to reuse the
space of an existing function and to execute larger code directly from flash.

On our test board the converter now sends a Modbus request by itself at up to
about 100 requests per second and can join WPA3 networks. Reply decoding and
multiple jobs are not implemented yet. All results come from a single board, and
some are from single trials, so they should be read with that in mind.

<p align="center">
  <img src="asset/fig_device.jpg" width="900" alt="The USR-W610 used in this work.">
  <br><em>Figure 1. The USR-W610 used in this work.</em>
</p>

## Features

### Modbus polling on the device

| Item | Now |
|---|---|
| Who polls | The W610 itself; the server only receives |
| Request | One fixed request: slave 1, function 3, register 0, count 1 |
| Rate | Interval in ms, 10 ms steps; 10 ms gives about 100 requests per second |
| Start | About 5 s after the serial port is ready |
| Replies | Forwarded to TCP 8899 |
| Managed on the device | Application page: "Modbus Polling" panel (switch, interval, job table); no Debug COM box any more |

Measured on 2026-12-13, before the WPA3 work: 6000 requests in 60 s, 10.0 ms
between requests typically and 14.7 ms at worst, and 2000 of 2000 replies
reached TCP 8899 in a 20 s run with a simulated slave.

In the current build the polled register address also reports WPA3 status codes
(see [Debugging](#debugging)). With WPA3 in use, it does not stay at register 0.

### Packet sending

| Change | Effect |
|---|---|
| Polling moved from the server to the device | No network round trip between one request and the next |
| Block Ack reply encrypted on WPA3 | Ping replies over 60 ms fell from about 27 % to 2.1 % |

We did not measure server-side polling against on-device polling, so there is no
number for that gain. Packing many values into one packet, as USR does, is not
done yet.

### WPA3

The board joins WPA3-Personal and WPA2/WPA3 mixed networks, chosen on its web
page. Details: [WPA3 firmware](#wpa3-firmware).

### Toward USR

| USR feature | On the W610 |
|---|---|
| Autonomous Modbus polling | Done: up to 64 jobs, function codes 1-4, batch reads, replies checked (docs/MODBUS.md) |
| Settings managed on the device | Partial: interval and on/off |
| Multiple jobs, data types, reply decoding | Done: jobs typed in the Heartbeat Packet Data box (about 7 jobs), INT/UINT/FLOAT 8-64 bit, register linking |
| One aggregated packet over TCP/UDP, MQTT | USR packet over the TCP server (port 8899) works; UDP and MQTT not yet |
| Live values, data logger, discovery | Not yet |
| LoRaWAN and LoRa mesh | Not yet, needs extra hardware |

Everything is on this page:

1. [Features: Modbus polling, packet sending, WPA3, USR](#features)
2. [WPA3 firmware: install, changes, test results](#wpa3-firmware)
3. [Method and observations](#method-and-observations)
4. [Main tasks, done and not done](#main-tasks)
5. [What the USR converter is](#what-the-usr-converter-is)
6. [Folder layout](#layout), [the device](#the-device), [start from zero](#start-from-zero)
7. [Developing](#developing) and the [technical reference](#technical-reference-wpa3)

<p align="center">
  <img src="asset/fig_setup.jpg" width="900" alt="Test bench: the opened converter with the ESP32 flash programmer.">
  <br><em>Figure 2. Test bench: the opened converter with the ESP32 flash programmer.</em>
</p>

## WPA3 firmware

The images are in `firmware/`.

The stock firmware (7.03T) of the USR-W610 can only join WPA2 networks as a client. This
patched firmware also joins WPA3-Personal and WPA2/WPA3 mixed networks.

| File | What it is |
|---|---|
| `usr_w610_wpa3.img` | Current. WPA3, Debug COM box, SA Query, deauth/disassoc check, fixed fallback to WPA2 login (2026-12-15). Byte-identical to what `./build.sh` makes |
| `usr_w610_wpa3_previous.img` | Build of 2026-12-14/15 morning (Debug COM, SA Query, but the fallback bug and no deauth check) |
| `usr_w610_wpa3_no_debugcom.img` | Older build without the Debug COM box. Polls when Custom Heartbeat is "on" |
| `usr_w610_stock.img` | Stock firmware, cut from our flash dump. Use it to go back |
| `SHA256SUMS` | Check with `sha256sum -c SHA256SUMS` |

The images contain vendor firmware. Do not publish or redistribute them.
They were made from one unit's 7.03T firmware and have only been tried on that unit.

### Install

1. Turn the WPA3 network off, or set the board to WPA2PSK. No code may run from flash
   while the flash is being written.
2. Open the board's web page, go to the firmware update page and upload `usr_w610_wpa3.img`.
   **Never use the U-Boot upload form.**
3. Wait for the board to restart.
4. In the station (STA) settings pick Security Mode WPA3 or WPA2/WPA3, enter the SSID
   and password, apply and restart.
5. Keep Custom Heartbeat enabled. Our code runs in the heartbeat thread, so WPA3 is not
   expected to work with it disabled.

Scripted version: [`../tools/device/flash_all.sh`](tools/device/flash_all.sh).

### What we changed for WPA3

#### Join the network

1. SAE handshake (commit and confirm, group 19), written in C without libc, checked
   against hostap's own implementation on the PC (`lib/sae/`). About 45 ms on the board.
2. SAE frames: stock dropped the router's commit (auth sequence 1) and rejected
   algorithm 3. The frame classifier and both auth handlers are hooked (`src/join.c`, `src/hooks.S`).
3. RSN element: AKM 8 (SAE) and "PMF capable" are sent after a successful SAE.
4. 4-way handshake: SHA-256 key derivation with the SAE key, key descriptor version 0,
   AES-CMAC message check, AES unwrap of message 3.
5. Fallback and retry: after 3 attempts without a reply, use stock authentication and
   try SAE again after 5 s.

#### Web page

6. Security Mode has two new choices, WPA3 and WPA2/WPA3, on the station page and on
   Quick Configure (English pages).
7. Site survey names networks `WPA3SAE` / `WPA3MIX` instead of `WPA2PSK`, and "Apply" selects
   the matching mode.
8. Debug COM box under Custom Heartbeat: off = normal heartbeat, on = Modbus polling with
   SAE status codes.

#### Ping jitter

9. On WPA3 the router uses protected management frames. Stock sent its Block Ack response
   unencrypted, so the router discarded it and kept asking. That one frame is now encrypted
   (CCMP). Replies slower than 60 ms went from about 27 % to 2.1 %.

#### Room for the code

10. The image must not grow when unpacked (it boot loops). Small hooks replace the stock
    heartbeat function; the rest is stored after the compressed firmware and runs from flash.

### Test results (2026-12-14, one board)

| Test | Result |
|---|---|
| Join WPA3-only (phone and laptop hotspot) | Connects, DHCP, ping, web page, TCP 8899 |
| Join WPA2/WPA3 mixed | Connects (one trial, earlier build) |
| Debug COM off | Heartbeat every 10 s, no polling |
| Debug COM on | About 100 polls/s, ping 20 of 20 |
| Upload and WPA3 save in normal heartbeat mode | Board came back working |

Tests of 2026-12-15 (ESP32 as the access point, same board, final build):

| Test | Result |
|---|---|
| Join the ESP32 test AP (WPA3 only), 20 board restarts | 20 of 20 joined (22-44 s), ping 20 of 20 |
| SA Query from the AP | Answered; with a wrong id the board is removed, so the test can fail |
| Forged unprotected deauth/disassoc (2 each) | Board stays: it asks the AP, which answers |
| Forged broadcast deauth/disassoc, forged "protected" junk | Ignored |
| AP crash, then two forged deauths nobody can answer | Board obeys the second one and rejoins (2 of 3 runs; the 3rd rejoined by lost-link first) |
| WPA2/WPA3 mixed AP | Joins, ping 10 of 10 |
| Group key renewal every 20 s | 5 of 5 broadcasts still answered |
| WPA3 AP changed to WPA2-only, board set to WPA3 (10 times) | Rejoined each time in 14-26 s, no restart (before the fix: 2 restarts in 7) |

### Not done, and known problems

- Power cycle test (unplug and replug) is not done on the current build.
- IGTK (protection of broadcast management frames) is not implemented on purpose: the stock
  firmware already ignores broadcast deauth/disassoc (measured), so it would add nothing against
  forged disconnects. Reasoning and what to do if you want it: `docs/firmware_skill.md` section 5.4.
- Rare hang: web, telnet and Wi-Fi stopped once in 22 restarts (a previous build); unplugging
  recovers it. Once the board was also unreachable after a power cycle. Not seen again in 70+ restarts
  and 20 AP switches since 2026-12-15. The cause is unknown (the fallback bug fixed on 2026-12-15 is a suspect for
  the restarts, not proven for the hang).
- Not tested on the current build: heartbeat NET direction, Apply pressed by hand in a real
  browser, a phone or laptop hotspot (tests used the ESP32 test AP).
- Block Ack aggregation (`WLN_HT_AutoBA`, on no web page) was set to 0 on our board; only the
  Block Ack *response* is protected (`tools/device/set_ba.py`).
- SAE has no H2E and no anti-clogging token. Routers that require H2E will not work.

Full investigation log: [`../docs/WPA3.md`](docs/WPA3.md). **Hand-off guide with every technique, the test bench
and the recovery steps: [`docs/firmware_skill.md`](docs/firmware_skill.md).**

<p align="center">
  <img src="asset/fig_survey.png" width="900" alt="Site survey on the patched board, listing SAT as WPA3SAE. Other network names are blurred.">
  <br><em>Figure 3. Site survey on the patched board, listing SAT as WPA3SAE. Other network names are blurred.</em>
</p>

## Method and observations

The work was done from 2026-12-12 to 2026-12-14. We include the failed attempts,
because most of the rules we now follow came from them. Folders such as
`w610_join/` are now under `archive/`.

### 1. Reading the flash
We connected an ESP32 to the flash chip and used it as a programmer. One read at
1M returned about 73k bad bytes, so we switched to 500k and accepted a dump only
when two reads matched. To check that we could modify the firmware, we changed
the version label to `7.03T.99`. The web page showed the new label.

### 2. Uploading through the web page
The stock update page accepted a firmware file, so after this point the SPI
wires were only needed for recovery.

### 3. Boot loops
Our first additional thread made the board reboot repeatedly. Waiting for the
serial port and disabling settings did not fix it. We then changed one variable
at a time. An image containing only zero padding and a moved heap, with no new
code, also looped. We concluded that the unpacked size must stay the same as
stock. This rests on one trial of that image.

### 4. Polling inside the original size
We wrote the poll loop over the stock heartbeat function. It booted normally. We
raised the rate step by step from one request every 2 s to about 100 per second,
and reduced the start delay from 2 minutes to 5 seconds.

### 5. Executing from flash
The SAE handshake needs about 14 KB, but the heartbeat function only holds about
1 KB. The flash is visible in the CPU address space, so we tried placing a
function after the compressed firmware and calling it there. It worked.

### 6. WPA3
We first wrote SAE on the PC and compared it with hostap: 500 handshakes matched
and 20 wrong passwords were rejected. On the board it gave the same result in
about 45 ms. To talk to a real router we had to hook two places, because the
stock firmware dropped the router's first SAE message and rejected the
algorithm number. We then changed the 4-way handshake to use SHA-256 and
AES-CMAC. After this the hotspot listed the board with an IP address, and ping,
the web page and TCP 8899 responded.

### 7. Web page
We added the WPA3 choices to the stock page. One edit broke the page script,
because the web server inserts text at fixed positions and we had moved them.

### 8. Ping jitter
On WPA3 about 27 % of ping replies took over 60 ms, compared with 12 % on WPA2.
Power saving was not the cause. The telnet console showed the router repeating
its Block Ack request. Our explanation is that with protected management frames
the router discards the unencrypted reply from the stock firmware. After we
encrypted that frame, the share of slow replies fell to 2.1 %.

### 9. Debug COM option
We added a web page option to choose between the normal heartbeat and Modbus
polling. After reorganising the project, the build still produced an identical
image.

### 10. Web server stalls and Wi-Fi page corruption
Under load the web server stopped answering: the stock firmware allows 128
sockets, and closed connections hold one for about 12 s. We raised the limit
to 256 (one word, `0x8023d494`). The Rebus page is also split in two parts and
gzip-compressed (CRC32 checked in the browser, with retries), see `docs/WEBUI.md`.

Over Wi-Fi, big pages were sometimes damaged: 4 of 25 loads of our 52 KB page
and 2 of 40 of the stock 48 KB `app_config.html`, never on wired or for small
pages. In each bad copy a run of 66 bytes was replaced by a copy of the
packet's own Ethernet, IP and TCP header. TCP did not notice, because the
checksum is made after the overwrite. It was not caused by our patches, since
stock pages showed it too. Our first answer was the CRC check and retry in the
page, which hides the problem but does not remove it. Other responses were not
protected.

Cause, found by reading the disassembly of the stock Wi-Fi send path
(`eth_drv_send` at `0x80150a00`, then `rt_ecos_send` at `0x80112c74`): when a
packet is a header mbuf plus one payload mbuf in a shared cluster, and the
cluster has room before the payload, the driver skips the copy. It writes the
66-byte header into that room and queues the cluster itself. That room is the
end of the previous segment, still in the socket send buffer and maybe still
in the Wi-Fi queue. A small client window hides the problem because the
previous segment has already left. Nothing checks that the room is free.

Fix: one word at `0x80112fb0`, from `beqz v0` (`0x1040ff9a`) to an unconditional
`b` (`0x1000ff9a`), so this case always copies (about 1.4 KB per segment).
Result on the board (2026-12-16): 0 of 60 bad loads of `usr.html` and 0 of 60 of
`app_config.html` over Wi-Fi, each compared byte by byte with the wired copy.
Image: `firmware/rebus_wifi_patch.img`. We did not capture a bad copy to check
the detail that the damaged bytes are the previous segment's tail, and the
power cycle test is still not done.

### Limitations
- One hang occurred in 22 restarts of the previous build. Web, telnet and Wi-Fi
  stopped until the board was unplugged. On another occasion it was unreachable
  after a power cycle. We do not know the cause.
- Full protected management frames (PMF) are not implemented.
- The current build has had few restarts and no power cycle test.

### Continuing this work
Back up the flash first, run `./build.sh`, change one thing at a time, upload
with the WPA3 network off, and restart several times before the next change.
Please record failed attempts as well.

## Main tasks

`[X]` = implemented and seen working on the board. `[ ]` = not done; "partial" or "needs test"
says how far it is. Compared with the USR sources on 2026-12-14.

### Goal 1 (main): WPA3

- [X] Read, write and recover the flash over SPI
- [X] Upload patched firmware from the web page
- [X] Run our own code, including from flash
- [X] SAE handshake, checked against hostap
- [X] Join a WPA3-only network
- [X] Join a WPA2/WPA3 mixed network (one trial, earlier build)
- [X] WPA3 and WPA2/WPA3 choices on the web page
- [X] Site survey shows WPA3
- [X] Fix WPA3 ping jitter
- [X] PMF: SA Query, unprotected deauth/disassoc checked with SA Query
- [ ] PMF: IGTK (skipped on purpose, see `docs/firmware_skill.md` 5.4)
- [X] Fix the restart on a WPA2-only router while set to WPA3
- [ ] Rare hang (not seen again, cause unknown)
- [X] Router restart and rekey tests
- [ ] Power cycle test on the current build

### Goal 2: behave like USR

#### Foundation
- [X] Room for our code (little is left)
- [ ] Our own threads (partial: only the replaced heartbeat thread)
- [ ] Find stock functions: serial receive, sockets, settings, web requests (partial)
- [ ] Debug output (partial: telnet and status codes; UDP log unconfirmed)

#### Modbus engine
- [X] Poll one fixed request, up to 100 Hz, interval from the web page
- [X] Debug COM switch between polling and normal heartbeat
- [ ] Receive replies with timeout and CRC check (built, not working)
- [ ] Multiple jobs with their own intervals, batch reads
- [ ] Register linking
- [ ] Decode INT/UINT/FLOAT 8 to 64 bit, byte order (partial: PC only)
- [ ] Power meter reset (PM2200/PM5500)

#### Modes and outputs
- [ ] Transparent TCP/UDP to serial (partial: stock feature, UDP not tested)
- [ ] Modbus TCP to Modbus RTU mode
- [ ] Switch cleanly between transparent, Modbus TCP and polling
- [ ] Aggregated data packet over TCP/UDP, same format as USR
- [ ] MQTT publish and subscribe with topic mapping

#### Configuration and web page
- [ ] Save jobs, device names and groups to flash
- [ ] Web API for jobs and settings, with login
- [ ] Web pages for jobs and device cards
- [ ] Live register values on the web page
- [ ] Monitors: connection, MQTT, serial
- [ ] Config export and import
- [ ] User password and accounts (partial: stock login only)

#### Extras
- [ ] Time sync for timestamps
- [ ] Data logger with CSV download
- [ ] Online log over UDP
- [ ] LAN discovery
- [ ] Firmware update with signature check
- [ ] Factory reset and reboot from the web (partial: stock reboot)

#### Needs extra hardware
- [ ] Board photos: chips, spare UART/SPI pads
- [ ] LoRaWAN join and uplink
- [ ] LoRaWAN downlink, config page, send test, monitor
- [ ] LoRa mesh
- [ ] OLED status display

### Suggested order

1. Fix or bound the hang.
2. Receive replies, then jobs and decoding.
3. Aggregated packet: the first point where the W610 sends data like USR.
4. Saving and web editing of jobs.
5. MQTT, logger and the rest.

## What the USR converter is

USR Converter is our own ESP32 replacement for the USR-W610: an industrial
TCP/IP to RS485/RS232 Modbus gateway. It polls the slave devices by itself and pushes the
data to a server, so the server does not have to poll. It is the model for Goal 2 here. It has
its own source code (C++, PlatformIO, Arduino), so none of it runs on the W610 as is.

This summary comes from the USR project's documents and sources (read 2026-12-14); we did
not run USR to check it.

### Three working modes

| Mode | Behaviour |
|---|---|
| Transparent | Raw bytes between TCP/UDP and the serial port |
| Modbus TCP to RTU | Translates Modbus TCP requests to RTU and wraps the replies back |
| Application | Polls devices by itself, decodes the registers and pushes the values out |

### Features

| Area | What USR does |
|---|---|
| Modbus jobs | Several devices and jobs added while running, function codes 01-06, 0F and 10, CRC16 |
| Data types | INT, UINT and FLOAT from 8 to 64 bit; registers can be copied from another device ("Copy Registers From") |
| Power meter | Settings for power meter functions such as reset |
| Outputs | TCP, UDP, MQTT (publish, subscribe, topic mapping) and LoRaWAN |
| LoRaWAN | SX1262 radio: OTAA and ABP join, uplink, downlink reception, send test, monitor |
| LoRa mesh | Multi-hop relay of Modbus data between nodes (first phase: plain nodes) |
| Web UI | Served by the device: live register values, settings, monitors, config export and import |
| Live data | Binary WebSocket for values, REST API for settings; settings apply without a restart |
| Data logger | Ring buffer on the device with CSV or binary export, and optional UDP "Online Logs" to a collector |
| Time | DS3231 clock chip or NTP |
| Discovery | Devices find each other on the LAN by UDP broadcast (port 5501) |
| Security | Login with session tokens, passwords stored as SHA-256 hashes, rate-limited login, signed OTA packages |
| Updates | Two firmware slots, update from the web page |
| Display | OLED status pages on the Heltec board |

### Hardware

| Board | Note |
|---|---|
| Seeed XIAO ESP32-S3 | Main board, with LoRaWAN |
| Seeed XIAO ESP32-C3 | No LoRaWAN, smaller job capacity |
| ESP32 DevKit | Own RS485 wiring; LoRa pins not yet verified |
| Heltec WiFi LoRa32 V3 | LoRa radio and OLED built in |

All have 4 MB of flash. The W610 has 2 MB and no LoRa radio, so LoRa needs extra hardware and
the logger can keep far less history.

### Not finished in USR itself

Ethernet bridge and router modes (not implemented), what to do with a LoRaWAN downlink, and
multi-user account management. These are not W610 targets for now.

## Layout

```
build.sh      build and test everything
src/          firmware code (C, assembly, linker scripts, web page JS)
tests/        PC tests for the firmware code
lib/          sae/ (our SAE + SHA-256), micro-ecc/, hostap/ (test peer)
tools/
  build/      patch the stock image and check it
  device/     upload, change settings, telnet console
  test/       serial monitor, restart and ping tests
  spi/        ESP32 flash programmer and SPI recovery
  analyse/    unpack and disassemble the stock firmware
  esp32_uart_bridge/
firmware/     ready images and the WPA3 change list
build/        output of build.sh (safe to delete)
docs/         notes, addresses, test results, task list
dumps/        flash dumps and backups  (PRIVATE)
archive/      every earlier experiment, untouched
```

`dumps/`, `archive/` and some logs hold factory data, passwords or session keys. Do not
publish or commit them without checking.

## The device

| Item | Value |
|---|---|
| CPU | MIPS32 little-endian, eCos. Likely MT7628 family (inferred from GPIO registers) |
| Flash | 2 MB SPI, `GD25Q16(B)` |
| Web page | `192.168.2.100` on wired LAN, factory login `admin` / `admin` |
| Other ports | Telnet 23, serial data on TCP 8899 |
| Data UART | 57600 baud in our tests |
| Serial console | None found. Debug with telnet, ping and data UART traffic |

| Flash range | Name | Rule |
|---|---|---|
| `0x000000-0x02ffff` | uboot | Never write (`0x25000-0x25fff` holds web settings) |
| `0x030000-0x03ffff` | env | |
| `0x040000-0x04ffff` | factory | Never write |
| `0x050000-0x14ffff` | fwA | The only region we write |
| `0x150000-0x1fffff` | fwB | Not touched |

Firmware A is a uImage: a 9280-byte loader, then the LZMA-compressed firmware. It loads at
`0x80000400`, so runtime address = unpacked file offset + `0x80000400`.

<p align="center">
  <img src="asset/fig_stack.png" width="760" alt="Software stack of the converter, reconstructed from the firmware.">
  <br><em>Figure 4. Software stack of the converter, reconstructed from the firmware.</em>
</p>

## Start from zero

### 1. Install the tools

```sh
sudo apt install gcc-mipsel-linux-gnu gcc make python3 python3-serial libssl-dev flashrom tmux curl
pip install platformio          # only for the ESP32 programmer
```

If `lib/hostap` or `lib/micro-ecc` is missing:

```sh
git clone https://w1.fi/hostap.git lib/hostap                  # used: 9eaf943
git clone https://github.com/kmackay/micro-ecc lib/micro-ecc   # used: 13d27b5
```

### 2. Back up the flash (do this before anything else)

An ESP32 (DOIT DevKit v1) works as a `serprog` programmer.

| ESP32 pin | Flash signal |
|---|---|
| GPIO18 | SCK |
| GPIO19 | MISO |
| GPIO23 | MOSI |
| GPIO5 | CS |
| GND | GND |

```sh
(cd tools/spi/esp32_programmer && pio run -e serprog -t upload)

P=serprog:dev=/dev/ttyUSB0:921600,spispeed=500k
flashrom -p $P -c 'GD25Q16(B)' -r dumps/read1.bin
flashrom -p $P -c 'GD25Q16(B)' -r dumps/read2.bin
cmp dumps/read1.bin dumps/read2.bin && cp dumps/read1.bin dumps/backup_good.bin
```

- Use 500k. One read at 1M returned 73k bad bytes.
- Trust a dump only when two reads match.
- The dump is not in this repository. Once you have a good `dumps/backup_good.bin`, do not
  overwrite it: the build patches it.
  (`dumps/bak1.bin` is a bad read.)

<p align="center">
  <img src="asset/fig_module.jpg" width="900" alt="Underside of the Wi-Fi module, with the SPI flash and its programming pads.">
  <br><em>Figure 5. Underside of the Wi-Fi module, with the SPI flash and its programming pads.</em>
</p>

### 3. Understand the stock firmware

```sh
python3 tools/analyse/unpack.py /tmp/w610        # fw.raw and the web pages
cd /tmp/w610 && python3 -i /path/to/tools/analyse/d.py
>>> dis(0x800a3acc, 0x800a3b40)                    # disassemble with string notes
```

Addresses already found: `src/fw.h`, [`docs/NOTES.md`](docs/NOTES.md),
[`docs/WPA3.md`](docs/WPA3.md). They are valid for this firmware version only.

### 4. Build

```sh
./build.sh          # PC tests, compile, patch, check the image
./build.sh test     # PC tests only
./build.sh clean
```

The result is `build/upload_join.img`.

### 5. Install

Turn the WPA3 network off first (or set the board to WPA2PSK), then upload on the web page, or:

```sh
tools/device/flash_all.sh                  # uploads build/upload_join.img
```

`flash_all.sh` sets the board to WPA2PSK, uploads, waits 2 minutes, turns Block Ack
aggregation off and sets WPA3SAE. To upload only:

```sh
cd tools/device && python3 upload.py ../../build/upload_join.img
```

Never use the U-Boot upload form. The update page does not appear to check CRCs or a
signature, so a wrong file may be written as is.

### 6. Recover if it does not boot

Connect the ESP32 wires, then inside tmux:

```sh
tmux new -s flash
python3 tools/spi/restore.py        # writes STOCK fwA from dumps/backup_good.bin
```

Then web-upload the image you want. If `/dev/serial/by-id/...` in the script does not match
your adapter, edit it. More: `dumps/backup_2026-12-14/ROLLBACK.md`.

## Developing

### How a build works

1. `src/join.c`, `init.c`, `beat.c` with `lib/` become `flash.bin`. It is stored inside the
   uImage and runs straight from flash (`src/flash.ld`).
2. `src/poll_join.c` and `hooks.S` become `poll_join.bin`, placed over the stock heartbeat
   function in RAM (`src/poll.ld`, at most 1124 bytes, currently full).
3. `tools/build/patch_join.py` patches the stock firmware and web pages.
4. `tools/build/mkupload_join.py` cuts out the upload image and refuses unexpected changes.

The firmware uses the EABI calling convention (`-mabi=eabi`).

### Rules that prevent a bricked or looping board

| Rule | Why |
|---|---|
| Unpacked firmware size stays equal to stock | A bigger image boot loops |
| Image stays under `0xCE000` bytes | Web upload limit |
| Flash code has no writable data | It is in flash. `check_flash.py` checks this |
| Flash code must not run while the flash is written | Upload and save with the WPA3 network off |
| Do not move the web pages' `var slanV=""` or other server insert points | The server writes at fixed offsets and the page script breaks |
| Change one thing, then restart test | The only reliable way to find a boot problem |
| Do not build from `archive/w610_modbus` | It boot loops |

Space is tight: a few KB for flash code and compressed image together. The build prints what
is left.

### What you can change

| What | How |
|---|---|
| Replace a stock function | Put new code over it in the unpacked image |
| Change a stock call | Redirect a `jal`, a jump table word or a registered handler to a stub |
| Add larger code | Put it in the flash part |
| Call stock functions | Declare them in `src/fw.h` (serial, mutex, settings, sockets, Wi-Fi send) |
| Edit web pages | In `patch_join.py`; `src/beat.js` is the heartbeat form script |
| Change settings from the PC | `tools/device/set_*.py` (`do_cmd.html` needs decimal setting IDs) |
| Registers live | Telnet, `os` menu: `reg r`, `reg w` (`0xB0xxxxxx` only) |

GPIO38: set with `reg w B0000634 40`, clear with `reg w B0000644 40`.

### Debugging

With Debug COM on (under Custom Heartbeat), the board sends a Modbus request on the data
UART about 100 times a second, and the register address carries a status code:

| Code | Meaning |
|---|---|
| `5ae0` | SAE hooks enabled |
| `5a9e` | SA Query request from the router answered |
| `5a0d` / `5a0c` / `5a0f` | unprotected deauth held and router asked / router answered (forged) / no answer, obeyed |
| `5ae1` / `5ae2` | commit sent / router commit ok, confirm sent |
| `600d` / `4a01` | confirm ok / pairwise key derived |
| `e001`-`e005` | password length, commit failed, bad commit, bad confirm, no memory |
| `e006` | fell back to stock, retries after 5 s |
| `e007`, `e1xx` | unexpected RSN element, router status `xx` |
| `0eee` | flash code missing |

### Testing

| What | Command |
|---|---|
| Watch status codes on the UART (`/dev/ttyUSB0`) | `python3 tools/test/watch.py` |
| Count polls and heartbeats | `python3 tools/test/serial_log.py` |
| 30 restarts, stops at the first hang | `python3 tools/test/reboot_test.py` |
| Web, ping and telnet log across restarts | `python3 tools/test/watch_boot.py` |
| Ping jitter and Block Ack messages | `python3 tools/test/measure.py` |
| Wi-Fi join test from the laptop | `bash tools/test/wifi_test.sh` |
| Telnet console | `python3 tools/device/telnet_console.py` |

The scripts have the board's addresses, the laptop's Wi-Fi interface and network names
written in. Change them for your setup.

## Technical reference (WPA3)

Runtime addresses in stock firmware 7.03T. The dated investigation log with every address,
measurement and wrong turn is [`docs/WPA3.md`](docs/WPA3.md); other notes are
[`docs/NOTES.md`](docs/NOTES.md), [`docs/FOUNDATION.md`](docs/FOUNDATION.md) and
[`docs/POLL_V3.md`](docs/POLL_V3.md).

### Hooks we install

| Address | Stock code | Our change |
|---|---|---|
| `0x801e2648` | Management frame jump table, auth entry | Accept SAE frames (algorithm 3) |
| `0x800a2424` / `30` | Registration of the auth request sender | Send SAE commit |
| `0x800a248c` / `94` | Registration of the auth response handler | Handle SAE commit and confirm |
| `0x8009bbbc` | RSN AKM check | Accept AKM 8 |
| `0x800ddf6c` | Call to PTK derivation | SHA-256 KDF with the SAE key |
| `0x800dec24` | 4-way key descriptor check | Accept version 0 |
| `0x800dc168-70` | Message 3 key data | AES unwrap |
| `0x800da7b4` | MIC key version | Send version 0 with AES-CMAC |
| `0x8011d688` | Block Ack response send | Encrypt it (CCMP) |
| `0x801e2650` | Management jump table, action entry | Answer SA Query |
| `0x801e2644`, `0x801e264c` | Management jump table, disassoc and deauth | Ask the router before believing an unprotected one |
| `0x800d20d8`, `0x80012864` | Site survey line and web table | Name WPA3 networks |
| `0x801ab590`, `0x800e2b08` | String compares | Treat WPA3 mode names like WPA2PSK |

### Stock functions we call

| Address | Function |
|---|---|
| `0x80017228` | Read a setting |
| `0x80016b4c` | Write to the serial port |
| `0x801294b8` / `0x80128f3c` | Allocate / free a management frame buffer |
| `0x8009b00c` | Build an 802.11 header |
| `0x800bd3d0` | Send a management frame |
| `0x800bf598` / `0x800bf208` | Start / cancel a timer |
| `0x800b355c` | Queue a message to the Wi-Fi state machine |
| `0x800b0b38` | AES block routine |
| `0x8019f4c0` | Delay a thread |

### Image layout

| Part | Where |
|---|---|
| RAM code and hook stubs | `0x8001a00c-0x8001a498` (old heartbeat function) |
| Flash code | Flash `0x118c00`, run from `0x9c118c00` |
| Compressed firmware | Flash `0x50000` + 64-byte header + 9280-byte loader |


---

**Creative By Rezier Labs**
