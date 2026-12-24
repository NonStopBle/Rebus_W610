"""14 simulated Modbus RTU power meters for the W610 VM (or a real serial port).

Slaves and registers come from a Rebus config export (jobs with their uid, and per value: off, qty, type). If the config
has fewer than 14 slaves, more units with the same registers are added. Values move like a real meter: voltage, current,
power, power factor and frequency drift, the energy counters only go up, and P = 1.732 * U * I * pf.
usage: slaves.py [PORT] [--config FILE.json] [--count 14] [--baud 19200] [--list] [--load http://127.0.0.1:8080]
--load writes matching polling jobs into the board through its web page and restarts it (instead of answering).
PORT defaults to the data UART of the VM, work/vm/uart. Any register not in the config reads 0; writes (fc 6, 16) are kept.
"""
import argparse, json, math, os, select, struct, sys, termios, time, tty

HERE = os.path.dirname(os.path.realpath(__file__))
T_INT64, T_FLOAT = 7, 9                 # type numbers of the Rebus job format

def crc(b):
    c = 0xffff
    for x in b:
        c ^= x
        for _ in range(8): c = c >> 1 ^ 0xa001 if c & 1 else c >> 1
    return struct.pack('<H', c)

class Meter:
    def __init__(self, uid, name, regs):
        self.uid, self.name, self.regs, self.extra = uid, name, regs, {}
        self.t0, self.n, self.kwh0 = time.time(), 0, 100000 + uid * 1000
    def physics(self):
        t = time.time() - self.t0 + self.uid * 37
        u, i = 400 + 3 * math.sin(t / 50), 20 + self.uid * 3 + 4 * math.sin(t / 17)
        pf = 0.92 + 0.04 * math.sin(t / 90)
        s = 3 ** 0.5 * u * i / 1000
        return u, i, pf, s * pf, s, s * math.sin(math.acos(pf)), 50 + 0.03 * math.sin(t / 11)
    def value(self, name, typ):
        u, i, pf, p, s, q, f = self.physics(); n = name.lower(); h = (time.time() - self.t0) / 3600
        if typ == T_INT64: return int(self.kwh0 + p * h * 1000) if 'aed' in n or 'kwh' in n else int(self.kwh0 / 10 + q * h * 1000)
        for k, v in (('volt', u), ('curr', i), ('thd', 4 + math.sin(self.uid)), ('freq', f), ('pf', pf), ('p_tot', p), ('rpt', q),
                     ('acpl', p * 1.1), ('rpld', q * 1.1), ('appl', s * 1.1)):
            if k in n: return v
        return float(self.uid)
    def words(self, a, c):
        out = [self.extra.get(a + k, 0) for k in range(c)]
        for off, qty, typ, name in self.regs:
            if off >= a + c or off + qty <= a: continue
            v = self.value(name, typ)
            if typ == T_FLOAT and qty == 2: b = struct.pack('>f', v)
            else: b = (int(v) & (1 << 16 * qty) - 1).to_bytes(2 * qty, 'big')
            for k in range(qty):
                if a <= off + k < a + c and off + k not in self.extra: out[off + k - a] = int.from_bytes(b[2 * k:2 * k + 2], 'big')
        return struct.pack(f'>{c}H', *out)

def load(path, count):
    m, jobs = {}, json.load(open(path))['jobs']
    for j in jobs:
        subs = j.get('sub') or [dict(name=j['name'], off=j['start'], qty=j['qty'], type=j.get('type', 0))]
        m[j['uid']] = Meter(j['uid'], j['name'], [(s['off'], s['qty'], s['type'], s['name']) for s in subs])
    model, uid = next(iter(m.values())).regs, 1
    while len(m) < count:
        if uid not in m: m[uid] = Meter(uid, f'EXTRA_{uid}', model)
        uid += 1
    return m

def job_image(meters, ms=1000):
    """The board's job image (src/jobs.h): each different register list once, the other slaves as links ("Copy Registers From")."""
    groups, out, n = {}, [], 0
    for u, m in meters.items(): groups.setdefault(tuple(m.regs), []).append(u)
    text = lambda t: bytes([len(t[:10].encode())]) + t[:10].encode()
    head = lambda i, name, uid, qty, regs: struct.pack('<BH', 1, i) + text(name) + struct.pack('<IBBHHHB', ms, uid, 3, 0, qty, regs, 1)
    for i, (regs, uids) in enumerate(groups.items(), 1):
        out.append(head(i, meters[uids[0]].name, uids[0], 0, len(regs)) +
                   b''.join(struct.pack('<H', k) + text(name) + struct.pack('<HHBB', off, qty, typ, 3) for k, (off, qty, typ, name) in enumerate(regs, 1)))
        n += len(regs) * len(uids)
    links = [(i, u) for i, uids in enumerate(groups.values(), 1) for u in uids[1:]]
    out += [head(len(groups) + 1 + k, meters[u].name, u, i, 0) for k, (i, u) in enumerate(links)]
    blob = struct.pack('<H', len(out)) + b''.join(out)
    body = struct.pack('<HHBBH', int(time.time()) & 0xffff, ms, 0, 0, len(blob)) + blob
    img = b'JBIN' + crc(body) + body
    if len(img) > 4096: raise SystemExit(f'{len(img)} bytes of jobs, the board holds 4096')
    return img, n

