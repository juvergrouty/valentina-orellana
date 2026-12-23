"""Pone palabras detrás de la cabeza de Vale. Correr en la nube, no en el Mac.

Uso: python3 detras.py video.mp4 salida.mp4 --frases frases.json [--hasta s]
frases.json: [{"chica": "3 cosas", "grande": "prácticas", "entra": 1.2, "sale": 4.8}]
Opcionales por frase: "tam" (tamaño máximo, por defecto 190), "base", "x" (centro, por defecto 500) y
"color" («crema» o «verde»).
Estilo por defecto, elegido por Vale el 23 dic: crema con sombra suave. Si el brillo de la pared pasa de 225 usa verde,
porque ahí el crema casi no se lee (probado en Cinco minutos). Cada línea parte con mayúscula, aunque venga en minúscula.
Si es el gancho del inicio, "entra": 0: se ve desde el primer cuadro (sirve de portada). Dejar 3 a 3,5 s.

La altura la calcula solo: la palabra queda lo más baja posible sin que la cabeza tape más del 20 % de la altura de
ninguna letra en toda la aparición. Si no cabe, achica la letra hasta 110; si tampoco, se detiene y dice qué cambiar.
Deja salida_frases.json con lo que usó, para control_detras.py.
"""
import argparse
import json
import subprocess
import sys

import cv2
import numpy as np
import onnxruntime as ort

from letras import AQUI, H, TAPADO_MAX, W, NoCabe, con_mayuscula, dibujar, letras, sombrear, tapado

COLOR = {"crema": (225, 247, 255), "verde": (31, 41, 34)}   # BGR
TAM_MIN = 110


def leer_mascaras(video, frases, hasta):
    """Recorte de la persona, con memoria entre cuadros, en cada tramo con letras (y 1 s antes, para que se estabilice)."""
    ses = ort.InferenceSession(AQUI + "/rvm_mobilenetv3.onnx")
    cap = cv2.VideoCapture(video)
    fps, mascaras, r, n = cap.get(5), {}, None, 0
    while True:
        ok, im = cap.read()
        t = n / fps
        if not ok or t >= hasta:
            return fps, mascaras
        if any(f["entra"] - 1 <= t < f["sale"] for f in frases):
            r = r or [np.zeros((1, 1, 1, 1), np.float32)] * 4
            x = cv2.cvtColor(im, cv2.COLOR_BGR2RGB).astype(np.float32).transpose(2, 0, 1)[None] / 255
            _, al, *r = ses.run(None, {"src": x, "r1i": r[0], "r2i": r[1], "r3i": r[2], "r4i": r[3],
                                       "downsample_ratio": np.array([.25], np.float32)})
            if any(f["entra"] <= t < f["sale"] for f in frases):
                mascaras[n] = (al[0, 0] * 255).astype(np.uint8)
        else:
            r = None
        n += 1


def ubicar(f, oculto):
    """Elige tamaño y altura para que ninguna letra pierda más de TAPADO_MAX."""
    def peor(g):
        return max(tapado(letras(g), oculto), key=lambda z: z[1])
    if "base" in f:
        g = {"tam": 190, **f}
        dibujar(g)
        if peor(g)[1] > TAPADO_MAX:
            raise NoCabe(f"«{f['grande']}» con base {f['base']}: la cabeza tapa {peor(g)[1]:.0%} de la «{peor(g)[0]}»")
        return g
    coronilla = int(np.where(oculto.sum(1) > 40)[0][0])
    motivo = "sin espacio sobre la cabeza"
    for tam in range(f.get("tam", 190), TAM_MIN - 1, -10):
        for base in range(coronilla + 40, 300, -4):
            g = {**f, "tam": tam, "base": base}
            try:
                dibujar(g)          # primero: si no cabe en el ancho, letras() recibiría una máscara vacía
            except NoCabe as e:
                motivo = str(e)
                break
            if peor(g)[1] > TAPADO_MAX:
                continue
            return g
    raise NoCabe(f"{motivo}. La coronilla está en y {coronilla}: con letras conviene "
                 "entre 500 y 560 (encuadre un poco más abierto). Si no, quitar la línea chica o poner una palabra corta al costado con «x».")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("video")
    p.add_argument("salida")
    p.add_argument("--frases", required=True)
    p.add_argument("--hasta", type=float, default=1e9, help="para una prueba corta")
    a = p.parse_args()
    frases = [con_mayuscula(f) for f in json.load(open(a.frases, encoding="utf-8"))]
    fps, mascaras = leer_mascaras(a.video, frases, a.hasta)
    capas = []
    for i, f in enumerate(frases):
        tramo = [m for n, m in mascaras.items() if f["entra"] <= n / fps < f["sale"]]
        if not tramo:
            sys.exit(f"«{f['grande']}» queda fuera del video")
        try:
            frases[i] = f = ubicar(f, np.max(tramo, axis=0) > 127)
        except NoCabe as e:
            sys.exit(f"NO SE PUEDE: {e}")
        letra = dibujar(f)
        sombra = sombrear(f)
        ys = np.where((sombra | letra).any(1))[0]
        capas.append((letra, sombra, slice(ys[0], ys[-1] + 1)))

    cap, n = cv2.VideoCapture(a.video), 0
    out = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(fps),
                            "-i", "-", "-i", a.video, "-map", "0:v", "-map", "1:a?", "-c:v", "libx264", "-crf", "16",
                            "-pix_fmt", "yuv420p", "-c:a", "copy", *(["-t", str(a.hasta)] if a.hasta < 1e9 else []),
                            "-movflags", "+faststart", a.salida], stdin=subprocess.PIPE)
    while True:
        ok, im = cap.read()
        t = n / fps
        if not ok or t >= a.hasta:
            break
        for f, (letra, sombra, ys) in zip(frases, capas):
            if not f["entra"] <= t < f["sale"]:
                continue
            al = mascaras[n][ys].astype(np.float32) / 255
            if "color" not in f:
                pared = im[ys][(letra[ys] > 0) & (al < .02)].mean()
                f["color"] = "verde" if pared > 225 else "crema"
            op = min(1, (t - f["entra"]) / .15 if f["entra"] > 0 else 1, (f["sale"] - t) / .2)
            libre = (1 - al)[..., None] * op / 255
            z = im[ys].astype(np.float32)
            if f["color"] == "crema":
                s = sombra[ys][..., None] * libre
                z = z * (1 - s) + np.array(COLOR["verde"]) * s
            m = letra[ys][..., None] * libre
            im[ys] = (z * (1 - m) + np.array(COLOR[f["color"]]) * m).astype(np.uint8)
        out.stdin.write(im.tobytes())
        n += 1
    out.stdin.close()
    if out.wait():
        sys.exit("ffmpeg falló")
    json.dump(frases, open(a.salida.rsplit(".", 1)[0] + "_frases.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    for f in frases:
        print(f"«{f['grande']}»: tamaño {f['tam']}, base {f['base']}, color {f['color']}")


if __name__ == "__main__":
    main()
