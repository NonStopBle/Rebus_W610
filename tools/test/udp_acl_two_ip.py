"""UDP server access control on the real board with TWO client IPs at once (PC wired + PC Wi-Fi) and a full 10-address setting text.
Socket A must already be UDP server on port 2102. Changes only M2M_REMOTE_HRTPAT; leaves it at 'A,S' (Auto) on exit.
usage: udp_acl_two_ip.py [board_wired] [pc_wired] [board_wifi] [pc_wifi]"""
import re, socket, subprocess, sys, time
BW, PW, BF, PF = (sys.argv[1:] + ['192.168.2.100', '192.168.2.81', '172.16.3.35', '172.16.1.222'][len(sys.argv) - 1:])[:4]
ACL, PORT = 0x11310200, 2102
def web(*a): return subprocess.run(['curl', '-s', '-m', '5', '-u', 'admin:admin', *a], capture_output=True).stdout.decode('latin1')
def setting(i, v): web('-d', 'CMD= Application Setting', '-d', 'GO=app_config.html', '--data-urlencode', f'SET0={i}={v}', f'http://{BW}/EN/do_cmd.html')
def q_lines(): return [l for l in web(f'http://{BW}/EN/vals.html').split('\n') if l.startswith('Q,')]
def sock(ip): s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((ip, 0)); s.settimeout(0.3); return s
def count(ss, secs=5):
    for s in ss:
        s.settimeout(0)
        try:
            while True: s.recvfrom(4096)
        except BlockingIOError: pass
        s.settimeout(0.05)
    n, end = [0] * len(ss), time.time() + secs
    while time.time() < end:
        for k, s in enumerate(ss):
            try: d, a = s.recvfrom(4096)
            except socket.timeout: continue
            if d[:3] == b'#\0f': n[k] += 1
    return n
bad = 0
def check(name, ok, info=''):
    global bad; bad += not ok; print('PASS' if ok else 'FAIL', name, info, flush=True)
def acl(t): setting(ACL, t); time.sleep(2.5)
w, f = sock(PW), sock(PF)
def hi(): w.sendto(b'hi', (BW, PORT)); f.sendto(b'hi', (BF, PORT))
try:
    acl('A,S'); hi(); hi(); time.sleep(1)
    n = count([w, f]); check('Auto: both IPs get packets', min(n) >= 2, n); check('Auto: two rows in the table', len(q_lines()) == 2, q_lines())
    acl(f'S,S,{PW},{PF}'); hi(); time.sleep(1); n = count([w, f]); check('Specify both: both get packets', min(n) >= 2, n)
    acl(f'S,S,{PF}'); hi(); time.sleep(1); n = count([w, f]); check('Specify Wi-Fi only: only Wi-Fi gets packets', n[0] == 0 and n[1] >= 2, n)
    ten = [f'192.168.100.{100 + i}' for i in range(8)] + [PW, PF]          # 10 addresses, 15 chars each at most
    t = 'S,S,' + ','.join(ten); print('text length', len(t))
    acl(t); hi(); time.sleep(1); n = count([w, f]); q = q_lines()
    check('10 addresses: both listed PC addresses get packets', min(n) >= 2, n)
    check('10 addresses: all ten in the table', len(q) == 10, len(q))
    acl('S,S,' + ','.join(ten[:9])); hi(); time.sleep(1); n = count([w, f])        # PC wired is address 9 (index 8) -> listed, Wi-Fi (10th) dropped
    check('9 addresses: the 10th is not in the list', n[0] >= 2 and n[1] == 0, n)
finally:
    acl('A,S')
print('ALL PASSED' if not bad else f'{bad} FAILED'); sys.exit(bool(bad))
