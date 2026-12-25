# patch.py <out folder>: the settle memo's counter, readable from the page
import sys,glob,re
n=0
for f in glob.glob(sys.argv[1]+'/_next/static/chunks/*.js'):
    s=open(f,encoding='utf-8').read()
    t,k=re.subn(r'(\w+)=\{hits:0,misses:0,stored:0,refused:0(,rests:0)?\}',lambda m:f'{m[1]}=globalThis.__settle={{hits:0,misses:0,stored:0,refused:0{m[2] or ""}}}',s)
    if k: open(f,'w',encoding='utf-8').write(t); n+=k; print(f.split('/')[-1],k)
print('patched',n)
