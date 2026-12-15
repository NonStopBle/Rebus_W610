"""Keeps the ESP32 test access point's USB port open, logs everything it prints, and takes commands
from a named pipe, so a script can send commands without resetting the ESP32 (opening the port
toggles DTR/RTS and reboots it).
usage: esp_console.py WORKDIR [PORT]      (run it in tmux; PORT default /dev/ttyUSB1)
  send:  echo 'mode wpa2' > WORKDIR/esp.fifo
  read:  tail -f WORKDIR/esp.log
Commands are the ones in esp32_wpa3_ap/esp32_wpa3_ap.ino."""
import os, serial, sys, threading, time
work = sys.argv[1]
os.makedirs(work, exist_ok=True)
s = serial.Serial(sys.argv[2] if len(sys.argv) > 2 else '/dev/ttyUSB1', 115200, timeout=0.1)
log = open(work + '/esp.log', 'a', buffering=1)
def reader():
    b = b''
    while True:
        b += s.read(256)
        while b'\n' in b:
            l, b = b.split(b'\n', 1)
            log.write(time.strftime('%H:%M:%S ') + l.decode('latin1').strip() + '\n')
threading.Thread(target=reader, daemon=True).start()
if not os.path.exists(work + '/esp.fifo'): os.mkfifo(work + '/esp.fifo')
while True:
    for l in open(work + '/esp.fifo'):          # blocks until a writer appears
        log.write(time.strftime('%H:%M:%S > ') + l); s.write(l.encode())
