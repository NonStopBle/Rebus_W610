"""Start the W610 VM and show its GPIO pins live above the kernel console.

The VM works on its own flash file (work/vm/flash.bin);
the real board and dumps/ are never written.
"""
import argparse, atexit, os, re, select, shutil, signal, socket, struct, subprocess, sys, termios, time, tty, zlib

HERE = os.path.dirname(os.path.realpath(__file__))
ROOT = os.path.dirname(HERE)
VM = os.path.join(HERE, 'work', 'vm')
QEMU = os.path.join(HERE, 'work', 'build', 'qemu-system-mipsel')
FWA, FWA_END, UPLOAD_MAX = 0x50000, 0x150000, 0xce000

# Names come from reading the firmware; "?" = the use is a guess, not measured on the board.
PINS = [(4, 'UART send / RS485 direction?'), (5, 'UART flow control?'), (12, 'user output'),
        (35, 'status LED (link?)'), (38, 'status LED (ready?)'), (13, 'user input'), (34, 'Reload button (0 = pressed)')]
HELP = ':help  :reload [s]  :pin N 0|1  :reset  :regs  :quit    (other text goes to the board console)'

def check_image(img, name):
    """The same checks the board's web upload and U-Boot make."""
    if len(img) < 64 or struct.unpack('>I', img[:4])[0] != 0x27051956:
        sys.exit(f'{name}: not a firmware image (no uImage header)')
    h = bytearray(img[:64]); hcrc = struct.unpack('>I', h[4:8])[0]; h[4:8] = bytes(4)
    n, dcrc = struct.unpack('>I', img[12:16])[0], struct.unpack('>I', img[24:28])[0]
    if zlib.crc32(h) != hcrc: sys.exit(f'{name}: header CRC is wrong')
    if zlib.crc32(img[64:64 + n]) != dcrc: sys.exit(f'{name}: data CRC is wrong')
    if len(img) >= UPLOAD_MAX: sys.exit(f'{name}: {len(img)} bytes, too big for the board (limit {UPLOAD_MAX})')

def prepare_flash(a):
    path = os.path.join(VM, 'flash.bin')
    if a.fresh or not os.path.exists(path):
        base = open(a.base, 'rb').read()
        if len(base) != 0x200000: sys.exit(f'{a.base}: must be a 2 MB flash dump')
        with open(path, 'wb') as f: f.write(base)
    if a.image:
        img = open(a.image, 'rb').read()
        check_image(img, a.image)
        with open(path, 'r+b') as f:
            f.seek(FWA); f.write(img + b'\xff' * (FWA_END - FWA - len(img)))
    return path

def connect(path, proc):
    for _ in range(100):
        try:
            s = socket.socket(socket.AF_UNIX); s.connect(path); return s
        except OSError:
            s.close()
            if proc.poll() is not None: sys.exit(open(os.path.join(VM, 'qemu.log')).read() or 'QEMU stopped')
            time.sleep(0.05)
    sys.exit('QEMU did not open ' + path)

