"""List (name, id) of every addCfg() a stock page handler writes. usage: page_cfg.py [unpacked.bin] -> JSON
Handler code loads name = lui a1 / addiu a1 and id = lui a2 / ori a2, then calls 0x800159d0."""
import json, re, struct, subprocess, sys
LOAD, T = 0x80000400, 0x80217794
img = open(sys.argv[1] if len(sys.argv) > 1 else 'unpacked.bin', 'rb').read()
def cstr(va):
    o = va - LOAD; return img[o:img.index(b'\0', o)].decode('latin1')
out = {}; i = 0; H = set()
while True:
    w = struct.unpack('<7I', img[T-LOAD+i*28:T-LOAD+i*28+28]); i += 1
    if not w[0]: break
    H.add(w[1])
H = sorted(H); i = 0
while True:
    w = struct.unpack('<7I', img[T-LOAD+i*28:T-LOAD+i*28+28]); i += 1
    if not w[0]: break
    name = cstr(w[0]); a = w[1]; regs = {}; res = []; pc = a
    end = min([h for h in H if h > a] or [a + 0x1400])
    while pc < end:
        x = struct.unpack('<I', img[pc-LOAD:pc-LOAD+4])[0]; op = x >> 26; rt = x >> 16 & 31; rs = x >> 21 & 31; im = x & 0xffff
        if op == 0x0f: regs[rt] = im << 16
        elif op in (0x09, 0x0d) and rs in regs and rt in (5, 6):
            regs[rt] = (regs[rs] + (im if im < 0x8000 else im - 0x10000)) & 0xffffffff if op == 9 else regs[rs] | im
        elif op == 3 and (x & 0x3ffffff) << 2 == 0x800159d0 & 0x0fffffff:
            d = struct.unpack('<I', img[pc+4-LOAD:pc+8-LOAD])[0]; v = regs.get(6, 0)
            if d >> 26 == 0x0d and d >> 16 & 31 == 6: v |= d & 0xffff
            if 5 in regs and 6 in regs: res.append((cstr(regs[5]), '0x%08x' % v))
        pc += 4
    if res: out[name] = res
json.dump(out, sys.stdout, indent=0)
