#!/usr/bin/env python3
"""Control de entrega para videos que Vale grabó DE CORRIDO (cámara Sony + teleprompter).

Compara el video final contra el o los originales de la cámara y BLOQUEA la entrega si:
  1. el final es menor a 1080x1920 o está agrandado desde un archivo chico (720p, proxy);
  2. hay zoom o recorte del encuadre que ella grabó (punch-ins, «la corta»);
  3. hay más cortes que los permitidos (de corrido = 0, salvo final regrabado o error real);
  4. la parte de arriba queda más blanca o quemada que el original, o la imagen queda lavada;
  5. sus pausas quedaron más cortas que en el original;
  6. el volumen no está en -14 LUFS (±1) o los picos pasan -1 dBTP.
Además corre qa_editor.py (marco amplio, tiriteo, brazos cortados) si está en la misma carpeta.

Uso:
  python3 control_corrido.py FINAL.mp4 --original C0392.MP4 [--original C0393.MP4] \
      [--cortes N] [--permitir-zoom] [--out carpeta]
--cortes: cortes permitidos. Por defecto = número de originales - 1 (unir un final regrabado).
Requiere: pip install "opencv-python-headless<5" numpy ; ffmpeg para audio (si no hay, el audio
queda «no verificable» y NO se entrega hasta medirlo).
"""
import argparse, json, os, re, shutil, subprocess, sys
import cv2
import numpy as np

CASC = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")


def info(path):
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        sys.exit(f"No se pudo abrir {path}")
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    return w, h, fps, n / fps if fps else 0


def sample(path, every=0.5, maxw=540):
    """Cuadros cada `every` s, reducidos a `maxw` de ancho; devuelve (t, cuadro, escala)."""
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    step = max(1, int(round(fps * every)))
    i = 0
    while True:
        ok = cap.grab()
        if not ok:
            break
        if i % step == 0:
            ok, f = cap.retrieve()
            if ok:
                s = maxw / f.shape[1]
                yield i / fps, cv2.resize(f, (maxw, int(f.shape[0] * s)), interpolation=cv2.INTER_AREA), s
        i += 1
    cap.release()


def face_w(f, s):
    """Ancho de la cara más grande en píxeles del archivo ORIGINAL (deshace la reducción)."""
    g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
    faces = CASC.detectMultiScale(g, 1.1, 6, minSize=(24, 24))
    if not len(faces):
        return None
    x, y, w, h = max(faces, key=lambda r: r[2] * r[3])
    return w / s


def light(f):
    """Altas luces y contraste: % de píxeles ≥250 en el 40 % superior, p5, p50, p95 y desvío."""
    y = cv2.cvtColor(f, cv2.COLOR_BGR2YCrCb)[..., 0]
    top = y[: int(y.shape[0] * 0.4)]
    return dict(clip_top=float((top >= 250).mean() * 100), p5=float(np.percentile(y, 5)),
                p50=float(np.percentile(y, 50)), p95=float(np.percentile(y, 95)), std=float(y.std()))


def hard_cuts(path):
    """Cortes duros: salto grande de imagen entre cuadros seguidos, mucho mayor que los vecinos."""
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    prev, d = None, []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        g = cv2.resize(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY), (96, 170)).astype(np.int16)
        if prev is not None:
            d.append(float(np.abs(g - prev).mean()))
        prev = g
    cap.release()
    d = np.array(d)
    cuts = []
    for i in range(len(d)):
        nb = np.concatenate([d[max(0, i - 8):i], d[i + 1:i + 9]])
        base = np.median(nb) if len(nb) else 0
        if d[i] > 12 and d[i] > 4 * base + 4:
            if not cuts or (i + 1) / fps - cuts[-1] > 0.3:
                cuts.append((i + 1) / fps)
    return cuts


