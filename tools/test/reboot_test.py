"""Restart the board N times over the wired port; time how long until Wi-Fi answers. usage: reboot_test.py BOARD_WIFI_IP N"""
import subprocess, sys, time
def web(*a): return subprocess.run(['curl', '-sf', '-m', '5', '-o', '/dev/null', '-u', 'admin:admin', *a], capture_output=True).returncode == 0
def ping(): return subprocess.run(['ping', '-c1', '-W1', sys.argv[1]], capture_output=True).returncode == 0
for n in range(1, 1 + int(sys.argv[2])):
    web('-d', 'CMD=SYS_CONF', '-d', 'GO=management.htm', '-d', 'CCMD=0', 'http://192.168.2.100/EN/restart.html')
    t0 = time.time(); time.sleep(10); ok = False
    while time.time() - t0 < 90 and not ok:
        ok = ping(); time.sleep(1)
    print(time.strftime('%H:%M:%S'), 'restart', n, 'Wi-Fi up after %.0f s' % (time.time() - t0) if ok else 'FAILED (no Wi-Fi after 90 s)', flush=True)
    if not ok: break
    time.sleep(3)
