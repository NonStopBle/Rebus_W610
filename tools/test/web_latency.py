"""Web server load vs latency on the real board (read-only: only GET requests, no settings are written).
Phases: baseline; page loads in parallel; browser-like (idle spare sockets + loads); polling flood. During each phase it pings the
wired and the Wi-Fi address every 50 ms and records every request's time. usage: web_latency.py [board_wired] [board_wifi] [secs]"""
import re, socket, subprocess, sys, threading, time
BW, BF = (sys.argv[1:3] + ['192.168.2.100', '172.16.3.35'][len(sys.argv[1:3]):])[:2]; SECS = float(sys.argv[3]) if len(sys.argv) > 3 else 15
AUTH = b'Authorization: Basic YWRtaW46YWRtaW4='
def ping_loop(ip, out, stop):
    while not stop.is_set():
        r = subprocess.run(['ping', '-c1', '-W1', ip], capture_output=True, text=True).stdout
        m = re.search(r'time=([\d.]+)', r); out.append(float(m.group(1)) if m else 1000.0); time.sleep(0.05)
def req(ip, path, timeout=10):
    t = time.time()
    try:
        s = socket.create_connection((ip, 80), timeout=timeout); s.settimeout(timeout)
        s.sendall(b'GET ' + path.encode() + b' HTTP/1.1\r\nHost: x\r\n' + AUTH + b'\r\nConnection: close\r\n\r\n')
        n = 0
        while True:
            d = s.recv(65536)
            if not d: break
            n += len(d)
        s.close(); return time.time() - t, n
    except Exception: return None, 0
def worker(ip, paths, stop, out):
    i = 0
    while not stop.is_set():
        d, n = req(ip, paths[i % len(paths)]); out.append((d, n)); i += 1
def idle_holder(ip, count, stop):
    ss = []
    while not stop.is_set():
        try: ss.append(socket.create_connection((ip, 80), timeout=3))
        except Exception: pass
        time.sleep(0.5)
        if len(ss) >= count:
            for s in ss: s.close()
            ss = []
    for s in ss: s.close()
def pct(a, p): a = sorted(a); return a[min(len(a) - 1, int(len(a) * p / 100))] if a else float('nan')
def phase(name, loads):
    stop = threading.Event(); pw, pf, rq = [], [], []
    ths = [threading.Thread(target=ping_loop, args=(BW, pw, stop)), threading.Thread(target=ping_loop, args=(BF, pf, stop))]
    for fn, a in loads: ths.append(threading.Thread(target=fn, args=a + (stop,) if fn is idle_holder else a + (stop, rq)))
    [t.start() for t in ths]; time.sleep(SECS); stop.set(); [t.join() for t in ths]
    ok = [d for d, n in rq if d is not None]; bad = sum(1 for d, n in rq if d is None)
    print('%-34s ping wired p50 %.1f p95 %.1f max %.0f ms | wifi p50 %.1f p95 %.1f max %.0f ms | requests %d ok %d fail %d, time p50 %.2f p95 %.2f max %.2f s' % (
        name, pct(pw, 50), pct(pw, 95), max(pw or [0]), pct(pf, 50), pct(pf, 95), max(pf or [0]), len(rq), len(ok), bad, pct(ok, 50), pct(ok, 95), max(ok or [0])), flush=True)
    time.sleep(3)
page = req(BW, '/EN/usr.html')
print('UI page', page, 'one request wired %.2f s, wifi %.2f s' % (req(BW, '/EN/usr.html')[0] or -1, req(BF, '/EN/usr.html')[0] or -1))
phase('baseline (no web load)', [])
phase('1 client loading the page', [(worker, (BW, ['/EN/usr.html']))])
phase('6 clients loading the page', [(worker, (BW, ['/EN/usr.html'])) for _ in range(6)])
phase('6 clients over Wi-Fi', [(worker, (BF, ['/EN/usr.html'])) for _ in range(6)])
phase('browser: 4 idle sockets + 3 loaders', [(idle_holder, (BW, 4))] + [(worker, (BW, ['/EN/usr.html', '/EN/vals.html'])) for _ in range(3)])
phase('polling flood: 8 clients vals.html', [(worker, (BW, ['/EN/vals.html'])) for _ in range(8)])
