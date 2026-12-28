import re,base64,io,subprocess,numpy as np,cv2
from PIL import Image
s=open('purple_ribbon_texture_preserved.svg').read()
im=np.array(Image.open(io.BytesIO(base64.b64decode(re.search(r'base64,([^"]+)',s)[1]))).convert('RGB'))
a=np.clip((im.max(2).astype(float)-14)/40,0,1)
tex=np.dstack([im*a[...,None],a*255]).astype(np.float32)  # premultiplied
P=np.array([[112,528,186,703],[220,524,300,678],[330,500,420,636],[430,455,520,590],[505,405,600,535],[555,368,650,480],[566,350,662,430],[560,345,635,370],[555,375,560,335],[470,430,460,306],[350,464,350,316],[240,452,260,343],[180,422,185,393],[125,370,195,380],[110,310,230,350],[148,222,282,314],[238,152,352,282],[360,102,442,254],[470,72,542,232],[563,60,648,218]],float)
def spline(P,n=16):
    Q=np.vstack([2*P[0]-P[1],P,2*P[-1]-P[-2]]);o=[]
    for i in range(1,len(Q)-2):
        p0,p1,p2,p3=Q[i-1:i+3]
        for t in np.arange(n)/n:
            o.append(.5*(2*p1+(p2-p0)*t+(2*p0-5*p1+4*p2-p3)*t*t+(3*p1-p0-3*p2+p3)*t**3))
    return np.array(o+[P[-1]])
S=spline(P).reshape(-1,2,2)*2
N=len(S);c=S.mean(1);L=np.r_[0,np.cumsum(np.linalg.norm(np.diff(c,axis=0),axis=1))];u=L/L[-1]
F=np.zeros_like(S);F[:,:,0]=(80+1376*u)[:,None];F[:,0,1]=660;F[:,1,1]=876
ease=lambda x:(lambda x:x*x*x*(x*(6*x-15)+10))(np.clip(x,0,1))
col=[]
for i in range(N):
    q=np.array([S[i,0]+(S[i,1]-S[i,0])*t for t in np.linspace(.2,.8,15)]).astype(int)
    px=im[q[:,1],q[:,0]].astype(float);px=px[px.max(1)>60]
    col.append(np.median(px,0) if len(px) else (np.nan,)*3)
col=np.array(col)
for j in range(3):
    ok=~np.isnan(col[:,j]);col[:,j]=np.interp(u,u[ok],col[ok,j]);col[:,j]=np.convolve(np.pad(col[:,j],20,'edge'),np.ones(41)/41,'valid')
mid=ease((u-.14)/.1)*ease((.86-u)/.1)
def frame(T):
    k=ease((T-1.2-u*.7)/2.0)[:,None,None]
    wave=(32*np.sin(u*9-T*5))[:,None]*(1-k[:,:,0])
    V=F+(S-F)*k;V[:,:,1]+=wave
    out=np.zeros((1536,1536,4),np.float32)
    reveal=ease(T/1.0)
    for i in range(N-1):
        if u[i]>reveal: break
        for ids in (((i,0),(i,1),(i+1,0)),((i+1,0),(i,1),(i+1,1))):
            src=np.float32([S[j] for j in ids]);dst=np.float32([V[j] for j in ids])
            x,y,w,h=cv2.boundingRect(dst);x0,y0=max(x-1,0),max(y-1,0);x1,y1=min(x+w+1,1536),min(y+h+1,1536)
            if x1<=x0 or y1<=y0 or abs(cv2.contourArea(src))<1: continue
            M=cv2.getAffineTransform(src,dst-np.float32([x0,y0]))
            p=cv2.warpAffine(tex,M,(x1-x0,y1-y0),borderMode=cv2.BORDER_REPLICATE)
            m=np.zeros(p.shape[:2],np.uint8);c_=(dst-[x0,y0]);cv2.fillConvexPoly(m,np.int32(np.round(c_*16)),255,8,4)
            m=cv2.dilate(m,np.ones((2,2),np.uint8))/255.
            kk=float(k[i,0,0]);mx=float(mid[i])*(1-ease((kk-.55)/.4));al=1-(1-p[...,3:]/255)*ease(kk/.3);p=p*(1-mx)+np.r_[col[i],255]*al*mx;p=p*(1-(1-ease((kk-.9)/.1))*(1-np.clip((p[...,:3].max(2,keepdims=True)-25)/45,0,1)));p=p*m[...,None];r=out[y0:y1,x0:x1];r[:]=p+r*(1-p[...,3:]/255)
    f=out[...,:3]
    w=float(ease((3.6-T)/.6))
    if w>0:
        mk=cv2.morphologyEx((f.max(2)>75).astype(np.uint8),cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
        mk=cv2.GaussianBlur(mk.astype(np.float32),(5,5),0)[...,None];f=f*(1-w+w*mk)
    b=ease((T-3.5)/.7)
    f=f*(1-b)+im*b
    f=cv2.resize(f.astype(np.float32),(1080,1080),interpolation=cv2.INTER_AREA)
    return np.clip(f,0,255).astype(np.uint8)
ff=subprocess.Popen('ffmpeg -y -loglevel error -f rawvideo -pix_fmt rgb24 -s 1080x1080 -r 30 -i - -c:v libx264 -pix_fmt yuv420p -crf 14 spinlet_ribbon_to_S_v3.mp4'.split(),stdin=subprocess.PIPE)
sheet=[]
for n in range(165):
    f=frame(n/30);ff.stdin.write(f.tobytes())
    if n in(30,60,75,90,105,140):sheet.append(cv2.resize(f,(384,384)))
ff.stdin.close();ff.wait()
Image.fromarray(np.vstack([np.hstack(sheet[:3]),np.hstack(sheet[3:])])).save('sheet.png')
