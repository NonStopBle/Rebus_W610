"""Receive the aggregated USR packets of the W610 over TCP or UDP, decode them, remap every value to (unit, register) and check it against rtu_sim14.py.
usage: usr_remap.py tcp|udp [seconds] [host] [port]   Layout of the 14 x 14 registry table: jobs in order unit 1 reg 0-13, unit 2 reg 0-13, ...
Prints packets/s, bytes/s, the gap between packets, wrong values and the first-packet time. UDP: the module answers the last sender, so a datagram is sent first."""
import socket, sys, time, statistics
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import usr_rx
proto = sys.argv[1] if len(sys.argv) > 1 else 'tcp'; secs = float(sys.argv[2]) if len(sys.argv) > 2 else 20
host = sys.argv[3] if len(sys.argv) > 3 else '192.168.2.100'; port = int(sys.argv[4]) if len(sys.argv) > 4 else 8899
SIZE = [1, 2, 4, 8, 1, 2, 4, 8, 2, 4, 8]; TY = ['int8', 'int16', 'int32', 'int64', 'uint8', 'uint16', 'uint32', 'uint64', 'float16', 'float32', 'float64']
def decode(p):
    """USR 'f' frame: '#' 0 'f' len16 | type unit regid16 value... | flip | unix time 8 | crc16 | CRLF -> (records [(type, unit, regid, raw value int)], flip, unix time) or None"""
    if len(p) < 9 or p[:3] != b'#\0f' or p[-2:] != b'\r\n' or usr_rx.crc(p[:-2]) != 0: return None
    n = p[3] | p[4] << 8
    if len(p) != 5 + n + 1 + 8 + 4: return None
    out, i = [], 5
    while i < 5 + n:
        t = p[i]
        if t > 10 or i + 4 + SIZE[t] > 5 + n: return None
        out.append((TY[t], p[i + 1], p[i + 2] | p[i + 3] << 8, int.from_bytes(p[i + 4:i + 4 + SIZE[t]], 'little'))); i += 4 + SIZE[t]
    return out, p[5 + n], int.from_bytes(p[6 + n:10 + n], 'little')
def packets(stream):
    buf = b''
    for d in stream:
        buf += d
        while True:
            i = buf.find(b'#\0f')
            if i < 0 or len(buf) < i + 5: buf = buf[max(i, 0):] if i >= 0 else buf[-2:]; break
            end = i + 5 + (buf[i + 3] | buf[i + 4] << 8) + 13
            if len(buf) < end: buf = buf[i:]; break
            yield buf[i:end]; buf = buf[end:]
def expect(u, r):
    if r == 13: return None                       # counts up on every read
    if u == 1 and r == 0: return 0x3fc0
    if u == 1 and r == 1: return 0
    if u == 2 and r < 4: return 0xffff if r < 3 else 0xfffe
    return u * 100 + r
t0 = time.time()
if proto == 'tcp':
    s = socket.create_connection((host, port), 5)
else:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect((host, port)); s.send(b'hello')
s.settimeout(0.5); end = t0 + secs
def chunks():
    last = 0
    while time.time() < end:
        try: d = s.recv(8192)
        except socket.timeout:
            if proto == 'udp' and time.time() - last > 3: s.send(b'hello'); last = time.time()
            continue
        if not d: return
        yield d
n = bad = wrong = nbytes = 0; t_first = None; stamps = []; counters = {}; sizes = set(); flips = []; err = []
for p in packets(chunks()):
    now = time.time(); r = decode(p)
    if not r: bad += 1; continue
    vals = r[0]; n += 1; nbytes += len(p); sizes.add(len(vals)); stamps.append(now); flips.append(r[1])
    if t_first is None: t_first = now - t0
    for ty, u, rid, v in vals:                  # remap: (unit, register id) -> register address rid - 1 of the table
        e = expect(u, rid - 1)
        if e is None: counters.setdefault(u, []).append(v)
        elif ty != 'uint16' or v != e:
            wrong += 1
            if len(err) < 5: err.append((u, rid, ty, v, e))
gaps = [(b - a) * 1000 for a, b in zip(stamps, stamps[1:])]
dur = (stamps[-1] - stamps[0]) if len(stamps) > 1 else 1
print('%s: packets ok %d bad %d, values per packet %s, first packet after %.2f s' % (proto, n, bad, sorted(sizes), t_first or -1))
if gaps: print('  %.2f packets/s, %.0f B/s, %.0f B per packet, gap ms: mean %.0f min %.0f max %.0f sd %.0f' % ((n - 1) / dur, nbytes / dur, nbytes / n, statistics.mean(gaps), min(gaps), max(gaps), statistics.pstdev(gaps)))
print('  flip byte alternates: %s, unix time of last packet %d' % (all(a != b for a, b in zip(flips, flips[1:])), r[2]))
print('  remap: %d wrong values of %d, first wrong (unit, regid, type, got, want): %s' % (wrong, n * 196, err))
inc = sum(1 for c in counters.values() if len(c) > 1 and all(b != a for a, b in zip(c, c[1:])))
print('  register 13 (counter) changes on every packet for %d of 14 units' % inc)
