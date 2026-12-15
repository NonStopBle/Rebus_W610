"""30 s ping to the board while counting AddBA requests on its telnet console. usage: measure.py BOARD_WIFI_IP"""
import re, socket, subprocess, sys, time
s = socket.create_connection(('192.168.2.100', 23), timeout=3); time.sleep(1)
def drain():
    out = b''
    s.setblocking(False)
    try:
        while True:
            d = s.recv(8192)
            if not d: break
            out += d
    except BlockingIOError: pass
    s.setblocking(True)
    return bytes(c for c in out if c < 0x80).decode('ascii', 'replace')
for l in ('admin', 'admin'):
    s.sendall(l.encode() + b'\r\n'); time.sleep(0.8)
drain()
p = subprocess.Popen(['ping', '-D', '-i', '0.02', '-w', '30', '-I', 'wlp0s20f3', sys.argv[1]], stdout=open('ping.log', 'w'))
log = ''
while p.poll() is None:
    time.sleep(0.5); log += drain()
open('console.log', 'w').write(log)
r = open('ping.log').read(); t = [float(x) for x in re.findall(r'time=([\d.]+)', r)]
print(len(t), 'replies, over60 %.1f%%' % (100 * sum(x > 60 for x in t) / max(len(t), 1)), re.findall(r'[\d.]+% packet loss', r), re.findall(r'rtt.*', r))
print('AddBAReq messages:', log.count('AddBAReq'), ' console bytes:', len(log))
