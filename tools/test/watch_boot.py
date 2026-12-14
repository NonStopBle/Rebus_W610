"""Log wired web, Wi-Fi ping and the telnet console with timestamps, across board restarts."""
import socket, subprocess, time
def log(*a): print(time.strftime('%H:%M:%S'), *a, flush=True)
def up(cmd): return subprocess.run(cmd, capture_output=True).returncode == 0
s, last, end = None, None, time.time() + 2700
while time.time() < end:
    state = (up(['curl', '-sf', '-m', '2', '-o', '/dev/null', '-u', 'admin:admin', 'http://192.168.2.100/EN/sta_config.html']),
             up(['ping', '-c1', '-W1', '192.168.224.139']))
    if state != last:
        log('wired web', 'up' if state[0] else 'DOWN', '| wifi ping', 'up' if state[1] else 'DOWN'); last = state
    if not state[0]:
        if s: s.close(); s = None
    elif s is None:
        try:
            s = socket.create_connection(('192.168.2.100', 23), timeout=3); time.sleep(1)
            for l in ('admin', 'admin'): s.sendall(l.encode() + b'\r\n'); time.sleep(0.5)
            log('console connected')
        except OSError: s = None
    if s:
        try:
            s.setblocking(False); d = s.recv(65536)
            text = bytes(c for c in d if c < 0x80).decode('ascii', 'replace').split('\n')
            seen = {}
            for t in filter(None, (t.strip() for t in text)): seen[t] = seen.get(t, 0) + 1
            for t, n in seen.items(): log('console:', t, f'(x{n})' if n > 1 else '')
        except BlockingIOError: pass
        except OSError: s = None
    time.sleep(1)
