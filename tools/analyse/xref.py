import struct,re
fw=open('fw.raw','rb').read(); B=0x80000400
W=struct.unpack('<%dI'%(len(fw)//4),fw)
def s16(x): return x-65536 if x>32767 else x
hi={};refs={};calls={}
for i,w in enumerate(W):
    op=w>>26; rs=(w>>21)&31; rt=(w>>16)&31; imm=w&0xffff
    if op==15: hi[rt]=(imm<<16,i)
    elif op in (9,13) and rs in hi and i-hi[rs][1]<12:
        refs.setdefault((hi[rs][0]+(s16(imm) if op==9 else imm))&0xffffffff,[]).append(B+4*i)
    elif op==3: calls.setdefault(0x80000000|((w&0x3ffffff)<<2),[]).append(B+4*i)
def va(s): return B+fw.find(s)
