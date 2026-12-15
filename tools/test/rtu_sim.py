"""Modbus RTU slaves 1-3 on the TTL adapter (/dev/ttyUSB0) wired to the W610 data UART, for the board tests.
Reads (1-4) as in modbus_slave.py; register 5679 (Power Meter semaphore) = 0x1234; function 6 and 16 are echoed and logged.
usage: rtu_sim.py [port] [baud] [log]   Appends one line per write and a count every 5 s to the log (default rtu_sim.log)."""
import serial, struct, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from modbus_slave import crc, reg
def want(buf):                       # length of the frame at the start of buf, 0 = not enough bytes yet, -1 = junk
    if len(buf) < 2: return 0
    fn = buf[1]
    if fn in (1, 2, 3, 4, 5, 6): return 8
    if fn in (15, 16): return 0 if len(buf) < 7 else 9 + buf[6]
    return -1
if __name__ == '__main__':
    port = sys.argv[1] if len(sys.argv) > 1 else '/dev/ttyUSB0'
    ser = serial.Serial(port, int(sys.argv[2]) if len(sys.argv) > 2 else 57600, timeout=0.02)
    log = open(sys.argv[3] if len(sys.argv) > 3 else 'rtu_sim.log', 'a', buffering=1)
    buf, n, bad, t = b'', 0, 0, time.time()
    while True:
        buf += ser.read(512)
        while buf:
            k = want(buf)
            if k == 0: break
            if k < 0 or len(buf) < k: 
                if k < 0: bad += 1; buf = buf[1:]; continue
                break
            f, buf = buf[:k], buf[k:]
            if crc(f[:-2]) != f[-2:]: bad += 1; buf = f[1:] + buf; continue
            s, fn = f[0], f[1]
            if s not in (1, 2, 3): continue
            n += 1
            a, c = int.from_bytes(f[2:4], 'big'), int.from_bytes(f[4:6], 'big')
            if fn in (3, 4):
                r = bytes([s, fn, 2 * c]) + b''.join((0x1234).to_bytes(2, 'big') if a + i == 5679 else reg(s, a + i) for i in range(c))
            elif fn in (1, 2):
                r = bytes([s, fn, (c + 7) // 8]) + bytes(0xaa for _ in range((c + 7) // 8))
            elif fn in (5, 6, 15, 16):
                r = f[:6]; log.write(time.strftime('%H:%M:%S') + ' WRITE ' + f.hex() + '\n')
            else: r = bytes([s, fn | 0x80, 1])
            ser.write(r + crc(r))
        if time.time() - t >= 5:
            log.write(time.strftime('%H:%M:%S') + f' requests {n} bad {bad}\n'); t = time.time()
