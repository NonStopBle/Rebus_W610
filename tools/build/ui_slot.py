# Run by patch_join.py (exec, shares its names: new, lzma, struct, re). Puts the single-page UI (build/usr_ui.html) into the image.
#
# The server finds a page's data by adding up the sizes of the table entries before it (docs/WEBUI.md section 7), so a size can only
# move bytes between neighbours. The 32 entries /CN/advanced_config.html .. /empty.html are one run of 57,366 bytes (Chinese pages, blanked):
# entry 0 takes all of it, entries 1-31 get size 0 and a name no request can match, and entry 0 is renamed /index.htm (the default document)
# by swapping the name pointers of entry 0 and the old /index.htm entry. Entry 0's handler becomes the static one: move a2,zero; lui a3;
# j 0x8000beac; ori a3 (the length does not fit li). Nothing after the run moves.
UI_LOAD, UI_T = 0x80000400, 0x80217794
def _ent(i): return struct.unpack('<7I', new[UI_T - UI_LOAD + i*28:UI_T - UI_LOAD + i*28 + 28])
def _str(va): o = va - UI_LOAD; return new[o:new.index(b'\0', o)].decode('latin1')
def _put(o, b): global new; new = new[:o] + b + new[o+len(b):]
_n = 0; _tab = []
while _ent(_n)[0]: _tab.append(_ent(_n)); _n += 1
_names = [_str(e[0]) for e in _tab]
_base = struct.unpack('<I', new[UI_T - 4 - UI_LOAD:UI_T - UI_LOAD])[0] - UI_LOAD
_off = [_base + sum(e[2] for e in _tab[:i]) for i in range(_n)]
assert _names[0] == '/CN/advanced_config.html' and _names[31] == '/empty.html' and _names[32] == '/EN/advanced_config.html' and _off[0] == 0x1f2c68
_run = sum(e[2] for e in _tab[:32]); assert _run == 57366 and _off[32] == _off[0] + _run
# The UI itself is served from flash (XIP): the old /EN/hfwds.html entry becomes /EN/usr.html with flags and page pointer set so that
# the loader never unpacks or frees it, and a handler in the flash code block (src/uipage.c) unpacks it per request. /index.htm only redirects there.
ui_full = open('usr_ui.html', 'rb').read()
ui = b"<script>location='/EN/usr.html'</script>"
def _lz(data, like):                         # LZMA stream with the props of a stock page, header length = data length
    pr = new[like]; d = struct.unpack('<I', new[like+1:like+5])[0]
    c = bytearray(lzma.compress(data, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': d, 'lc': pr % 9, 'lp': pr // 9 % 5, 'pb': pr // 45}]))
    c[5:13] = struct.pack('<Q', len(data)); assert bytes(c[:5]) == new[like:like+5]; return bytes(c)
CH = 24000                                       # pieces of the UI: the handler unpacks one at a time (src/uipage.c), so a request needs 24 KB of heap
def _blob(full):                                  # [length word][LZMA piece, padded to 4 bytes] ... then a length of 0
    out = b''
    for _k in range(0, len(full), CH):
        _z = _lz(full[_k:_k + CH], _off[34])
        out += struct.pack('<I', len(_z)) + _z.ljust((len(_z) + 3) & ~3, b'\0')
    return out + struct.pack('<I', 0)
def _walk(blob):                                  # the way ui_page walks it: the data it would send
    got, o = b'', 0
    while True:
        l = struct.unpack('<I', blob[o:o + 4])[0]
        if not l: break
        got += lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(blob[o + 4:o + 4 + l]); o += 4 + ((l + 3) & ~3)
    assert o + 4 == len(blob); return got
# Two pages in flash, one handler: the UI, and a second script that the UI loads on first use (Node-RED window, Discovery, Connection Monitor:
# src/webui/lazy.js has the stubs). They sit one after the other; the second page's pointer is the start of its first piece.
ui2_full = open('usr_ui2.js', 'rb').read()
blob1, blob2 = _blob(ui_full), _blob(ui2_full)
assert _walk(blob1) == ui_full and _walk(blob2) == ui2_full
ui_blob = blob1 + blob2
ui_lz = ui_blob
UI_RES = (len(ui_blob) + 3) & ~3                 # bytes kept in flash, just before the Modbus block
UI_AT_BODY = 0xC8800 - 64 - 0x4800 - UI_RES      # offset in the uImage body (patch_join.py puts the blob there)
UI_PTR = 0xBC000000 + 0x50000 + 64 + UI_AT_BODY + 4   # flash is mapped uncached at 0xBC000000 + flash offset
UI_PTR2 = UI_PTR + len(blob1)
import subprocess
_ui_handler = int(subprocess.check_output(['mipsel-linux-gnu-nm', 'modbus.elf']).decode().split(' T ui_page')[0].split('\n')[-1].split()[0], 16)
assert _ui_handler >> 16 == 0x9c11, hex(_ui_handler)
_page = _lz(ui, _off[34])                   # props of the English application page
assert len(_page) <= _run, ('UI does not fit', len(_page), _run)
print('UI page', len(ui), 'bytes, compressed', len(_page), 'of', _run)
_put(_off[0], _page + bytes(_run - len(_page)))
# the table
_idx = _names.index('/index.htm'); assert _idx == 77
_dead = next(m.start(1) + UI_LOAD for m in re.finditer(rb'\0( [ -~]{6,})\0', new))               # a string that starts with a space: no URL matches it
_t = UI_T - UI_LOAD
_put(_t + 0*28, struct.pack('<I', _tab[_idx][0]))                                                 # entry 0 name = "/index.htm"
_put(_t + _idx*28, struct.pack('<I', _tab[0][0]))                                                 # old index entry takes the Chinese name
_put(_t + 0*28 + 8, struct.pack('<I', _run))
for i in range(1, 32):
    _put(_t + i*28, struct.pack('<I', _dead)); _put(_t + i*28 + 8, struct.pack('<I', 0))
# the XIP page: entry /EN/hfwds.html -> /EN/usr.html
_hi = _names.index('/EN/hfwds.html'); assert _hi == 39 and _tab[_hi][3] == 1
_put(_tab[_hi][0] - UI_LOAD, b'/EN/usr.html\0')                                                   # in place, 12 characters fit the old 14
_put(_t + _hi*28 + 12, struct.pack('<I', 9))                                                      # flags 1|8: loader returns it as is, never frees it
_put(_t + _hi*28 + 16, struct.pack('<I', UI_PTR))                                                 # page buffer = the UI in flash
_put(_t + _hi*28 + 4, struct.pack('<I', _ui_handler))                                             # handler = ui_page in the flash code block
# engine values: /EN/set_lang_zhcn.html (the Chinese language switch, nothing opens it) becomes /EN/vals.html, same XIP trick, handler vals_page (src/uipage.c)
_vals_handler = int(subprocess.check_output(['mipsel-linux-gnu-nm', 'modbus.elf']).decode().split(' T vals_page')[0].split('\n')[-1].split()[0], 16)
assert _vals_handler >> 16 == 0x9c11, hex(_vals_handler)
_vi = _names.index('/EN/set_lang_zhcn.html'); assert _vi == 49 and _tab[_vi][3] == 1
_put(_tab[_vi][0] - UI_LOAD, b'/EN/vals.html\0')
_put(_t + _vi*28 + 12, struct.pack('<I', 9)); _put(_t + _vi*28 + 16, struct.pack('<I', UI_PTR)); _put(_t + _vi*28 + 4, struct.pack('<I', _vals_handler))
# second script: /EN/set_lang_en.html (the English language switch, nothing opens it) becomes /EN/usr2.html, same XIP trick and handler as the UI
_ui2i = _names.index('/EN/set_lang_en.html'); assert _ui2i == 48 and _tab[_ui2i][3] == 1
_put(_tab[_ui2i][0] - UI_LOAD, b'/EN/usr2.html\0')
_put(_t + _ui2i*28 + 12, struct.pack('<I', 9)); _put(_t + _ui2i*28 + 16, struct.pack('<I', UI_PTR2)); _put(_t + _ui2i*28 + 4, struct.pack('<I', _ui_handler))
# job image upload: the do_cmd command table (0x8021816c .. 0x802181dc, 8 bytes: name pointer, handler) loses LOAD_CERT (certificate load, nothing opens it) to JOBS_BIN, handler jobs_upload (src/uipage.c)
_jobs_handler = int(subprocess.check_output(['mipsel-linux-gnu-nm', 'modbus.elf']).decode().split(' T jobs_upload')[0].split('\n')[-1].split()[0], 16)
assert _jobs_handler >> 16 == 0x9c11, hex(_jobs_handler)
_ci = [i for i in range(14) if _str(struct.unpack('<I', new[0x8021816c - UI_LOAD + i*8:0x8021816c - UI_LOAD + i*8 + 4])[0]) == 'LOAD_CERT']; assert len(_ci) == 1
_ce = 0x8021816c - UI_LOAD + _ci[0]*8
_put(struct.unpack('<I', new[_ce:_ce + 4])[0] - UI_LOAD, b'JOBS_BIN\0')               # in place, 8 characters fit the old 9
_put(_ce + 4, struct.pack('<I', _jobs_handler))
# the saved job image, read back: /EN/jobs.html is a dead entry (31 of them hold no page since the Chinese run was merged into entry 0) given a name again and flags 9,
# page pointer = the flash sector (the handler ignores it), handler jobs_page (src/jobs_up.c)
_jp = int(subprocess.check_output(['mipsel-linux-gnu-nm', 'modbus.elf']).decode().split(' T jobs_page')[0].split('\n')[-1].split()[0], 16)
assert _jp >> 16 == 0x9c11, hex(_jp)
_ji = 1; assert len(_str(_tab[_ji][0])) >= 13 and _tab[_ji][2] == 1 * 0 + _tab[_ji][2]
_put(_tab[_ji][0] - UI_LOAD, b'/EN/jobs.html\0')
_put(_t + _ji*28, struct.pack('<I', _tab[_ji][0])); _put(_t + _ji*28 + 12, struct.pack('<I', 9)); _put(_t + _ji*28 + 16, struct.pack('<I', 0xBC1FF000)); _put(_t + _ji*28 + 4, struct.pack('<I', _jp))
print('second script', len(ui2_full), 'bytes, LZMA', len(blob2), 'at', hex(UI_PTR2))
print('UI in flash', len(ui_full), 'bytes, LZMA', len(ui_lz), 'at', hex(UI_PTR), 'handler', hex(_ui_handler))
# the main page: /index.htm (entry 0, which is what "/" asks for) is the UI itself, the same XIP page as /EN/usr.html: no redirect, no second page
_put(_t + 0*28 + 12, struct.pack('<I', 9)); _put(_t + 0*28 + 16, struct.pack('<I', UI_PTR)); _put(_t + 0*28 + 4, struct.pack('<I', _ui_handler))
# handler of entry 0
_h = _tab[0][1] - UI_LOAD
_put(_h, struct.pack('<4I', 0x00003021, 0x3c070000 | len(ui) >> 16, 0x08000000 | (0x8000beac >> 2 & 0x3ffffff), 0x34e70000 | len(ui) & 0xffff))
# old landing pages: redirect to the UI (same unpacked length, so the stock handlers stay valid)
for _nm in ('/home.html', '/opmode.html', '/treeapp.html'):
    _i = _names.index(_nm); _p = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(new[_off[_i]:_off[_i] + _tab[_i][2]], max_length=10**6)
    _r = b"<script>location='/'</script>".ljust(len(_p), b' '); _c = _lz(_r, _off[_i]); assert len(_c) <= _tab[_i][2]
    _put(_off[_i], _c + bytes(_tab[_i][2] - len(_c)))
# pages of the old web UI that nothing opens any more: blank them (the outer compression drops them), sizes and handlers stay.
# What stays: the pages the UI reads or posts to (settings handlers, do_cmd, restart, factory reset, update, site survey).
_keep = {'/EN/ap.html', '/EN/app_config.html', '/EN/sta_config.html', '/EN/ephy_config.html', '/EN/management.html', '/EN/do_cmd.html', '/EN/restart.html',
         '/EN/load_factory.html', '/EN/update_firmware.html', '/EN/site_survey.html', '/index.htm', '/home.html', '/opmode.html', '/treeapp.html'}
_saved = 0; _skipped = []
for _i in range(32, _n):
    if _names[_i] in _keep or _i == _idx: continue
    _o, _s = _off[_i], _tab[_i][2]
    try:
        _z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); _p = _z.decompress(new[_o:_o + _s], max_length=10**6)
        assert _z.eof and len(_p) > 0 and new[_o] == 0x5d
    except Exception: _skipped.append(_names[_i]); continue
    if _tab[_i][3] == 7: _skipped.append(_names[_i]); continue
    _c = _lz((b"<script>location='/'</script>".ljust(len(_p), b' ') if _tab[_i][3] == 1 and len(_p) >= 29 else b' ' * len(_p)), _o)   # a bookmark to an old page lands on the UI
    if new[_o+5:_o+13] == b'\xff' * 8: _c = _c[:5] + b'\xff' * 8 + _c[13:]
    if len(_c) >= _s: continue
    _put(_o, _c + bytes(_s - len(_c))); _saved += _s - len(_c)
print('old web pages blanked, saved', _saved, 'bytes; left alone:', len(_skipped))
# Modbus RTU <-> TCP bridge: the stock code that writes network data to the serial port calls uart_write (0x80016b4c) at these sites. jal cannot reach flash
# (0x9c11....) from 0x8002...., so each call goes to a 4-instruction trampoline in the unused part of the UI slot (zeros after the redirect page,
# in RAM like the rest of the image), which jumps to gw_write in the Modbus block. With the bridge off gw_write only calls uart_write.
_gw = int(subprocess.check_output(['mipsel-linux-gnu-nm', 'modbus.elf']).decode().split(' T gw_write')[0].split('\n')[-1].split()[0], 16)
assert _gw >> 16 == 0x9c11 or 0x802cd700 < _gw < 0x802ed700, hex(_gw)   # RAM area since image task 7
GW_SITES = (0x80024ee8, 0x80025ce0, 0x800264c8, 0x80027014, 0x800277dc, 0x80027f50)
_tr = _off[0] + 0x100; _trva = _tr + UI_LOAD
assert new[_tr:_tr + 16] == bytes(16) and _tr + 16 < _off[0] + _run
_put(_tr, struct.pack('<4I', 0x3c190000 | _gw >> 16, 0x37390000 | _gw & 0xffff, 0x03200008, 0))         # lui t9,hi; ori t9,t9,lo; jr t9; nop
for _a in GW_SITES:
    assert struct.unpack('<I', new[_a - UI_LOAD:_a - UI_LOAD + 4])[0] == 0x0c005ad3, hex(_a)             # jal uart_write
    _put(_a - UI_LOAD, struct.pack('<I', 0x0c000000 | _trva >> 2 & 0x3ffffff))
print('bridge: gw_write at', hex(_gw), 'trampoline at', hex(_trva), 'call sites', len(GW_SITES))
# check by walking the table the way the server does
_n2 = 0; _tab2 = []
while True:
    _e = struct.unpack('<7I', new[UI_T - UI_LOAD + _n2*28:UI_T - UI_LOAD + _n2*28 + 28])
    if not _e[0]: break
    _tab2.append(_e); _n2 += 1
assert _n2 == _n and sum(e[2] for e in _tab2) == sum(e[2] for e in _tab)
_got = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(new[_off[0]:_off[0] + _tab2[0][2]], max_length=10**6)
assert _got == ui and _str(_tab2[0][0]) == '/index.htm' and all(_tab2[i][2] == 0 for i in range(1, 32))
assert all(_off[i] == _base + sum(e[2] for e in _tab2[:i]) for i in [0] + list(range(32, _n)))   # every page after the run is where it was
