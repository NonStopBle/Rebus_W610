import sys, time, subprocess
ns = {}
exec(open('/home/thinkpad/proj/Intern/USR/reverse/tools/device/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
ns['reboot']()
