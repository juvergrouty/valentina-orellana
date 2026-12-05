# Asistente de WhatsApp (22 nov 2026)

Responde en menos de 1 minuto, las 24 horas, a quien escribe desde un anuncio o desde el sitio. Pregunta qué días y horarios le acomodan, ofrece hasta 3 horas reales de la agenda y deja el link de pago de esa hora. Código en `src/lib/asistente/`, panel en `/admin/asistente`, migración `supabase/migrations/0029_asistente_whatsapp.sql` (sin aplicar).

## 0. Motor «horas» (5 dic 2026, el que se enciende primero)

Vale aprobó contratar Kapso Pro para que **el primer mensaje salga con sus horas realmente disponibles**. Sin IA y sin conversar:

1. A quien escribe por primera vez desde un anuncio o el sitio le llega un saludo corto (50 minutos, Las Condes u online, valor según individual o pareja, no Fonasa, boleta para Isapre).
2. Justo después, una **lista** de WhatsApp con 3 horas reales (la presencial más próxima y las 2 online más próximas, en días distintos) y «Ver otras horas». Es lista y no botones porque WhatsApp admite máximo 3 botones.
3. Al tocar una hora se revisa que siga libre y se manda el link corto de esa hora (`/r/<código>`, PR 7), que abre la agenda para pagar. Si se tomó, manda las más cercanas.
4. «Ver otras horas» manda la agenda completa y le pasa el chat a Vale. Cualquier otra cosa que escriba la sigue Vale desde su teléfono, sin respuesta automática.
5. Si Vale escribe desde su app, el asistente se calla en ese chat (eco de coexistencia).

Se elige en el panel, «Cómo responde» → «Solo el primer mensaje con 3 horas reales». Es el valor por defecto. Código: `src/lib/asistente/horasLista.ts` (probado en `horasLista.test.ts`) y `turnoHoras` en `motor.ts`.

## 1. Qué estudiamos y cómo lo superamos

Investigación del 22 nov 2026. Solo se miró lo que se ve desde afuera en los productos comerciales, y el código de los proyectos de código abierto. **No se copió código de ninguno**: todo el asistente se escribió desde cero.

| Referente | Lo que hace mejor | Cómo lo superamos |
|---|---|---|
| AgendaPro (Sofía IA) | Agenda con IA desde el número propio del negocio, cobra un abono en el chat | Habla en la voz de Vale y pregunta los días antes de ofrecer horas. El link de pago es de una sola hora. Detecta crisis. No manda promociones de reactivación |
| Reservo, Encuadrado, Medilink | Recordatorios, portal de reserva, boleta (Encuadrado está hecho para psicólogos) | Ninguno conversa con la persona que llega del anuncio. Este sí, en menos de 1 minuto |
| Doctoralia / Noa | Marketplace y reseñas. Noa Booking sigue «en desarrollo» | Atiende en el WhatsApp de Vale, no en una app ajena, y sigue cada anuncio hasta el pago |
| Kommo, Respond.io | Bandeja de chats, traspaso a una persona con una nota | El traspaso es automático: basta con que Vale escriba desde su app (eco de coexistencia). Le llega un aviso al panel y un correo |
| BuilderBot (MIT), Chatwoot + Hooty (MIT) | Lista negra para callar el bot, estados pendiente/abierto, tope de respuestas | Los mismos patrones, en Supabase y sin servidor extra, más los controles de crisis y de lo que responde Claude |
| Plantillas de n8n, OpenBSP (Supabase) | Candado de escalamiento, ventana de 24 h en la herramienta de envío | Sin duplicados (cada mensaje tiene su id único), candado con dueño y la disponibilidad se vuelve a revisar al reservar. Las plantillas de n8n tienen una licencia que no permite uso comercial: no se usaron |

Patrones que tomamos (sin copiar código):

- Guardar cada mensaje una sola vez (id `wamid` único) y responder 200 a Meta al tiro.
- Pausar el asistente por chat cuando Vale escribe.
- Ponerle tope a las respuestas automáticas.
- Claude propone y el servidor valida: las horas salen de la agenda real, y los montos, fechas y enlaces se revisan antes de enviar.
- Guardar el anuncio de origen (`referral` y `ctwa_clid`) en el primer mensaje.

Estudio completo, con las fuentes: `side-session-notes/…/estudio_asistentes.md`, fuera del repo.

## 2. Cómo funciona

