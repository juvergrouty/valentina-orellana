"""Control de las letras detrás de la cabeza: compara el video antes y después de ponerlas.
Uso: python3 control_detras.py antes.mp4 despues.mp4 --desde s --hasta s [--y0 300 --y1 760]
Los dos videos deben empezar en el mismo cuadro. Solo cuenta el parpadeo NUEVO dentro de la franja de las letras:
las manos o el pelo que ya se movían en el original no cuentan. Usa el mismo criterio de qa_editor.py
(un cuadro distinto entre dos vecinos iguales), a la mitad del tamaño.
--desde y --hasta son el tramo en que las letras están quietas (sin la entrada ni la salida).
Aprobado = PASA y además haber mirado la hoja de bordes que deja al lado.
"""
import argparse, sys, cv2, numpy as np
p=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument('antes');p.add_argument('despues')
p.add_argument('--desde',type=float,required=True);p.add_argument('--hasta',type=float,required=True)
p.add_argument('--y0',type=int,default=300);p.add_argument('--y1',type=int,default=760)
a=p.parse_args()
A,B=cv2.VideoCapture(a.antes),cv2.VideoCapture(a.despues); fps=B.get(5); n=0
hist=[]; malos=[]; hoja=[]; total=0
def prep(im):
    g=cv2.cvtColor(im[a.y0:a.y1],cv2.COLOR_BGR2GRAY)
    return cv2.GaussianBlur(cv2.resize(g,None,fx=.5,fy=.5,interpolation=cv2.INTER_AREA),(3,3),0).astype(np.int16)
def osc(x,y,z):
    d1,d2=z-y,y-x
    return (abs(d1)>25)&(abs(d2)>25)&(np.sign(d1)!=np.sign(d2))&(abs(z-x)<10)
paso=max(1,int((a.hasta-a.desde)*fps/12))
while True:
    o1,f1=A.read(); o2,f2=B.read(); t=n/fps; n+=1
    if not (o1 and o2) or t>a.hasta: break
    if t<a.desde: continue
    hist=(hist+[(prep(f1),prep(f2))])[-3:]; total+=1
    if total%paso==1: hoja.append(cv2.resize(f2[a.y0:a.y1],None,fx=.5,fy=.5))
    if len(hist)==3:
        nuevo=osc(*[h[1] for h in hist])&~osc(*[h[0] for h in hist])
        h,w=nuevo.shape; h-=h%10; w-=w%10
        bl=nuevo[:h,:w].reshape(h//10,10,w//10,10).mean(axis=(1,3))
        nb=int((bl>.2).sum())
        if nb: malos.append((round(t-1/fps,2),nb))
if total<3: sys.exit('NO PASA: el tramo no tiene cuadros')
while len(hoja)%3: hoja.append(np.zeros_like(hoja[0]))
cv2.imwrite(a.despues.rsplit('.',1)[0]+'_bordes.jpg',np.vstack([np.hstack(hoja[i:i+3]) for i in range(0,len(hoja),3)]))
print(f"{'NO PASA' if malos else 'PASA'}: {len(malos)} de {total} cuadros con parpadeo nuevo en la franja de las letras {malos[:12]}")
sys.exit(1 if malos else 0)