def pauses(path, thr=None):
    """Pausas internas >=0,35 s medidas por nivel PROMEDIO (RMS en ventanas de 20 ms), con umbral
    propio de cada archivo: piso de ruido de la sala (percentil 10) + 6 dB. Así no depende del
    volumen final ni de picos sueltos. `thr` se ignora (compatibilidad)."""
    if not shutil.which("ffmpeg"):
        return None
    r = subprocess.run(["ffmpeg", "-nostats", "-loglevel", "error", "-i", path, "-vn", "-ac", "1", "-ar", "16000",
                        "-f", "s16le", "-"], capture_output=True)
    x = np.frombuffer(r.stdout, dtype=np.int16).astype(np.float32) / 32768.0
    if x.size < 16000:
        return []
    win = 320
    n = x.size // win
    rms = np.sqrt((x[: n * win].reshape(n, win) ** 2).mean(1) + 1e-12)
    db = 20 * np.log10(rms)
    floor = float(np.percentile(db, 10))
    quiet = db < floor + 6
    out, i, dur = [], 0, n * 0.02
    while i < n:
        if quiet[i]:
            j = i
            while j < n and quiet[j]:
                j += 1
            s0, d = i * 0.02, (j - i) * 0.02
            if d >= 0.35 and s0 > 0.5 and s0 + d < dur - 0.5:
                out.append(d)
            i = j
        else:
            i += 1
    return out


def loudness(path):
    if not shutil.which("ffmpeg"):
        return None, None
    r = subprocess.run(["ffmpeg", "-nostats", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"],
                       capture_output=True, text=True)
    I = re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr)
    P = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", r.stderr)
    return (float(I[-1]) if I else None), (float(P[-1]) if P else None)


