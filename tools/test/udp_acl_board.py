"""UDP server access control on the real board (Socket A = UDP server, port 2102; needs rebus_sim.py on the data UART and the PC on the wired LAN + Wi-Fi).
Changes the board setting M2M_REMOTE_HRTPAT only. usage: udp_acl_board.py [board_wired] [pc_wired] [board_wifi] [pc_wifi]"""
import re, socket, subprocess, sys, time
BW, PW, BF, PF = (sys.argv[1:] + ['192.168.2.100', '192.168.2.81', '172.16.3.35', '172.16.1.222'][len(sys.argv) - 1:])[:4]
ACL, PORT = 0x11310200, 2102
def web(*a): return subprocess.run(['curl', '-s', '-m', '5', '-u', 'admin:admin', *a], capture_output=True).stdout.decode('latin1')
def setting(i, v): web('-d', 'CMD= Application Setting', '-d', 'GO=app_config.html', '--data-urlencode', f'SET0={i}={v}', f'http://{BW}/EN/do_cmd.html')
def vals(): return web(f'http://{BW}/EN/vals.html')
def skipped():
    return sum(map(int, re.findall(r'skipped bytes (\d+)', open('logs/rebus_sim.log').read())))   # every 5 s line holds the bytes of its window; the sum counts all
def sock(ip, port=0):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((ip, port)); s.settimeout(0.3); return s
def count(s, secs=4.5):
    s.settimeout(0)
    try:
        while True: s.recvfrom(4096)          # packets that arrived earlier (while the setting was still being applied) do not count
    except BlockingIOError: pass
    s.settimeout(0.3)
    n, end = 0, time.time() + secs
    while time.time() < end:
        try: d, a = s.recvfrom(4096)
        except socket.timeout: continue
        if d[:3] == b'#\0f': n += 1
    return n
bad = 0
def check(name, ok, info=''):
    global bad; bad += not ok; print('PASS' if ok else 'FAIL', name, info, flush=True)
def acl(t): setting(ACL, t); time.sleep(2.5)
import random
OTHER = '192.168.2.99'                     # an address the PC does not have: the PC is then an unlisted sender
wired = sock(PW)
def q_lines(): return [l for l in vals().split('\n') if l.startswith('Q,')]
try:
    # 1 Auto: the sender is remembered and gets the packets (the first datagram after a restart is handled by the stock code, so send two)
    acl('A,S'); wired.sendto(b'hi', (BW, PORT)); wired.sendto(b'hi', (BW, PORT)); time.sleep(1)
    a = count(wired, 5)
    check('Auto: client gets packets', a >= 2, a); check('Auto: client in the table', len(q_lines()) == 1, q_lines())
    # 2 Specify with another address: the PC is dropped, silent, and its bytes never reach the UART
    acl(f'S,S,{OTHER}'); s0 = skipped(); wired.sendto(b'STRAYDATA', (BW, PORT)); time.sleep(1.5)
    a = count(wired, 5)
    check('Specify: unlisted sender gets nothing', a == 0, a)
    s1 = skipped(); check('Specify: unlisted data not on the serial port', s1 == s0, (s0, s1))
    check('Specify: the listed address shows in the table without a port', any(',' + OTHER + ',0,' in l for l in q_lines()), q_lines())
    # 3 Specify with the PC: accepted, data goes to the UART, packets arrive
    acl(f'S,S,{PW}'); wired.sendto(b'GOODDATA', (BW, PORT)); time.sleep(5); s2 = skipped()
    check('Specify: listed sender data reaches the serial port', s2 > s1, (s1, s2))
    wired.sendto(b'hi', (BW, PORT)); a = count(wired, 5); check('Specify: listed client gets packets', a >= 2, a)
    # 4 leave payload: revoked, not forwarded
    s3 = skipped(); wired.sendto(b'#*!@#$%\r\n', (BW, PORT)); time.sleep(1.5); a = count(wired, 4)
    check('Leave payload: no more packets', a == 0, a); time.sleep(2); check('Leave payload: not forwarded to the serial port', skipped() == s3, (s3, skipped()))
    wired.sendto(b'hi', (BW, PORT)); a = count(wired, 4); check('Leave payload: stays revoked in Specify', a == 0, a)
    # 5 save again: allowed again; Reply To this device's port: a client that sends from another port gets the packets on 2102
    acl(f'S,D,{PW}'); wired.close(); wired = sock(PW, 41000); wired.sendto(b'hi', (BW, PORT)); time.sleep(0.5)
    listen = sock(PW, PORT); a = count(listen, 5); b = count(wired, 0.5)
    check("Reply To This Device's Port: packets on port 2102", a >= 2 and b == 0, (a, b)); listen.close()
    # 6 KICK in Auto: the slot is removed and stays quiet until it sends again
    acl('A,S'); wired.close(); wired = sock(PW); wired.sendto(b'hi', (BW, PORT)); time.sleep(1.5)
    q = q_lines(); slot = q[0].split(',')[1]
    setting(ACL, 'A,S;%d' % ((random.randint(1, 254) << 8) + int(slot))); time.sleep(2.5)    # KICK = the text + ';seq*256+slot' (never SYS_RM_EN: the stock web server reads it)
    q2 = q_lines(); check('KICK removes the slot', len(q2) == len(q) - 1, (q, q2)); a = count(wired, 4)
    check('KICK: kicked client gets nothing', a == 0, a)
    wired.sendto(b'hi', (BW, PORT)); a = count(wired, 4.5); check('A kicked client is back after it sends', a >= 1, a)
finally:
    acl('A,S')
print('ALL PASSED' if not bad else f'{bad} FAILED'); sys.exit(bool(bad))
