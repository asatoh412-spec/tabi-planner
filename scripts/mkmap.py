import json, math
d=json.load(open('/tmp/jp.topojson'))
sx,sy=d['transform']['scale']; tx,ty=d['transform']['translate']
arcs=[]
for a in d['arcs']:
    x=y=0; pts=[]
    for dx,dy in a:
        x+=dx;y+=dy; pts.append((x*sx+tx, y*sy+ty))
    arcs.append(pts)
K=math.cos(math.radians(36))
W=1000
def proj(lon,lat,code):
    if code==47:  # 沖縄は2倍にして左上に置く
        return ((lon-122.9)*K*2.0+0.3)*40, ((27.0-lat)*2.0+0.3)*40
    X=(lon-128.0)*K; Y=(46.0-lat)  # 沖縄を左上へ移す
    return X*40, Y*40
def dp(pts,eps):
    if len(pts)<3: return pts
    a,b=pts[0],pts[-1]; mx=-1;idx=0
    ax,ay=a;bx,by=b; L=math.hypot(bx-ax,by-ay) or 1e-12
    for i in range(1,len(pts)-1):
        px,py=pts[i]; dd=abs((bx-ax)*(ay-py)-(ax-px)*(by-ay))/L
        if dd>mx: mx=dd;idx=i
    if mx>eps: return dp(pts[:idx+1],eps)[:-1]+dp(pts[idx:],eps)
    return [a,b]
def dpa(a,eps):
    if len(a)>3 and a[0]==a[-1]:
        m=max(range(len(a)),key=lambda i:(a[i][0]-a[0][0])**2+(a[i][1]-a[0][1])**2)
        return dp(a[:m+1],eps)[:-1]+dp(a[m:],eps)
    return dp(a,eps)
simp=[dpa(a,0.012) for a in arcs]
def ring(ids):
    out=[]
    for i in ids:
        p=simp[i] if i>=0 else simp[~i][::-1]
        out+= p if not out else p[1:]
    return out
def area(r):
    return abs(sum(r[i][0]*r[i-1][1]-r[i-1][0]*r[i][1] for i in range(len(r))))/2
res=[];minx=miny=0;maxx=maxy=-1e9
for g in d['objects']['japan']['geometries']:
    code=g['properties']['id']; polys=g['arcs'] if g['type']=='MultiPolygon' else [g['arcs']]
    path=[]
    for poly in polys:
        for k,r in enumerate(poly):
            rr=ring(r)
            if code==13 and min(y for x,y in rr)<31: continue  # 小笠原は省く
            if code==47 and max(x for x,y in rr)>130: continue  # 大東諸島は省く
            pr=[proj(x,y,code) for x,y in rr]
            if len(pr)<4 or area(pr)<0.6: continue
            for x,y in pr: minx=min(minx,x);maxx=max(maxx,x);miny=min(miny,y);maxy=max(maxy,y)
            path.append(pr)
    res.append((code,g['properties']['nam_ja'],path))
out=[]
for code,name,path in sorted(res):
    dstr=''.join('M'+'L'.join(f'{x-minx:.1f},{y-miny:.1f}' for x,y in r)+'Z' for r in path)
    out.append({'code':code,'name':name,'d':dstr})
vb=f'0 0 {maxx-minx:.0f} {maxy-miny:.0f}'
open('/home/claude/tabi/src/data/japanMap.ts','w').write('// 都道府県の境界（出典：地球地図日本（国土地理院）。dataofjapan/land の japan.topojson を簡略化して変換。沖縄県は左上へ移動して表示）\nexport const MAP_VIEWBOX = '+json.dumps(vb)+'\nexport const PREF_PATHS: { code: number; name: string; d: string }[] = '+json.dumps(out,ensure_ascii=False)+'\n')
print(vb, sum(len(o['d']) for o in out))
