"""Cut the uImage out of new_join.bin into upload_join.img (web upload) and check it."""
import lzma, struct, zlib
def uimage(f):
    d = open(f, 'rb').read()
    n = struct.unpack('>I', d[0x5000c:0x50010])[0]
    return d, d[0x50000:0x50040+n]
def unpack(img):
    h = bytearray(img[:64]); crc = struct.unpack('>I', h[4:8])[0]; h[4:8] = bytes(4)
    assert zlib.crc32(h) == crc, 'header CRC'
    assert zlib.crc32(img[64:]) == struct.unpack('>I', img[24:28])[0], 'data CRC'
    return lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(img[64+9280:])
full, img = uimage('new_join.bin')
stock_full, stock = uimage('../dumps/backup_good.bin')
new, old = unpack(img), unpack(stock)
assert full[0x50000+len(img):0x150000].count(0xff) == 0x100000 - len(img), 'data after image'
assert full[:0x50000] == stock_full[:0x50000] and full[0x150000:] == stock_full[0x150000:]
assert len(img) < 0xce000, 'too big for web upload'
exec(open('../tools/build/loader.py').read().split("if __name__")[0])
assert img[136:156] == stock[136:156], 'ID differs'
assert patch(stock[64:64+9280] + bytes(len(img) - 64 - 9280))[:9280] == img[64:64+9280], 'loader differs from stock beyond the limit patch'
assert simulate(img[64:]) == new, 'unpacker would not unpack this image'
print('unpacker limits (input end, BSS):', [hex(x) for x in read_limits(img[64:])])
RAM_BASE, RAM_RES, LOAD = 0x802cd700, 0x20000, 0x80000400
assert len(new) == RAM_BASE + RAM_RES - LOAD, 'unpacked size: stock + BSS padding + RAM area'
assert new[len(old):RAM_BASE - LOAD] == bytes(RAM_BASE - LOAD - len(old)), 'padding over the BSS not zero'
ram = open('ram.bin', 'rb').read()
assert new[RAM_BASE - LOAD:RAM_BASE - LOAD + len(ram)] == ram and new[RAM_BASE - LOAD + len(ram):] == bytes(RAM_RES - len(ram)), 'RAM area'
heap = RAM_BASE + RAM_RES
assert new[0x801a3784 - LOAD:0x801a3788 - LOAD] == struct.pack('<I', 0x3c050000 | (heap + 0x8000) >> 16) and new[0x801a378c - LOAD:0x801a3790 - LOAD] == struct.pack('<I', 0x24a50000 | heap & 0xffff), 'heap base'
print('RAM area', hex(RAM_BASE), len(ram), 'of', RAM_RES, 'bytes; heap base', hex(heap))
new = new[:len(old)]
diff = [i for i in range(len(new)) if new[i] != old[i]]
words = [0x8023d494, 0x80009f34, 0x800201b8, 0x800177f4, 0x80028c38, 0x800207d8, 0x800207dc, 0x8009bbbc, 0x801e2644, 0x801e2648, 0x801e264c, 0x801e2650, 0x800dec24, 0x800dc168, 0x800dc16c, 0x800dc170, 0x800da7b4, 0x800da7b8, 0x800ddf6c, 0x801ab590, 0x801ab594, 0x800e2b08, 0x800e2b0c, 0x800a2424, 0x800a2430, 0x800a248c, 0x800a2494,
         0x800d20d8, 0x800d20dc, 0x801a3784, 0x801a378c, 0x80012864, 0x80012868, 0x8011d688,
         0x800b8d00, 0x800b8908, 0x80017504, 0x80017508, 0x80017560, 0x80017564, 0x80017618, 0x8001761c, 0x80017798, 0x8001779c, 0x80017858, 0x8001785c, 0x80029ba0, 0x80029ba4, 0x80024ee8, 0x80025ce0, 0x800264c8, 0x80027014, 0x800277dc, 0x80027f50, 0x80112fb0]
for i in diff:
    v = i + 0x80000400
    assert (0x8001a00c <= v < 0x8001a498 or 0x2024c1 <= i < 0x2024c1 + 400000 or 0x2049b4 <= i < 0x2049b4 + 6000 or 0x20ab54 <= i < 0x20ab54 + 4932 or 0x1f2c68 <= i < 0x1f2c68 + 143375 or 0x217394 <= i < 0x217394 + 89 * 28 or 0x800115c0 <= v < 0x800115d0 or 0x217d6c <= i < 0x217d6c + 112 or 0x1b9854 <= i < 0x1b9854 + 9 or 0x1b81f8 <= i < 0x1b8208 or 0x1b82c0 <= i < 0x1b82d0 or 0x1b82ac <= i < 0x1b82ba or 0x1b7f04 <= i < 0x1b7f04 + 14 or v & ~3 in words or any(o <= i < o + n for o, n in (map(int, l.split()) for l in open('pages.txt')))), ('unexpected change', hex(v))
assert new[0x8001a3d8 - 0x80000400:0x8001a46c - 0x80000400] == bytes(0x94), 'serial ring not zero'
assert new[0x8001a470 - 0x80000400:0x8001a498 - 0x80000400] == bytes(0x28), 'RAM data area not zero' 
print('unpacked size', len(new), '(stock part); diff', hex(diff[0]+0x80000400), '-', hex(diff[-1]+0x80000400))
assert img[0xc8800:] == open('flash.bin', 'rb').read(), 'flash code'
mb = open('modbus.bin', 'rb').read()
assert img[0xc8800 - 0x4800:0xc8800 - 0x4800 + len(mb)] == mb and img[0xc8800 - 0x4800 + len(mb):0xc8800] == b'\xff' * (0x4800 - len(mb)), 'modbus block'
assert 0x50000 + 0xc8800 == 0x118800
open('upload_join.img', 'wb').write(img)
print('upload_join.img', len(img), 'bytes')
