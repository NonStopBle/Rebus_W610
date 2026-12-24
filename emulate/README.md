# W610 virtual board

Boots a real W610 firmware image (the same `.img` you upload to the board) in QEMU, with a board model written for the
MT7628KN (`board/w610.c`). The image's own unpacker, the eCos kernel, the drivers and the web server run unmodified.
Everything happens in `work/`; the real board and `dumps/` are never written.

    ./install.sh                                          # once (no sudo); again after a change in board/w610.c
    ./run.sh ../build/task7_upload_join.img               # boot an image; web page: http://127.0.0.1:8080
    ./run.sh                                              # boot again with the settings and uploads made in the VM
    ./run.sh --fresh IMAGE                                # start again from dumps/backup_good.bin
    ./run.sh IMAGE --slaves                               # with 14 Modbus meters on the data UART
    ./slaves.py --load http://127.0.0.1:8080              # in a second terminal: write the matching jobs, restart the board
    ./run.sh --wifi MyNet:password1:wpa3 --ip 172.16.6.231   # cable out, virtual Wi-Fi router on (wpa2, wpa3, mixed)
    ./run.sh --vm two --web 8081                          # a second VM with its own flash

`--ip` must be the address the firmware uses on that interface. The Wi-Fi name, password and security mode must also be set
in the board's own web page, as on a real board. `./run.sh --help` lists the rest (`--port`, `--reload`, `--gdb`, `--log`).

The top of the terminal shows the GPIO pins live, below it is the board's console. Commands: `:reload [s]`, `:pin N 0|1`,
`:reset`, `:regs`, `:quit`; other text goes to the board. The pin names come from reading the firmware, `?` = a guess.

## What is modelled
| Part | How |
|---|---|
| CPU, RAM, interrupts, timer, UARTs, GPIO, SPI flash | register level; flash writes go to `work/<vm>/flash.bin` |
| U-Boot | not run; its steps are copied: CRC check of fwA, else (or Reload held) fwB, copy to RAM, jump |
| Ethernet | the chip's DMA rings, connected to QEMU's user-mode NAT; the PC is `x.x.x.1` in the board's network |
| Wi-Fi | the chip's DMA rings, MCU commands, key table and AES-CCMP; real 802.11 frames to `router.py` (SAE, WPA2, PMF), then NAT |
| Modbus | `slaves.py`: registers and types from a Rebus config, values that move like a meter |

## What it cannot tell you
* radio: range, interference, ping jitter, Block Ack / 802.11n rates, roaming, other brands of router
* timing: CPU speed, caches, DMA races, flash erase time, UART bit timing and RS485 direction timing
* U-Boot itself, power supply, a power cut during a flash write
* the virtual router was written for this project: a join here does not prove a join with every real router

A pass is therefore not a release test: flash with SPI recovery ready, then do the restart and power cycle test on the board.

## Checked against known images (2026-12-24)
Boot and stay up, as on the board: stock, poll_v5, proof pad, task 7. Restart in a loop, as on the board: `w610_modbus`,
`w610_found/upload_pad`, `w610_step2`, `w610_split/upload_s2`.
