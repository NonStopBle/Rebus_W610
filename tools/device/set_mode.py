"""Change only the saved security mode, keeping the password. usage: set_mode.py WPA3SAE|WPA3MIX|WPA2PSK"""
import sys, time
ns = {}
exec(open(__file__.rsplit('/', 1)[0] + '/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
keys = ('S_SecurityMode', 'S_SecurityMode3')
ns['reboot']()
old = ns['cfg']()
args = ['-d', 'CMD=LAN', '-d', 'GO=sta_config.html']
for n, k in enumerate(k for k in keys if old[k][1] != sys.argv[1]):
    args += ['--data-urlencode', f'SET{n}={old[k][0]}={sys.argv[1]}']
ns['curl']('do_cmd.html', *args)
time.sleep(3)
got = ns['cfg']()
if any(got.get(k, (0, None))[1] != sys.argv[1] for k in keys): sys.exit('NOT saved')
ns['log']('saved', sys.argv[1])
ns['reboot']()
