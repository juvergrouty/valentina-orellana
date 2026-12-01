# Revisión de los 14 clips de la semana 1 (1 dic 2026)

Revisé los 28 videos (_TikTok e _IG) contra el estándar de los anuncios. Medí cada corte en la forma de onda (±80 ms), el aire al final, los silencios internos, el color, la ropa contra el fondo, el tiempo de entrada de los subtítulos y el audio (LUFS). Los tiempos de cada palabra salen de una transcripción automática y los verifiqué contra la energía del audio.

## Lo que encontré en los originales

- **Cortes que se comen sílabas o dejan colar la palabra siguiente.** El 1 termina en «Porque,», el 6 corta «activador» a 70 ms del final, el 10 deja entrar «Y después» y el 14 termina pegado a «segura».
- **Finales sin aire.** Solo 4 de 14 tenían ≥ 0,4 s de silencio después de la última palabra (el 2, 3, 5 y 8). Los otros cortaban entre 0 y 0,2 s después.
- **Partes lentas.** Todos tenían silencios internos de más de 0,35 s, y varios pasaban de 0,8 s: 1,3 s en el 5, 1,1 s en el 9 y 0,9 s en el 2.
- **Subtítulos.** En TikTok la palabra dorada va casi a tiempo (mediana +0,01 s), pero hay bloques que entran hasta 0,5 s tarde, porque se retrasaban a propósito para cumplir el mínimo de duración. En IG los bloques se atrasaban igual. Además, en los clips 9, 10 y 11 el subtítulo tapaba la boca.
- **Color.** En la cápsula 3 (clips 9, 10 y 11) la piel se ve demasiado anaranjada y saturada. En la cápsula 4 (2, 5 y 6) el suéter negro se funde con el marco oscuro de la ventana. En la cápsula 2 (1, 13 y 14) la piel se ve algo pálida y fría. En la cápsula 5 (4 y 12) la ventana está quemada detrás.
- **Audio.** Todos están entre −13,7 y −14,6 LUFS y la voz se escucha clara. Eso está bien.
- **Contenido incompleto.** El 6 terminaba a mitad de frase («…aparece ese activador,»), el 7 cortaba justo antes del remate («Pero cuando aparece una relación más estable, algo no prende») y el 13 terminaba en «Necesitas trabajar otra cosa,».

## Puntajes (1–10) y decisión

| # | Clip | Gancho | Contenido | Edición (original) | Color | Audio | Decisión |
|---|---|---|---|---|---|---|---|
| 1 | No te falta leer más | 9 — frase corta que te contradice de entrada | 9 — tres «no te falta» y un remate claro | 5 — termina en «Porque,», sin aire | 7 — piel algo fría | 8 | **Queda** |
| 2 | Un mensaje más corto | 9 — situación que cualquiera reconoce | 8 — tres ejemplos y una conclusión | 6 — pausas de 0,9 s | 6 — suéter negro contra marco oscuro | 8 | **Queda** |
| 3 | Ansiedad no es química | 8 — «vuelves a relaciones que te desordenan» se siente personal | 8 — tres pares que se confunden | 6 — pausas de 0,5–0,7 s | 8 | 8 | **Queda** |
| 4 | Pedir autorización | 7 — el «si…» es largo y el remate llega a los 3 s | 7 | 7 | 6 — ventana quemada | 8 | Descartado |
| 5 | Respondes desde lo que temes | 9 — contraste fuerte en una sola línea | 8 | 5 — pausas de hasta 1,3 s | 6 — suéter negro | 8 | **Queda** |
| 6 | Saberlo en calma | 8 — la pregunta que todas se hacen | 8 (ahora completo) | 4 — corta «activador» y queda a medias | 6 — suéter negro | 8 | **Queda** |
| 7 | ¿Extrañas amor o activación? | 10 — la mejor frase de la semana | 8 (ahora con remate) | 5 — sin aire y sin remate | 8 | 8 | **Queda** |
| 8 | La calma puede sentirse rara | 7 — el «si aprendiste…» tarda en llegar | 8 | 6 | 8 | 8 | Descartado |
| 9 | No empezó anoche | 10 — juego de palabras que obliga a seguir mirando | 9 | 5 — sin aire, pausas de 1,1 s, subtítulo sobre la boca | 5 — piel anaranjada | 8 | **Queda** |
| 10 | Ganó la urgencia | 8 — «ya habías dicho que no le ibas a escribir» | 8 | 4 — se cuela «Y después» | 5 — piel anaranjada | 8 | **Queda** |
| 11 | Lo explica, no lo justifica | 7 — abre con una idea abstracta | 8 | 6 | 5 — piel anaranjada | 8 | Descartado |
| 12 | No siempre es duda | 6 — gancho débil | 7 | 7 | 6 — ventana quemada | 8 | Descartado |
| 13 | No necesitas otra explicación | 8 — se dirige directo a quien ya lo entendió todo | 7 (ahora completo) | 5 — queda a medias | 7 — piel algo fría | 8 | **Queda** |
| 14 | Lo que aprendiste | 6 — en tercera persona, se siente lejano | 7 | 6 — final pegado | 7 | 8 | Descartado |

Quedan 9 clips: 1, 2, 3, 5, 6, 7, 9, 10 y 13. Se descartan 5: 4, 8, 11, 12 y 14. Ninguno de los descartados llega a 8 en gancho.

## Correcciones aplicadas a los 9 que quedan

Todo se armó de nuevo desde las grabaciones originales (`Capsula*.MOV`). Los videos quedaron en `corregidos_1dic/`. No toqué ni borré los originales.

