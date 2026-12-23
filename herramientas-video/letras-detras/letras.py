"""Dibujo de las letras y medida de legibilidad. Lo usan detras.py y control_detras.py."""
import os
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

AQUI = os.path.dirname(os.path.abspath(__file__))
W, H, X0, X1, Y0 = 1080, 1920, 60, 940, 300
TAPADO_MAX = 0.20       # parte de la altura de una letra que la cabeza puede tapar (Online v2: «Onlin», «Camb…r», «prá…ticas»)


class NoCabe(ValueError):
    pass


def _fuentes(f):
    g = ImageFont.truetype(os.path.join(AQUI, "Fraunces.ttf"), f["tam"])
    ejes = {b"Weight": 700, b"Optical Size": 40, b"Softness": 100}
    g.set_variation_by_axes([ejes.get(e["name"], e["default"]) for e in g.get_variation_axes()])
    return g, ImageFont.truetype(os.path.join(AQUI, "Inter-Medium.otf"), 52)


def con_mayuscula(f):
    """Cada línea parte con mayúscula (regla de Vale, 9 y 23 dic): «Después de / Separarte»."""
    f = dict(f)
    for k in ("chica", "grande"):
        i = next((i for i, c in enumerate(f.get(k) or "") if c.isalnum()), None)
        if i is not None:
            f[k] = f[k][:i] + f[k][i].upper() + f[k][i + 1:]
    return f


def dibujar(f):
    """Devuelve la máscara de la frase (0-255) y revisa que quepa en la zona segura."""
    im = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(im)
    g, s = _fuentes(f)
    cx = f.get("x", (X0 + X1) // 2)
    b = d.textbbox((cx, f["base"]), f["grande"], font=g, anchor="ms")
    d.text((cx, f["base"]), f["grande"], font=g, anchor="ms", fill=255)
    cajas = [b]
    if f.get("chica"):
        y = b[1] - 26
        cajas.append(d.textbbox((cx, y), f["chica"], font=s, anchor="ms"))
        d.text((cx, y), f["chica"], font=s, anchor="ms", fill=255)
    if min(c[0] for c in cajas) < X0 or max(c[2] for c in cajas) > X1 or min(c[1] for c in cajas) < Y0:
        raise NoCabe(f"«{f['grande']}» sale de la zona x {X0}-{X1}, y desde {Y0}")
    return np.asarray(im)


def sombrear(f):
    """Sombra del estilo crema (0-255): compacta en la palabra grande y más marcada en la línea chica, que es la que menos se lee.
    Ajustada el 23 dic con la auditoría de ChatGPT, que veía una aureola gris en la anterior (desenfoque 14 al 70 %)."""
    grande = dibujar({**f, "chica": ""})
    s = cv2.GaussianBlur(grande, (0, 0), 9).astype(np.float32) * .6
    if f.get("chica"):
        s = np.maximum(s, cv2.GaussianBlur(cv2.subtract(dibujar(f), grande), (0, 0), 6).astype(np.float32) * .85)
    return np.roll(s, 3, axis=0).astype(np.uint8)


def letras(f):
    """[(letra, y0, y1, x0, x1, máscara)] de la palabra grande, una por una."""
    g, _ = _fuentes(f)
    izq = f.get("x", (X0 + X1) // 2) - g.getlength(f["grande"]) / 2
    salida = []
    for i, c in enumerate(f["grande"]):
        if c.isspace():
            continue
        x = izq + g.getlength(f["grande"][:i + 1]) - g.getlength(c)
        im = Image.new("L", (W, H), 0)
        ImageDraw.Draw(im).text((x, f["base"]), c, font=g, anchor="ls", fill=255)
        m = np.asarray(im) > 128
        ys, xs = np.where(m.any(1))[0], np.where(m.any(0))[0]
        y0, y1, x0, x1 = ys[0], ys[-1] + 1, xs[0], xs[-1] + 1
        salida.append((c, y0, y1, x0, x1, m[y0:y1, x0:x1]))
    return salida


def tapado(ls, oculto):
    """Para cada letra, qué parte se pierde: la mayor entre la altura (filas con más de la mitad tapada) y el área.
    oculto: imagen booleana de 1080x1920, True donde no se ve lo que hay detrás."""
    r = []
    for c, y0, y1, x0, x1, m in ls:
        o = oculto[y0:y1, x0:x1] & m
        filas = m.sum(1)
        r.append((c, float(max((o.sum(1) > filas / 2)[filas > 0].mean(), o.sum() / m.sum()))))
    return r
