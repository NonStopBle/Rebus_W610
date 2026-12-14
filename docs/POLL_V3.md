# poll_v3 result (2026-12-13)

Image on the board: `w610_poll/upload_poll_v3.img`. 100 Hz Modbus polling works.

Interval: web page, "Custom heartbeat packet settings" > "Timer Interval Modbus Polling(ms)"; set to 10.

## Test with the simulated slave
| Test | Result |
|---|---|
| Polling rate over 60 s | 6000 requests, 100.0 Hz |
| Time between requests | 10.0 ms typical, 14.7 ms worst |
| Unrecognised bytes on the serial line | 0 |
| Replies reaching TCP 8899 (20 s run) | 2000 of 2000 |

An earlier 10 s TCP sample gave a byte count that did not match the rate; the full recount matched exactly.

## Using the setting
- Unit is ms, not s. Factory default 30 = every 30 ms.
- 10 ms steps; anything under 15 means 10 ms.
- After a change: Apply, then restart the board. Polling starts 2 min after boot.
- "Custom Heartbeat" must be on. It replaces the stock heartbeat, so the packet data and direction fields do nothing.

## Not tested
- Power cycles: none by unplugging for this build; it had only run a few minutes. Earlier boot loops were
  intermittent, so unplug and replug several times.

## poll_v4 (2026-12-13)
`w610_poll/upload_poll_v4.img`: v3 with the start delay cut from 2 min to 10 s. Uploaded by web.
One reboot: first request 10.4 s after ping returned, 5996 requests in the next 60 s, ping and web OK.
v3 passed 1 software reboot before its test was stopped. No power cycle test for either.
The recovery window before sending is now only about 10 s; expect SPI reflash if a build crashes.
Reboot test: `w610_poll/reboot_test.py` (login from ~/.netrc).

## poll_v5 (2026-12-13)
`w610_poll/upload_poll_v5.img`: start delay 5 s. Uploaded by web. One reboot: first request 5.4 s after ping
returned, 6002 requests in the next 60 s, web OK. Recovery window about 5 s.
v5 later passed 5/5 software reboots (polling 18 s after restart request, 499 requests in a 5 s count each; `w610_poll/reboot_test_v5.log`).
Power cycle test of v5: PASSED, reported by the user on 2026-12-13 (number of cycles not stated).
