"""Write the hidden aggregation settings. usage: set_ba.py AUTOBA BADECLINE  (stock: 1 0)"""
import sys, time
ns = {}
exec(open(__file__.rsplit('/', 1)[0] + '/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
ns['reboot']()
before = ns['cfg']()
r = ns['curl']('do_cmd.html', '-d', 'CMD=LAN', '-d', 'GO=sta_config.html',
               '--data-urlencode', f'SET0=0x04620200={sys.argv[1]}',
               '--data-urlencode', f'SET1=0x04650200={sys.argv[2]}')
ns['log']('do_cmd reply bytes', len(r))
time.sleep(3)
after = ns['cfg']()
ns['log']('visible settings changed:', [k for k in before if before[k] != after.get(k)])
ns['reboot']()
