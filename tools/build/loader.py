"""The stock image's own unpacker (first 9280 bytes of the uImage data), and how we move its limits.

U-Boot copies the uImage data to 0x80500000 and jumps there. That unpacker LZMA-decodes the stream at
0x80502440 into 0x80000400. The stock unpacker has the stock stream end built in:
  input end   0x805c93cf  (lui/addiu at 0x80500238/0x80500244; stock stream ends exactly there)
  own BSS     0x805c93d0..0x805c93d8, cleared first, then holds the work pointer and work end
  work area   0x805ca3e0 + 64 KB (LZMA state, bump-allocated through the word at 0x805c93d0)
A stream that runs past 0x805c93cf is cut off and 8 of its bytes are overwritten: the early boot loops
(upload_modbus, upload_pad, step2, split s2). patch() moves all three to just after the image's real
end, so the only size limit left is the web upload limit (0xce000). simulate() replays what the
unpacker does to the bytes in RAM and decodes the result.
"""
import lzma, struct

RAM, STUB = 0x80500000, 9280
STOCK_BSS = 0x805c93d0
WORK = 0x1010                    # work area starts this far after the BSS (stock 0x805ca3e0)

# (offset of the instruction, register value it builds, part): 'hi' = lui, 'lo' = 16-bit low half
# (addiu / lw / sw offset). Values are relative to BSS (b) or the input end (e).
SITES = [
    (0x078, 'b', 0, 'hi'), (0x07c, 'b', 0, 'lo'),        # BSS clear start
    (0x080, 'b', 8, 'hi'), (0x084, 'b', 8, 'lo'),        # BSS clear end
    (0x0b0, 'b', WORK, 'hi'), (0x0b4, 'b', WORK, 'lo'),  # work area base (argument of 0x8050020c)
    (0x138, 'b', 0, 'hi'), (0x13c, 'b', 0, 'lo'), (0x154, 'b', 0, 'lo'),   # bump allocator pointer
    (0x238, 'e', 0, 'hi'), (0x244, 'e', 0, 'lo'),        # input end
    (0x250, 'b', 4, 'hi'), (0x264, 'b', 4, 'lo'),        # store work end
    (0x254, 'b', 0, 'hi'), (0x25c, 'b', 0, 'lo'),        # store work base
]
STOCK = {'b': STOCK_BSS, 'e': STOCK_BSS - 1}

def _hi(v): return ((v + 0x8000) >> 16) & 0xffff
def _lo(v): return v & 0xffff

def read_limits(body):
    """(input end, BSS) as the unpacker in this uImage data will use them."""
    w = lambda o: struct.unpack('<I', body[o:o+4])[0]
    get = lambda h, l: ((w(h) & 0xffff) << 16) + struct.unpack('<h', body[l:l+2])[0]
    return get(0x238, 0x244) & 0xffffffff, get(0x078, 0x07c) & 0xffffffff

def check_stock(body):
    for off, k, add, part in SITES:
        v = STOCK[k] + add
        assert struct.unpack('<I', body[off:off+4])[0] & 0xffff == (_hi(v) if part == 'hi' else _lo(v)), \
            ('unpacker is not the stock one', hex(RAM + off))

def patch(body):
    """Point the unpacker's input end, BSS and work area at the end of this uImage data."""
    body = bytearray(body)
    check_stock(body)
    bss = (RAM + len(body) + 15) & ~15
    val = {'b': bss, 'e': bss - 1}
    for off, k, add, part in SITES:
        v = val[k] + add
        ins = struct.unpack('<I', body[off:off+4])[0]
        body[off:off+4] = struct.pack('<I', (ins & 0xffff0000) | (_hi(v) if part == 'hi' else _lo(v)))
    assert read_limits(body) == (bss - 1, bss)
    return bytes(body)

def simulate(body):
    """Decode the stream the way the unpacker sees it; returns the unpacked bytes or raises."""
    end, bss = read_limits(body)
    ram = bytearray(body) + b'\xff' * max(0, bss + WORK + 0x10000 - RAM - len(body))
    ram[bss - RAM:bss - RAM + 8] = struct.pack('<II', bss + WORK, bss + WORK + 0x10000)
    ram[bss + WORK - RAM:bss + WORK + 0x10000 - RAM] = b'\xa5' * 0x10000   # LZMA state overwrites this
    stream = bytes(ram[STUB:end + 1 - RAM])
    n = struct.unpack('<Q', stream[5:13])[0]
    out = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(stream, max_length=n)
    assert len(out) == n, ('stream cut off by the unpacker limit', len(out), n)
    return out

if __name__ == '__main__':      # python3 loader.py some.img [patched.img]: check, optionally patch
    import sys, zlib
    img = open(sys.argv[1], 'rb').read()
    hdr, body = bytearray(img[:64]), img[64:]
    ref = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(body[STUB:])
    try: print('as is:   ', 'OK' if simulate(body) == ref else 'WRONG BYTES')
    except Exception as e: print('as is:    FAILS', e)
    if len(sys.argv) > 2:
        body = patch(body)
        assert simulate(body) == ref
        hdr[24:28] = struct.pack('>I', zlib.crc32(body)); hdr[4:8] = bytes(4)
        hdr[4:8] = struct.pack('>I', zlib.crc32(hdr))
        open(sys.argv[2], 'wb').write(bytes(hdr) + body)
        print('patched: OK, limits', [hex(x) for x in read_limits(body)], '->', sys.argv[2])
