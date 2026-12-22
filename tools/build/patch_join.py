"""Put poll.bin over the stock heartbeat thread and write new_poll.bin."""
import lzma, re, struct, zlib
BASE, REGION, STUB, LOAD = 0x50000, 0x100000, 9280, 0x80000400
START, END = 0x8001a00c - LOAD, 0x8001a498 - LOAD
full = bytearray(open('../dumps/backup_good.bin', 'rb').read())
hdr = bytearray(full[BASE:BASE+64]); size = struct.unpack('>I', hdr[12:16])[0]
body = bytes(full[BASE+64:BASE+64+size])
old = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(body[STUB:])
assert old[START:START+4] == bytes.fromhex('20ffbd27'), 'not the expected function'
code = open('poll_join.bin', 'rb').read()
assert len(code) <= END - START
new = old[:START] + code.ljust(END - START, b'\0') + old[END:]
# hooks: jump-table word for auth frames, and the two handler registrations (lui/addiu a3)
import subprocess, struct
sym = {l.split()[2]: int(l.split()[0], 16) for l in subprocess.check_output(['mipsel-linux-gnu-nm', 'poll_join.elf'], text=True).splitlines() if len(l.split()) == 3}
def put(va, was, now):
    global new
    o = va - LOAD
    assert new[o:o+4] == struct.pack('<I', was), ('unexpected word at', hex(va))
    new = new[:o] + struct.pack('<I', now) + new[o+4:]
def reg(lui_at, addiu_at, old_fn, fn, rl=7, rs=7):
    put(lui_at, 0x3c000000 | rl << 16 | ((old_fn + 0x8000) >> 16), 0x3c000000 | rl << 16 | ((fn + 0x8000) >> 16))
    put(addiu_at, 0x24000000 | rs << 21 | rl << 16 | (old_fn & 0xffff), 0x24000000 | rs << 21 | rl << 16 | (fn & 0xffff))
put(0x800207d8, 0x3c028025, 0x08000000 | (sym['stub_rx'] >> 2 & 0x3ffffff))       # serial data to the network: tap
put(0x800207dc, 0x8c43b2f4, 0)
put(0x8009bbbc, 0x10460000 | ((0x8009bfb4 - 0x8009bbc0) >> 2), 0x08000000 | (sym['stub_akm'] >> 2 & 0x3ffffff))
put(0x801e2648, 0x8009c6c0, sym['stub_classify'])
reg(0x800a2424, 0x800a2430, 0x800a3acc, sym['hook_auth_req'])
reg(0x800a248c, 0x800a2494, 0x800a2bec, sym['hook_auth_rsp'])
# WPA3 4-way handshake (key descriptor version 0)
put(0x800dec24, 0x10c20000 | ((0x800deb24 - 0x800dec28) >> 2 & 0xffff), 0x10c00000 | ((0x800deb24 - 0x800dec28) >> 2 & 0xffff))  # accept 0 in place of 3
# web server: the one HTTPD_proc thread reads a request with select(), timeout {5 s, 0} (helper 0x80009ed4). A connection that sends nothing (a browser's spare
# socket, a port probe) blocked every other request for 5 s. 1 s still covers the gaps between the segments of a request or an upload; same length, no new thread.
put(0x80009f34, 0x24020005, 0x24020001)
put(0x800dc168, 0x24420006, 0x30420007)        # message 3 key data: AES unwrap unless version 1
put(0x800dc16c, 0x30420007, 0x38420001)
put(0x800dc170, 0x2c420002, 0x00000000)
put(0x800da7b4, 0x24030002, 0x08000000 | (sym['stub_keyver'] >> 2 & 0x3ffffff))
put(0x800da7b8, 0xafa30014, 0x00000000)
put(0x800ddf6c, 0x0c000000 | (0x800db574 >> 2 & 0x3ffffff), 0x0c000000 | (sym['stub_ptk'] >> 2 & 0x3ffffff))
# management frames of the Block Ack handler: through a slot the SAE code points at its CCMP sender
assert sym['batx_slot'] == 0x8001a46c
put(0x8011d688, 0x0c000000 | (0x800bd3d0 >> 2 & 0x3ffffff), 0x0c000000 | (sym['stub_batx'] >> 2 & 0x3ffffff))
# the board's own AddBA request and DELBA, encrypted the same way
for at_ in (0x800b8d00, 0x800b8908):
    put(at_, 0x0c000000 | (0x800bd3d0 >> 2 & 0x3ffffff), 0x0c000000 | (sym['stub_batx'] >> 2 & 0x3ffffff))
