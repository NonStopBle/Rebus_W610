import socket,time,struct,sys
img=open('/home/thinkpad/proj/Intern/USR/reverse/build/task7_upload_join.img','rb').read(64)
want={0xBC050000+o:struct.unpack('<I',img[o:o+4])[0] for o in (4,0xC,0x18)}
want.update({0x802CD700:0x314D4152,0x802CD704:0x802CD700,0x802CD708:0x20000,0x802CD70C:0x802ED700})
s=socket.create_connection(('192.168.2.100',23),5); s.setblocking(False)
def rd():
    b=b''
    try:
        while True: b+=s.recv(4096)
    except BlockingIOError: pass
    return b.decode(errors='replace')
time.sleep(1); rd()
for l in ('admin','admin'): s.sendall(l.encode()+b'\r\n'); time.sleep(0.8)
rd(); bad=0
for a,w in want.items():
    s.sendall(f'reg r {a:X}\r\n'.encode()); time.sleep(0.8)
    v=[x for x in rd().splitlines() if 'Address' in x]
    ok=bool(v) and v[0].strip().lower().endswith(hex(w)); bad+=not ok
    print(hex(a), v, 'want', hex(w), 'OK' if ok else 'MISMATCH')
print('ALL OK' if not bad else f'{bad} MISMATCH')
