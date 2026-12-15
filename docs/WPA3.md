# WPA3 experiment notes (static analysis of stock fw.raw, 2026-12-12; nothing flashed or run)

## Join path (client mode)
| Step | Function | Hook point |
|---|---|---|
| Send auth request | 0x800a3acc | pointer registered at 0x800a2430 |
| Handle auth response | 0x800a2bec | registered at 0x800a2494 |
| Send assoc request | 0x800a53a4 | registered at 0x800a4138 |
| Handle assoc response | 0x800a4748 | registered at 0x800a41c8 |
| 4-way dispatcher | 0x800de860 | registered at 0x800de61c |
| 4-way msg1 / msg3 | 0x800ddd74 / 0x800dd168 | jal from 0x800decb0 / 0x800df0a4 |
| RSN IE builder | 0x800d8d6c | jal from 0x800d9c7c, 0x800d9d1c |
| CalculateMIC | 0x800da020 | key version 0 and 3 use AES-CMAC, as SAE needs |

Still to find: PTK derivation (SAE needs SHA-256 KDF), PMK storage, group key install,
frame transmit call, apcli auth-mode state.

## Space
- Heap init at 0x801a3778: base 0x802cd6e0 (lui/addiu at 0x801a3784/878c), end 0x805d6000, about 3.0 MB.
- Plan: pad image with zeros from 0x8023ea00 to 0x802cd6e0, append code there, raise heap base.
  Zeros should compress to almost nothing; compressed image is 824 KB of 1024 KB.
- Booted OK with 128 KB reserved. Unverified: free heap on a running unit, long-term stability.

## Boot test (w610_boot/, flashed 2026-12-12: boots, web shows 7.03T.88, so code above the old heap runs)
`build.py` makes `new_boot.bin` (poll firmware + 128 KB reserved at 0x802cd700, heap base 0x802ed700);
`verify.py` checks it offline. Pass on device: web version 7.03T.88 and `reg r 802cd6e0` = 600df00d.

## UDP log (w610_log/, built and checked on the PC 2026-12-12; NOT yet flashed)
Poll thread moved to 0x802cd800 (stock heartbeat function now just jumps there; same 4 KB stack).
Broadcasts to UDP 5140 (`listen.py`). Counters at 0x802ce800: magic 10662001, loops, fd, sent, failed, polls.
Web label becomes 7.03T.89.

| Stock function | Address |
|---|---|
| socket | 0x8014ff1c |
| setsockopt | 0x8014f6ec |
| sendto | 0x8014f7f8 |
| close | 0x801aee30 |
| bind / recvfrom (not used yet) | 0x8014fc58 / 0x8014f944 |

Firmware calling convention is EABI (args 5-6 in t0/t1): build with `-mabi=eabi`. sockaddr is 32 bytes, BSD length byte first.

## Flash is memory-mapped (read on device, 2026-12-14)
`reg r BC050000` = 0x56190527, `reg r BC050004` = 0x5d1db6ea: both match `backup_good.bin` at 0x50000.
So flash offset X reads at 0xBC000000+X (uncached). Executing from flash is NOT yet tested, nor is the
cached alias 0x9C000000. Code must not run or be read from flash while the flash is being written.

## Execute-from-flash test (w610_xip/, web-uploaded 2026-12-14: PASSED)
`upload_xip.img` = poll_v5 + one call to a function at flash 0x11A000 (0xBC11A000), stored inside the uImage
after the compressed firmware; unpacked size = stock. Called 2 min after polling starts, only if the magic
word 0x58495031 is there. Result shows as the polled register address: 0x0000 before, 0x01A5 = ran from
flash, 0x0EEE = magic missing. Unverified: that the boot loader accepts the padded uImage.

Result: address changed to 0x01A5 at 12:01:41, about 2 min after polling resumed; still about 100 requests/s at
12:03:02. So code runs from uncached flash, and the loader accepts the padded uImage. One trial. Not tested:
power cycles, speed from flash, the cached alias 0x9C000000, flash writes while such code runs.

## SAE library (w610_sae/, built and re-checked on the PC 2026-12-14; never run on MIPS)
`make test`: 500 handshakes match hostap's `sae.c`, 20 wrong passwords rejected. `make size`: 14532 bytes of
code and constants, too big for the 8116 B of unused functions but it can run from flash (see above).
Memory: about 0.4 KB of state (struct wsae) and about 1.2 KB of stack (estimate). Next: time it on the board.

