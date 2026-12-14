"""Change only the saved heartbeat mode, then restart. usage: set_hb.py off|on|dbg"""
import sys, time
ns = {}
exec(open(__file__.rsplit('/', 1)[0] + '/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
ns['reboot']()
ns['curl']('do_cmd.html', '-d', 'CMD=Application', '-d', 'GO=app_config.html', '-d', f'SET0={0x12350200}={sys.argv[1]}')
time.sleep(3)
page = ns['curl']('app_config.html')
if f"addCfg('heartbeat_en',0x12350200,'{sys.argv[1]}')" not in page: sys.exit('NOT saved')
ns['log']('saved', sys.argv[1])
ns['reboot']()
