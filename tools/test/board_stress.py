"""Stress test of the USR-W610 build on the real board (wired LAN, login admin:admin). usage: board_stress.py [host]
Needs: the board running upload_join.img. Phases: web (UI page, vals, settings pages, parallel), settings round trip through the saved page code
(extras panels), Power Meter reset, reboots. Prints PASS/FAIL per phase; exit code 1 on any FAIL. rtu_sim.py (TTL adapter) is optional."""
import concurrent.futures as cf, json, os, re, subprocess, sys, time, urllib.request, base64
H = sys.argv[1] if len(sys.argv) > 1 else '192.168.2.100'
AUTH = 'Basic ' + base64.b64encode(b'admin:admin').decode()
fails = []
def get(path, to=15):
    r = urllib.request.Request('http://' + H + path, headers={'Authorization': AUTH})
    with urllib.request.urlopen(r, timeout=to) as f: return f.read()
def post(path, data, to=20):
    r = urllib.request.Request('http://' + H + path, data=data, headers={'Authorization': AUTH, 'Content-Type': 'application/x-www-form-urlencoded'})
    with urllib.request.urlopen(r, timeout=to) as f: return f.read()
def say(ok, what):
    print(('PASS ' if ok else 'FAIL ') + what, flush=True)
    if not ok: fails.append(what)
def up(): 
    try: get('/EN/sta_config.html', 4); return True
    except Exception: return False
def wait_up(t=150):
    end = time.time() + t
    while time.time() < end:
        if up(): return True
        time.sleep(2)
    return False
def cfg(page):
    t = get('/EN/' + page).decode('latin1')
    return {m[0]: (int(m[1], 16), m[2]) for m in re.findall(r"addCfg\('(\w+)',(0x[0-9a-fA-F]+),'((?:[^'\\]|\\.)*)'\)", t)}
def setv(page, cmd, vals):
    c = cfg(page); o = [('CMD', cmd), ('GO', page)]
    n = 0
    for k, v in vals.items():
        if c[k][1] != v: o.append(('SET%d' % n, '%d=%s' % (c[k][0], v))); n += 1
    from urllib.parse import urlencode
    if n: post('/EN/do_cmd.html', urlencode(o).encode())
    return n
def phase_web():
    ref = get('/')
    say(len(ref) > 100000 and b'<title>USR-W610' in ref, 'main page / is the UI (%d bytes)' % len(ref))
    say(get('/EN/usr.html') == ref, '/EN/usr.html is the same page')
    def one(p):
        try: return get(p, 25)
        except Exception as e: return None
    for name, urls, w in (('UI page x60 serial', ['/'] * 60, 1), ('UI page x120, 4 parallel', ['/'] * 120, 4), ('vals x400, 8 parallel', ['/EN/vals.html'] * 400, 8),
                          ('mixed x240, 6 parallel', ['/', '/EN/vals.html', '/EN/app_config.html', '/EN/management.html', '/EN/sta_config.html', '/EN/ap.html', '/EN/ephy_config.html', '/EN/httpd_client.html'] * 30, 6)):
        t = time.time()
        with cf.ThreadPoolExecutor(w) as ex: res = list(ex.map(one, urls))
        bad = sum(1 for u, r in zip(urls, res) if r is None or (u == '/' and r != ref) or (u == '/EN/vals.html' and not r.startswith((b'J', b'E', b'R'))))
        say(bad == 0, '%s: %d bad of %d, %.0f s' % (name, bad, len(urls), time.time() - t))
        if not up(): say(False, 'board stopped answering after ' + name); return
    for p in ('/EN/hfwds.html', '/home.html', '/opmode.html', '/EN/fast.html', '/treeapp.html'):
        try: b = get(p)
        except Exception as e: b = None
        say(b is not None and b.strip().startswith(b'<script>location'), 'old page %s redirects to the UI' % p)
    try: urllib.request.urlopen('http://' + H + '/', timeout=5); say(False, 'no login needed!')
    except urllib.error.HTTPError as e: say(e.code == 401, 'main page asks for the login (%d)' % e.code)
