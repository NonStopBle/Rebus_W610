"""Receive the USR packets of the W610 on UDP, decode them and measure the latency.
Needs rebus_sim.py on the same PC: its uint64 values are the PC time in microseconds when the slave answered.
Latency of a packet = arrival time minus that time. 'oldest' is the oldest uint64 in the packet (the full round),
'newest' the newest one. usage: usb_latency.py [udp_port] [seconds] [board_ip]  (Socket A = UDP client to this PC; the stock UDP socket only sends after it
has received a datagram, so a keepalive 'hi' goes to the board once a second)"""
import socket, sys, time
BOARD = sys.argv[3] if len(sys.argv) > 3 else '192.168.2.100'
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import struct
from usr_rx import crc, SIZE, TYPES
FMT = {0: 'b', 1: 'h', 2: 'i', 3: 'q', 4: 'B', 5: 'H', 6: 'I', 7: 'Q', 8: 'e', 9: 'f', 10: 'd'}
def decode(p):
    """USR 'f' packet (src/jobs.h job_pack): '#' 0 'f' len16 | per job: type, unit, register id (2 LE), value (LE) | flip | unix time (8 LE) | CRC16 | CR LF
    -> ([(unit, register id, type, value)], flip) or None"""
    if len(p) < 18 or p[:3] != b'#\0f' or p[-2:] != b'\r\n' or crc(p[:-2]) != 0: return None
    n = p[3] | p[4] << 8; i = 5; out = []
    while i < 5 + n:
        t = p[i]
        if t > 10 or i + 4 + SIZE[t] > 5 + n: return None
        out.append((p[i + 1], p[i + 2] | p[i + 3] << 8, TYPES[t], struct.unpack('<' + FMT[t], p[i + 4:i + 4 + SIZE[t]])[0])); i += 4 + SIZE[t]
    return out, p[5 + n]
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899; secs = float(sys.argv[2]) if len(sys.argv) > 2 else 30
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('', port)); s.settimeout(1)
old, new, gaps, good, bad, last = [], [], [], 0, 0, None; end = time.time() + secs
kal = 0
while time.time() < end:
    if time.time() >= kal: s.sendto(b'hi', (BOARD, port)); kal = time.time() + 1
    try: d, a = s.recvfrom(4096)
    except socket.timeout: continue
    now = time.time_ns() // 1000
    for p in [d]:
        r = decode(p)
        if not r: bad += 1; continue
        good += 1
        ts = [v for u, rid, t, v in r[0] if t == 'uint64' and v > 10**15]
        if ts: old.append((now - min(ts)) / 1000); new.append((now - max(ts)) / 1000)
        if last: gaps.append((now - last) / 1000)
        last = now
        if good <= 3: print('from', a[0], 'values', len(r[0]), 'flip', r[1], 'first', r[0][:3], flush=True)
def st(x):
    if not x: return 'no data'
    x = sorted(x); return 'min %.1f  mean %.1f  median %.1f  p95 %.1f  max %.1f ms' % (x[0], sum(x) / len(x), x[len(x) // 2], x[int(len(x) * .95)], x[-1])
print('packets ok', good, 'bad', bad)
print('latency oldest value:', st(old)); print('latency newest value:', st(new)); print('gap between packets:', st(gaps))
