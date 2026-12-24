"""Virtual Wi-Fi router for the W610 VM: beacons, WPA2-PSK / WPA3-SAE login, 4-way handshake, AES-CCMP data.

It is a real 802.11 access point in software; only the radio waves are replaced by a socket. Frames on that socket are
what would be on air (encrypted, without FCS). Data goes to QEMU's NAT network over a second socket.
Not included: 802.11n rates, WMM, Block Ack, power save, SAE H2E and anti-clogging.
usage (started by run.py): router.py AIR_SOCKET NET_SOCKET SSID PASSWORD wpa2|wpa3|mixed CHANNEL [RSSI]
"""
import hashlib, hmac, os, secrets, select, socket, struct, sys, time
from cryptography.hazmat.primitives.ciphers.aead import AESCCM
from cryptography.hazmat.primitives.cmac import CMAC
from cryptography.hazmat.primitives.ciphers.algorithms import AES
from cryptography.hazmat.primitives.keywrap import aes_key_wrap

BSSID = bytes.fromhex('0213ef610001')
BCAST = b'\xff' * 6
OUI = b'\x00\x0f\xac'

def log(*a): print(*a, flush=True)
def mac(b): return ':'.join(f'{x:02x}' for x in b)
def hs256(k, d): return hmac.new(k, d, hashlib.sha256).digest()
def kdf(k, label, ctx, bits):
    out = b''
    for i in range(1, (bits + 255) // 256 + 1): out += hs256(k, struct.pack('<H', i) + label + ctx + struct.pack('<H', bits))
    return out[:bits // 8]
def prf_sha1(k, label, data, n):
    return b''.join(hmac.new(k, label + b'\0' + data + bytes([i]), hashlib.sha1).digest() for i in range(n // 20 + 1))[:n]
def cmac(k, d): c = CMAC(AES(k)); c.update(d); return c.finalize()

# ---- NIST P-256 (group 19)
P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff
B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b
N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551
def add(a, b):
    if a is None: return b
    if b is None: return a
    if a[0] == b[0]:
        if (a[1] + b[1]) % P == 0: return None
        m = (3 * a[0] * a[0] - 3) * pow(2 * a[1], -1, P)
    else: m = (b[1] - a[1]) * pow(b[0] - a[0], -1, P)
    x = (m * m - a[0] - b[0]) % P
    return x, (m * (a[0] - x) - a[1]) % P
def mul(k, a):
    r = None
    while k:
        if k & 1: r = add(r, a)
        a = add(a, a); k >>= 1
    return r
def on_curve(x, y): return x < P and y < P and (y * y - (x ** 3 - 3 * x + B)) % P == 0

class Sae:
    """802.11 clause 12.4, hunting and pecking."""
    def __init__(self, password, sta):
        hi, lo = max(BSSID, sta), min(BSSID, sta)
        for c in range(1, 256):
            seed = hs256(hi + lo, password + bytes([c]))
            x = int.from_bytes(kdf(seed, b'SAE Hunting and Pecking', P.to_bytes(32, 'big'), 256), 'big')
            if x >= P: continue
            y2 = (x ** 3 - 3 * x + B) % P; y = pow(y2, (P + 1) // 4, P)
            if y * y % P == y2: break
        self.pwe = (x, y if (y & 1) == (seed[-1] & 1) else P - y)
        self.r, m = secrets.randbelow(N - 2) + 2, secrets.randbelow(N - 2) + 2
        self.scalar = (self.r + m) % N
        e = mul(m, self.pwe); self.elem = (e[0], P - e[1])
    @staticmethod
    def pack(s, e): return s.to_bytes(32, 'big') + e[0].to_bytes(32, 'big') + e[1].to_bytes(32, 'big')
    def commit(self): return struct.pack('<H', 19) + self.pack(self.scalar, self.elem)
    def peer(self, d):
        s, x, y = (int.from_bytes(d[i:i + 32], 'big') for i in (0, 32, 64))
        if not 1 < s < N or not on_curve(x, y): return False
        k = mul(self.r, add(mul(s, self.pwe), (x, y)))
        if k is None: return False
        self.ps, self.pe = s, (x, y)
        ctx = ((self.scalar + s) % N).to_bytes(32, 'big')
        keys = kdf(hs256(bytes(32), k[0].to_bytes(32, 'big')), b'SAE KCK and PMK', ctx, 512)
        self.kck, self.pmk = keys[:32], keys[32:]
        return True
    def confirm(self, n=1):
        c = struct.pack('<H', n)
        return c + hs256(self.kck, c + self.pack(self.scalar, self.elem) + self.pack(self.ps, self.pe))
    def check(self, d):
        return hmac.compare_digest(d[2:34], hs256(self.kck, d[:2] + self.pack(self.ps, self.pe) + self.pack(self.scalar, self.elem)))

def ccmp(key, pn, hdr, body, encrypt, keyid=0):
    """CCMP for one frame. hdr = MAC header with the Protected bit set. Returns body with/without the 8 byte header + MIC."""
    fc0, fc1, qos = hdr[0], hdr[1], hdr[24:26] if hdr[0] & 0x8c == 0x88 else b''
    mgmt = (fc0 >> 2 & 3) == 0
    aad = bytes([fc0 if mgmt else fc0 & 0x8f, fc1 & 0xc7 | 0x40]) + hdr[4:22] + bytes([hdr[22] & 15, 0])
    if qos: aad += bytes([qos[0] & 15, 0])
    p = pn.to_bytes(6, 'big')
    nonce = bytes([0x10 if mgmt else (qos[0] & 15 if qos else 0)]) + hdr[10:16] + p
    a = AESCCM(key, tag_length=8)
    if encrypt: return bytes([p[5], p[4], 0, 0x20 | keyid << 6, p[3], p[2], p[1], p[0]]) + a.encrypt(nonce, body, aad)
    return a.decrypt(nonce, body[8:], aad)

class Station:
    def __init__(self, a): self.a, self.state, self.sae, self.ptk, self.akm, self.pmk, self.keyed = a, 'new', None, None, 2, None, False; self.tx = 0; self.rx = -1; self.replay = 0; self.retry = None

class Router:
    def __init__(self, air, net, ssid, pw, sec, chan, rssi):
        self.air, self.net, self.ssid, self.pw, self.sec, self.chan, self.rssi = air, net, ssid.encode(), pw.encode(), sec, chan, rssi
        self.psk = hashlib.pbkdf2_hmac('sha1', self.pw, self.ssid, 4096, 32)
        self.seq, self.sta, self.t0 = 0, {}, time.time()
        self.gtk, self.igtk, self.gpn = os.urandom(16), os.urandom(16), 0
        akms = {'wpa2': [2], 'wpa3': [8], 'mixed': [2, 8]}[sec]
        caps = {'wpa2': 0, 'wpa3': 0xc0, 'mixed': 0x80}[sec]
        r = b'\x01\x00' + OUI + b'\x04\x01\x00' + OUI + b'\x04' + struct.pack('<H', len(akms)) + b''.join(OUI + bytes([k]) for k in akms) + struct.pack('<H', caps)
        if caps: r += b'\x00\x00' + OUI + b'\x06'
        self.rsn = bytes([48, len(r)]) + r

    # -- frames
    def send(self, f):
        self.air.sendall(struct.pack('<HBB', len(f) + 2, self.chan, self.rssi) + f)
    def hdr(self, fc0, fc1, a1, a2=BSSID, a3=BSSID):
        self.seq = (self.seq + 1) & 0xfff
        return bytes([fc0, fc1]) + b'\0\0' + a1 + a2 + a3 + struct.pack('<H', self.seq << 4)
    def mgmt(self, sub, to, body):
        s = self.sta.get(to)
        if sub in (0xa0, 0xc0, 0xd0) and s and s.keyed and s.akm == 8:      # protected management frames
            h = self.hdr(sub, 0x40, to); s.tx += 1
            self.send(h + ccmp(s.ptk[32:48], s.tx, h, body, True)); return
        self.send(self.hdr(sub, 0, to) + body)
    def caps_ies(self, beacon):
        b = struct.pack('<QHH', int((time.time() - self.t0) * 1e6), 100, 0x0411) + bytes([0, len(self.ssid)]) + self.ssid
        b += bytes.fromhex('010882848b960c121824') + bytes([3, 1, self.chan])
        if beacon: b += bytes.fromhex('050400010000')
        return b + bytes.fromhex('2a0100') + bytes.fromhex('32043048606c') + self.rsn
    def data(self, s, da, sa, payload):
        """payload starts with the LLC header"""
        if da[0] & 1:
            h = self.hdr(8, 0x42, da, a3=sa); self.gpn += 1
            self.send(h + ccmp(self.gtk, self.gpn, h, payload, True, 1))
        elif s.keyed:
            h = self.hdr(8, 0x42, da, a3=sa); s.tx += 1
            self.send(h + ccmp(s.ptk[32:48], s.tx, h, payload, True))
        else: self.send(self.hdr(8, 2, da, a3=sa) + payload)

    # -- 4-way handshake
    def eapol(self, s, info, nonce=bytes(32), data=b''):
        ver = 0 if s.akm == 8 else 2
        s.replay += 1
        if info & 0x1000:
            if len(data) % 8 or len(data) < 16: data += b'\xdd'; data += bytes(-len(data) % 8)
            data = aes_key_wrap(s.ptk[16:32], data)
        k = struct.pack('>BHHQ', 2, info | ver, 16, s.replay) + nonce + bytes(16 + 8 + 8)
        f = b'\x02\x03' + struct.pack('>H', len(k) + 16 + 2 + len(data)) + k
        tail = struct.pack('>H', len(data)) + data
        mic = self.mic(s, f + bytes(16) + tail) if info & 0x100 else bytes(16)
        self.data(s, s.a, BSSID, b'\xaa\xaa\x03\0\0\0\x88\x8e' + f + mic + tail)
    def mic(self, s, f):
        return cmac(s.ptk[:16], f) if s.akm == 8 else hmac.new(s.ptk[:16], f, hashlib.sha1).digest()[:16]
    def msg1(self, s):
        s.anonce = os.urandom(32); s.state = '4way1'; s.keyed = False; s.ptk = None
        self.eapol(s, 0x88, s.anonce); s.retry = [time.time() + 1, 4, lambda: self.eapol(s, 0x88, s.anonce)]
    def msg3(self, s):
        kde = self.rsn + b'\xdd\x16' + OUI + b'\x01\x01\x00' + self.gtk
        if s.akm == 8: kde += b'\xdd\x1c' + OUI + b'\x09\x04\x00' + bytes(6) + self.igtk
        self.eapol(s, 0x13c8, s.anonce, kde)
    def eapol_rx(self, s, f):
        if len(f) < 99 or f[1] != 3: return
        info, nonce, mic = struct.unpack('>H', f[5:7])[0], f[17:49], f[81:97]
        if s.state == '4way1' and not info & 0x200:
            d = min(BSSID, s.a) + max(BSSID, s.a) + min(s.anonce, nonce) + max(s.anonce, nonce)
            s.ptk = kdf(s.pmk, b'Pairwise key expansion', d, 384) if s.akm == 8 else prf_sha1(s.pmk, b'Pairwise key expansion', d, 48)
            if self.mic(s, f[:81] + bytes(16) + f[97:]) != mic:
                log(f'{mac(s.a)}: 4-way message 2 has a wrong MIC: wrong password'); s.ptk = None; return
            s.state = '4way3'; self.msg3(s); s.retry = [time.time() + 1, 4, lambda: self.msg3(s)]
        elif s.state == '4way3' and info & 0x200 and s.ptk and self.mic(s, f[:81] + bytes(16) + f[97:]) == mic:
            s.state, s.keyed, s.retry, s.tx, s.rx = 'up', True, None, 0, -1
            log(f'{mac(s.a)}: connected, {"WPA3 (SAE)" if s.akm == 8 else "WPA2"}, AES-CCMP')

    # -- receive
    def frame(self, chan, f):
        if chan != self.chan or len(f) < 24: return
        t, sub, a1, a2 = f[0] >> 2 & 3, f[0] & 0xfc, f[4:10], f[10:16]
        if a1 != BSSID and a1 != BCAST: return
        if t == 0: self.mgmt_rx(sub, a2, f)
        elif t == 2: self.data_rx(a2, f)
    def mgmt_rx(self, sub, a2, f):
        b = f[24:]
        if sub == 0x40:
            n = b[1] if len(b) > 1 and b[0] == 0 else 0
            if n == 0 or b[2:2 + n] == self.ssid: self.mgmt(0x50, a2, self.caps_ies(False))
            return
        if f[4:10] != BSSID: return
        s = self.sta.setdefault(a2, Station(a2))
        if f[1] & 0x40:
            if not s.keyed: return
            try: b = ccmp(s.ptk[32:48], int.from_bytes(bytes([b[7], b[6], b[5], b[4], b[1], b[0]]), 'big'), f[:24], b, False)
            except Exception: log(f'{mac(a2)}: protected management frame with a bad MIC'); return
        elif sub in (0xa0, 0xc0) and s.keyed and s.akm == 8: log(f'{mac(a2)}: unprotected deauth ignored (PMF)'); return
        if sub == 0xb0 and len(b) >= 6:
            alg, seq, st = struct.unpack('<HHH', b[:6])
            if alg == 0 and seq == 1:
                self.sta[a2] = s = Station(a2)
                ok = self.sec != 'wpa3'
                log(f'{mac(a2)}: open login (WPA2 path){"" if ok else ": refused, this router is WPA3 only"}')
                s.state, s.akm, s.pmk = 'auth', 2, self.psk
                self.mgmt(0xb0, a2, struct.pack('<HHH', 0, 2, 0 if ok else 13))
            elif alg == 3 and self.sec == 'wpa2': self.mgmt(0xb0, a2, struct.pack('<HHH', 3, seq, 13)); log(f'{mac(a2)}: SAE refused, this router is WPA2 only')
            elif alg == 3 and seq == 1:
                if st or len(b) < 104 or b[6:8] != b'\x13\0': self.mgmt(0xb0, a2, struct.pack('<HHH', 3, 1, 77)); return
                self.sta[a2] = s = Station(a2); s.sae = Sae(self.pw, a2)
                if not s.sae.peer(b[8:104]): log(f'{mac(a2)}: bad SAE commit'); return
                log(f'{mac(a2)}: SAE commit')
                self.mgmt(0xb0, a2, struct.pack('<HHH', 3, 1, 0) + s.sae.commit())
            elif alg == 3 and seq == 2 and s.sae:
                if not s.sae.check(b[6:40]): log(f'{mac(a2)}: SAE confirm is wrong: wrong password'); self.mgmt(0xb0, a2, struct.pack('<HHH', 3, 2, 15)); return
                log(f'{mac(a2)}: SAE confirm OK')
                s.state, s.akm, s.pmk = 'auth', 8, s.sae.pmk
                self.mgmt(0xb0, a2, struct.pack('<HHH', 3, 2, 0) + s.sae.confirm())
        elif sub in (0x00, 0x20):
            if s.state == 'new': self.mgmt(0xc0, a2, struct.pack('<H', 6)); return
            s.state = 'assoc'
            log(f'{mac(a2)}: associated')
            self.mgmt(sub + 0x10, a2, struct.pack('<HHH', 0x0411, 0, 0xc001) + bytes.fromhex('010882848b960c12182432043048606c'))
            s.retry = [time.time() + 0.05, 1, lambda: self.msg1(s)]
        elif sub in (0xa0, 0xc0):
            log(f'{mac(a2)}: left (reason {struct.unpack("<H", b[:2])[0] if len(b) > 1 else "?"})'); self.sta.pop(a2, None)
        elif sub == 0xd0 and len(b) >= 4 and b[0] == 8 and b[1] == 0: self.mgmt(0xd0, a2, b'\x08\x01' + b[2:4])     # SA Query
        elif sub == 0xd0 and len(b) >= 9 and b[0] == 3 and b[1] == 0: self.mgmt(0xd0, a2, b'\x03\x01' + b[2:3] + struct.pack('<H', 37) + b[3:7])  # no Block Ack
    def data_rx(self, a2, f):
        s = self.sta.get(a2)
        if not s or f[1] & 3 != 1: return
        if f[0] & 0x40: return                                              # null frame: nothing inside
        hl = 26 if f[0] & 0x80 else 24
        b = f[hl:]
        if f[1] & 0x40:
            if not s.ptk or len(b) < 16: return
            pn = int.from_bytes(bytes([b[7], b[6], b[5], b[4], b[1], b[0]]), 'big')
            try: b = ccmp(s.ptk[32:48], pn, f[:hl], b, False)
            except Exception: log(f'{mac(a2)}: data frame with a bad MIC'); return
        elif s.keyed and b[6:8] != b'\x88\x8e': log(f'{mac(a2)}: unencrypted data dropped'); return
        if b[:6] != b'\xaa\xaa\x03\0\0\0': return
        if b[6:8] == b'\x88\x8e': self.eapol_rx(s, b[8:]); return
        if not s.keyed: return
        self.net_tx(f[16:22] + a2 + b[6:])
    def net_tx(self, e):
        if self.net: self.net.sendall(struct.pack('>I', len(e)) + e)
    def net_rx(self, e):
        da, sa, p = e[:6], e[6:12], b'\xaa\xaa\x03\0\0\0' + e[12:]
        up = [s for s in self.sta.values() if s.keyed]
        if da[0] & 1:
            if up and sa not in self.sta: self.data(None, da, sa, p)
        else:
            for s in up:
                if s.a == da: self.data(s, da, sa, p)

    def run(self):
        ab = nb = b''; next_beacon = 0
        while True:
            r = select.select([self.air] + ([self.net] if self.net else []), [], [], 0.02)[0]
            if self.air in r:
                d = self.air.recv(65536)
                if not d: return
                ab += d
                while len(ab) >= 2 and len(ab) >= 2 + (n := struct.unpack('<H', ab[:2])[0]):
                    m, ab = ab[2:2 + n], ab[2 + n:]; self.frame(m[0], m[2:])
            if self.net in r:
                d = self.net.recv(65536)
                if not d: return
                nb += d
                while len(nb) >= 4 and len(nb) >= 4 + (n := struct.unpack('>I', nb[:4])[0]):
                    self.net_rx(nb[4:4 + n]); nb = nb[4 + n:]
            now = time.time()
            if now >= next_beacon:
                self.send(self.hdr(0x80, 0, BCAST) + self.caps_ies(True)); next_beacon = now + 0.1024
            for s in list(self.sta.values()):
                if s.retry and now >= s.retry[0]:
                    fn = s.retry[2]; s.retry[1] -= 1; s.retry[0] = now + 1
                    if s.retry[1] < 1: s.retry = None
                    fn()

def main():
    air, net, ssid, pw, sec, ch = sys.argv[1:7]
    s = []
    for p in (air, net):
        c = socket.socket(socket.AF_UNIX); c.connect(p); s.append(c)
    log(f'router "{ssid}" on channel {ch}, {sec}')
    Router(s[0], s[1], ssid, pw, sec, int(ch), int(sys.argv[7]) if len(sys.argv) > 7 else 40).run()
if __name__ == '__main__': main()
