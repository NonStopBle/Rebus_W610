"""Save the Modbus polling settings of the application page and restart.
usage: set_jobs.py on|off ['<ms> slave,func,addr,count,type[,every];L<job>,<slave>;...']   (255 characters at most; see docs/MODBUS.md)
The text goes to "Modbus Polling Time" (M2M_MODPOLLT, id 0x123f0200), the switch to "Modbus Polling" (M2M_MODPOLL, id 0x123e0200)."""
import sys, time
ns = {}
exec(open(__file__.rsplit('/', 1)[0] + '/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
en = sys.argv[1]
text = sys.argv[2] if len(sys.argv) > 2 else None
assert en in ('on', 'off') and (text is None or len(text) <= 255), 'on|off, and 255 characters at most'
ns['reboot']()
args = ['-d', 'CMD=Application', '-d', 'GO=app_config.html', '-d', f'SET0={0x123e0200}={en}']
if text is not None: args += ['--data-urlencode', f'SET1={0x123f0200}={text}']
ns['curl']('do_cmd.html', *args)
time.sleep(3)
page = ns['curl']('app_config.html')
if f"addCfg('modbuspoll_en',0x123e0200,'{en}')" not in page: sys.exit('NOT saved (switch)')
if text is not None and f"addCfg('ModbusPoll_Time',0x123f0200,'{text}')" not in page: sys.exit('NOT saved (text)')
ns['log']('saved', en, text)
ns['reboot']()
