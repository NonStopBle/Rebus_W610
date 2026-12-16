"""Modbus RTU simulator for the board tests: 14 slaves (unit 1-14), each with 14 registers (address 0-13) and 14 coils.
Reads (fc 1,2,3,4) answer from per-slave memory; writes (fc 5,6,15,16) change that memory and are echoed (and logged), so a write from the UI can be read back.
Register r of slave s starts as s*100 + r (slave 1 reg 0-1 = float 1.5, slave 2 reg 0-3 = int64 -2); register 13 of every slave counts up by 1 per read.
Register 5679 (Power Meter semaphore) of every slave = 0x1234 on read. Coil n is on when n is odd.
usage: rtu_sim14.py [port] [baud] [log]   Appends a line per write and a summary every 5 s to the log (default rtu_sim14.log)."""
import serial, struct, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from modbus_slave import crc
SLAVES, REGS = 14, 14
def fresh():
    m = {}
    for s in range(1, SLAVES + 1):
        r = [s * 100 + i for i in range(REGS)]
        if s == 1: r[0:2] = struct.unpack('>HH', struct.pack('>f', 1.5))
        if s == 2: r[0:4] = struct.unpack('>4H', (-2 & 0xffffffffffffffff).to_bytes(8, 'big'))
        m[s] = {'r': r, 'c': [i & 1 for i in range(REGS)], 'n': 0}
    return m
def want(buf):                       # length of the frame at the start of buf, 0 = not enough bytes yet, -1 = junk
    if len(buf) < 2: return 0
    fn = buf[1]
    if fn in (1, 2, 3, 4, 5, 6): return 8
    if fn in (15, 16): return 0 if len(buf) < 7 else 9 + buf[6]
    return -1
def answer(mem, f, log=None):
    s, fn = f[0], f[1]
    if s not in mem: return None
    d = mem[s]; a, c = int.from_bytes(f[2:4], 'big'), int.from_bytes(f[4:6], 'big')
    def val(i):
        if i == 5679: return 0x1234
        if i == 13: d['n'] = d['n'] + 1 & 0xffff; return (s * 100 + 13 + d['n']) & 0xffff
        return d['r'][i] if i < REGS else 0
    if fn in (3, 4):
        if c < 1 or c > 125: return bytes([s, fn | 0x80, 3])
        return bytes([s, fn, 2 * c]) + b''.join(val(a + i).to_bytes(2, 'big') for i in range(c))
    if fn in (1, 2):
        bits = [d['c'][a + i] if a + i < REGS else 0 for i in range(c)]
        return bytes([s, fn, (c + 7) // 8]) + bytes(sum(b << j for j, b in enumerate(bits[i:i + 8])) for i in range(0, c, 8))
    if fn == 5: 
        if a < REGS: d['c'][a] = 1 if f[4] == 0xff else 0
        return f[:6]
    if fn == 6:
        if a < REGS: d['r'][a] = c
        return f[:6]
    if fn == 15:
        for i in range(c):
            if a + i < REGS: d['c'][a + i] = f[7 + i // 8] >> (i % 8) & 1
        return f[:6]
    if fn == 16:
        for i in range(c):
            if a + i < REGS: d['r'][a + i] = int.from_bytes(f[7 + 2 * i:9 + 2 * i], 'big')
        return f[:6]
    return bytes([s, fn | 0x80, 1])
if __name__ == '__main__':
    port = sys.argv[1] if len(sys.argv) > 1 else '/dev/ttyUSB0'
    ser = serial.Serial(port, int(sys.argv[2]) if len(sys.argv) > 2 else 115200, timeout=0.002)
    log = open(sys.argv[3] if len(sys.argv) > 3 else 'rtu_sim14.log', 'a', buffering=1)
    mem = fresh(); buf, n, bad, t, per = b'', 0, 0, time.time(), {}
    log.write(time.strftime('%H:%M:%S') + ' slaves 1-%d ready, %d registers each\n' % (SLAVES, REGS))
    while True:
        buf += ser.read(ser.in_waiting or 1)
        while buf:
            k = want(buf)
            if k == 0: break
            if k < 0: bad += 1; buf = buf[1:]; continue
            if len(buf) < k: break
            f, buf = buf[:k], buf[k:]
            if crc(f[:-2]) != f[-2:]: bad += 1; buf = f[1:] + buf; continue
            r = answer(mem, f)
            if r is None: continue
            n += 1; per[f[0]] = per.get(f[0], 0) + 1
            if f[1] in (5, 6, 15, 16): log.write(time.strftime('%H:%M:%S') + ' WRITE ' + f.hex() + '\n')
            ser.write(r + crc(r))
        if time.time() - t >= 5:
            log.write(time.strftime('%H:%M:%S') + ' requests %d bad %d per slave %s\n' % (n, bad, ' '.join('%d:%d' % (s, per[s]) for s in sorted(per)))); t = time.time()