# action frames go through flash first, to answer SA Query (PMF)
put(0x80028c38, 0x0c005e16, 0x0c000000 | (sym['stub_disc'] >> 2 & 0x3ffffff))      # Socket B: Discovery datagrams
# Socket A UDP server access control (src/udpacl.c): the recvfrom of its receive thread and the sendto of the send function
put(0x800201b8, 0x0c000000 | (0x8014f944 >> 2 & 0x3ffffff), 0x0c000000 | (sym['stub_disc'] >> 2 & 0x3ffffff))
put(0x800177f4, 0x0c000000 | (0x8014f7f8 >> 2 & 0x3ffffff), 0x0c000000 | (sym['stub_disc'] >> 2 & 0x3ffffff))
# Connection Monitor (src/conmon.c): the first two instructions of six stock functions become "j stub_disc" and "lui t8,0xC4C0|id" (cm_dispatch in modbus_entry.S)
for id_, at_, w0, w1 in ((1, 0x80017504, 0x27bdfff8, 0x00003821), (2, 0x80017560, 0x27bdffe8, 0xafb20010), (3, 0x80017618, 0x27bdffe8, 0xafb3000c),
                         (4, 0x80017798, 0x27bdffe8, 0xafb3000c), (5, 0x80017858, 0x27bdff90, 0x24020020), (6, 0x80029ba0, 0x27bdffe0, 0xafb50018)):
    put(at_, w0, 0x08000000 | (sym['stub_disc'] >> 2 & 0x3ffffff))
    put(at_ + 4, w1, 0x3c180000 | 0xc4c0 | id_)
put(0x801e2650, 0x8009c704, 0x9c118800 + 52)
# and deauth/disassoc, so that unprotected ones are checked first
put(0x801e2644, 0x8009c744, 0x9c118800 + 60)
put(0x801e264c, 0x8009c72c, 0x9c118800 + 68)
# site survey: name SAE networks WPA3SAE / WPA3MIX
def jmpw(a): return 0x08000000 | (a >> 2 & 0x3ffffff)
put(0x800d20d8, 0x0c000000 | (0x801ab7c0 >> 2 & 0x3ffffff), jmpw(sym['stub_scan']))
put(0x800d20dc, 0x02802021, 0)
put(0x80012864, 0x24c493f8, jmpw(sym['stub_survey']))
put(0x80012868, 0x8c830004, 0)
# socket zones: maxsockets 128 -> 256. The ripcb, udpcb, tcpcb and socket zones are each made from this word at boot (zinit takes count x size from the heap:
# 176 + 248 + 584 + 248 bytes per slot, +157 KB; heap was 1477 KB free of 3106 KB). Closed connections hold a socket + tcpcb for about 12 s, so 10 page requests per
# second used up all 128 and SYNs were dropped (docs: logs in w610-web-stalls memory).
put(0x8023d494, 128, 256)
# Wi-Fi TX corruption: rt_ecos_send (0x80112c74), case of 2 send-list entries (header mbuf + payload mbuf in a cluster) wrote the 66-byte header into the cluster
# headroom in front of the payload, i.e. over the tail of the previous segment still in the socket send buffer / TX queue. beqz v0 -> b: always copy (0x80112e1c).
put(0x80112fb0, 0x1040ff9a, 0x1000ff9a)
# web page (English application page)
at = 0x2024c1
z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); page = z.decompress(new[at:at+400000], max_length=4000000)
assert z.eof
slot = len(new[at:at+400000]) - len(z.unused_data)
edited = page
# Application page: new Modbus panel (src/mb_ui.html + mb_ui.js) in place of the stock "Modbus Polling" form.
# The web server writes into the page at two fixed offsets: the addCfg block (378) and "en" inside var slanV="" (23281).
# Both stay where they are. Blank comments first, then remove indentation and blank lines before / after the second
# offset and pad each part back to its length with spaces, which makes the room for the panel.
ANCH2 = edited.index(b'var slanV="";') + len(b'var slanV="')
assert ANCH2 == 23281
edited = re.sub(rb'<!--(?!\s*//)(?:(?!<script|</script|-->).)*-->', lambda m: re.sub(rb'[^\r\n]', b' ', m[0]), edited, flags=re.S)
edited = re.sub(rb'(?m)^([ \t]*)//((?:(?!\*/|/\*|<)[^\r\n])*)(?=\r?$)', lambda m: m[1] + b' ' * (len(m[2]) + 2), edited)
edited = re.sub(rb'/\*(?:(?!\*/|slanV).)*\*/', lambda m: re.sub(rb'[^\r\n]', b' ', m[0]), edited, flags=re.S)
edited = re.sub(rb'(//+cqg)([^\r\n<]*)', lambda m: b'//' + b' ' * (len(m[0]) - 2), edited)
assert len(edited) == len(page)
# 485 Switch: replace Chinese "切换时间" (12 bytes, GB2312) with English "Switch delay" (12 bytes)
# length-preserving so all fixed offsets stay intact
assert edited[edited.index(b'485 Switch Settings'):].count(b'\xc7\xd0\xbb\xbb\xca\xb1\xbc\xe4\xbc\xe4\xb8\xf4') == 1
edited = edited.replace(b'\xc7\xd0\xbb\xbb\xca\xb1\xbc\xe4\xbc\xe4\xb8\xf4', b'Switch delay')
squeeze = lambda t: re.sub(rb'(?:\r?\n){2,}', b'\r\n', re.sub(rb'[ \t]+(?=\r?\n)|(?<=\n)[ \t]+', b'', t))
def cut(start, stop, text=b''):
    global edited
    a_ = edited.index(start); b_ = edited.index(stop, a_)
    edited = edited[:a_] + text + edited[b_:]
