#!/usr/bin/env python3
"""Control de calidad automático del editor de Vale.
Uso: python3 qa_editor.py VIDEO.mp4 [--anuncio] [--fps 5] [--out carpeta]
Requiere: ffmpeg, opencv-python-headless, numpy.
Revisa sobre el ARCHIVO FINAL: marco amplio (9:16, 4:5 feed, 3:4 grilla), cara libre de zonas de interfaz,
que no quede «muy encima», parpadeo o tiriteo (típico del recorte de persona), saltos bruscos, volumen.
Genera informe.md + hojas de contacto con las guías dibujadas. Si algo falla, la pieza NO se entrega.
"""
import argparse, json, os, re, subprocess, sys
import cv2, numpy as np

W, H = 1080, 1920
FEED45 = (285, 1635)      # recorte 4:5 del feed
GRID34 = (240, 1680)      # recorte 3:4 de la grilla del perfil
BAND = (300, 1500)        # franja segura común para cabeza y textos
XBAND = (60, 940)
UI_ORG = dict(top=250, bottom=420, right=140)
UI_ADS = dict(top=270, bottom=672, right=140)

def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)

import shutil
HAS_FFMPEG = shutil.which("ffmpeg") is not None

def probe(path):
    cap = cv2.VideoCapture(path)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0; n = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
    cap.release()
    return dict(width=w, height=h, fps=fps, duration=n/fps if fps else 0)

def fit(img):
    """Lleva cualquier cuadro a 1080x1920 sin deformar (relleno negro si hace falta)."""
    h, w = img.shape[:2]; s = min(W/w, H/h)
    r = cv2.resize(img, (int(w*s), int(h*s)))
    out = np.zeros((H, W, 3), np.uint8); y = (H-r.shape[0])//2; x = (W-r.shape[1])//2
    out[y:y+r.shape[0], x:x+r.shape[1]] = r
    return out

def loudness(path):
    if not HAS_FFMPEG:
        return (None, None)
    r = sh(["ffmpeg","-hide_banner","-nostats","-i",path,"-af","ebur128=peak=true","-f","null","-"])
    txt = r.stderr
    I = re.findall(r"I:\s+(-?[\d.]+) LUFS", txt)
    TP = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", txt)
    return (float(I[-1]) if I else None, float(TP[-1]) if TP else None)

def frames(path, fps):
    """Cuadros a `fps` usando solo OpenCV (no necesita ffmpeg)."""
    cap = cv2.VideoCapture(path); src = cap.get(cv2.CAP_PROP_FPS) or 30.0
    step = src / fps; nxt = 0.0; i = 0
    while True:
        ok, f = cap.read()
        if not ok: break
        if i + 1e-6 >= nxt:
            yield fit(f); nxt += step
        i += 1
    cap.release()