- **Cortes.** Un corte solo cae en un tramo de silencio real (bajo ruido de fondo + 11,5 dB) y nunca donde empieza una palabra. Cada corte deja 0,12–0,14 s de aire a cada lado y lleva un fundido de audio de 12–25 ms. Al final, la cola suave de la última palabra (las «s», las «n») queda completa antes de cortar.
- **Finales con aire.** Todos tienen 0,45 s después de la última palabra. Cuando la grabación sigue hablando enseguida, el último cuadro se sostiene en silencio en vez de dejar colar la palabra siguiente.
- **Partes lentas.** Acorté los silencios internos de más de 0,35 s a ~0,28 s. Quedan unos pocos huecos de 0,4–0,7 s que no corté a propósito porque tienen respiración o el final suave de una palabra, y cortarlos se comería sílabas: 1 en el 1, 2 en el 3, 2 en el 7 y 1 en el 13. Los demás «huecos» que marca la energía en el 2, 6 y 9 son habla suave (hay palabras adentro), no silencio.
- **Contenido completo.** El 6 ahora termina en «…Se prueba cuando aparece ese activador.», el 7 incluye el remate «Pero cuando aparece una relación más estable, algo no prende.» y el 13 completa «…cuando se transforma en una adicción.».
- **Color.** En la cápsula 3 (9 y 10) bajé el naranja de la piel (−14 % de saturación general y −12 % extra en tonos piel) y la enfrié un poco. En la cápsula 4 (2, 5 y 6) levanté levemente los negros para que el suéter se separe del marco oscuro, suavicé las altas luces de la ventana y le di un poco de calidez. En las cápsulas 2 y 6 (1, 3, 7 y 13) agregué calidez suave en los medios tonos. No subí la saturación en ninguno.
- **Encuadre.** Reencuadré a partir de la posición de la cara: el mentón queda en y≈975 y el subtítulo nunca tapa la cara ni la boca (antes la tapaba en el 9 y el 10). Bajo la línea de los subtítulos viejos quemados, la imagen se desenfoca y oscurece en vez de mostrar una franja plana.
- **Subtítulos.** Cada bloque entra 0,04 s antes de que empiece su primera palabra. Ninguno entra tarde. Los bloques muy cortos se juntan con el vecino en vez de atrasarse, y ninguno dura menos de 1,2 s. Va con mayúscula cuando empieza una oración. Cuando el bloque sigue una frase después de una coma, va en minúscula, porque es lo correcto ortográficamente.
- **Audio.** Filtro de graves, compresión suave y normalización a −14 LUFS en dos pasadas (pico ≈ −4,4 dBFS).

### Medición final (TikTok; IG es el mismo corte más la tarjeta final de 2,6 s)

| # | Duración TikTok (antes → ahora) | Cortes internos | Energía máx. en cortes (dB sobre ruido; voz ≥ 14) | Aire final | Subtítulo vs palabra | Bloque mín. | LUFS TikTok / IG |
|---|---|---|---|---|---|---|---|
| 1 | 11,5 s → 11,1 s | 3 | 9,8 | 0,45 s | entra 0,04 s antes | 1,39 s | -14,3 / -14,3 |
| 2 | 10,8 s → 10,1 s | 4 | 11,3 | 0,45 s | entra 0,04 s antes | 2,16 s | -14,0 / -14,0 |
| 3 | 15,2 s → 13,9 s | 4 | 10,1 | 0,45 s | entra 0,04 s antes | 1,44 s | -14,2 / -14,2 |
| 5 | 11,9 s → 10,0 s | 6 | 11,2 | 0,45 s | entra 0,04 s antes | 2,18 s | -14,0 / -14,0 |
| 6 | 13,8 s → 14,1 s | 3 | 11,1 | 0,45 s | entra 0,04 s antes | 1,71 s | -14,0 / -14,0 |
| 7 | 14,8 s → 16,6 s | 7 | 14,0 | 0,45 s | entra 0,04 s antes | 1,23 s | -14,4 / -14,4 |
| 9 | 11,6 s → 10,5 s | 2 | 18,2 | 0,45 s | entra 0,04 s antes | 1,22 s | -14,6 / -14,6 |
| 10 | 8,6 s → 8,7 s | 1 | 11,5 | 0,45 s | entra 0,04 s antes | 1,24 s | -14,3 / -14,4 |
| 13 | 8,4 s → 15,1 s | 4 | 12,0 | 0,45 s | entra 0,04 s antes | 1,47 s | -14,0 / -14,0 |

Las dos marcas de energía altas no son cortes en la voz. En el 9 (18,2) es el inicio del archivo: ella habla desde el primer cuadro y no se cortó nada. En el 7 (14,0) es una respiración justo después de «algo no prende», no una palabra.

## Para que Vale confirme de oído

- **Clip 3:** la transcripción automática duda entre «y no porque *haya* más amor» y «y no porque *ahí hay* más amor». Dejé «haya», como estaba antes.
- **Clip 13:** «y aun así sigues igual» se escucha rápido. La máquina lo transcribe como «aún sí que es igual».

## Archivos

- `corregidos_1dic/*.mp4`: los 9 clips corregidos, en TikTok e IG.
- `corregidos_1dic/hoja_contacto_TikTok.jpg` y `hoja_contacto_IG.jpg`: 5 cuadros por video (inicio, 30 %, 55 %, 80 % y final). La línea roja marca y = 1240 y las naranjas, el 12 % superior y el 15 % derecho.

