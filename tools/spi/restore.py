"""Restore stock fwA from backup_good.bin, with read checks before and after."""
import subprocess, sys
FAST = '--fast' in sys.argv[1:]   # 1 MHz SPI; reads must agree three times
if sys.argv[1:] not in ([], ['--fast']): sys.exit('usage: ' + sys.argv[0] + ' [--fast]')
F = ['flashrom', '-p', 'serprog:dev=/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0:921600,spispeed=' + ('1M' if FAST else '500k'), '-c', 'GD25Q16(B)']
import time, os
os.makedirs(__file__.rsplit('/', 3)[0] + '/dumps/restore', exist_ok=True)
os.chdir(__file__.rsplit('/', 3)[0] + '/dumps/restore')   # reads and temporary files stay here
def run(args, label, limit=300, slow=False):
    """Run flashrom, showing elapsed time."""
    t = time.time()
    with open('flashrom.out', 'w+') as out:
        p = subprocess.Popen([a.replace('spispeed=1M', 'spispeed=500k') if slow else a for a in F] + args, stdout=out, stderr=subprocess.STDOUT)
        while p.poll() is None:
            print(f'\r{label} {int(time.time() - t):3d}s ', end='', flush=True)
            if time.time() - t > limit: p.kill()
            time.sleep(1)
        print(flush=True)
        out.seek(0)
        return p.returncode, out.read()
def read(name):
    last, same = None, 1
    for _ in range(5):
        for attempt in range(3):
            code, text = run(['-r', name], 'reading ' + name)
            if code == 0: break
            print('programmer did not answer, retrying', flush=True)
            time.sleep(5)
        if code:
            print(text[-600:]); sys.exit('read failed')
        d = open(name, 'rb').read()
        print('read', name, len(d), flush=True)
        same = same + 1 if d == last else 1
        if same == (3 if FAST else 2): return d
        last = d
    sys.exit('reads do not agree - check wiring' + (', or run without --fast' if FAST else ''))
good, new = open('../backup_good.bin', 'rb').read(), open('../backup_good.bin', 'rb').read()
pre = read('pre.bin')
for name, a, b in (('uboot', 0, 0x30000), ('factory', 0x40000, 0x50000), ('fwB', 0x150000, 0x200000)):
    # 0x24000-0x25fff holds the web UI settings (changes at 0x24198, 0x2421c, 0x242fc, 0x243c0.. seen 2026-12-21), which change in normal use
    if any(pre[i] != good[i] for i in range(a, b) if not 0x24000 <= i < 0x26000):
        sys.exit(name + ' differs from backup - not writing')
print('checks passed, writing fwA', flush=True)
open('zero.bin', 'wb').write(bytes(len(new)))     # forces erase and write of every block
for i in range(16):
    start = 0x50000 + i * 0x10000
    open('blk.layout', 'w').write(f'{start:08x}:{start + 0xffff:08x} blk\n')
    label = f'[{"#" * (i * 2):<32}] {i * 100 // 16:3d}%  block {i + 1:2d}/16'
    for attempt in range(3):
        code, text = run(['-l', 'blk.layout', '-i', 'blk', '-N', '--flash-contents', 'zero.bin', '-w', '../backup_good.bin'], label, slow=attempt > 0)   # retries use 500k
        if code == 0: break
        time.sleep(5)
    else:
        print(text[-600:]); sys.exit(f'FAILED at {start:#x} - keep the wires on and run again')
print(f'[{"#" * 32}] 100%')
post = read('post.bin')
print('fwA matches stock backup:', post[0x50000:0x150000] == new[0x50000:0x150000])
print('rest unchanged:', post[:0x50000] + post[0x150000:] == pre[:0x50000] + pre[0x150000:])
