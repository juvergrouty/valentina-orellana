"""Control de las letras detrás de la cabeza. Compara el video antes y después de ponerlas.

Uso: python3 control_detras.py antes.mp4 despues.mp4 --frases despues_frases.json
Los dos videos deben empezar en el mismo cuadro. Bloquea la entrega si:
  1. no se lee: en algún cuadro la cabeza tapa más del 20 % de la altura (o del área) de una letra, o la línea chica;
  2. el pelo parpadea sobre las letras: parpadeo que no estaba en el original, con el criterio de qa_editor.py.
Mide las letras que de verdad se ven en el video terminado, no la máscara con que se hizo.
PASA exige además mirar la hoja de bordes que deja al lado.
"""
import argparse
import json
import sys

import cv2
import numpy as np

from letras import TAPADO_MAX, dibujar, letras, tapado

TOLERANCIA = 0.03       # la compresión del video se come un borde de cada letra


def gris(im, ys):
    g = cv2.resize(cv2.cvtColor(im[ys], cv2.COLOR_BGR2GRAY), None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
    return cv2.GaussianBlur(g, (3, 3), 0).astype(np.int16)


def oscila(x, y, z):
    d1, d2 = z - y, y - x
    return (abs(d1) > 25) & (abs(d2) > 25) & (np.sign(d1) != np.sign(d2)) & (abs(z - x) < 10)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("antes")
    p.add_argument("despues")
    p.add_argument("--frases", required=True, help="el .json que deja detras.py (con tam y base)")
    a = p.parse_args()
    frases = json.load(open(a.frases, encoding="utf-8"))
    A, B = cv2.VideoCapture(a.antes), cv2.VideoCapture(a.despues)
    fps, n, hoja = B.get(5), 0, []
    est = []
    for f in frases:
        m = dibujar(f)
        filas = np.where(m.any(1))[0]
        ls = letras(f)
        chica = m > 128
        chica[min(l[1] for l in ls) - 4:] = False
        est.append(dict(f=f, ls=ls, chica=chica, ys=slice(max(0, filas[0] - 40), filas[-1] + 60), hist=[], n=0, peor={}, chica_peor=0, parp=[]))
    while True:
        o1, f1 = A.read()
        o2, f2 = B.read()
        t = n / fps
        n += 1
        if not (o1 and o2):
            break
        for e in est:
            f = e["f"]
            if not f["entra"] + .2 <= t <= f["sale"] - .35:
                continue
            oculto = np.ones(f1.shape[:2], bool)
            oculto[e["ys"]] = cv2.absdiff(f1[e["ys"]], f2[e["ys"]]).max(2) < 12
            for i, (c, v) in enumerate(tapado(e["ls"], oculto)):
                if v > e["peor"].get(i, (c, -1, 0))[1]:
                    e["peor"][i] = (c, v, t)
            if e["chica"].any():
                e["chica_peor"] = max(e["chica_peor"], (oculto & e["chica"]).sum() / e["chica"].sum())
            e["hist"] = (e["hist"] + [(gris(f1, e["ys"]), gris(f2, e["ys"]))])[-3:]
            if len(e["hist"]) == 3:
                nuevo = oscila(*[h[1] for h in e["hist"]]) & ~oscila(*[h[0] for h in e["hist"]])
                h, w = (d - d % 10 for d in nuevo.shape)
                if ((nuevo[:h, :w].reshape(h // 10, 10, w // 10, 10).mean(axis=(1, 3))) > .2).any():
                    e["parp"].append(round(t - 1 / fps, 2))
            if e["n"] % max(1, int((f["sale"] - f["entra"]) * fps / 3)) == 0:
                hoja.append(cv2.resize(f2[200:1000], (540, 400)))
            e["n"] += 1
    falla = False
    for e in est:
        nombre = f"«{e['f']['grande']}»"
        if e["n"] < 3:
            print(f"NO PASA {nombre}: no hay cuadros en su tramo")
            falla = True
            continue
        mal = [f"«{c}» {v:.0%} tapada a los {t:.1f} s" for c, v, t in e["peor"].values() if v > TAPADO_MAX + TOLERANCIA]
        if e["chica_peor"] > .1:
            mal.append(f"línea chica {e['chica_peor']:.0%} tapada")
        falla |= bool(mal or e["parp"])
        print(f"{'NO PASA' if mal or e['parp'] else 'PASA'} {nombre}: "
              + (f"no se lee: {', '.join(mal)}" if mal else f"se lee (letra más tapada {max(v[1] for v in e['peor'].values()):.0%})")
              + f"; parpadeo nuevo en {len(e['parp'])} de {e['n']} cuadros {e['parp'][:8] or ''}")
    if hoja:
        hoja += [np.zeros_like(hoja[0])] * (-len(hoja) % 3)
        cv2.imwrite(a.despues.rsplit(".", 1)[0] + "_bordes.jpg", np.vstack([np.hstack(hoja[i:i + 3]) for i in range(0, len(hoja), 3)]))
    print("RESULTADO:", "NO PASA" if falla else "PASA (falta mirar la hoja de bordes)")
    sys.exit(falla)


if __name__ == "__main__":
    main()
