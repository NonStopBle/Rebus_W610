"""flash.bin must cover every byte the code can address, the one variable must read 0,
and the hooks must be where patch_join.py and hooks.S expect."""
import subprocess
def syms(f):
    out = subprocess.check_output(['mipsel-linux-gnu-nm', f], text=True).splitlines()
    return {l.split()[2]: int(l.split()[0], 16) for l in out if len(l.split()) == 3}
s = syms('flash.elf')
b = open('flash.bin', 'rb').read()
o = s['g_rng_function'] - 0x9c118800
assert o + 4 <= len(b) and b[o:o+4] == bytes(4), 'g_rng_function not zero in flash.bin'
assert 'uECC_set_rng' not in s, 'something writes g_rng_function'
j = lambda at: (int.from_bytes(b[at:at+4], 'little') & 0x3ffffff) << 2 | 0x90000000
assert b[:4] == (0x58495033).to_bytes(4, 'little') and j(4) == s['sae_send'] and j(12) == s['sae_rx'] and j(20) == s['sae_ptk'] and j(28) == s['poll_init'] and j(36) == s['sae_scan'] and j(44) == s['sae_mgmt_tx']
assert len(b) < 0x5800 - 64, ('flash code too big for web upload', len(b))
assert j(52) == s['sae_action'] and j(60) == s['sae_disassoc'] and j(68) == s['sae_deauth'] and j(76) == s['to_net']
p = syms('poll_join.elf')
assert all(0x8001a00c <= p[n] < 0x8001a470 for n in ('stub_keyver', 'stub_strcmp', 'stub_casecmp', 'stub_ptk', 'stub_akm', 'stub_scan', 'stub_batx', 'stub_survey', 'stub_rx', 'stub_disc', 'stub_classify', 'hook_auth_req', 'hook_auth_rsp'))
m = syms('modbus.elf'); mb = open('modbus.bin', 'rb').read()
assert mb[:4] == b'SUBM' and len(mb) <= 0x4800 and 0x9c114000 + 0x4800 == 0x9c118800 and m["modbus_run"] > 0x9c114000, 'modbus block'
assert (int.from_bytes(mb[4:8], 'little') & 0x3ffffff) << 2 | 0x90000000 == m['modbus_run']
# stub_disc (hooks.S) jumps to cm_dispatch = block + 12: its literal must follow the block address (a stale 0x480c boot looped Builds A and C)
import re as _re
_h = open('../src/hooks.S').read()
_m = _re.search(r'stub_disc:\s*lui\s+\$t9, (0x\w+)\s*ori\s+\$t9, \$t9, (0x\w+)', _h)
_w = int.from_bytes(mb[12:16], 'little')   # word 3 of the block must be "j cm_dispatch"
assert (int(_m[1], 16) << 16 | int(_m[2], 16)) == 0x9c114000 + 12 and _w >> 26 == 2 and (_w & 0x3ffffff) << 2 | 0x90000000 == m['cm_dispatch'], 'stub_disc target is not the j cm_dispatch word of the block'
print('modbus.bin OK', len(mb), 'of', 0x4800, 'bytes')
print('flash.bin OK', len(b), 'bytes; poll region', len(open('poll_join.bin', 'rb').read()), 'of 1124')
import re
assert int(re.search(r'MGMT_TX_ENTRY (0x\w+?)u', open('../src/join.c').read())[1], 16) == 0x9c118800 + 44, 'stale MGMT_TX_ENTRY'
