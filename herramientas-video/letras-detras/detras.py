"""Letras detrás de la cabeza. Uso:
python3 detras.py video.mp4 salida.mp4 --modelo rvm.onnx --fuentes DIR --frases frases.json [--desde s --hasta s] [--mascara mascara.mp4]
frases.json: [{"chica":"...","grande":"...","entra":1.2,"sale":4.8,"tam":190,"base":690}]
Opcionales: "x" (centro; por defecto 500) y "color": "crema" (con sombra suave) o "verde".
Sin "color" lo elige según el brillo de la pared: verde si pasa de 225, porque ahí el crema no se lee.
"""
import argparse, json, subprocess, numpy as np, cv2, onnxruntime as ort
from PIL import Image, ImageDraw, ImageFont, ImageFilter
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('video');p.add_argument('salida')
p.add_argument('--modelo',required=True);p.add_argument('--fuentes',required=True);p.add_argument('--inter',required=True)
p.add_argument('--frases',required=True);p.add_argument('--desde',type=float,default=0);p.add_argument('--hasta',type=float,default=1e9)
p.add_argument('--mascara',help='guarda la máscara en este video, para revisarla')
a=p.parse_args()
W,H=1080,1920; X0,X1=60,940; COLOR={'crema':(255,247,225),'verde':(34,41,31)}
frases=json.load(open(a.frases))
def capa(f):
    im=Image.new('L',(W,H),0); d=ImageDraw.Draw(im)
    g=ImageFont.truetype(a.fuentes+'/Fraunces.ttf',f.get('tam',190))
    g.set_variation_by_axes([{b'Weight':700,b'Optical Size':40,b'Softness':100}.get(e['name'],e['default']) for e in g.get_variation_axes()])
    s=ImageFont.truetype(a.inter,52)
    cx=f.get('x',(X0+X1)//2)
    b=d.textbbox((cx,f['base']),f['grande'],font=g,anchor='ms')
    if b[0]<X0 or b[2]>X1: raise SystemExit(f"«{f['grande']}» no cabe entre {X0} y {X1}: {b}. Bajar tam.")
    d.text((cx,f['base']),f['grande'],font=g,anchor='ms',fill=255)
    if f.get('chica'):
        y=b[1]-26; c=d.textbbox((cx,y),f['chica'],font=s,anchor='ms')
        if c[1]<300 or c[0]<X0 or c[2]>X1: raise SystemExit(f'línea chica fuera de zona segura: {c}')
        d.text((cx,y),f['chica'],font=s,anchor='ms',fill=255)
    letra=np.asarray(im); ch=cv2.resize(letra,(W//4,H//4),interpolation=cv2.INTER_AREA)
    sombra=cv2.resize(cv2.GaussianBlur(ch,(0,0),3.5),(W,H))
    ys=np.where(sombra.any(1))[0]; ys=slice(ys[0],ys[-1]+1)
    return letra,sombra,ys
capas=[capa(f) for f in frases]
cap=cv2.VideoCapture(a.video); fps=cap.get(5); n=0
ses=ort.InferenceSession(a.modelo); r=[np.zeros((1,1,1,1),np.float32)]*4
enc=['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','bgr24','-s',f'{W}x{H}','-r',str(fps),'-i','-']
dur=min(a.hasta,cap.get(7)/fps)-a.desde
out=subprocess.Popen(enc+['-ss',str(a.desde),'-t',str(dur),'-i',a.video,'-map','0:v','-map','1:a?','-c:v','libx264','-crf','16','-pix_fmt','yuv420p','-c:a','aac','-b:a','256k','-movflags','+faststart',a.salida],stdin=subprocess.PIPE)
mk=subprocess.Popen(enc+['-c:v','libx264','-crf','20','-pix_fmt','yuv420p',a.mascara],stdin=subprocess.PIPE) if a.mascara else None
while True:
    ok,im=cap.read(); t=n/fps; n+=1
    if not ok or t>=a.hasta: break
    if t<a.desde-1: continue            # 1 s de arranque para estabilizar el recorte
    act=[(i,min(1,(t-f['entra'])/.15,(f['sale']-t)/.3)) for i,f in enumerate(frases) if f['entra']<=t<f['sale']]
    cerca=any(f['entra']-1<=t<f['sale'] for f in frases)
    if cerca or mk:
        x=cv2.cvtColor(im,cv2.COLOR_BGR2RGB).astype(np.float32).transpose(2,0,1)[None]/255
        _,al,*r=ses.run(None,{'src':x,'r1i':r[0],'r2i':r[1],'r3i':r[2],'r4i':r[3],'downsample_ratio':np.array([.25],np.float32)})
        al=al[0,0]
    if t<a.desde: continue
    for i,op in act:
        letra,sombra,ys=capas[i]; libre=(1-al[ys])[...,None]*max(op,0)/255
        if 'color' not in frases[i]:
            pared=im[ys][(letra[ys]>0)&(al[ys]<.02)].mean()
            frases[i]['color']='verde' if pared>225 else 'crema'
            print(f"«{frases[i]['grande']}»: brillo de la pared {pared:.0f}, letras en {frases[i]['color']}")
        c=frases[i]['color']; z=im[ys].astype(np.float32)
        if c=='crema':
            s=sombra[ys][...,None]*libre*.7; z=z*(1-s)+np.array([40,45,40])*s
        m=letra[ys][...,None]*libre
        im[ys]=(z*(1-m)+np.array(COLOR[c][::-1])*m).astype(np.uint8)
    out.stdin.write(im.tobytes())
    if mk: mk.stdin.write(cv2.cvtColor((al*255).astype(np.uint8),cv2.COLOR_GRAY2BGR).tobytes())
out.stdin.close(); out.wait()
if mk: mk.stdin.close(); mk.wait()