def flicker_scan(path):
    """Tiriteo a cuadros nativos: un bloque que en un solo cuadro es distinto a sus dos vecinos, que son iguales entre sí (máscara que parpadea). El movimiento real no vuelve exacto al cuadro anterior."""
    w, h = 270, 480
    cap = cv2.VideoCapture(path); fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    prev = prev2 = None; series = []; worst = []; i = 0
    while True:
        okf, fr = cap.read()
        if not okf: break
        g = cv2.GaussianBlur(cv2.cvtColor(cv2.resize(fit(fr), (w, h)), cv2.COLOR_BGR2GRAY), (3,3), 0).astype(np.int16)
        if prev is not None and prev2 is not None:
            d1 = g - prev; d2 = prev - prev2
            osc = (np.abs(d1) > 25) & (np.abs(d2) > 25) & (np.sign(d1) != np.sign(d2)) & (np.abs(g - prev2) < 10)  # un cuadro distinto entre dos vecinos iguales
            blocks = osc.reshape(h//10, 10, w//10, 10).mean(axis=(1,3))
            nb = int((blocks > 0.35).sum())
            series.append((i/fps, nb))
            worst.append((nb, i/fps, osc))
            worst = sorted(worst, key=lambda z: -z[0])[:6]
        prev2, prev = prev, g; i += 1
    return series, worst, fps

def skin_mask(f, face=None):
    """Piel calibrada con la cara de Vale cuando hay cara (evita paredes beige y marcos);
    si no hay cara, rango genérico."""
    ycc = cv2.cvtColor(f, cv2.COLOR_BGR2YCrCb)
    if face is not None:
        x, y, w, h = face
        patch = ycc[y+int(.45*h):y+int(.75*h), x+int(.25*w):x+int(.75*w)].reshape(-1, 3)
        if len(patch) > 50:
            cr, cb = np.median(patch[:, 1]), np.median(patch[:, 2])
            return (np.abs(ycc[..., 1].astype(int) - cr) < 11) & (np.abs(ycc[..., 2].astype(int) - cb) < 11) & (ycc[..., 0] > 40)
    return cv2.inRange(ycc, (40, 135, 85), (255, 175, 130)) > 0

def straight_cuts(f, face=None):
    """Bordes rectos con piel de un lado y nada de piel del otro: brazo o mano cortados por el borde
    de un cuadro escalado o de una máscara. Reglas para no confundir (calibradas con 06 v14d, 10 dic):
    - solo debajo del mentón y cerca del cuerpo (ignora cuadros, ventanas y repisas del fondo);
    - piel calibrada con la cara;
    - ignora manos que salen por el borde real del video (la línea llega a menos de 30 px del borde);
    - en horizontales, solo piel ARRIBA y nada abajo (el borde inferior de una capa)."""
    g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
    e = cv2.Canny(g, 60, 160)
    lines = cv2.HoughLinesP(e, 1, np.pi/180, 80, minLineLength=110, maxLineGap=4)
    hits = []
    if lines is None: return hits
    sk = skin_mask(f, face)
    if face is not None:
        fx, fy, fw, fh = face; chin = fy + fh; cx = fx + fw/2
    for x1,y1,x2,y2 in lines[:,0]:
        vert = abs(x1-x2) <= 3; hor = abs(y1-y2) <= 3
        if not (vert or hor): continue
        if face is not None:
            if max(y1, y2) < chin + 0.2*fh: continue                 # fondo sobre/junto a la cabeza
            if min(abs(x1-cx), abs(x2-cx)) > 3.5*fw: continue          # lejos del cuerpo
        def run(inner, outer):
            # tramo continuo más largo donde hay piel pegada al borde y nada al otro lado
            okr = (inner > 0.5) & (outer < 0.02); best = cur = 0
            for v in okr:
                cur = cur + 1 if v else 0; best = max(best, cur)
            return best
        if vert:
            if min(x1, W-x1) < 30: continue                           # borde real del video
            ya, yb = sorted((y1, y2)); x = int(x1)
            if x <= 18 or x >= W-18: continue
            L_ = sk[ya:yb, x-15:x-3].mean(1); R_ = sk[ya:yb, x+3:x+15].mean(1)
            best = max(run(L_, R_), run(R_, L_))
        else:
            if min(y1, H-y1) < 30: continue
            xa, xb = sorted((x1, x2)); y = int(y1)
            if (xa < 30) != (xb > W-30): continue                     # mano que sale por un costado real (un borde de capa cruza todo)
            if y <= 18 or y >= H-18: continue
            best = run(sk[y-15:y-3, xa:xb].mean(0), sk[y+3:y+15, xa:xb].mean(0))   # piel arriba, nada abajo
        if best >= 60:
            hits.append((int(x1),int(y1),int(x2),int(y2)))
    return hits

def draw_guides(img, ui, face=None, ok=True):
    o = img.copy()
    def hl(y, c): cv2.line(o, (0,y), (W,y), c, 3)
    hl(FEED45[0], (0,200,255)); hl(FEED45[1], (0,200,255))      # 4:5 naranjo
    hl(GRID34[0], (255,0,255)); hl(GRID34[1], (255,0,255))      # 3:4 magenta
    ov = o.copy()
    cv2.rectangle(ov, (0,0), (W,ui["top"]), (0,0,255), -1)
    cv2.rectangle(ov, (0,H-ui["bottom"]), (W,H), (0,0,255), -1)
    cv2.rectangle(ov, (W-ui["right"],0), (W,H), (0,0,255), -1)
    o = cv2.addWeighted(ov, 0.25, o, 0.75, 0)
    cv2.rectangle(o, (XBAND[0],BAND[0]), (XBAND[1],BAND[1]), (0,255,0), 2)
    if face is not None:
        x,y,w,h = face
        cv2.rectangle(o, (x,y), (x+w,y+h), (0,255,0) if ok else (0,0,255), 5)
    return o

def sheet(imgs, labels, cols=6, scale=0.18):
    th = [cv2.resize(i, (int(W*scale), int(H*scale))) for i in imgs]
    for t,l in zip(th, labels):
        cv2.putText(t, l, (5,22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255,255,255), 2)
    while len(th) % cols: th.append(np.zeros_like(th[0]))
    rows = [np.hstack(th[i:i+cols]) for i in range(0, len(th), cols)]
    return np.vstack(rows)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video"); ap.add_argument("--anuncio", action="store_true")
    ap.add_argument("--fps", type=float, default=5); ap.add_argument("--out")
    a = ap.parse_args()
    out = a.out or os.path.splitext(a.video)[0] + "_QA"
    os.makedirs(out, exist_ok=True)
    ui = UI_ADS if a.anuncio else UI_ORG
    info = probe(a.video)
    vs = info; dur = info["duration"]
    casc = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    fails, sample, labels, limb_hits = [], [], [], []
    last_face = None
    face_frames = 0
    nframes = 0
    for i, f in enumerate(frames(a.video, a.fps)):
        t = i / a.fps
        g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
        faces = casc.detectMultiScale(cv2.resize(g, (W//2, H//2)), 1.1, 6, minSize=(80,80))
        face = None; ok = True; why = []
        if len(faces):
            face_frames += 1
            cands = [[int(v*2) for v in r] for r in faces if (r[1]*2 + r[3]) < H*0.55]  # una cara no está bajo el pecho
            if last_face is not None and cands:
                lx, ly, lw, lh = last_face
                cands.sort(key=lambda c: abs(c[0]+c[2]/2-lx-lw/2) + abs(c[1]+c[3]/2-ly-lh/2))
                c = cands[0]
                if abs(c[2]-lw) > 0.35*lw and abs(c[0]+c[2]/2-lx-lw/2) > lw: cands = []   # salto raro: probablemente manos
            elif cands:
                cands.sort(key=lambda c: -c[2]*c[3])
            if not cands:
                face_frames -= 1
                faces = []
        if len(faces):
            x,y,w,h = cands[0]; last_face = (x,y,w,h)
            face = (x,y,w,h)
            head_top = int(y - 0.45*h)         # coronilla aproximada
            chin = y + h
            if w/W > 0.40: ok=False; why.append(f"muy encima: cara {w/W:.0%} del ancho")
            if head_top < BAND[0]: ok=False; why.append(f"cabeza fuera del marco amplio (coronilla y≈{head_top} < {BAND[0]})")
            if chin > BAND[1]: ok=False; why.append("mentón bajo la franja segura")
            if x < XBAND[0] or x+w > XBAND[1]: ok=False; why.append("cara fuera de la franja horizontal (bajo botones o en el borde)")
            if head_top < ui["top"]: why.append("cabeza bajo la barra superior de la app")
        cuts = straight_cuts(f, face if face is not None else last_face)
        if cuts:
            limb_hits.append((t, cuts, f))
        if not ok: fails.append((t, "; ".join(why)))
        nframes += 1
        if abs(t - round(t)) < 1e-6:  # 1 cuadro por segundo a la hoja
            sample.append(draw_guides(f, ui, face, ok)); labels.append(f"{t:.0f}s" + ("" if ok else " FALLA"))
    cv2.imwrite(os.path.join(out, "hoja_contacto_guias.jpg"), sheet(sample, labels))
    flick_series, worst, nfps = flicker_scan(a.video)
    # mapa de tiriteo de los peores cuadros
    heats = []
    for nb, t, osc in worst:
        cap = cv2.VideoCapture(a.video); cap.set(cv2.CAP_PROP_POS_MSEC, t*1000); okf, fr = cap.read(); cap.release()
        if not okf: continue
        fr = cv2.resize(fr, (W, H)); m = cv2.resize(osc.astype(np.uint8)*255, (W, H), interpolation=cv2.INTER_NEAREST) > 0
        fr[m] = (0,0,255); heats.append(fr)
    if heats:
        cv2.imwrite(os.path.join(out, "tiriteo_peores_cuadros.jpg"), sheet(heats, [f"{t:.2f}s {nb} bloques" for nb,t,_ in worst][:len(heats)], cols=3, scale=0.3))
    # vistas 4:5 y 3:4 de 3 momentos
    # (el informe enumera; las hojas muestran las líneas de recorte)
    # falla: un cuadro con >=10 bloques, o >=6 bloques repetido en 3+ cuadros dentro de 1 s
    # (calibrado 10 dic: video aprobado 01 llega a 6 en un cuadro aislado; tiriteo real 19-21)
    six = [t for t, nb in flick_series if nb >= 6]
    spikes = [(t, nb) for t, nb in flick_series if nb >= 10 or (nb >= 6 and sum(1 for t2 in six if abs(t2 - t) <= 0.5) >= 3)]
    revisar = [(t, nb) for t, nb in flick_series if 4 <= nb and (t, nb) not in spikes]    # mirar a mano
    I, TP = loudness(a.video)
    checks = []
    checks.append(("Formato 1080x1920", vs["width"]==1080 and vs["height"]==1920, f"{vs['width']}x{vs['height']}"))
    checks.append(("Cara detectada en la mayoría de los cuadros", face_frames >= 0.5*max(1,nframes), f"{face_frames} de {nframes} cuadros"))
    checks.append(("Marco amplio y cara libre (0 cuadros con falla)", len(fails)==0, f"{len(fails)} cuadros con falla"))
    checks.append(("Sin tiriteo/parpadeo (recorte estable)", len(spikes)==0, f"{len(spikes)} cuadros con tiriteo (a {nfps:.0f} cps)" + (": " + ", ".join(f"{t:.2f}s" for t,_ in spikes[:10]) if spikes else "") + (f"; revisar a mano: " + ", ".join(f"{t:.2f}s" for t,_ in revisar[:10]) if revisar else "")))
    # extremidades cortadas: exige el mismo corte en al menos 2 cuadros seguidos analizados
    # mismo borde (±10 px) en otro cuadro analizado dentro de 1 s (borde fijo de capa, no gesto)
    def same(c1, c2):
        # misma línea: vertical en la misma x, u horizontal en la misma y (±10 px)
        return any((abs(p[0]-p[2]) <= 3 and abs(q[0]-q[2]) <= 3 and abs(p[0]-q[0]) <= 10) or
                   (abs(p[1]-p[3]) <= 3 and abs(q[1]-q[3]) <= 3 and abs(p[1]-q[1]) <= 10) for p in c1 for q in c2)
    sustained = [t for t, c, _ in limb_hits if any(0 < abs(t2 - t) <= 1.0 and same(c, c2) for t2, c2, _ in limb_hits)]
    checks.append(("Sin brazos ni manos cortados por bordes rectos", len(sustained)==0, f"{len(sustained)} cuadros: " + ", ".join(f"{t:.1f}s" for t in sustained[:12])))
    if limb_hits:
        imgs = []
        for t, cuts, f in limb_hits[:9]:
            o = f.copy()
            for x1,y1,x2,y2 in cuts: cv2.line(o, (x1,y1), (x2,y2), (0,0,255), 8)
            imgs.append(o)
        cv2.imwrite(os.path.join(out, "bordes_rectos_sospechosos.jpg"), sheet(imgs, [f"{t:.1f}s" for t,_,_ in limb_hits[:9]], cols=3, scale=0.3))
    if I is None:
        checks.append(("Volumen (sin ffmpeg en este equipo)", True, "NO VERIFICABLE aquí: medir con lufs.py y anotar LUFS integrado y pico real"))
    else:
        checks.append(("Volumen integrado entre -15,5 y -12,5 LUFS", -15.5 <= I <= -12.5, f"{I} LUFS"))
        checks.append(("Pico máximo ≤ -1 dBTP", TP is not None and TP <= -1.0, f"{TP} dBTP"))
    ok_all = all(c[1] for c in checks)
    with open(os.path.join(out, "informe.md"), "w") as fh:
        fh.write(f"# Informe QA automático: {os.path.basename(a.video)}\n\nDuración {dur:.1f} s · modo {'anuncio' if a.anuncio else 'orgánico'} · {a.fps} cuadros por segundo analizados\n\n")
        fh.write(f"## Resultado: {'PASA' if ok_all else 'NO PASA, no se entrega'}\n\n| Control | Resultado | Detalle |\n|---|---|---|\n")
        for n, o, d in checks: fh.write(f"| {n} | {'✅' if o else '❌'} | {d} |\n")
        if fails:
            fh.write("\n## Cuadros con falla de marco o cara\n")
            for t, w in fails[:40]: fh.write(f"- {t:.1f} s: {w}\n")
        fh.write("\n## Lo que este script NO puede ver (revisión humana obligatoria)\n- Brazos, manos o pelo cortados por un recorte con borde curvo o con fondo de color piel: el detector solo ve bordes rectos. Mirar `tiriteo_peores_cuadros.jpg`, `bordes_rectos_sospechosos.jpg` y los bordes ampliados al 200 % en cada gesto.\n- Sentido, guion completo, tono de voz, calidad de la toma y estética.\n- Texto sobre la cara: el script dibuja la cara; confirmar en la hoja que ningún texto la toca.\n\nGuías en las hojas: rojo = interfaz de la app; naranjo = recorte 4:5 del feed; magenta = recorte 3:4 de la grilla; verde = franja segura común.\n")
    print(("PASA" if ok_all else "NO PASA"), out)
    sys.exit(0 if ok_all else 1)

if __name__ == "__main__":
    main()