i_ = edited.index(b'function ModPollModeOnChange()'); j_ = edited.index(b'function HttpdcModeOnChange()')
edited = edited[:i_] + b' ' * (j_ - i_) + edited[j_:]                              # stock script of the old form
a1 = edited.index(b'function NetCheckValue()'); a2 = edited.index(b'function init(){')
head1, mid, tail = edited[:a1], edited[a1:a2], edited[a2:ANCH2]
n1 = a2 - a1
mid = squeeze(mid)
# Cut the "Registered Package Setting" form (vendor cloud registration packet) and its script: room for the USR panel.
def cutfn(t, head):
    i = t.index(head); j = t.index(b'\nfunction', i + 1) + 1
    return t[:i] + t[j:]
for h_ in (b'function  regmode()', b'function Vapply4()'):
    mid = cutfn(mid, h_)
assert len(mid) <= n1
rest = squeeze(edited[ANCH2:])
for h_ in (b'function init_4()', b'function Cancel_4()', b'function Apply_4()'):
    rest = cutfn(rest, h_)
assert rest.count(b'init_4();\r\nregmode();\r\n') == 1
rest = rest.replace(b'init_4();\r\nregmode();\r\n', b'')
m_ = re.search(rb'<form method=post name=form_id_setting >.*?</form>\r\n', rest, re.S)
rest = rest[:m_.start()] + rest[m_.end():]
for w_ in (b'form_id_setting', b'regmode', b'Vapply4', b'init_4', b'Apply_4', b'Cancel_4'):
    assert w_ not in mid + rest + tail, w_
mb = squeeze(open('../src/mb_ui.html', 'rb').read().rstrip()) + b'\r\n'
s_ = rest.index(b'<form method=post name=form_modbuspoll_setting >'); e_ = rest.index(b'<form method=post name=form_httpdscmode_setting >')
rest = rest[:s_] + mb + rest[e_:]
n2 = len(page) - ANCH2
print('part 1 spare', n1 - len(mid), 'panel bytes', len(mb), 'part 2 spare', n2 - len(rest))
assert len(rest) <= n2, 'page part 2 too long'
edited = head1 + mid + b' ' * (n1 - len(mid)) + tail + rest + b' ' * (n2 - len(rest))
assert len(edited) == len(page) and edited[:378] == page[:378] and edited[23281 - 11:23281] == b'var slanV="'
REDIR = b"<script>location.replace('/')</script>"
def redir(e, name):          # a browser that opens a stock page goes back to the UI; same length (the <link> tag is overwritten), a fetch or curl never runs it
    k = re.search(rb'<link[^>]*>', e); assert k and k.end() - k.start() >= len(REDIR), name
    print('redirect in', name)
    return e[:k.start()] + REDIR.ljust(k.end() - k.start()) + e[k.end():]
