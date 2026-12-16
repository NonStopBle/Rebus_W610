"""Simulated Modbus RTU slaves for a Rebus jobs file, on the TTL adapter wired to the W610 data UART.
Answers every (unit, function, address) of the file. uint64 jobs (type 7) answer the time of the reply in microseconds
since 1970 (the PC clock), so usb_latency.py on the same PC can measure how long a value takes to reach the network.
Other types answer a slowly changing value. Unknown requests are ignored (like a missing slave).
usage: rebus_sim.py JOBS.json [port] [baud]   Prints requests per second and the mean time from request to answer."""
import json, serial, struct, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from modbus_slave import crc
jobs = json.load(open(sys.argv[1]))['jobs']
port = sys.argv[2] if len(sys.argv) > 2 else '/dev/ttyUSB0'
baud = int(sys.argv[3]) if len(sys.argv) > 3 else 115200
def words(j, ts):
    t = j['type']
    if t == 7: b = struct.pack('>Q', ts)
    elif t == 9: b = struct.pack('>f', j['uid'] + j['id'] / 100 + (int(time.time()) % 10) / 1000)
    else: b = (j['uid'] * 100 + j['id']).to_bytes(2 * j['qty'], 'big')
    b = b[:2 * j['qty']].ljust(2 * j['qty'], b'\0')
    return [b[i:i + 2] for i in range(0, len(b), 2)]
reg = {}                                  # (unit, address) -> (job, index in the job)
for j in jobs:
    for i in range(j['qty']): reg[(j['uid'], j['addr'] + i)] = (j, i)
units = {j['uid'] for j in jobs}
def answer(f):
    n = int.from_bytes(f[4:6], 'big'); a = int.from_bytes(f[2:4], 'big')
    if f[0] not in units or f[1] not in (3, 4) or not 1 <= n <= 125: return None
    ts = time.time_ns() // 1000; cache = {}; out = b''
    for r in range(a, a + n):
        j, i = reg.get((f[0], r), (None, 0))
        if j is None: out += b'\0\0'; continue
        if id(j) not in cache: cache[id(j)] = words(j, ts)
        out += cache[id(j)][i]
    r = bytes([f[0], f[1], 2 * n]) + out
    return r + crc(r)
s = serial.Serial(port, baud, timeout=0.05)
buf = b''; cnt = bad = 0; t0 = time.time()
print('slaves', sorted({j['uid'] for j in jobs}), 'jobs', len(jobs), port, baud, flush=True)
while True:
    buf += s.read(max(1, s.in_waiting))
    while len(buf) >= 8:
        f = buf[:8]
        if crc(f[:6]) != f[6:8]: buf = buf[1:]; bad += 1; continue
        buf = buf[8:]; r = answer(f)
        if r: s.write(r); cnt += 1
    if time.time() - t0 >= 5:
        print(time.strftime('%H:%M:%S'), 'answered %.0f/s' % (cnt / (time.time() - t0)), 'skipped bytes', bad, flush=True)
        cnt = bad = 0; t0 = time.time()
