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
assert mb[:4] == b'SUBM' and len(mb) <= 0x4800 and 0x9c114000 + 0x4800 == 0x9c118800, 'modbus block'
# entry words jump to far jumps (lui/addiu t9; jr t9) in flash, which go to modbus_run / cm_dispatch in the RAM area (image task 7)
ram = open('ram.bin', 'rb').read()
assert ram[:4] == b'RAM1' and len(ram) <= 0x20000, 'RAM area'
def _far(word_at):
    t = (int.from_bytes(mb[word_at:word_at+4], 'little') & 0x3ffffff) << 2 | 0x90000000
    o = t - 0x9c114000; w = [int.from_bytes(mb[o+4*i:o+4*i+4], 'little') for i in range(3)]
    assert w[0] >> 16 == 0x3c19 and w[1] >> 16 == 0x2739 and w[2] == 0x03200008, ('not a far jump', hex(t))
    return ((w[0] & 0xffff) << 16) + (w[1] & 0xffff) - ((w[1] & 0x8000) << 1)
assert _far(4) == m['modbus_run'] and 0x802cd700 < m['modbus_run'] < 0x802cd700 + len(ram), 'entry word 1'
assert _far(12) == m['cm_dispatch'] and 0x802cd700 < m['cm_dispatch'] < 0x802cd700 + len(ram), 'entry word 3'
# stub_disc (hooks.S) jumps to cm_dispatch = block + 12: its literal must follow the block address (a stale 0x480c boot looped Builds A and C)
import re as _re
_h = open('../src/hooks.S').read()
_m = _re.search(r'stub_disc:\s*lui\s+\$t9, (0x\w+)\s*ori\s+\$t9, \$t9, (0x\w+)', _h)
assert (int(_m[1], 16) << 16 | int(_m[2], 16)) == 0x9c114000 + 12, 'stub_disc target is not the cm_dispatch entry word of the block'
print('modbus.bin OK', len(mb), 'of', 0x4800, 'bytes; ram.bin', len(ram), 'of', 0x20000)
print('flash.bin OK', len(b), 'bytes; poll region', len(open('poll_join.bin', 'rb').read()), 'of 1124')
import re
assert int(re.search(r'MGMT_TX_ENTRY (0x\w+?)u', open('../src/join.c').read())[1], 16) == 0x9c118800 + 44, 'stale MGMT_TX_ENTRY'