1. Meta → `/api/webhooks/whatsapp`. Los seguimientos (0027) siguen igual. `asistente/webhook.ts` lee el texto, el `referral` y los ecos de Vale.
2. `motor.registrarEventosAsistente` guarda cada mensaje una vez. De un número que no llega desde un anuncio ni el sitio (familia, pacientes) no se guarda nada, salvo que haya palabras de riesgo.
3. Después de responder 200 (con `waitUntil`), `procesarConversacion` toma el candado del chat y junta los mensajes que llegaron seguidos. Luego decide con `reglas.decidir`, sin Claude: apagado o modo prueba, riesgo, paciente actual, chat de Vale, spam, sin anuncio y topes.
4. Primer mensaje: una bienvenida fija en dos mensajes (aviso de asistente automático y privacidad; valores, Isapre, modalidades y la pregunta por días y horarios).
5. Lo demás lo responde Claude (`claude.ts`, Opus 5.5 con esfuerzo bajo) con tres herramientas:
   - `buscar_horas`: usa la misma `calcularDisponibilidad` de `/agenda`.
   - `reservar_hora`: llama a `crearHoraConLink` de la rama `link-pago-hora`. Mientras esa rama no se una, manda `/agenda`.
   - `pasar_a_valentina`.
6. `controlarRespuesta` bloquea horas, fechas, montos o enlaces inventados, y frases de venta o clínicas. Si una respuesta no pasa, no se envía y el chat pasa a Vale.
7. Si hay riesgo, responde con un texto fijo con *4141, 131, 1455 y 133. El chat queda en manos de Vale, le llega un correo URGENTE y nunca más recibe seguimientos.
8. `/api/cron/asistente`, cada 5 min con pg_cron, responde lo que quedó pendiente y borra los textos de más de 7 días.

## 3. Costo mensual estimado (300 chats)

Supuestos: unas 1.900 llamadas a Claude al mes (4 turnos por chat, con herramientas), unos 2.800 tokens fijos que quedan en caché por 1 hora, unos 1.000 tokens variables y 250 de salida por llamada.

| Modelo | Por mes | Por chat |
|---|---|---|
| Claude Opus 5.5 (por defecto) | US$27 a 50 (unos $25.000 a 47.000) | Unos $90 a 160 |
| Claude Sonnet 5.5 | US$14 a 25 | |
| Claude Haiku 5.5 | Menos de US$2 | |

El panel muestra el costo real de cada conversación.

**Mensajes de WhatsApp en Chile** (tarifa oficial de Meta en dólares, vigente desde el 1 oct 2026):

- Cada número tiene 1.000 respuestas de servicio gratis al mes. Desde la 1.001, cada una cuesta US$0,02.
- Lo que se conversa dentro de los 7 días después de que la persona escribe desde un anuncio es gratis.
- Las plantillas fuera de la ventana de 24 horas cuestan US$0,02 si son de servicio (utility) y US$0,0889 si son de marketing. Son las que usan los seguimientos.
- Estimado para su volumen: entre US$0 y 5 al mes.

## 4. Ley 21.719 (vigente el 1 dic 2026) y protocolo de riesgo

- **Primer mensaje:** dice que responde su asistente automático, no Vale. Explica que los datos se usan solo para coordinar la hora, pide no contar detalles de salud y enlaza la política. Solo pide días, horarios, nombre y modalidad.
- **Detalles de salud:** si la persona los cuenta, el asistente responde que eso se conversa en sesión. Esos mensajes no se guardan: la herramienta `no_guardar_detalle_de_salud` y los mensajes de riesgo no dejan el texto.
- **Borrado:** el texto se borra a los 7 días, las filas de mensajes a los 30, y las conversaciones al año sin actividad.
- **Proveedor de IA:** Anthropic. Por sus condiciones comerciales, no entrena con los datos de la API. Su anexo de tratamiento de datos (DPA) viene en esas condiciones. **Vale debe confirmar en la consola de Anthropic que la cuenta tiene aceptadas las condiciones comerciales y el DPA**, y si está en modo HIPAA, como dice el código del transcriptor.
- **Política de privacidad:** la versión 7, en borrador en `condiciones.astro`, agrega la sección «Asistente de WhatsApp», a Anthropic como proveedor y que los datos van a Estados Unidos (eso ya está en la sección de transferencia internacional). El único informe en `Documentos claude/Legal/` es el de atención fuera de Chile. El prompt ya cumple con él: online fuera de Chile pasa a Vale. **Antes de publicar hay que poner la fecha de vigencia.**
- **Modo sin IA:** en «Avanzado», «Sin IA: solo respuestas fijas». Responde las preguntas frecuentes con textos fijos. Para lo demás, manda el link de la agenda y le pasa el chat a Vale. Sirve para encender primero si algo de la IA no está listo.
- **Riesgo:**
  - Se deja de agendar y no se promete cuándo responde Vale. Se le avisa a ella por correo URGENTE al mismo tiempo.
  - No se usa el 1455.
  - Números verificados en minsal.cl y gob.cl: todos gratis y las 24 horas.

    | Tipo de riesgo | Números |
    |---|---|
    | Hacerse daño | *4141 (Línea de Prevención del Suicidio) y SAMU 131 o el servicio de urgencia más cercano |
    | Violencia | 133 (Carabineros), 149 (Fono Familia) y SAMU 131 |

  - **Vale aprueba la lista de frases antes de encender:** está en el panel, en «Palabras de riesgo».
