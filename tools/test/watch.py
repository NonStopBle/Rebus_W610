"""Print each new polled address and a count every 10 s. Listens only, never replies."""
import serial, time
def crc(b):
    c = 0xffff
    for x in b:
        c ^= x
        for _ in range(8): c = c >> 1 ^ 0xa001 if c & 1 else c >> 1
    return c.to_bytes(2, 'little')
s = serial.Serial('/dev/ttyUSB0', 57600, timeout=0.05)
prev = None
buf, last, n, t, heard = b'', None, 0, time.time(), time.time()
def say(m): print(time.strftime('%H:%M:%S'), m, flush=True)
say('listening')
while True:
    d = s.read(256)
    if d: heard = time.time()
    buf += d
    while len(buf) >= 8:
        f = buf[:8]
        if f[:2] == b'\x01\x03' and crc(f[:6]) == f[6:]:
            a = f[2:4].hex()
            if a != last: say(f'address now {a}' + (f', {time.time() - prev:.2f} s after the previous request' if prev else '')); last = a
            prev = time.time()
            n += 1; buf = buf[8:]
        else:
            buf = buf[1:]
    if last and time.time() - heard > 2: say('requests stopped'); heard = float('inf')
    if time.time() - t >= 10: say(f'{n} requests in 10 s'); n, t = 0, time.time()
