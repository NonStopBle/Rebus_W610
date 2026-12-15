"""Connect to the W610 TCP server (port 8899) and decode the USR packets it sends.
usage: usr_rx.py [host] [seconds]. Layout: '#' 'f' len16, per job: type byte + little-endian value,
flip byte, CRC16 (little-endian, over everything before it), CR LF."""
import socket, struct, sys, time
TYPES = ['int8', 'int16', 'int32', 'int64', 'uint8', 'uint16', 'uint32', 'uint64', 'float16', 'float32', 'float64']
SIZE = [1, 2, 4, 8, 1, 2, 4, 8, 2, 4, 8]
def crc(b):
    c = 0xffff
    for x in b:
        c ^= x
        for _ in range(8): c = c >> 1 ^ 0xa001 if c & 1 else c >> 1
    return c
def decode(p):
    """-> (list of (type, value), flip) or None if the packet is bad"""
    if len(p) < 9 or p[:2] != b'#f' or p[-2:] != b'\r\n' or crc(p[:-2]) != 0: return None
    n = p[2] | p[3] << 8
    if len(p) != 4 + n + 5: return None
    out, i = [], 4
    while i < 4 + n:
        t = p[i]
        if t > 10 or i + 1 + SIZE[t] > 4 + n: return None
        v = p[i + 1:i + 1 + SIZE[t]]; i += 1 + SIZE[t]
        out.append((TYPES[t], struct.unpack('<' + {'int8': 'b', 'int16': 'h', 'int32': 'i', 'int64': 'q', 'uint8': 'B', 'uint16': 'H', 'uint32': 'I', 'uint64': 'Q', 'float32': 'f', 'float64': 'd', 'float16': 'e'}[TYPES[t]], v)[0]))
    return out, p[4 + n]
def packets(stream):
    buf = b''
    for d in stream:
        buf += d
        while True:
            i = buf.find(b'#f')
            if i < 0 or len(buf) < i + 4: buf = buf[max(i, 0):] if i >= 0 else buf[-1:]; break
            end = i + 4 + (buf[i + 2] | buf[i + 3] << 8) + 5
            if len(buf) < end: buf = buf[i:]; break
            yield buf[i:end]; buf = buf[end:]
if __name__ == '__main__':
    host = sys.argv[1] if len(sys.argv) > 1 else '192.168.2.100'; secs = float(sys.argv[2]) if len(sys.argv) > 2 else 10
    s = socket.create_connection((host, 8899), 5); s.settimeout(1); end = time.time() + secs
    def chunks():
        while time.time() < end:
            try: d = s.recv(4096)
            except socket.timeout: continue
            if not d: return
            yield d
    good = bad = 0
    for p in packets(chunks()):
        r = decode(p)
        if r: good += 1; print(time.strftime('%H:%M:%S.') + '%03d' % (time.time() % 1 * 1000), 'flip', r[1], r[0], flush=True)
        else: bad += 1; print('BAD packet', p.hex(' '), flush=True)
    print('packets ok', good, 'bad', bad)