class Screen:
    """Fixed GPIO panel on top, scrolling console below. Falls back to plain lines when not a terminal."""
    def __init__(self, info):
        self.live = sys.stdout.isatty() and sys.stdin.isatty()
        self.info, self.t0 = info, time.time()
        self.val, self.dir, self.n, self.when = {}, {}, {}, {}
        self.boot, self.boots, self.typed, self.dirty = '-', 0, '', True
        self.top = len(PINS) + 5
        if self.live:
            self.old = termios.tcgetattr(0); tty.setcbreak(0)
            atexit.register(self.close)
            signal.signal(signal.SIGWINCH, lambda *_: self.layout())
            self.layout()
    def layout(self):
        self.cols, self.rows = shutil.get_terminal_size()
        os.write(1, f'\x1b[2J\x1b[{self.top + 1};{self.rows - 1}r\x1b[{self.top + 1};1H\x1b7'.encode()); self.dirty = True
    def close(self):
        termios.tcsetattr(0, termios.TCSADRAIN, self.old)
        os.write(1, f'\x1b[r\x1b[{self.rows};1H\r\n'.encode())
    def console(self, data):
        if not self.live: sys.stdout.write(data); sys.stdout.flush(); return
        data = data.replace('\r', '').replace('\n', '\r\n')
        data = re.sub(r'\x1b\[[0-9;?]*[A-Za-z]|[\x00-\x07\x0b-\x0c\x0e-\x1f\x7f]', '', data)
        os.write(1, b'\x1b8' + data.encode('utf-8', 'replace') + b'\x1b7'); self.dirty = True
    def event(self, line):
        w = line.split()
        if not w: return
        if w[0] == 'BOOT':
            self.boot = w[1]; self.boots += 1; self.t0 = time.time()
            if self.boots > 1 or not self.live: self.console(f'\n--- boot {self.boots}: {w[1]} ---\n')
        elif w[0] == 'RESET': self.console(f'\n--- the firmware asked for a reset ---\n')
        elif w[0] == 'G':
            v = [int(x, 16) for x in w[1:]]
            for p, name in PINS:
                lv, d = v[p // 32] >> p % 32 & 1, v[2 + p // 32] >> p % 32 & 1
                if (lv, d) != (self.val.get(p), self.dir.get(p)):
                    if p in self.val:
                        self.n[p] = self.n.get(p, 0) + 1; self.when[p] = time.time()
                        if not self.live: print(f'[gpio {time.time() - self.t0:8.3f}] GPIO{p} {"out" if d else "in "} {lv}  {name}', flush=True)
                    self.val[p], self.dir[p] = lv, d
        self.dirty = True
    def draw(self):
        if not self.live: return
        now, o = time.time(), []
        o.append(f'\x1b[7m W610 VM  {self.info}  boot {self.boots} ({self.boot})  up {now - self.t0:.0f} s'.ljust(self.cols + 4)[:self.cols + 4] + '\x1b[0m')
        o.append(' pin     dir  level     changes  last change')
        for p, name in PINS:
            lv, d = self.val.get(p), self.dir.get(p)
            hot = now - self.when.get(p, 0) < 0.3
            lamp = '\x1b[92m● HIGH\x1b[0m' if lv else '\x1b[90m○ low \x1b[0m'
            ago = f'{now - self.when[p]:6.1f} s ago' if p in self.when else '           -'
            o.append(f' GPIO{p:<3} {"out" if d else "in ":3}  {lamp} {"\x1b[93m*\x1b[0m" if hot else " "} {self.n.get(p, 0):8}  {ago}   {name}')
        o.append(' ' + HELP[:self.cols - 2]); o.append('-' * self.cols)
        s = '\x1b[?25l' + ''.join(f'\x1b[{i + 1};1H{l}\x1b[K' for i, l in enumerate(o))
        s += f'\x1b[{self.rows};1H> {self.typed[-(self.cols - 4):]}\x1b[K\x1b[?25h'
        os.write(1, s.encode()); self.dirty = False

def main():
    ap = argparse.ArgumentParser(prog='run.sh', description='Boot a W610 firmware image in the emulator.')
    ap.add_argument('image', nargs='?', help='firmware .img, the same file you upload to the board (default: keep what is in the VM flash)')
    ap.add_argument('--vm', default='vm', help='name of the VM (its own flash in work/NAME), to run several at once')
    ap.add_argument('--fresh', action='store_true', help='start again from the flash dump: settings and uploads made in the VM are lost')
    ap.add_argument('--base', default=os.path.join(ROOT, 'dumps', 'backup_good.bin'), help='2 MB flash dump used for a new VM')
    ap.add_argument('--web', type=int, default=8080, help='PC port for the board web page (default 8080)')
    ap.add_argument('--port', action='append', default=[], metavar='[udp:]PC:BOARD', help='forward another port, e.g. 8899:8899')
    ap.add_argument('--ip', default='192.168.2.100', help='address the firmware is set to (default 192.168.2.100)')
    ap.add_argument('--wifi', metavar='SSID:PASSWORD[:wpa2|wpa3|mixed]', help='unplug the cable and put a virtual router on the air; NAT and the web port then go over Wi-Fi')
    ap.add_argument('--slaves', action='store_true', help='connect the 14 simulated Modbus meters (slaves.py) to the data UART')
    ap.add_argument('--channel', type=int, default=6, help='channel of the virtual router (default 6)')
    ap.add_argument('--reload', action='store_true', help='hold the Reload button at power-on (boots fwB)')
    ap.add_argument('--seconds', type=float, help='stop by itself after this time')
    ap.add_argument('--log', action='store_true', help='log registers the model does not know to work/vm/qemu.log')
    ap.add_argument('--gdb', action='store_true', help='wait for gdb on port 1234')
    a = ap.parse_args()
    for sig in (signal.SIGTERM, signal.SIGHUP): signal.signal(sig, lambda *_: sys.exit(1))   # so that QEMU and the helpers stop too
    global VM
    VM = os.path.join(HERE, 'work', os.path.basename(a.vm))
    if a.image: a.image = os.path.abspath(a.image)
    os.makedirs(VM, exist_ok=True)
    flash = prepare_flash(a)
    for f in ('con', 'ev', 'mon', 'uart', 'air', 'lan'):
        try: os.unlink(os.path.join(VM, f))
        except FileNotFoundError: pass

    net = a.ip.rsplit('.', 1)[0]
    fwd = [f'hostfwd=tcp:127.0.0.1:{a.web}-{a.ip}:80']
    for p in a.port:
        proto, rest = ('udp', p[4:]) if p.startswith('udp:') else ('tcp', p)
        h, g = rest.split(':'); fwd.append(f'hostfwd={proto}:127.0.0.1:{int(h)}-{a.ip}:{int(g)}')
    cmd = [QEMU, '-M', 'w610', '-display', 'none', '-bios', flash,
           '-chardev', f'pty,id=u0,path={VM}/uart', '-serial', 'chardev:u0',
           '-chardev', f'socket,id=u1,path={VM}/con,server=on,wait=on', '-serial', 'chardev:u1', '-serial', 'null',
           '-chardev', f'socket,id=ev,path={VM}/ev,server=on,wait=on', '-serial', 'chardev:ev',
           '-chardev', f'socket,id=mon,path={VM}/mon,server=on,wait=off', '-mon', 'mon',
           ]
    nat = f'user,id=nat,net={net}.0/24,host={net}.1,dns={net}.3,dhcpstart={net}.200,' + ','.join(fwd)
    if a.wifi:
        w = a.wifi.rsplit(':', 1)
        sec = w.pop() if len(w) == 2 and w[1] in ('wpa2', 'wpa3', 'mixed') and ':' in w[0] else 'wpa3'
        ssid, _, pw = w[0].partition(':') if len(w) == 1 else a.wifi.partition(':')
        if not ssid or not 8 <= len(pw) <= 63: sys.exit('--wifi needs SSID:PASSWORD, with a password of 8 to 63 characters')
        cmd += ['-chardev', f'socket,id=air,path={VM}/air,server=on,wait=off', '-serial', 'chardev:air', '-nic', 'none',
                '-netdev', nat, '-netdev', f'stream,id=lan,server=on,addr.type=unix,addr.path={VM}/lan',
                '-netdev', 'hubport,id=h0,hubid=0,netdev=nat', '-netdev', 'hubport,id=h1,hubid=0,netdev=lan']
    else: cmd += ['-nic', nat]
    if a.log: cmd += ['-d', 'unimp,guest_errors']
    if a.gdb: cmd += ['-s', '-S']
    if a.reload: cmd += ['-global', 'w610-soc.reload=on']
    log = open(os.path.join(VM, 'qemu.log'), 'w')
    q = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    atexit.register(lambda: q.poll() is None and (q.terminate(), q.wait()))
    con, evs = connect(f'{VM}/con', q), connect(f'{VM}/ev', q)
    mon = connect(f'{VM}/mon', q)

    router = None
    if a.wifi:
        router = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'router.py'), f'{VM}/air', f'{VM}/lan', ssid, pw, sec, str(a.channel)],
                                  stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        atexit.register(lambda: router.poll() is None and router.terminate())
    helpers = {router.stdout: 'router'} if router else {}
    if a.slaves:
        sl = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'slaves.py'), f'{VM}/uart'],
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        atexit.register(lambda: sl.poll() is None and sl.terminate())
        helpers[sl.stdout] = 'slaves'
    name = os.path.basename(a.image) if a.image else 'flash of the last run'
    sc = Screen(f'{name}  web http://127.0.0.1:{a.web}  data UART {os.path.relpath(VM, os.getcwd()) if VM.startswith(os.getcwd()) else VM}/uart')
    if not sc.live: print(sc.info, flush=True)
    end = time.time() + a.seconds if a.seconds else None
    timers, evbuf, last, stdin_open = [], '', 0, True

    def pin(p, v): evs.sendall(f'{p} {v}\n'.encode())
    def command(line):
        w = line[1:].split() or ['help']
        try:
            if w[0] == 'quit': return False
            elif w[0] == 'reset': mon.sendall(b'system_reset\n')
            elif w[0] == 'regs': mon.sendall(b'info registers\n')
            elif w[0] == 'pin': pin(int(w[1]), int(w[2]))
            elif w[0] == 'reload':
                pin(34, 0); timers.append((time.time() + float(w[1] if len(w) > 1 else 1), lambda: pin(34, 1)))
            else: sc.console('\n' + HELP + '\n')
        except (IndexError, ValueError): sc.console('\n' + HELP + '\n')
        return True

    def typed(ch):
        if ch in '\r\n':
            line, sc.typed = sc.typed, ''
            if line.startswith(':'): return command(line)
            con.sendall(line.encode() + b'\r\n')
        elif ch in '\x7f\b': sc.typed = sc.typed[:-1]
        elif ch >= ' ': sc.typed += ch
        sc.dirty = True
        return True

    try:
        while end is None or time.time() < end:
            r = select.select([con, evs, mon] + list(helpers) + ([0] if stdin_open else []), [], [], 0.1)[0]
            for s in r:
                if s == 0:
                    d = os.read(0, 4096).decode('utf-8', 'replace')
                    if not d: stdin_open = False
                    if not all([typed(c) for c in d]): return
                    continue
                if s in helpers:
                    d = os.read(s.fileno(), 65536).decode('utf-8', 'replace')
                    if not d: helpers.pop(s); continue
                    for l in d.splitlines(): sc.console(f'\n[{helpers[s]}] {l}\n')
                    continue
                d = s.recv(65536)
                if not d: q.wait(); sys.exit('\nQEMU stopped: ' + open(log.name).read()[-500:])
                if s is con: sc.console(d.decode('latin-1'))
                elif s is mon:
                    t = re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', d.decode('latin-1'))
                    if 'pc=' in t: sc.console('\n' + t[t.index('pc='):].replace('(qemu)', '') + '\n')
                elif s is evs:
                    evbuf += d.decode()
                    *lines, evbuf = evbuf.split('\n')
                    for l in lines: sc.event(l)
            now = time.time()
            for t in [t for t in timers if t[0] <= now]: timers.remove(t); t[1]()
            if now - last > (0.05 if sc.dirty else 0.5): sc.draw(); last = now
    except KeyboardInterrupt: pass

main()
