exec(open(__file__.rsplit('/',1)[0]+'/xref.py').read())
import subprocess,sys
def cstr(a):
    o=a-B
    if 0<=o<len(fw):
        e=fw.find(b'\0',o); s=fw[o:e]
        if 2<len(s)<200 and all(9<=c<127 for c in s): return s[:60]
def dis(a,b):
    out=subprocess.run(['mipsel-linux-gnu-objdump','-D','-b','binary','-mmips','-EL','--adjust-vma=0x80000400','fw.raw','--start-address=%#x'%a,'--stop-address=%#x'%b],capture_output=True,text=True).stdout.split('\n')[7:]
    note={}
    for k,v in refs.items():
        for x in v:
            if a<=x<b and cstr(k): note[x]=cstr(k)
    for l in out:
        p=l.split('\t')
        if len(p)>2:
            x=int(p[0].strip()[:-1],16)
            print('%x %s %s'%(x,' '.join(p[2:]),note.get(x,'')))
