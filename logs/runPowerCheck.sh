L=/home/thinkpad/proj/Intern/USR/reverse/logs/powercycle_task4.log
echo "$(date +%T) waiting for board to go down (power off now)" | tee $L
while ping -c1 -W1 192.168.2.100 >/dev/null; do sleep 0.5; done
echo "$(date +%T) down" | tee -a $L
until ping -c1 -W1 192.168.2.100 >/dev/null; do sleep 0.5; done
echo "$(date +%T) ping back" | tee -a $L
sleep 8
ping -c5 192.168.2.100 | tail -2 | tee -a $L
python3 - <<'P' | tee -a $L
import socket,time
s=socket.create_connection(('192.168.2.100',23),5); s.setblocking(False)
def rd():
    b=b''
    try:
        while True: b+=s.recv(4096)
    except BlockingIOError: pass
    return b.decode(errors='replace')
time.sleep(1); rd()
for l in ('admin','admin'): s.sendall(l.encode()+b'\r\n'); time.sleep(0.8)
rd()
want={0x4:0x249e2ed0,0xC:0xd4de0c00,0x18:0xa4f38f65}
for o,w in want.items():
    s.sendall(f'reg r {0xBC050000+o:X}\r\n'.encode()); time.sleep(0.8)
    v=[x for x in rd().splitlines() if 'Address' in x]
    print(hex(o), v, 'OK' if v and v[0].endswith(hex(w)) else 'MISMATCH')
P
echo "$(date +%T) done" | tee -a $L
sleep 86400