def load_board(base, img, n):
    import base64, urllib.parse, urllib.request
    def req(page, data=None, kind=None):
        r = urllib.request.Request(f'{base}/EN/{page}', data)
        r.add_header('Authorization', 'Basic ' + base64.b64encode(b'admin:admin').decode())
        if kind: r.add_header('Content-Type', kind)
        return urllib.request.urlopen(r, timeout=15).read()
    form = lambda **f: urllib.parse.urlencode(f).encode()
    bd = b'----w610jobs'
    req('do_cmd.html?CMD=JOBS_BIN&GO=app_config.html', b'--' + bd + b'\r\nContent-Disposition: form-data; name="jobs"; filename="jobs.bin"\r\n'
        b'Content-Type: application/octet-stream\r\n\r\n' + img + b'\r\n--' + bd + b'--\r\n', 'multipart/form-data; boundary=' + bd.decode())
    if req('jobs.html') != img: raise SystemExit('the board did not keep the jobs (this firmware may be older than the job image)')
    req('do_cmd.html', form(CMD='Application', GO='app_config.html', SET0=f'{0x123e0200}=on')); time.sleep(3)
    if b"'modbuspoll_en',0x123e0200,'on'" not in req('app_config.html'): raise SystemExit('the board did not switch polling on')
    print(f'saved {n} jobs ({len(img)} bytes) for {len(load_board.meters)} slaves, restarting the board')
    try: req('restart.html', form(CMD='SYS_CONF', GO='management.htm', CCMD='0'))
    except OSError: pass

def answer(meters, f):
    m, fc = meters.get(f[0]), f[1]
    if not m: return None
    m.n += 1; a, c = struct.unpack('>HH', f[2:6])
    if fc in (3, 4): r = bytes([f[0], fc, 2 * c]) + m.words(a, c) if 1 <= c <= 125 and a + c <= 65536 else bytes([f[0], fc | 128, 3])
    elif fc == 6: m.extra[a] = c; r = f[:6]
    elif fc == 16:
        for k in range(c): m.extra[a + k] = int.from_bytes(f[7 + 2 * k:9 + 2 * k], 'big')
        r = f[:6]
    else: r = bytes([f[0], fc | 128, 1])
    return r + crc(r)

def frames(buf):
    """(complete good frames, rest, number of junk bytes)"""
    out, bad = [], 0
    while len(buf) >= 8:
        n = 9 + buf[6] if buf[1] in (15, 16) else 8
        if n <= 255 and len(buf) < n: break
        if n <= 255 and crc(buf[:n - 2]) == buf[n - 2:n]: out.append(buf[:n]); buf = buf[n:]
        else: buf = buf[1:]; bad += 1
    return out, buf, bad

def main():
    ap = argparse.ArgumentParser(prog='slaves.py', description='Simulated Modbus RTU meters.')
    ap.add_argument('port', nargs='?', default=os.path.join(HERE, 'work', 'vm', 'uart'))
    ap.add_argument('--config', default=os.path.expanduser('~/Downloads/rebus_config_2026-09-21T04-31-52_building_j_e.json'))
    ap.add_argument('--count', type=int, default=14); ap.add_argument('--baud', type=int, default=19200)
    ap.add_argument('--load', metavar='URL', help='write matching jobs into the board at this address and restart it')
    ap.add_argument('--list', action='store_true', help='print the slaves and leave')
    a = ap.parse_args()
    meters = load(a.config, a.count)
    print(f'{len(meters)} slaves: ' + ', '.join(f'{u} {m.name}' for u, m in sorted(meters.items())), flush=True)
    if a.list: return
    if a.load: load_board.meters = meters; load_board(a.load.rstrip('/'), *job_image(meters)); return
    fd, buf, last, total, junk, gap = -1, b'', time.time(), 0, 0, time.time()
    while True:
        if fd < 0:
            try:
                fd = os.open(a.port, os.O_RDWR | os.O_NOCTTY); tty.setraw(fd)
                t = termios.tcgetattr(fd); t[4] = t[5] = getattr(termios, f'B{a.baud}'); termios.tcsetattr(fd, termios.TCSANOW, t)
                print('port open:', a.port, flush=True)
            except OSError: fd = -1; time.sleep(0.5); continue
        try:
            if select.select([fd], [], [], 0.2)[0]:
                d = os.read(fd, 4096)
                if not d: raise OSError
                if time.time() - gap > 0.1: junk += len(buf); buf = b''
                gap = time.time(); fs, buf, bad = frames(buf + d); junk += bad
                for f in fs:
                    r = answer(meters, f)
                    if r: os.write(fd, r); total += 1
        except OSError: os.close(fd); fd = -1; print('port closed, waiting', flush=True); continue
        if time.time() - last >= 5:
            last = time.time(); print(time.strftime('%H:%M:%S'), f'answered {total}, junk bytes {junk}, per slave', ' '.join(f'{u}:{m.n}' for u, m in sorted(meters.items())), flush=True)
if __name__ == '__main__':
    try: main()
    except KeyboardInterrupt: pass
