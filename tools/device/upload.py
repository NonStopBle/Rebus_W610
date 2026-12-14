"""Reboot the W610, then web-upload an image. Since 2026-12-14 the SAE hooks start with polling,
so turn the WPA3 hotspot off first: then no SAE code runs from flash during the upload.
usage: upload.py IMAGE"""
import sys, time
ns = {}
exec(open(__file__.rsplit('/', 1)[0] + '/set_sta.py').read().split("ssid, pw = sys.argv[1:]")[0], ns)
ns['reboot']()
out = ns['curl']('update_firmware.html', '-m', '120', '-F', 'CMD=SYS_UPG', '-F', 'GO=management.htm', '-F', 'files=@' + sys.argv[1])
ns['log']('upload sent, reply', len(out), 'bytes')
for want in (False, True):
    end = time.time() + 180
    while bool(ns['curl']('sta_config.html', '-m', '2')) != want:
        if time.time() > end:
            sys.exit('web did not go ' + ('up' if want else 'down'))
        time.sleep(1)
    ns['log']('web up' if want else 'web down')
