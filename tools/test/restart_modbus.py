"""Restart the W610 N times over the wired port; after each, wait until USR packets arrive on TCP 8899.
usage: restart_modbus.py N [host]   Needs tools/test/modbus_slave.py running on the data UART."""
import subprocess, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import socket, usr_rx
host = sys.argv[2] if len(sys.argv) > 2 else '192.168.2.100'
def restart():
    subprocess.run(['curl', '-sf', '-m', '5', '-o', '/dev/null', '-u', 'admin:admin', '-d', 'CMD=SYS_CONF', '-d', 'GO=management.htm', '-d', 'CCMD=0', f'http://{host}/EN/restart.html'])
def first_packet(limit):
    t0 = time.time()
    while time.time() - t0 < limit:
        try:
            s = socket.create_connection((host, 8899), 2); s.settimeout(1); buf = b''
            while time.time() - t0 < limit:
                try: d = s.recv(4096)
                except socket.timeout: continue
                if not d: break
                buf += d
                for p in usr_rx.packets([buf]):
                    if usr_rx.decode(p): return time.time() - t0
        except OSError: time.sleep(1)
    return None
for n in range(1, int(sys.argv[1]) + 1):
    restart(); time.sleep(8)
    t = first_packet(120)
    print(time.strftime('%H:%M:%S'), 'restart', n, 'first packet after %.0f s' % (t + 8) if t else 'FAILED: no packet in 2 min', flush=True)
    if not t: sys.exit(1)