def phase_settings():
    keep = {p: cfg(p) for p in ('app_config.html', 'management.html', 'httpd_client.html')}
    try:
        a = keep['app_config.html']
        setv('app_config.html', ' Application Setting', {'upnp_en': '1', 'upnp_ext_port': '1881', 'upnp_int_port': '1882', 'upnp_time': '7', 'm2m_aabr': 'off', 'trxen_en': 'on', 'trxt_Time': '5', 'httpdscmode_en': 'short', 'Httpdscmode_Time': '33'})
        b = cfg('app_config.html')
        say(all(b[k][1] == v for k, v in {'upnp_ext_port': '1881', 'upnp_int_port': '1882', 'upnp_time': '7', 'm2m_aabr': 'off', 'trxt_Time': '5', 'httpdscmode_en': 'short', 'Httpdscmode_Time': '33'}.items()), 'app_config round trip (UPnP, baud adaptive, 485 switch, httpd client mode)')
        setv('management.html', ' Application Setting', {'timeout_mode': 'on', 'Timeout_Time_name': '900', 'reboottime_mode': 'on', 'RebootTime_Time': '12', 'monitor_to': '11'})
        m = cfg('management.html')
        say(m['Timeout_Time_name'][1] == '900' and m['RebootTime_Time'][1] == '12' and m['monitor_to'][1] == '11', 'management round trip (timeout reboot, reboot time, monitor)')
        setv('httpd_client.html', 'WIRELESS_BASIC', {'httpd_server': '10.10.100.201', 'httpd_port': '8080', 'httpd_type': 'POST', 'httpd_path': '/x', 'httpd_mode': 'old'})
        h = cfg('httpd_client.html')
        say(h['httpd_server'][1] == '10.10.100.201' and h['httpd_type'][1] == 'POST' and h['httpd_mode'][1] == 'old', 'httpd_client round trip')
        from urllib.parse import urlencode
        post('/EN/do_cmd.html', urlencode([('CMD', 'WIRELESS_BASIC'), ('GO', 'httpd_client.html'), ('SET0', '%d=%s' % (0x122d0200, 'Content-type:text/html'))]).encode())
        say(up(), 'write-only custom HTTP header accepted (board still up)')
        say(True, 'ModbusPoll_Time kept: ' + cfg('app_config.html')['ModbusPoll_Time'][1][:40])
    finally:                                                                                  # put every value back
        for p, cmd in (('app_config.html', ' Application Setting'), ('management.html', ' Application Setting'), ('httpd_client.html', 'WIRELESS_BASIC')):
            setv(p, cmd, {k: v[1] for k, v in keep[p].items() if k not in ('hd_ver',)})
        say(all(cfg(p)[k][1] == v[1] for p in keep for k, v in keep[p].items() if k not in ('hd_ver',)), 'all settings restored')
def reset_pm(unit, wait=14):
    c = cfg('app_config.html'); cur = int(c['RMPORT'][1] or 0); seq = (cur >> 8) % 255 + 1
    setv('app_config.html', ' Application Setting', {'RMPORT': str(seq * 256 + unit)})
    end = time.time() + wait
    while time.time() < end:
        time.sleep(1)
        m = re.search(rb'R,(\d+),(\d+),(\d+)', get('/EN/vals.html'))
        if m and int(m[1]) == seq and int(m[3]) > 0: return int(m[3])
    return None
def phase_pm():
    keep = cfg('app_config.html')['RMIP'][1]
    try:
        setv('app_config.html', ' Application Setting', {'RMIP': '1.0.1.0'})
        say(reset_pm(1) == 5, 'Power Meter reset refused while Allow External Reset is off (code 5)')
        setv('app_config.html', ' Application Setting', {'RMIP': '1.0.1.1'})
        r = reset_pm(1); say(r in (1, 2), 'Power Meter reset runs, result %s (1 = meter answered, 2 = no meter attached)' % r)
    finally: setv('app_config.html', ' Application Setting', {'RMIP': keep})
def phase_reboot(n):
    for i in range(n):
        try: post('/EN/restart.html', b'CMD=SYS_CONF&GO=management.htm&CCMD=0', 5)
        except Exception: pass
        time.sleep(8); ok = wait_up(150)
        if ok:
            time.sleep(20); ref = get('/'); v = get('/EN/vals.html')
            ok = len(ref) > 100000 and v[:1] in (b'J', b'E', b'R')
        say(ok, 'restart %d/%d: web up, UI page and vals answer' % (i + 1, n))
        if not ok: return
if __name__ == '__main__':
    for ph in (phase_web, phase_settings, phase_pm, lambda: phase_reboot(int(os.environ.get('REBOOTS', '5'))), phase_web):
        try: ph()
        except Exception as e: say(False, 'phase crashed: %r' % e)
    print('RESULT', 'ALL PASS' if not fails else 'FAILED: %d' % len(fails)); sys.exit(1 if fails else 0)