## SAE speed test (w610_speed/, built 2026-12-14; not yet uploaded)
`upload_speed.img` (842160 bytes; xip image was 827404). From 2 min after polling starts, one stage per second:
address 01a5 (cached call at 0x9C11A000 works), 0001 (SAE commit + process-commit starts; the gap to the next
request is its time), 600d (matches hostap's values) or e00x. `watch.py` prints the gaps.
Flash code has no writable data: uECC's `g_rng_function` is kept in the image as zero (`check_flash.py`).

Result (web-uploaded 2026-12-14 12:37): 01a5 at 12:40:08, 0001 at 12:40:09, 600d at 12:40:10. So cached execution
at 0x9C11A000 works, and SAE commit + process-commit on the MIPS match hostap's values. Polling continued after.
Time: the gap before 600d read 0.05 s, which is watch.py's read timeout, so it only says roughly under 0.1 s. Not measured
precisely; needs a watcher with finer timestamps and a reboot. One trial.

Fine timing (2026-12-14 12:44, `watch_fine.py` after a software reboot): the gap before 600d was 55.0 ms against
10.1 ms typical, so SAE commit + process-commit take about 45 ms on the board (cached, 0x9C11A000). One trial.

PTK derivation found (static, 2026-12-14): 0x800db574 (pAd, PMK, ANonce, AA, SNonce, SA, out, len); uses the
string "Pairwise key expansion". Callers: jal at 0x800ddf6c (in 4-way msg1, PMK = pAd+0x68975, len 64) and
0x800ddad8 (function not identified). Hook point for the SAE SHA-256 KDF: the jal at 0x800ddf6c.
Still to find: PMK storage (check who writes pAd+0x68975), group key install, frame transmit, auth-mode state.

## PMK storage (static, 2026-12-14; nothing run on the board)
pAd+0x68975 is the 32-byte PMK of client interface 0 (ApCli entries have stride 0x558a8; passphrase 0x68910,
passphrase length 0x68974, SSID length 0x688aa, SSID 0x688ab). Set by 0x800d7ad0 (pAd, pass, len, ssid,
ssidlen, out): PBKDF2 (0x800db984) for 8..63 chars, hex decode (0x800be874) for 64.
Its callers that write 0x68975: 0x80091d30 (ApCliWPAPSK handler), 0x800926b8 (ApCli SSID handler, by its debug
strings' neighbourhood), 0x800e5adc (config load). 0x80091e78 is the AP-side WPAPSK handler (other buffer).
All are configuration time; no direct write to this offset was found on the join path. So: write the SAE PMK to
pAd+0x68975 when SAE confirm succeeds, and msg1 picks it up. Setting SSID/passphrase again overwrites it with the
WPA2 value. Not checked: writes through a computed pointer that the scan cannot see (needs a read on a joined unit).
Still to find: group key install, frame transmit, auth-mode state, second PTK caller 0x800ddad8.

## Frame transmit (static, 2026-12-14; nothing run on the board)
Read from the stock auth request sender 0x800a3acc (EABI: args 5-8 in t0-t3, further ones on the stack).
| Function | Address | Use |
|---|---|---|
| allocate mgmt buffer (pAd, &buf, size) | 0x801294b8 | returns 0 on success; sender asks 1600 |
| 802.11 header (pAd, hdr, subtype, toDS, DA, BSSID, ifidx) | 0x8009b00c | 24 bytes; SA = own MAC of ifidx; auth subtype 11 |
| append pieces (buf, &len, n1, p1, n2, p2, ..., -1) | 0x800b42f4 | plain concatenation |
| send mgmt frame (pAd, queue=0, buf, len) | 0x800bd3d0 | len <= 1600 |
| free buffer (pAd, buf) | 0x80128f3c | |
| arm timer (timer, ms) | 0x800bf598 | auth timeout is 300 ms |

So SAE commit/confirm = header(subtype 11) + alg 3, seq 1 or 2, status 0 + SAE body, then send and free.
State word of the client auth machine: pAd+0x688e8 (+ifidx*0x558a8), set to 1 after sending (0 on failure).
SAE commit + process-commit take about 45 ms on the board, inside the 300 ms timeout.
Still to find: client auth-mode state, group key install, second PTK caller 0x800ddad8.

## Auth receive path (static, 2026-12-14; nothing run on the board)
MlmeEnqueueForRecv (0x800b3dc0) sends frames addressed to the client to the classifier 0x8009c664
(pAd, frame, &machine, &msgtype). Management subtypes go through the jump table at 0x801e261c.
Auth (subtype 11, table word at 0x801e2648 = 0x8009c6c0) accepts only seq 2 or 4 (machine 19, msg 2).
So the router's SAE commit (seq 1) is dropped. The confirm (seq 2) passes.
The handler 0x800a2bec calls PeerAuthSanity (0x800c5390), which accepts only algorithm 0 or 1: alg 3 is rejected.

Hooks:
1. Table word 0x801e2648 -> our stub: if alg (frame+24) == 3, set machine 19, msg 2, return 1; else jump 0x8009c6c0.
2. Handler registration 0x800a248c/2494 (lui/addiu a3) -> our handler: if alg != 3, jump 0x800a2bec.

Handler input: a0 = pAd, a1 = elem; frame at elem+0 (alg +24, seq +26, status +28, body +30), length at
elem+1608 (word), halfword at elem+1636 = 64+ifidx for a client interface.
What the stock handler does on success, to be copied after a good SAE confirm:
- cancel timer: 0x800bf208(pAd+0x68d00+ifidx*0x558a8, &flag)
- state word = 0 (see the correction below)
- 0x800b355c(pAd, 22, 2, 10, msg, t0.. as at 0x800a2f34): msg is 10 bytes, u16 status at 0, bytes at 8 and 9
  as at 0x800a2f4c (read the argument order again before writing code).
After the router's commit: stay in state 1, send confirm, re-arm the 300 ms timer.
Not checked: whether anything earlier in the RX path filters these frames (needs a run on the board).

## Join test image (w610_join/, built 2026-12-14; NOT uploaded, MIPS hooks never run)
Correction to the two sections above: for the client interface (elem halfword 64) the state word is
pAd+0x68ca0 and its timer pAd+0x68d00. 0x688e8 / 0x687d8 belong to halfword 0. Own client MAC is at
pAd+0x68dc3, BSSID at pAd+0x1543a, the auth algorithm word at pAd+0x15462.
`upload_join.img` (841784 bytes): three hooks (classifier table word 0x801e2648, request sender at 0x800a2424/30,
response handler at 0x800a248c/94) in the old heartbeat region; SAE code in flash at 0x9c119800 (moved down 2 KB
to fit the web-upload limit). Hooks go to stock code until 2 min after polling starts; needs "custom heartbeat" on.
SAE runs on its own 8 KB heap stack. After 3 failed attempts the sender uses stock auth until reboot.
The SAE PMK is NOT stored, so no WPA3-only join yet. Random numbers: HMAC(password, CP0 count, uptime, counter).
Polled address: 5ae0 enabled, 5ae1 commit sent, 5ae2 router commit ok + confirm sent, 600d confirm ok,
e001 password length, e002 commit failed, e003 bad router commit, e004 bad confirm, e005 no memory,
e006 fallback, e1xx router status xx (decimal status in hex), 0eee flash code missing.
Test: router in WPA2/WPA3 mixed mode; `python3 w610_join/watch.py`; after 5ae0 restart the router Wi-Fi.
Checked on PC: join.c against hostap sae.c (50 handshakes, refusals, bad input), poll thread, image layout.
Risk: saving settings (flash write) while SAE code runs from flash is untested.

## First SAE success on the board (2026-12-14, router "RzLabs", WPA3 only)
CORRECTION to the notes above: client interface 0 is elem halfword **0** (state pAd+0x688e8, timer pAd+0x687d8).
Halfword 64+ is a repeater entry (0x68ca0 / 0x68d00, own MAC 0x68dc3). The "Join test image" section had this backwards.
Source MAC: leave what fw_header writes. Success message to the control machine: msg[8] = 0, msg[9] = 0xff.
With `w610_join/upload_join.img` (PC tests OK, one web upload): 5ae1, 5ae2, 600d repeated against the real router,
so commit and confirm verify in both directions. Extra codes: d1nn join probe timer, d2ss join result status.
The WPA3-only AP passes ApCliValidateRSNIE with the AKM 8 patch.
Some attempts got no reply (5ae1 only); after 3 such in a row e006 = stock auth until reboot.
Not joined yet. Next: store the PMK at pAd+0x68975, AKM 8 + PMF capable in the association request,
SHA-256 KDF at the jal 0x800ddf6c, group key / IGTK install. Previous images: upload_join_v2.img, upload_join_diag1.img.

## 4-way handshake build (2026-12-14 13:44, w610_join/upload_join.img, 842884 bytes; previous in w610_join/v3/)
Stock msg3 handling already installs the group key (key data parser 0x800dabbc skips other KDEs, so IGTK is ignored).
Changes: accept key descriptor version 0 (0x800dec24), AES unwrap msg3 key data (0x800dc168-70), send version 0
with AES-CMAC (stub at 0x800da7b4), SHA-256 KDF with the SAE PMK (stub at 0x800ddf6c -> sae_ptk in flash),
RSN IE body at pAd+0x68b01 (length pAd+0x68c00) set to AKM 8 + MFPC on SAE success, restored before each login.
The PMK at pAd+0x68975 is NOT written (this replaces the earlier plan). Diagnostic hooks d1nn/d2ss removed.
New codes: 4a01 msg1 handled, e007 unexpected RSN IE. e006 now retries after 60 s.
PC tests pass (PTK KDF against hostap). Uploaded with `upload.py` (reboot, then upload while hooks are off).
On RzLabs: 0b00 5ae1 5ae2 600d 4a01 once at 13:48:06, no retransmission or new login by 13:50:58.
NOT confirmed: that the router lists the board as connected, or that data passes. The board uses a static IP
172.16.6.231 (WAN_TYPE=1), not on the RzLabs subnet. Unprotected handling of PMF frames (SA Query) not done.
Upload or save settings only in the first 2 min after a reboot: SAE code can run from flash at any later time.

## DHCP (2026-12-14 14:41)
Client IP switched to DHCP (WAN_TYPE 1 -> 2, `w610_join/set_dhcp.py`). After reboot: login 14:44:57 (to 600d),
again 14:45:01 (600d, 4a01), none after that up to 14:48:36. 172.16.6.231 still pings, so that is another host.
Still not confirmed connected: DHCP address not seen yet.

## CONNECTED over WPA3 (2026-12-14, reported by user)
The user's Android phone (hosts RzLabs, WPA3 only) lists USR-W610_80D0 with IP 192.168.224.139 (DHCP).
Not yet tested: data traffic beyond DHCP, power cycle, rekey, reconnect after the AP restarts.
Verified from the laptop on RzLabs (192.168.224.50): 10/10 pings (4-193 ms, avg 46), MAC xx:xx:xx:xx:xx:xx,
web page HTTP 200 (44 KB), TCP 8899 open.

## Hooks at polling start (2026-12-14 14:53, on the board; previous build in w610_join/v4/)
XIP_AFTER 12000 -> 0: hooks on about 5 s after polling starts (5ae0 seen ~11 s after the web went down).
One timed reboot: 3 attempts without reply -> e006 (stock auth, 60 s), 600d at +78 s after 5ae0, ping OK
~95 s after the reboot command. The 60 s e006 retry is now the main delay.
There is no longer a 2 min safe window: upload / save settings with the WPA3 hotspot off (not tested).
Not tested: power cycle, hotspot off/on with this build.

## WPA2/WPA3 mixed mode (2026-12-14 14:58, same build, no reflash)
RzLabs switched to mixed (scan shows "WPA2 WPA3"). Board logged in with SAE on the first attempt
(0b00 5ae1 5ae2 600d 4a01 at 14:58:44), no e006; 5/5 pings at 14:59:08. One trial.

## Site survey names WPA3 (2026-12-14, built and PC tested, NOT yet uploaded; previous build in w610_join/v6/)
Stock survey showed WPA3-only "RzLabs" as WPA2PSK. Driver line builder 0x800d1f0c (s2 = scan entry; beacon IE
length at entry+232, IEs from +234; parser 0x800b36f4). Hooks: 0x800d20d8 -> stub_scan -> sae_scan in flash
(writes WPA3SAE/AES or WPA3MIX/AES when the RSN IE has AKM 8); 0x80012864 -> stub_survey (web table keeps the
name instead of WPA2PSK); page JS maps it to the Security Mode. Margins are small: image 116 B under the web
upload limit, flash code 52 B under its limit, RAM hooks 28 B.

## WPA3 chosen from the web page (2026-12-14 15:33, w610_join/upload_join.img)
Uploaded with the hotspot off; no boot loop over 3 min. Security Mode WPA3 saved (both entries, `w610_join/set_mode.py`)
and kept after reboot. RzLabs WPA3 only: 600d 4a01 at 15:33:50, phone lists USR-W610_80D0 (reported by user).
Not tested on this build: ping over Wi-Fi, mixed mode, switching back to WPA2PSK, power cycle. PMF still not done.
Wi-Fi test 15:40 (w610_join/wifi_test.sh, WPA3 only): 192.168.224.139, ping 20/20 (5-323 ms, avg 110), web 200 (44070 B), TCP 8899 open.

## Station page script broken by the fixed-offset language code (found and fixed 2026-12-14, fix NOT uploaded)
The web server inserts "en" into the four `var slanV=""` at fixed offsets. The 15:33 build trimmed whitespace and
moved them, so the served script had a syntax error (Search apply and other form code dead). patch_join.py now keeps
those offsets; checked by inserting at the offsets and running the script in node. Previous build in w610_join/v7/.

## Latency on hotspot SAT, WPA3 only (2026-12-14 ~17:30-17:45; no firmware change)
Board saved mode was WPA2PSK with SSID SAT; set to WPA3SAE (`set_mode.py`), then joined, web and 8899 OK.
Laptop pinging the board every 20 ms for 40 s: median 9 ms, 488 of 1918 replies over 60 ms. Stall start times
repeat at 102.37 ms (the beacon interval is 102.4; phase coherence 0.52, at 100 ms 0.05, one run).
So delayed frames are tied to beacons. Not shown: which end or hop causes it (laptop Wi-Fi power save was on;
the user says they tested power saving and it has no effect). No WPA2 comparison run with the same method.

## Ping jitter on WPA3: cause and fix (2026-12-14 evening)
Hotspot SAT (phone). Test: ping every 20 ms for 30 s, share of replies over 60 ms. Logs: analysis/latency_*.

| Case | Over 60 ms |
|---|---|
| WPA3, stock Block Ack handling (3 runs) | 27.6-27.8 % |
| Phone itself, same time | 11.3-11.6 % |
| WPA3, AutoBA=0 + BADecline=1 (1 run) | 26.6 % |
| WPA2, same firmware (1 run) | 11.8 % |
| WPA3, w610_ba fix (2 runs, 0 loss) | 2.1 %, 2.1 % (phone 1.7 % then) |

Ruled out: power saving (tested by the user, no effect). Turning Block Ack off did not help.

### Cause
On WPA3 (PMF) the telnet console printed `Rcv Wcid(1) AddBAReq` continuously: the router kept re-sending its
Block Ack request. The stock handler (PeerAddBAReqAction, response sent by `jal 0x800bd3d0` at 0x8011d688) sends the
AddBA response unencrypted, which a PMF router discards. After the fix the messages stopped.

### Fix (w610_ba/)
- Call at 0x8011d688 goes through `stub_batx`, which jumps to the address in a RAM slot (0x8001a46c, initially
  the stock sender). `sae_ptk` points the slot at `sae_mgmt_tx` in flash (0x9c11922c).
- `sae_mgmt_tx` encrypts (CCMP, stock AES block routine 0x800b0b38) only a unicast Block Ack action to our router
  during a WPA3 session; everything else goes to the stock sender unchanged.
- The CCMP key is PTK bytes 32..47, saved by `sae_ptk`; the packet counter restarts only with a new key.
- Flash code moved from 0x9c119800 to 0x9c119200 to fit. Image 843372 bytes (web upload limit 0xce000).
- PC tests compare the encrypted frame with hostap's `ccmp_encrypt`. `w610_ba/measure.py` pings and counts
  AddBAReq messages.

### Settings used
BADecline (ID 0x04650200) back to 0. AutoBA (ID 0x04620200) is STILL 0 (stock 1); the fix covers only the
response, so the board's own AddBA request would still be unprotected. `w610_ba/set_ba.py AUTOBA BADECLINE`.

### Diagnostic build (w610_pmf/, uploaded and then replaced)
Recorded management frames in RAM, but telnet `reg r` only reads 0xB0xxxxxx, so it could not be read.

### OPEN PROBLEM: board unreachable after a power cycle (2026-12-14 19:02-19:08)
19:02:58 normal. 19:04:08 no Wi-Fi replies, wired telnet up, console printed
`dev_rx_ctrl_frm(): Cannot found WCID of BAR packet!` about 300 times in 30 s. From 19:04:52 no wired web either;
still none at 19:08:27 with the hotspot off. The exact time of the user's replug is not known.
Cause unknown; whether the w610_ba change is involved is not known.
Next: get the board up (replug) and web-upload `w610_join/upload_join.img`, or read the flash over SPI and compare
before writing (backup: backup_2026-12-14/dump/read1.bin, see backup_2026-12-14/ROLLBACK.md).

### Not tested / not done
Hotspot off/on and mixed mode on w610_ba; full PMF (SA Query, protected deauth/disassoc, IGTK); upload speed.

## Restart test on w610_join vs w610_ba (2026-12-14 19:15-19:59, hotspot SAT, WPA3 only)
w610_ba: 6 restarts OK, restart 7 hung (web, telnet, Wi-Fi; after e006); the later "failures" were the same stuck board.
w610_join (web-uploaded 19:29 with SAT off): 30/30 restarts OK (10 + 20), `w610_join/reboot_test*.log`.
Points to w610_ba (AddBA hook, or flash code moved 0x9c119800 -> 0x9c119200), not proven: one hang observed.
Board now runs w610_join (stable in this test, has the WPA3 ping jitter).

## w610_ba restart retest (2026-12-14 20:07-20:17)
w610_ba uploaded again with SAT off (20:04); 15/15 restarts OK (`w610_ba/reboot_test_30.log`, `boot_watch_30.log`;
restart 14 took 56 s). Hang not reproduced: w610_ba is 21 OK, 1 hang over 22 restarts; w610_join 30/30.
This does not show that w610_ba is the cause. The hang stays open. Board now runs w610_ba.

## Debug COM box (w610_dbg, web-uploaded 2026-12-14 20:29)
Debug COM off: `www.usr.cn` on the data UART every 10 s, no polls. A re-upload and a WPA3 save with this
running both left the board working (no heartbeat seen during the upload itself, so no proven overlap).
Debug COM on: ~100 polls/s; one restart gave 5ae0, e006 (retry), 5ae2, 600d, 4a01; ping 20/20.
Not tested: NET direction, power cycle, repeated restarts, Apply pressed in a real browser.
Scripts: `w610_dbg/set_hb.py off|on|dbg`. do_cmd setting IDs must be decimal; hex IDs are silently ignored.

## SA Query, slow access points, ESP32 test access point (2026-12-15)
Test setup: `tools/test/esp32_wpa3_ap/` runs an ESP32 as the access point, driven over USB (`pass.h` defines
AP_PASS, not committed). The PC does not join it. The board is pointed at SSID W610TEST over the wired port.

Changes in `src/`:
- SA Query: the action-frame case of the management classifier (table word 0x801e2650) goes through
  `sae_action` -> `action_rx`, which answers a protected request from the BSSID with a CCMP response.
  Received protected frames arrive already decrypted (seen: Block Ack, SA Query, disassoc).
- Wait 2000 ms (was 300) for each SAE reply. With 300 ms the board never joined the ESP32: 3 commits, e006.

Results on the final build: SA Query answered, and a wrong-ID control removed the station; rejoin after
disassoc, deauth and AP restart; mixed mode joins; group traffic still answered after two 60 s rekeys (build
before the source merge); WPA2 AP restart rejoins with the board set to WPA2PSK (no SAE), WPA3MIX (about 15 s,
after e006) or WPA3SAE (55 s once; see below); a wrong password gives e10f and no restart over 240 s.

### OPEN: the board restarts by itself (WPA3SAE or WPA3MIX code on, WPA2-only AP)
Seen 3 times: board set to WPA3SAE, AP changed to WPA2 and restarted, about 60-90 s of unanswered SAE commits and
e006 fallbacks, then a restart with no message on telnet or the data UART. Cause unknown; possibly the same as
the earlier rare hang (also after e006). Not seen with a wrong password on a WPA3 AP.
Control with the SAE code off (WPA2PSK board, WPA3 AP, 240 s) did not restart, but fails at a later step.

### Not tested / not done
Power cycle; the phone hotspot with the final build; IGTK; unprotected deauth/disassoc is still obeyed.

## Restart fix, forged deauth handling, ESP32 test bench (2026-12-15, afternoon)
Everything on the ESP32 access point `W610TEST` (WPA3 only unless noted); the PC never joined it. Logs were kept
by `tools/test/esp_console.py` (ESP32 USB), `watch.py` (status codes), a telnet logger and a wired web poller.

### The restart on a WPA2-only AP (the open problem from earlier today)
Reproduced on demand: board set to WPA3SAE, AP switched WPA3 -> WPA2-only, 7 cycles gave 2 restarts, each about 65-68 s
after the switch. In the failing cycles the telnet console showed `APCLI AUTH - MlmeAuthReqAction() sanity check
failed. BUG!!!!!` at every `e006` (our fallback to stock login) and the board never joined the WPA2 AP.
Cause: `do_request` leaves the algorithm field at 3; the stock sender (0x800a3acc) calls the check at 0x800c4f9c, which
only accepts algorithm 0 or 1, and returns without reporting a failure, so the stock state machine never moves on.
Fix: `stock_login()` in `src/join.c` writes 0 to the message algorithm (elem+6) and to pAd+0x15462 before calling the stock
sender. PC test: `stock_req` now asserts that. After the fix: 10 of 10 AP switches rejoined (12-32 s), no restart,
no "sanity check" line; the same loop in the final regression: 10 of 10 again (14-26 s). The 2 restarts in 7 before the fix are
the only restarts seen in these tests, so the link to the restart is strong but the exact restart mechanism is not shown.

### Unprotected deauth/disassoc
Baseline (build before the change): forged unprotected unicast deauth and disassoc from the AP's address made the board leave;
forged broadcast ones and unicast frames marked protected with junk had no effect. So stock ignores group-addressed
deauth/disassoc and the hardware discards bad protected frames.
Change: classifier words 0x801e2644 (disassoc) and 0x801e264c (deauth) now go to flash slots 7 and 8 (`sae_disassoc`,
`sae_deauth` in `entry.S`) which call `leave_rx` (`join.c`): an unprotected one from our BSSID, more than 2 s after the pairwise
key, is dropped and a protected SA Query request is sent (5a0d). The router's response (5a0c) clears the question. A second
unprotected frame at least 2 s later with the question open is obeyed (5a0f). Flash code now 22172 bytes (limit 22464).
Board results: forged deauth and disassoc, two each: board stayed (5a0d, 5a0c, again 5a0d, 5a0c), ping 30 of 30; AP crash
(`vanish`: ESP32 `abort()`, no AP, two forged deauths 2.5 s apart): 5a0d then 5a0f and the board left and rejoined in 2 of 3
runs; in the 3rd it noticed the lost link first. A clean ESP32 restart is no test of this (it sends a protected goodbye).

### IGTK
Not implemented, on purpose. Stock ignores broadcast deauth/disassoc (6 forged frames), so verifying BIP-protected broadcasts adds
nothing for deauth/disassoc. Details and the work needed if it is ever wanted: `docs/firmware_skill.md` 5.4.

### Regression on the final build (image sha256 f7827f49..., 843420 bytes)
20 board restarts: 20 of 20 joined (22-44 s), ESP32 ping 20 of 20. SA Query real: answered. SA Query wrong id: board removed
(a first run of the script said "not rejoined" because the script took its join count too late: the log shows the board joined
4 s after removal; script fixed). Mixed AP: ping 10 of 10. Group key renewal every 20 s: broadcast discovery 5 of 5.
AP WPA3 -> WPA2-only, board on WPA3: 10 of 10 rejoined, 14-26 s, wired web never went down.
Not tested: power cycle (needs unplugging), phone hotspot, heartbeat NET direction, a real browser Apply.
Test tools added: `tools/test/esp_console.py`, `esp_lib.sh`, `esp_suite.sh`; the ESP32 sketch gained `forge`, `reboot`, `vanish`
and a default board address. How all of it works: `docs/firmware_skill.md`.
