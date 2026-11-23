# Asistente de WhatsApp (22 nov 2026)

Responde en menos de 1 minuto, las 24 horas, a quien escribe desde un anuncio o desde el sitio. Pregunta qué días y horarios le acomodan, ofrece hasta 3 horas reales de la agenda y deja el link de pago de esa hora. Código en `src/lib/asistente/`, panel en `/admin/asistente`, migración `supabase/migrations/0029_asistente_whatsapp.sql` (sin aplicar).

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

Mensajes de WhatsApp: si la persona llega desde un anuncio, las respuestas dentro de la ventana gratis del anuncio no deberían cobrarse. Para el resto, Meta anunció cambios de precio desde el 1 de octubre de 2026 (1.000 mensajes de servicio gratis al mes por número, según fuentes secundarias). **Hay que confirmarlo en la tarifa de Meta para Chile.**

## 4. Lo que tiene que hacer Vale

Los pasos en Meta están en el mismo panel, en «Pasos en Meta». Antes de encender:

1. Aprobar el push de esta rama.
2. Aplicar la migración 0029 en el editor SQL de Supabase y crear el job de pg_cron que está comentado al final de la migración.
3. Aprobar la nueva versión 7 de la política de privacidad (`condiciones.astro`, sección «Asistente de WhatsApp»). Antes del push hay que poner la fecha de vigencia: hoy dice «borrador».
4. Publicar la app «psicologa» en Meta.
5. Conversar en «Modo prueba» con otro celular.
6. Apretar «Encendido».