def pk(data):
    pr = new[at]; d_ = struct.unpack('<I', new[at+1:at+5])[0]
    c_ = bytearray(lzma.compress(data, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': d_, 'lc': pr % 9, 'lp': pr // 9 % 5, 'pb': pr // 45}]))
    c_[5:13] = struct.pack('<Q', len(data))
    return bytes(c_)
edited = redir(edited, 'app_config.html')
prop = new[at]; ds = struct.unpack('<I', new[at+1:at+5])[0]
pc = bytearray(lzma.compress(edited, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': ds, 'lc': prop % 9, 'lp': prop // 9 % 5, 'pb': prop // 45}]))
pc[5:13] = struct.pack('<Q', len(edited))
open('app_new.html', 'wb').write(edited)
assert bytes(pc[:5]) == new[at:at+5] and len(pc) <= slot, ('page does not fit', len(pc) - slot)
print('app page spare bytes', slot - len(pc))
new = new[:at] + bytes(pc) + bytes(slot - len(pc)) + new[at+slot:]
open('app_new.html', 'wb').write(edited)
assert lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(new[at:at+slot]) == edited
# Shared utils.js (loaded by every page): drop helper functions no page in the image uses, add the panel script.
UT = 0x212ec8
z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); ujs = z.decompress(new[UT:UT+400000], max_length=4000000)
assert z.eof and b'function getCfg' in ujs
uslot = len(new[UT:UT+400000]) - len(z.unused_data)
ulen0 = len(ujs)
alltext = b''
for m_ in re.finditer(rb'\x5d\x00\x00', new):
    if m_.start() == UT: continue
    try:
        z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); d_ = z.decompress(new[m_.start():m_.start()+400000], max_length=4000000)
    except lzma.LZMAError: continue
    if z.eof and len(d_) > 40: alltext += d_ + b'\n'
alltext += edited
DEAD = [b'dayWriteMap', b'dayReadMap', b'macsCheck', b'rangeCheck', b'pmapCheck', b'strCheck', b'scCheck', b'decomList', b'decomListLen',
        b'typeToIdx', b'IdxToType', b'boolToType', b'boolToStr', b'keyCheck', b'valueToDayIdx', b'valueToTimeIdx', b'setCheckValue',
        b'combinIP', b'combinMAC', b'verifyIP0', b'verifyMAC', b'chkPwdUpdate', b'chkPwd1Chr', b'chkPwd1Chr2', b'timeStr', b'chanList',
        b'rmEntry', b'dateStr', b'setIdVal', b'BinaryChk_IP',
        b'refresh', b'preLogout', b'showHidden', b'isIE', b'switchPage', b'prints', b'index_page']
for n_ in DEAD:
    assert not re.search(rb'\b' + n_ + rb'\b', alltext), ('used by a page', n_)
    m_ = re.search(rb'(?m)^function\s+' + n_ + rb'\s*\(.*?^\}[ \t]*$', ujs, re.S)
    assert m_, n_
    ujs = ujs[:m_.start()] + ujs[m_.end():]
for n_ in DEAD:
    assert not re.search(rb'\b' + n_ + rb'\b', ujs), ('still used inside utils.js', n_)
nu = squeeze(ujs).rstrip() + b'\r\n' + squeeze(open('../src/mb_ui.js', 'rb').read().rstrip()) + b'\r\n'
assert len(nu) <= ulen0, ('utils.js too long', len(nu) - ulen0)
nu += b' ' * (ulen0 - len(nu))
pr_ = new[UT]; d_ = struct.unpack('<I', new[UT+1:UT+5])[0]
cu = bytearray(lzma.compress(nu, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': d_, 'lc': pr_ % 9, 'lp': pr_ // 9 % 5, 'pb': pr_ // 45}]))
cu[5:13] = struct.pack('<Q', len(nu))
assert bytes(cu[:5]) == new[UT:UT+5] and len(cu) <= uslot, ('utils.js does not fit', len(cu) - uslot)
print('utils.js spare bytes', uslot - len(cu))
new = new[:UT] + bytes(cu) + bytes(uslot - len(cu)) + new[UT+uslot:]
open('utils_new.js', 'wb').write(nu)
assert lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(new[UT:UT+uslot]) == nu
# mode names handled like WPA2PSK
def jmp(a): return 0x08000000 | (a >> 2 & 0x3ffffff)
put(0x801ab590, 0x00a41025, jmp(sym['stub_strcmp']))
put(0x801ab594, 0x30420003, 0)
put(0x800e2b08, 0x27bdfff0, jmp(sym['stub_casecmp']))
put(0x800e2b0c, 0xafb20008, 0)
# station page (English): two more security modes
AT2 = 0x20ab54
def sta(p):
    n = len(p)
    orig = p
    def rep(a, b, count):
        nonlocal p
        assert p.count(a) == count, (a, p.count(a))
        p = p.replace(a, b)
    opt = re.search(rb'<select name="S_SecurityMode3".*?</select>', p, re.S)[0]
    rep(opt, opt.replace(b'</select>', b'<option value="WPA3SAE">WPA3<option value="WPA3MIX">WPA2/WPA3</select>'), 1)
    a = rb'S_SecurityMode3.options.selectedIndex == 3) {'
    assert len(re.findall(rb'selectedIndex == 2 \|\|\s*document\.STA_InterfaceP\.S_SecurityMode3\.options\.selectedIndex == 3\)', p)) == 2
    p = re.sub(rb'selectedIndex == 2 \|\|\s*document\.STA_InterfaceP\.S_SecurityMode3\.options\.selectedIndex == 3\)', b'selectedIndex >= 2)', p)
    p, k = re.subn(rb'\|\|\(document\.STA_InterfaceP\.S_SecurityMode3\.options\.selectedIndex == 3\) \)', b'||(document.STA_InterfaceP.S_SecurityMode3.options.selectedIndex >2))', p)
    assert k == 1
    # WPA3 is AES only: drop TKIP from the list
    drop = b'if(document.STA_InterfaceP.S_SecurityMode3.selectedIndex>3)mysel.remove(0);\n'
    p, k = re.subn(rb'(?=S_EncryptionType_change\(\);)', drop, p, count=2)
    assert k == 2, k
    # show the saved choice
    m = re.search(rb'var\s+SETWEP1=getCfg\("S_EnTyWEP3"\);', p)
    end = p.index(b'if(SETWEP1=="1")', m.end())
    p = p[:end] + b'if(/^WPA3/.test(SSYMode1))document.STA_InterfaceP.S_SecurityMode3.value=SSYMode1;\n' + p[end:]
    # "Apply" in the site survey window: select the matching mode
    nl = b'\r\n' if b'\r\n' in p else b'\n'
    a = p.index(b'function set_value_surver(g_ssid'); b = p.index(b'function set_value_surver1(g_ssid')
    f = p[a:b]
    f, k = re.subn(rb'(else if \(g_auth == "WPA2PSK"\)\s*document\.STA_InterfaceP\.S_SecurityMode3\.options\.selectedIndex= 3;)',
                   rb'\1' + nl + b'else if(/^WPA3/.test(g_auth))document.STA_InterfaceP.S_SecurityMode3.value=g_auth;', f)
    assert k == 1
    f, k = re.subn(rb'(else if \(g_encry == "AES"\)\s*document\.STA_InterfaceP\.S_EncryptionType3\.options\.selectedIndex= )1;',
                   rb'\1/^WPA3/.test(g_auth)?0:1;', f)
    assert k == 1
    p = p[:a] + f + p[b:]
    # the other two station slots have no WPA3 choices
    for i in (b'1', b'2'):
        p, k = re.subn(rb'(function set_value_surver' + i + rb'\(g_ssid, g_auth, g_encry\)\s*\{)',
                       rb'\1' + nl + b'if(/^WPA3/.test(g_auth))g_auth="WPA2PSK";', p)
        assert k == 1
    # The server writes the language code into each 'var slanV=""' at a fixed offset in the
    # page, so those must not move: trim and pad each part between them separately.
    mark = rb'var slanV="(?=")'
    was = [m.start() for m in re.finditer(mark, orig)]
    now = [m.start() for m in re.finditer(mark, p)]
    assert len(was) == len(now) == 4, (was, now)
    trim = lambda t: re.sub(rb'[ \t]+(?=\r?\n)|(?<=\n)[ \t]+', b'', t)
    cut = p.index(b'function WAN_IP_TYPE_Change')
    out, start = p[:cut], cut
    for w, m in zip(was, now):
        t = trim(p[start:m])
        assert len(out) + len(t) <= w, ('no room before offset', w)
        out += t + b' ' * (w - len(out) - len(t))
        start = m
    out += trim(p[start:])
    assert len(out) <= n
    assert [m.start() for m in re.finditer(mark, out)] == was
    # The single-page UI only reads the addCfg lines the server writes at offset 386 and saves through do_cmd, so the stock
    # page is cut to data only (2026-12-16): head up to the addCfg insert, then a comment that holds nothing but the four
    # 'var slanV=""' spots the server fills at fixed offsets. Everything else is spaces (the LZMA drops them); length unchanged.
    INS = orig.index(b'<SCRIPT language=JavaScript>') + len(b'<SCRIPT language=JavaScript>') + 6 * 2 + 0
    res = bytearray(b' ' * n)
    res[:INS] = orig[:INS]
    tail = b"</SCRIPT><script>location.replace('/')</script><!--"
    res[INS:INS + len(tail)] = tail
    assert INS + len(tail) < was[0]
    for w in was: res[w:w + 12] = b'var slanV=""'
    res[was[-1] + 12:was[-1] + 15] = b'-->'
    assert INS == 386, INS
    return bytes(res)
z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); p2 = z.decompress(new[AT2:AT2+400000], max_length=4000000)
slot2 = len(new[AT2:AT2+400000]) - len(z.unused_data)
e2 = sta(p2)
pr = new[AT2]; ds2 = struct.unpack('<I', new[AT2+1:AT2+5])[0]
c2 = bytearray(lzma.compress(e2, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': ds2, 'lc': pr % 9, 'lp': pr // 9 % 5, 'pb': pr // 45}]))
c2[5:13] = struct.pack('<Q', len(e2))
assert bytes(c2[:5]) == new[AT2:AT2+5] and len(c2) <= slot2, ('sta page does not fit', len(c2) - slot2)
new = new[:AT2] + bytes(c2) + bytes(slot2 - len(c2)) + new[AT2+slot2:]
open('sta_new.html', 'wb').write(e2)
print('sta page spare bytes', slot2 - len(c2))
# Quick Configure page (English fast.html): same two modes
AT3 = 0x2049b4
def quick(p):
    n = len(p)
    def sub(a, b, count, p):
        p, k = re.subn(a, b, p)
        assert k == count, (a, k)
        return p
    # the server inserts the settings block and the MAC address at fixed offsets
    ins1 = 450; ins2 = p.index(b'<td></td>\r\n', 30000); head = p[:ins1]
    a, b = p[ins1:ins2], p[ins2:]
    b = sub(rb'(<option\s+value="WPA2PSK">WPA2PSK</option>)', rb'\1<option value="WPA3SAE">WPA3<option value="WPA3MIX">WPA2/WPA3', 1, b)
    sel = rb'document\.form_wifi_setting\.S_SecurityMode3\.options\.selectedIndex'
    a = sub(sel + rb' == 2 \|\|\s*' + sel + rb' == 3\)', b'document.form_wifi_setting.S_SecurityMode3.options.selectedIndex >= 2)', 2, a)
    a = sub(rb'\|\|\s*\(' + sel + rb' == 3\) \)', b'||(document.form_wifi_setting.S_SecurityMode3.options.selectedIndex >2))', 1, a)
    drop = b'if(document.form_wifi_setting.S_SecurityMode3.selectedIndex>3)mysel.remove(0);\n'
    a, k = re.subn(rb'(?=S_EncryptionType_change\(\);)', drop, a, count=2)
    assert k == 2, k
    m = re.search(rb'var\s+SETWEP1=getCfg\("S_EnTyWEP3"\);', a)
    end = a.index(b'if(SETWEP1=="1")', m.end())
    a = a[:end] + b'if(/^WPA3/.test(SSYMode1))document.form_wifi_setting.S_SecurityMode3.value=SSYMode1;\n' + a[end:]
    a = sub(rb'(else if \(g_auth == "WPA2PSK"\)\s*document\.form_wifi_setting\.S_SecurityMode3\.options\.selectedIndex= 3;)',
            rb'\1\r\nelse if(/^WPA3/.test(g_auth))document.form_wifi_setting.S_SecurityMode3.value=g_auth;', 1, a)
    a = sub(rb'(else if \(g_encry == "AES"\)\s*document\.form_wifi_setting\.S_EncryptionType3\.options\.selectedIndex= )1;',
            rb'\1/^WPA3/.test(g_auth)?0:1;', 1, a)
    trim = lambda t: re.sub(rb'[ \t]+(?=\r?\n)|(?<=\n)[ \t]+', b'', t)
    a = trim(a)
    assert len(a) <= ins2 - ins1, ('no room before MAC', len(a) - (ins2 - ins1))
    out = head + a + b' ' * (ins2 - ins1 - len(a)) + trim(b)
    assert len(out) <= n, ('quick page too long', len(out) - n)
    assert out[ins2:ins2+11] == b'<td></td>\r\n'
    return out + b' ' * (n - len(out))
z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); p3 = z.decompress(new[AT3:AT3+400000], max_length=4000000)
assert z.eof
slot3 = len(new[AT3:AT3+400000]) - len(z.unused_data)
e3 = redir(quick(p3), 'fast.html')
pr = new[AT3]; ds3 = struct.unpack('<I', new[AT3+1:AT3+5])[0]
c3 = bytearray(lzma.compress(e3, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': ds3, 'lc': pr % 9, 'lp': pr // 9 % 5, 'pb': pr // 45}]))
c3[5:13] = struct.pack('<Q', len(e3))
assert bytes(c3[:5]) == new[AT3:AT3+5] and len(c3) <= slot3, ('quick page does not fit', len(c3) - slot3)
new = new[:AT3] + bytes(c3) + bytes(slot3 - len(c3)) + new[AT3+slot3:]
open('quick_new.html', 'wb').write(e3)
print('quick page spare bytes', slot3 - len(c3), 'slot', slot3)
# Room for the bigger flash code: blank comments in the other web pages (no byte moves),
# recompress each into its own slot and leave zeros, which the outer compression drops.
def blank(m): return re.sub(rb'[^\r\n]', b' ', m[0])
saved = count = zh_n = 0
ZH = {0x1f2c68, 0x1f33ef, 0x1f44b6, 0x1f562b, 0x1f7327, 0x1f7a64, 0x1f9818, 0x1faa2d, 0x1fb59b, 0x1fc479, 0x1fde10, 0x1ff1fe, 0x1ff721, 0x2002a1}
# Stock test and frame pages the single-page UI never loads (checked 2026-12-16 against the page names in w610.js / extras.js / disc.js): blanked the same way.
# Kept on purpose: app_config, sta_config, management, ephy_config, ap, site_survey*, restart, load_factory, httpd_client, do_cmd*, fast, update_firmware, uboot, set_lang_*.
BL = {0x200a7f, 0x200b07, 0x200b90, 0x20d656, 0x212e14, 0x20be98, 0x209278, 0x2124e5, 0x20ceb1, 0x214b85, 0x2141e1, 0x21530d, 0x2157b3, 0x20dac6, 0x211fce, 0x21210e}
bl_n = 0
redir_n = 0
REDIR = b"<script>location.replace('/')</script>"
NOREDIR = {UT}
pages = [(UT, uslot)]
for m in list(re.finditer(rb'\x5d\x00\x00', new)):
    o = m.start()
    if o in (at, AT2, AT3, UT): continue
    try:
        z = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE); p = z.decompress(new[o:o+400000], max_length=4000000)
    except lzma.LZMAError: continue
    if not z.eof or len(p) < 40 or b'<' not in p: continue
    size = len(new[o:o+400000]) - len(z.unused_data)
    if o in ZH or o in BL:          # Chinese page set (not used by the English UI): blank to spaces, the outer compression drops it
        e = b' ' * len(p)
        pr = new[o]; d_ = struct.unpack('<I', new[o+1:o+5])[0]
        c_ = bytearray(lzma.compress(e, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': d_, 'lc': pr % 9, 'lp': pr // 9 % 5, 'pb': pr // 45}]))
        if new[o+5:o+13] != b'\xff' * 8: c_[5:13] = struct.pack('<Q', len(e))
        assert bytes(c_[:5]) == new[o:o+5] and len(c_) < size
        new = new[:o] + bytes(c_) + bytes(size - len(c_)) + new[o+size:]
        saved += size - len(c_); count += 1; zh_n += o in ZH; bl_n += o in BL; pages.append((o, size))
        continue
    e = p
    if o not in NOREDIR:     # browser opens a stock page -> back to the UI (a script is not run for a fetch/curl); same length, so no offset moves
        k = re.search(rb'<link[^>]*>', e)
        if k and k.end() - k.start() >= len(REDIR):
            e = e[:k.start()] + REDIR.ljust(k.end() - k.start()) + e[k.end():]; redir_n += 1; print('redirect in page', hex(o), e[:50])
    e = re.sub(rb'<!--(?:(?!-->|<script|</script|function|var |slanV).)*-->', blank, e, flags=re.S)
    e = re.sub(rb'/\*(?:(?!\*/|slanV).)*\*/', blank, e, flags=re.S)
    e = re.sub(rb'(?m)^([ \t]*)//((?:(?!\*/|/\*|<|-->|slanV)[^\r\n])*)(?=\r?$)', lambda m: m[1] + b' ' * (len(m[2]) + 2), e)
    if e == p: continue
    pr = new[o]; d_ = struct.unpack('<I', new[o+1:o+5])[0]
    c_ = bytearray(lzma.compress(e, format=lzma.FORMAT_ALONE, filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME, 'dict_size': d_, 'lc': pr % 9, 'lp': pr // 9 % 5, 'pb': pr // 45}]))
    head = new[o+5:o+13]
    if head != b'\xff' * 8: c_[5:13] = struct.pack('<Q', len(e))
    if bytes(c_[:5]) != new[o:o+5] or len(c_) >= size: continue
    assert len(e) == len(p) and lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(bytes(c_)) == e
    new = new[:o] + bytes(c_) + bytes(size - len(c_)) + new[o+size:]
    saved += size - len(c_); count += 1
    pages.append((o, size))
print('pages with redirect', redir_n)
print('other pages blanked', count, 'saved', saved, 'Chinese pages blanked', zh_n, 'test/frame pages blanked', bl_n)
assert zh_n == len(ZH)
exec(open('../tools/build/ui_slot.py').read())          # single-page web UI
assert len(new) == len(old)
# RAM area (image task 6): pad the unpacked image over the stock BSS (zeros; start-up clears it anyway) up to RAM_BASE,
# put ram.bin there and move the heap base (stock 0x802cd6e0, heap end 0x805d6000 stays) above it.
# The unpacker writes its output from 0x80000400 up; its stack grows down from 0x80500000.
RAM_BASE, RAM_RES, BSS_END = 0x802cd700, 0x20000, 0x802cd6e0
ram = open('ram.bin', 'rb').read()
assert len(ram) <= RAM_RES and ram[:4] == b'RAM1', 'RAM area'
assert len(new) == 0x8023ea00 - LOAD
new = new.ljust(RAM_BASE - LOAD, b'\0') + ram.ljust(RAM_RES, b'\0')
assert LOAD + len(new) <= 0x80400000, 'unpacked image reaches the unpacker'
def put_lo(va, was, now):
    global new
    o = va - LOAD
    assert new[o:o+4] == struct.pack('<I', was), ('unexpected word at', hex(va))
    new = new[:o] + struct.pack('<I', now) + new[o+4:]
HEAP = RAM_BASE + RAM_RES
put_lo(0x801a3784, 0x3c05802d, 0x3c050000 | ((HEAP + 0x8000) >> 16))   # lui   a1, heap base
put_lo(0x801a378c, 0x24a5d6e0, 0x24a50000 | (HEAP & 0xffff))           # addiu a1
flt = [{'id': lzma.FILTER_LZMA1, 'preset': 9, 'dict_size': 1 << 23, 'lc': 3, 'lp': 0, 'pb': 2}]
c = bytearray(lzma.compress(new, format=lzma.FORMAT_ALONE, filters=flt))
c[5:13] = struct.pack('<Q', len(new))
assert bytes(c[:5]) == body[STUB:STUB+5]
assert lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(bytes(c)) == new
body = body[:STUB] + bytes(c)
# code that stays in flash
AT = 0xC8800 - 64
MB = 0x4800                      # Modbus block: the bytes just before the flash code (modbus.ld)
mb = open('modbus.bin', 'rb').read()
assert len(mb) <= MB and mb[:4] == b'SUBM', 'modbus block'
print('image', len(body), 'limit', AT - MB - UI_RES)
assert len(body) <= AT - MB - UI_RES, 'compressed image reaches the UI in flash'
print('free before the UI in flash', AT - MB - UI_RES - len(body))
body = body.ljust(AT - MB - UI_RES, b'\xff') + ui_blob.ljust(UI_RES, b'\xff') + mb.ljust(MB, b'\xff') + open('flash.bin', 'rb').read()
assert 64 + len(body) <= REGION
exec(open('../tools/build/loader.py').read().split("if __name__")[0])   # unpacker limits -> image end
body = patch(body)
assert simulate(body) == new, 'unpacker simulation'
hdr[12:16] = struct.pack('>I', len(body)); hdr[24:28] = struct.pack('>I', zlib.crc32(body))
hdr[4:8] = bytes(4); hdr[4:8] = struct.pack('>I', zlib.crc32(hdr))
img = bytes(hdr) + body
full[BASE:BASE+REGION] = img + b'\xff' * (REGION - len(img))
open('pages.txt', 'w').write(''.join(f'{o} {n}\n' for o, n in pages))
open('new_join.bin', 'wb').write(full)
print('code', len(code), 'of', END - START, 'bytes; image', len(img), 'of', REGION)
