import lzma,re,struct,sys
import os
d=open(__file__.rsplit('/',3)[0]+'/dumps/backup_good.bin','rb').read()
os.makedirs(sys.argv[1]+'/pages',exist_ok=True)
n=struct.unpack('>I',d[0x5000c:0x50010])[0]
fw=lzma.LZMADecompressor(format=lzma.FORMAT_ALONE).decompress(d[0x50040+9280:0x50040+n])
open(sys.argv[1]+'/fw.raw','wb').write(fw)
for m in re.finditer(rb'\x5d\x00\x00',fw):
    try:
        z=lzma.LZMADecompressor(format=lzma.FORMAT_ALONE);p=z.decompress(fw[m.start():m.start()+400000],max_length=4000000)
        if not z.eof or len(p)<40: continue
    except Exception: continue
    open('%s/pages/%06x'%(sys.argv[1],m.start()),'wb').write(p)
