"""Switch the W610 client IP from static to DHCP (WAN_TYPE=2). Saves only just after a reboot."""
import sys, time
ns = {}
exec(open(__file__.rsplit('/', 1)[0] + '/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
ns['reboot']()
i, old = ns['cfg']()['WAN_TYPE']
ns['log']('WAN_TYPE was', old)
ns['curl']('do_cmd.html', '-d', 'CMD=LAN', '-d', 'GO=sta_config.html', '--data-urlencode', f'SET0={i}=2')
time.sleep(3)
new = ns['cfg']()['WAN_TYPE'][1]
ns['log']('WAN_TYPE now', new)
if new != '2': sys.exit('NOT saved')
ns['reboot']()
