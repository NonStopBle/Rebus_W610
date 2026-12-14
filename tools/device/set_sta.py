"""Point the W610 client at an SSID (WPA2PSK/AES). Saves only inside the first 2 min after a reboot.
usage: set_sta.py SSID PASSPHRASE"""
import re, subprocess, sys, time
BASE = 'http://192.168.2.100/EN/'
def curl(page, *a):
    return subprocess.run(['curl', '-s', '-m', '8', '-u', 'admin:admin', *a, BASE + page], capture_output=True).stdout.decode('latin1')
def log(*a): print(time.strftime('%H:%M:%S'), *a, flush=True)
def reboot():
    curl('restart.html', '-d', 'CMD=SYS_CONF', '-d', 'GO=management.htm', '-d', 'CCMD=0')
    log('reboot sent')
    for want in (False, True):
        end = time.time() + 90
        while bool(curl('sta_config.html', '-m', '2')) != want:
            if time.time() > end: sys.exit('web did not go ' + ('up' if want else 'down'))
            time.sleep(1)
        log('web up' if want else 'web down')
def cfg():
    return {n: (int(i, 16), v) for n, i, v in re.findall(r"addCfg\('(\w+)',(0x\w+),'([^']*)'\)", curl('sta_config.html'))}
ssid, pw = sys.argv[1:]
new = {'ssid_name': ssid, 'apcli_bssid': '', 'S_SecurityMode': 'WPA2PSK', 'S_EncryptionType': 'AES', 'S_EnTy_Pass_P': pw}
new.update({k + '3': v for k, v in list(new.items())})
reboot()
old = cfg()
args = ['-d', 'CMD=LAN', '-d', 'GO=sta_config.html']
for n, k in enumerate(k for k in new if old[k][1] != new[k]):
    args += ['--data-urlencode', f'SET{n}={old[k][0]}={new[k]}']
curl('do_cmd.html', *args)
time.sleep(3)
got = cfg()
bad = [k for k in new if got.get(k, (0, None))[1] != new[k]]
log('saved' if not bad else f'NOT saved: {bad}')
if bad: sys.exit(1)
reboot()
