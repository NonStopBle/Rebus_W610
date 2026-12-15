# Main tasks

`[X]` = implemented and seen working on the board. `[ ]` = not done; "partial" or "needs test" `[*]` = skipped, not done or not tested (reason on the line).
says how far it is. Compared with the Rebus sources on 2026-12-14.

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

## Goal 2: behave like Rebus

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
- [ ] Aggregated data packet over TCP/UDP, same format as Rebus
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

## Suggested order

1. Fix or bound the hang.
2. Receive replies, then jobs and decoding.
3. Aggregated packet: the first point where the W610 sends data like Rebus.
4. Saving and web editing of jobs.
5. MQTT, logger and the rest.