- **Política de IA de WhatsApp** (cláusula 4.7, 23 sep 2026): solo se prohíbe la IA cuando es el servicio principal. Un asistente de agenda de su consulta está permitido. Se exige un camino a una persona, y lo cumple el traspaso a Vale.

## 5. Coexistencia: decidido el 29 de noviembre, por Kapso

Meta solo deja conectar con coexistencia a través de un **Solution Partner o Tech Provider**, y ser Tech Provider exige la verificación del negocio, que le rechazaron dos veces. Por eso la app propia «psicologa» **no se publica** (queda en modo Desarrollo) y el número se conecta por **Kapso** (plan Pro, US$25 al mes: el gratis cuenta 2.000 mensajes al mes, entrantes y salientes).

**Adaptador (29 nov 2026):**

- Recibir: `/api/webhooks/kapso`. En Kapso, el número → Editar → «Webhook destination URL», tipo **meta** (reenvía el aviso original de Meta). Firma `X-Webhook-Signature`: HMAC-SHA256 del cuerpo crudo, hexadecimal, sin prefijo, con `KAPSO_WEBHOOK_SECRET`. El procesamiento es el mismo de `/api/webhooks/whatsapp` (`src/lib/avisoWhatsapp.ts`).
- Enviar: `src/lib/whatsapp.ts` usa `https://api.kapso.ai/meta/whatsapp/v24.0` con `X-API-Key: KAPSO_API_KEY` cuando no hay conexión propia de Meta y están guardados los ids del número (`kapso_phone_number_id`, `kapso_waba_id`, en el panel del asistente).
- El link de una sola hora (`src/lib/horaLink.ts`) ya está conectado en `conectarHoraLink.ts`.

**Respuesta del soporte de Kapso (29 nov 2026, correo de support@kap.so):**

- Coexistencia disponible en Chile en todos los planes, incluido Pro. Meta revisa la elegibilidad de cada número. Compartir el historial se decide al conectar y no se puede cambiar: **no compartirlo** (minimización, Ley 21.719).
- El aviso tipo meta reenvía el aviso de Meta sin cambios, con `smb_message_echoes` y `referral` con `ctwa_clid`. Igual se hace la prueba en Modo prueba antes de encender.
- Por defecto guardan todo mientras el proyecto exista. En Pro: Project settings → Message retention (30 o 90 días, 6 o 12 meses, o personalizado). Se borran las conversaciones cerradas; reducirlo tarda 48 h. Poner el mínimo posible.
- El DPA es parte de sus Términos y se aplica solo, sin firma aparte. Permite tratar los datos en Estados Unidos, Chile y otros países. Datos de salud no HIPAA permitidos. Si cumple la Ley 21.719 lo decide Vale con su abogado.

**Lo que cambia con la coexistencia:**

- **Se mantiene:** la app, el envío gratis desde la app, 6 meses de historial y los anuncios al mismo número.
- **Deja de funcionar:** las listas de difusión, los mensajes temporales, «ver una vez» y WhatsApp para Windows.
- **Hay que hacer:** abrir la app al menos cada 13 días y respaldar los chats antes de conectar.

Plan C si Kapso no sirve: un segundo número solo en la API (un chip de unos $3.000).

## 6. Lo que tiene que hacer Vale

Los pasos están en el panel, en «Pasos para que lleguen los mensajes (Kapso)».

1. Listo (29 nov): Kapso respondió. Al conectar, no compartir el historial y poner la retención al mínimo.
2. Aprobar la lista de palabras de riesgo y los textos fijos (en el panel).
3. El DPA de Kapso se acepta con sus Términos. Confirmar las condiciones comerciales y el DPA en la consola de Anthropic.
4. Aprobar la política de privacidad, versión 7 (agregar a Kapso como proveedor y poner la fecha de vigencia).
5. Aprobar unir esta rama a main (publica el sitio).
6. Aplicar las migraciones 0028 (si falta) y 0029 en el editor SQL de Supabase y crear el job de pg_cron que está comentado al final de 0029.
7. Conectar el número en Kapso, pegar los ids en el panel y poner `KAPSO_API_KEY` y `KAPSO_WEBHOOK_SECRET` en Vercel.
8. Agregar un medio de pago en WhatsApp Manager.
9. Probar en «Modo prueba» con otro celular, incluida la prueba de contestar ella desde la app.
10. Encender, con IA o en modo sin IA.
