#!/usr/bin/env python3
"""Flash a W610 over its web page.
usage: flash.py HOST IMAGE [--expect FILE] [--no-reboot]
  HOST      board address, e.g. 192.168.2.100
  IMAGE     upload image, e.g. build/upload_join.img
  --expect  file that /EN/usr.html must equal afterwards (default build/usr_ui.html next to the repo root;
            use --expect none to skip)
Password: env W610_PASS, else admin:admin is tried, else you are asked (never printed, never put on a command line).
Steps: login check, show version, reboot, upload (retry once at the root URL if /EN/usr.html is 404),
wait for web down/up, verify usr.html and vals.html. Run it inside tmux (see memory flash-in-tmux)."""
import getpass, os, subprocess, sys, time

def log(*a): print(time.strftime('%H:%M:%S'), *a, flush=True)

def main():
    args = sys.argv[1:]
    if len(args) < 2: sys.exit(__doc__)
    host, image = args[0], args[1]
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    expect = os.path.join(root, 'build', 'usr_ui.html')
    if '--expect' in args:
        expect = args[args.index('--expect') + 1]
        if expect == 'none': expect = None
    if not os.path.isfile(image): sys.exit('no such image: ' + image)
    base = 'http://%s/' % host
    user = 'admin:' + os.environ.get('W610_PASS', 'admin')

    def curl(path, *a, timeout=8, out=None):
        # credentials go through a config on stdin, not argv
        cmd = ['curl', '-s', '-m', str(timeout), '-K', '-', '-w', '\n%{http_code}', *a, base + path]
        r = subprocess.run(cmd, input='user = "%s"\n' % user.replace('\\', '\\\\').replace('"', '\\"'), capture_output=True, text=True, errors='replace')
        body, _, code = r.stdout.rpartition('\n')
        return code, body

    code, body = curl('EN/vals.html')
    if code == '401' and 'W610_PASS' not in os.environ:
        user = 'admin:' + getpass.getpass('password for %s: ' % host)
        code, body = curl('EN/vals.html')
    if code != '200': sys.exit('cannot log in or reach %s (HTTP %s)' % (host, code))
    log('before:', [l for l in body.split('\n') if l[:2] in ('V,', 'M,', 'I,')])

    def wait(want, secs, what):
        end = time.time() + secs
        while (curl('EN/sta_config.html', timeout=2)[0] == '200') != want:
            if time.time() > end: sys.exit('web did not go %s' % what)
            time.sleep(1)
        log('web ' + what)

    if '--no-reboot' not in args:
        curl('EN/restart.html', '-d', 'CMD=SYS_CONF', '-d', 'GO=management.htm', '-d', 'CCMD=0')
        log('reboot sent')
        wait(False, 90, 'down'); wait(True, 90, 'up')

    def upload(path):
        t = time.time()
        code, body = curl(path, '-F', 'CMD=SYS_UPG', '-F', 'GO=management.htm', '-F', 'files=@' + image, timeout=120)
        log('upload to /%s: HTTP %s, reply %d bytes, %.1f s' % (path, code, len(body), time.time() - t))
        wait(False, 180, 'down'); wait(True, 180, 'up')
        time.sleep(15)

    upload('EN/update_firmware.html')
    code, page = curl('EN/usr.html', timeout=30)
    if code == '404':
        log('/EN/usr.html is 404 (stock layout): uploading again at the root URL')
        upload('update_firmware.html')

    ok = True
    code, vals = curl('EN/vals.html')
    log('after:', [l for l in vals.split('\n') if l[:2] in ('V,', 'M,', 'I,')])
    ok &= code == '200'
    if expect:
        want = open(expect, 'rb').read()
        r = subprocess.run(['curl', '-s', '-m', '30', '-K', '-', base + 'EN/usr.html'],
                           input=('user = "%s"\n' % user.replace('\\', '\\\\').replace('"', '\\"')).encode(), capture_output=True)
        match = r.stdout == want
        log('usr.html %d bytes, %s the build (%d bytes)' % (len(r.stdout), 'equals' if match else 'DIFFERS from', len(want)))
        ok &= match
    sys.exit(0 if ok else 'verification failed')

main()
