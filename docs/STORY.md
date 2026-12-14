# How we gave the USR-W610 WPA3: the story

This is what we did from 2026-12-12 to 2026-12-14, in order, including what failed. Read it
before changing the firmware: most rules in the [README](../README.md) come from a failure here.
The checklist of goals is in [TASKS.md](TASKS.md). Folder names such as `w610_join/` are now
under `archive/`.

## Where we started

We had a USR-W610, a small serial-to-WiFi box. We wanted two things: join **WPA3** networks
(the main goal) and behave like our Rebus converter. We had no source code and no serial
console, because connecting TX/RX did not work.

## Chapter 1: Getting into the flash (12-12)

We wired an ESP32 to the flash chip and used it as a programmer. Our first lesson came fast:
a read at 1M speed returned 73k bad bytes. From then on we used 500k and read twice before
trusting a dump.

To prove we could change the firmware, we changed only the version label to `7.03T.99`,
wrote firmware A, and the web page showed it. The door was open.

## Chapter 2: Uploading without wires (12-12)

The stock web page accepted a firmware file. We uploaded the stock image through it and it
worked. Now we could test quickly, and keep the wires only for recovery.

## Chapter 3: Our first code, and the boot loops (12-12 to 12-13)

We wrote a Modbus poll loop as a new thread. The board rebooted again and again. We restored
it over SPI and tried fixes: waiting for the serial port, turning settings off. It still
looped.

So we changed one thing at a time. A new web page title booted fine, so uploading was not the
problem. Finally an image with **only zero padding and a moved heap, and no new code**, also
looped. That was the answer (one trial, but clear enough): **do not make the firmware bigger.**

## Chapter 4: Living inside the stock size (12-13)

Instead of adding a thread, we wrote our code over the stock "heartbeat" function, so the
image kept its size. It booted. Version by version we got faster: a request every 2 s, then
100 per second, with the start delay cut from 2 minutes to 5 seconds. The interval is set on
the web page. It passed restarts and a power cycle.

## Chapter 5: Making room for WPA3 (12-14)

WPA3 needs a handshake called SAE, about 14 KB of code. The heartbeat function holds about
1 KB. We found that the flash is visible in memory, so we tested running code **directly from
flash**. We put a small function after the compressed firmware and called it. It ran.

## Chapter 6: Building WPA3 (12-14)

1. **On the PC first.** We wrote SAE in C and checked it against hostap: 500 handshakes
   matched and 20 wrong passwords were rejected.
2. **On the board.** The same answers, in about 45 ms.
3. **Talking to the router.** The stock firmware threw away the router's first SAE message
   and rejected the SAE algorithm number. We hooked both. Our first notes also had the wrong
   client interface number; the run on the board showed it.
4. **Finishing the handshake.** We changed the 4-way handshake to use the SAE key with
   SHA-256 and AES-CMAC.
5. **Connected.** The hotspot listed the board with an IP address, and ping, web and TCP 8899
   worked. Mixed WPA2/WPA3 mode worked too.

## Chapter 7: Making it usable (12-14)

We added **WPA3** and **WPA2/WPA3** to the web page and the site survey. One edit broke the
page's script: the web server writes text at fixed positions, and we had moved them. We now
keep those positions.

## Chapter 8: The jitter (12-14)

It connected, but ping was uneven: about 27 % of replies took over 60 ms, against 12 % on
WPA2. Power saving was not the cause. The telnet console showed the router asking for "Block
Ack" again and again. On WPA3 the router only accepts that reply encrypted, and stock sent it
unencrypted. We encrypted that one frame. Slow replies fell to 2.1 %.

## Chapter 9: One switch for two behaviours (12-14)

Our polling had replaced the normal heartbeat. We rewrote the heartbeat and added a
**Debug COM** box: off = normal heartbeat, on = Modbus polling with status codes. Then we
reorganised the project into the folders you see now, and `./build.sh` still produced the
same image, byte for byte.

## What is not solved

- One hang in 22 restarts of the previous build: web, telnet and Wi-Fi stopped. Unplugging
  recovers it. Once the board was also unreachable after a power cycle. Cause unknown.
- Full PMF (protected management frames) is not implemented.
- The current build has had few restarts and no power cycle test.

## If you continue

Back up the flash, run `./build.sh`, change **one** thing, build, upload with the WPA3 network
off, restart several times, and only then change the next. Write down what failed too.
