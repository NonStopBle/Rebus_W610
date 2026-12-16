# USR-W610 firmware with WPA3

The stock firmware (7.03T) of the USR-W610 can only join WPA2 networks as a client. This
patched firmware also joins **WPA3-Personal** and **WPA2/WPA3 mixed** networks.

| File | What it is |
|---|---|
| `rebus_wifi_patch.img` | **Newest (2026-12-16).** Everything in the build of this repo: WPA3, Rebus web UI, Modbus panel, UDP access control, 256 sockets, split gzip UI, and the Wi-Fi TX corruption fix. Byte-identical to `./build.sh` output at commit `7fbb5cc`. Board-tested (0 of 120 corrupt Wi-Fi page fetches); power cycle not tested |
| `usr_w610_wpa3.img` | Older build. WPA3, Debug COM box, SA Query, deauth/disassoc check, fixed fallback to WPA2 login (2026-12-15). Byte-identical to what `./build.sh` makes |
| `usr_w610_wpa3_previous.img` | Build of 2026-12-14/15 morning (Debug COM, SA Query, but the fallback bug and no deauth check) |
| `usr_w610_wpa3_no_debugcom.img` | Older build without the Debug COM box. Polls when Custom Heartbeat is "on" |
| `usr_w610_stock.img` | Stock firmware, cut from our flash dump. Use it to go back |
| `SHA256SUMS` | Check with `sha256sum -c SHA256SUMS` |

The images contain vendor firmware. Do not publish or redistribute them.
They were made from one unit's 7.03T firmware and have only been tried on that unit.

## Install

1. Turn the WPA3 network **off**, or set the board to WPA2PSK. No code may run from flash
   while the flash is being written.
2. Open the board's web page, go to the firmware update page and upload `usr_w610_wpa3.img`.
   **Never use the U-Boot upload form.**
3. Wait for the board to restart.
4. In the station (STA) settings pick Security Mode **WPA3** or **WPA2/WPA3**, enter the SSID
   and password, apply and restart.
5. Keep **Custom Heartbeat enabled**. Our code runs in the heartbeat thread, so WPA3 is not
   expected to work with it disabled.

Scripted version: [`../tools/device/flash_all.sh`](../tools/device/flash_all.sh).

## What we changed for WPA3

### Join the network

1. **SAE handshake** (commit and confirm, group 19), written in C without libc, checked
   against hostap's own implementation on the PC (`lib/sae/`). About 45 ms on the board.
2. **SAE frames**: stock dropped the router's commit (auth sequence 1) and rejected
   algorithm 3. The frame classifier and both auth handlers are hooked (`src/join.c`, `src/hooks.S`).
3. **RSN element**: AKM 8 (SAE) and "PMF capable" are sent after a successful SAE.
4. **4-way handshake**: SHA-256 key derivation with the SAE key, key descriptor version 0,
   AES-CMAC message check, AES unwrap of message 3.
5. **Fallback and retry**: after 3 attempts without a reply, use stock authentication and
   try SAE again after 5 s.

### Web page

6. Security Mode has two new choices, **WPA3** and **WPA2/WPA3**, on the station page and on
   Quick Configure (English pages).
7. Site survey names networks `WPA3SAE` / `WPA3MIX` instead of `WPA2PSK`, and "Apply" selects
   the matching mode.
8. **Debug COM** box under Custom Heartbeat: off = normal heartbeat, on = Modbus polling with
   SAE status codes.

### Ping jitter

9. On WPA3 the router uses protected management frames. Stock sent its Block Ack response
   unencrypted, so the router discarded it and kept asking. That one frame is now encrypted
   (CCMP). Replies slower than 60 ms went from about 27 % to 2.1 %.

### Room for the code

10. The image must not grow when unpacked (it boot loops). Small hooks replace the stock
    heartbeat function; the rest is stored after the compressed firmware and runs from flash.

## Test results (2026-12-14, one board)

| Test | Result |
|---|---|
| Join WPA3-only (phone and laptop hotspot) | Connects, DHCP, ping, web page, TCP 8899 |
| Join WPA2/WPA3 mixed | Connects (one trial, earlier build) |
| Debug COM off | Heartbeat every 10 s, no polling |
| Debug COM on | About 100 polls/s, ping 20 of 20 |
| Upload and WPA3 save in normal heartbeat mode | Board came back working |

## Not done, and known problems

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

Full investigation log: [`../docs/WPA3.md`](../docs/WPA3.md). How to patch it yourself: [`../docs/firmware_skill.md`](../docs/firmware_skill.md).

## Wi-Fi driver bug fixed in `rebus_wifi_patch.img`

Symptom: over Wi-Fi, big web responses (about 16% of the 52 KB page loads, 5% of the stock 48 KB page) had a
66-byte run of the wrong bytes: a copy of the packet's own Ethernet+IP+TCP header. Wired never did, and TCP could
not notice because the checksum is made after the overwrite.

Cause: the stock Wi-Fi send function `rt_ecos_send` (0x80112c74) has a zero-copy shortcut. When a packet is a
header mbuf plus one payload mbuf that lives in a shared cluster, and the cluster has room before the payload,
it writes the 66-byte header into that room and queues the cluster itself. That room is the end of the previous
segment's data, still in the socket send buffer and maybe still in the Wi-Fi queue (or needed for a
retransmission). The previous segment's last 66 bytes are replaced by the next segment's header.
Nothing checks whether the room is free. A small client window hides it because the previous segment has
already left the queue.

Fix: one word, `0x80112fb0` from `beqz v0` (0x1040ff9a) to `b` (0x1000ff9a), so this case always takes the normal
copy path (about 1.4 KB copied per segment, no measurable cost). Details: commit `7fbb5cc`.