def collect(path):
    fw, li, keep = [], [], []
    for t, f, s in sample(path):
        w = face_w(f, s)
        if w:
            fw.append((t, w))
        li.append(light(f))
        if len(keep) < 3 or abs(t % 10) < 0.25:
            keep.append((t, f))
    agg = {k: float(np.median([d[k] for d in li])) for k in li[0]} if li else {}
    agg["clip_top_max"] = float(max(d["clip_top"] for d in li)) if li else 0
    return fw, agg, keep


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("final")
    ap.add_argument("--original", action="append", required=True)
    ap.add_argument("--cortes", type=int)
    ap.add_argument("--permitir-zoom", action="store_true")
    ap.add_argument("--referencia", help="mismo corte final con la VOZ ORIGINAL sin procesar (y las mismas frases "
                    "aceleradas que Vale pidió): las pausas se comparan contra este archivo en vez de las tomas "
                    "completas, que incluyen partes descartadas")
    ap.add_argument("--out")
    a = ap.parse_args()
    out = a.out or os.path.splitext(a.final)[0] + "_CONTROL"
    os.makedirs(out, exist_ok=True)
    allowed = a.cortes if a.cortes is not None else len(a.original) - 1

    W, H, fps, dur = info(a.final)
    rows = []  # (control, ok, detalle)  ok: True/False/None (no verificable)

    # 1. resolución
    rows.append(("Final en 1080x1920 o más", W >= 1080 and H >= 1920, f"{W}x{H}"))

    # originales
    ofw, ofw_t, olight, osz = [], [], [], []
    for o in a.original:
        ow, oh, _, odur = info(o)
        osz.append(f"{os.path.basename(o)} {ow}x{oh}, {odur:.1f} s")
        fw, lg, _ = collect(o)
        ofw += [w for _, w in fw]; ofw_t += fw
        olight.append(lg)
    oL = {k: float(np.median([d[k] for d in olight])) for k in olight[0]}

    ffw, fL, keep = collect(a.final)
    fws = [w for _, w in ffw]

    # 2. agrandado, zoom y recorte del encuadre
    if fws and ofw:
        scale = np.median(fws) / np.median(ofw)           # cuánto se agrandó a Vale
        oh = info(a.original[0])[1]
        visible = (H / scale) / oh                        # qué parte de la altura original se ve
        rows.append(("No está agrandado desde un archivo chico (nitidez real)", scale <= 1.05,
                     f"escala de su cara x{scale:.2f} (más de 1,05 = imagen estirada, borrosa)"))
        if not a.permitir_zoom:
            rows.append(("Encuadre que ella grabó, sin zoom ni recorte de altura", visible >= 0.97,
                         f"se ve el {visible*100:.0f} % de la altura grabada"))
        def smooth(seq):
            """Mediana de 3 muestras: quita detecciones falsas de un solo cuadro (cara medida al doble)."""
            out = []
            for i, (t, w) in enumerate(seq):
                win = [x[1] for x in seq[max(0, i - 1):i + 2]]
                out.append((t, float(np.median(win))))
            return out
        ffw, ofw_t = smooth(ffw), smooth(ofw_t)
        sf_w, so_w = [w for _, w in ffw], [w for _, w in ofw_t]
        cv_f = np.std(sf_w) / np.mean(sf_w)
        cv_o = np.std(so_w) / np.mean(so_w)
        def njumps(seq): return sum(1 for (t1, w1), (t2, w2) in zip(seq, seq[1:]) if t2 - t1 <= 0.6 and abs(w2 - w1) / w1 > 0.15)
        jumps, jo = njumps(ffw), njumps(ofw_t)
        rows.append(("Sin acercamientos alternados (punch-ins)", jumps <= jo + 1 and cv_f <= cv_o + 0.06,
                     f"{jumps} saltos de tamaño de cara (original {jo}); variación {cv_f:.2f} vs original {cv_o:.2f}"))
    else:
        rows.append(("Agrandado y zoom", None, "no se detectó la cara: revisar a mano lado a lado"))

    # 2b. nitidez real (detecta un 720p o proxy agrandado aunque la cara mida lo mismo)
    def sharp(path, scale=1.0, n=8):
        cap = cv2.VideoCapture(path); tot = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); v = []
        for k in range(n):
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(tot * (k + 0.5) / n)); ok, f = cap.read()
            if not ok: continue
            if scale != 1.0:
                f = cv2.resize(f, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
            g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
            v.append(cv2.Laplacian(g, cv2.CV_64F).var())
        cap.release(); return float(np.median(v)) if v else 0
    if fws and ofw:
        so = sharp(a.original[0], scale=min(1.0, float(scale)))
        sf = sharp(a.final)
        rows.append(("Nitidez real igual al original (no es proxy ni 720p agrandado)", sf >= 0.6 * so,
                     f"detalle {sf:.0f} vs original a la misma escala {so:.0f}"))

    # 3. cortes
    cuts = hard_cuts(a.final)
    rows.append((f"Cortes: máximo {allowed} (grabado de corrido)", len(cuts) <= allowed,
                 f"{len(cuts)} cortes" + (": " + ", ".join(f"{t:.1f}s" for t in cuts[:15]) if cuts else "")))

    # 4. luz: blancos arriba y contraste
    rows.append(("Arriba no más blanco que el original", fL["clip_top"] <= oL["clip_top"] + 0.3,
                 f"quemado arriba {fL['clip_top']:.2f} % vs original {oL['clip_top']:.2f} %"))
    rows.append(("Arriba sin blanco quemado (≤ 1 % en la mediana, ≤ 3 % en el peor cuadro)",
                 fL["clip_top"] <= 1.0 and fL["clip_top_max"] <= 3.0,
                 f"mediana {fL['clip_top']:.2f} %, peor cuadro {fL['clip_top_max']:.1f} % "
                 f"(original {oL['clip_top']:.2f} %; si el original viene quemado, bajar altas luces con curva suave)"))
    rows.append(("No lavado: contraste y negros como el original",
                 fL["std"] >= 0.90 * oL["std"] and fL["p5"] <= oL["p5"] + 8,
                 f"contraste {fL['std']:.1f} vs {oL['std']:.1f}; negros p5 {fL['p5']:.0f} vs {oL['p5']:.0f}"))

    # 5. pausas
    pf = pauses(a.final)
    if pf is None:
        rows.append(("Pausas intactas", None, "sin ffmpeg: NO VERIFICABLE, no se entrega hasta medirlo"))
    else:
        if a.referencia:
            # mismo corte con la voz original: si el final dura lo mismo, sus pausas son las del original
            # (el audio procesado puede dejar respiraciones más audibles, lo que confunde la medición por nivel)
            rd = info(a.referencia)[3]
            rows.append(("Sus pausas no se acortaron (mismo corte que la referencia con voz original)",
                         abs(dur - rd) <= 0.1, f"final {dur:.2f} s vs referencia {rd:.2f} s"))
        refs = [a.referencia] if a.referencia else a.original
        po = sum((pauses(o) or [] for o in refs), [])
        pf = pauses(a.final) or []
        if po:
            odur = sum(info(o)[3] for o in refs)
            rate_o, rate_f = sum(po) / odur * 60, sum(pf) / dur * 60      # segundos de pausa por minuto
            med_f = float(np.median(pf)) if pf else 0.0
            det = (f"pausa mediana {med_f:.2f} s vs original {np.median(po):.2f} s; "
                   f"{rate_f:.1f} vs {rate_o:.1f} s de pausa por minuto (nivel promedio, piso de sala + 6 dB)")
            if a.referencia:
                c, ok, d = rows[-1]
                rows[-1] = (c, ok, d + f". Informativo por nivel (respiraciones más audibles tras Enhance; escuchar): {det}")
            else:
                rows.append(("Sus pausas no se acortaron (son intencionales)",
                             bool(pf) and med_f >= 0.85 * np.median(po) and rate_f >= 0.85 * rate_o, det))
        else:
            rows.append(("Sus pausas no se acortaron", None, "sin pausas medibles: escuchar a mano"))

    # 6. audio
    I, P = loudness(a.final)
    if I is None:
        rows.append(("Volumen -14 LUFS y picos ≤ -1", None, "sin ffmpeg: NO VERIFICABLE"))
    else:
        rows.append(("Volumen -14 LUFS (±1) y picos ≤ -1 dBTP", abs(I + 14) <= 1 and (P is None or P <= -1.0),
                     f"{I} LUFS, pico {P}"))

    # hoja lado a lado original | final
    ok_imgs = []
    for t, f in keep[:4]:
        ok_imgs.append(cv2.resize(f, (270, int(270 * f.shape[0] / f.shape[1]))))
    if ok_imgs:
        hmax = max(i.shape[0] for i in ok_imgs)
        ok_imgs = [cv2.copyMakeBorder(i, 0, hmax - i.shape[0], 0, 4, cv2.BORDER_CONSTANT) for i in ok_imgs]
        cv2.imwrite(os.path.join(out, "cuadros_final.jpg"), np.hstack(ok_imgs))

    # qa_editor
    qa = os.path.join(os.path.dirname(os.path.abspath(__file__)), "qa_editor.py")
    if os.path.exists(qa):
        r = subprocess.run([sys.executable, qa, a.final, "--out", os.path.join(out, "qa_editor")],
                           capture_output=True, text=True)
        rep = os.path.join(out, "qa_editor", "informe.md")
        res = open(rep).read() if os.path.exists(rep) else ""
        rows.append(("qa_editor: marco amplio, tiriteo, brazos cortados", "Resultado: PASA" in res,
                     "ver qa_editor/informe.md"))

    rows = [(c, (None if ok is None else bool(ok)), d) for c, ok, d in rows]
    bad = [r for r in rows if r[1] is False]
    unk = [r for r in rows if r[1] is None]
    verdict = "PASA" if not bad and not unk else ("NO PASA, no se entrega" if bad else "INCOMPLETO, no se entrega")
    lines = [f"# Control «de corrido»: {os.path.basename(a.final)}", "",
             f"## Resultado: {verdict}", "",
             f"Final: {W}x{H}, {dur:.1f} s. Originales: " + "; ".join(osz), "",
             "| Control | Resultado | Detalle |", "|---|---|---|"]
    rows = [(c, (None if ok is None else bool(ok)), d) for c, ok, d in rows]
    for c, ok, d in rows:
        lines.append(f"| {c} | {'✅' if ok else ('❌' if ok is False else '⚠️ no verificable')} | {d} |")
    lines += ["", "## Lo que este control no ve (revisar a mano)",
              "- Subtítulos: hechos en CapCut/Edits, a la altura del pecho, mayúscula inicial, sin caja.",
              "- Eco y calidad de voz: escuchar con audífonos contra el original (manda el oído de Vale).",
              "- Mejor toma: si hay 2 tomas, se elige por intención y calidez, no por fluidez."]
    open(os.path.join(out, "informe.md"), "w").write("\n".join(lines))
    print("\n".join(lines))
    sys.exit(0 if verdict == "PASA" else 1)


if __name__ == "__main__":
    main()
