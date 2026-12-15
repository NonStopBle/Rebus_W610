"""Simulated Modbus RTU slaves 1-3 on the TTL adapter wired to the W610 data UART.
Function 1, 2 (coils: bit n set when n is odd), 3 and 4 (register r of slave s = s*1000 + r;
slave 1 register 2-3 = float 1.5, slave 2 registers 10-13 = int64 -2). Anything else: exception 1.
usage: modbus_slave.py [port] [baud]   Prints a count every 5 s and every bad frame."""
import serial, struct, sys, time
def crc(b):
    c = 0xffff
    for x in b:
        c ^= x
        for _ in range(8): c = c >> 1 ^ 0xa001 if c & 1 else c >> 1
    return c.to_bytes(2, 'little')
def reg(s, r):
    if s == 1 and r in (2, 3): return struct.pack('>f', 1.5)[(r - 2) * 2:(r - 1) * 2]
    if s == 2 and 10 <= r <= 13: return (-2 & 0xffffffffffffffff).to_bytes(8, 'big')[(r - 10) * 2:(r - 9) * 2]
    return (s * 1000 + r & 0xffff).to_bytes(2, 'big')
def answer(f):
    s, fn = f[0], f[1]
    if s not in (1, 2, 3): return None
    a, n = int.from_bytes(f[2:4], 'big'), int.from_bytes(f[4:6], 'big')
    if fn in (3, 4): r = bytes([s, fn, 2 * n]) + b''.join(reg(s, a + i) for i in range(n))
    elif fn in (1, 2):
        bits = [(a + i) & 1 for i in range(n)]
        r = bytes([s, fn, (n + 7) // 8]) + bytes(sum(b << j for j, b in enumerate(bits[i:i + 8])) for i in range(0, n, 8))
    else: r = bytes([s, fn | 0x80, 1])
    return r + crc(r)
if __name__ == '__main__':
    port = sys.argv[1] if len(sys.argv) > 1 else '/dev/ttyUSB0'
    ser = serial.Serial(port, int(sys.argv[2]) if len(sys.argv) > 2 else 57600, timeout=0.02)
    buf, count, bad, t = b'', {}, 0, time.time()
    print('slaves 1-3 ready', flush=True)
    while True:
        buf += ser.read(256)
        while len(buf) >= 8:
            f = buf[:8]
            if crc(f[:6]) == f[6:] and f[0] in (1, 2, 3):
                r = answer(f)
                if r: ser.write(r)
                k = (f[0], f[1], int.from_bytes(f[2:4], 'big'), int.from_bytes(f[4:6], 'big')); count[k] = count.get(k, 0) + 1
                buf = buf[8:]
            else:
                bad += 1; buf = buf[1:]
        if time.time() - t >= 5:
            print(time.strftime('%H:%M:%S'), 'requests', sum(count.values()), 'bad bytes', bad, dict(sorted(count.items())), flush=True); t = time.time(); count = {}
