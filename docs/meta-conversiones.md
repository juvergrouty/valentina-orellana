# Avisar a Meta qué conversaciones terminaron en una primera sesión pagada

Pedido por Vale el 23 nov 2026. Rama `claude/dazzling-borg-7896a0`, sin publicar.
Código: `src/lib/conversionesMetaUtil.ts` (reglas, probadas), `src/lib/conversionesMeta.ts` (base y Meta),
`src/pages/admin/origen-pagos.astro`, tarjeta en Configuración.

## 1. Diagnóstico (con evidencia, 23–24 nov 2026)

**Leyenda:** [V] = verificado en la documentación oficial o en la configuración real; [I] = inferencia.

### Restricciones de Meta para salud

- [V] El píxel de Vale (5567168393508475) ya está clasificado como **restringido**. Se ve en su configuración pública (`connect.facebook.net/signals/config/5567168393508475`):
  - `protectedDataMode` está activo. Es el «Core setup» de Meta: borra los parámetros personalizados y corta las URL al dominio. Solo deja pasar los parámetros estándar: `value`, `currency`, `content_ids` y otros.
  - `restrictedEventNames: CompleteRegistration, Contact, Lead`: Meta **descarta** esos tres eventos.
  - `Purchase` **no** está restringido, y hay audiencias armadas sobre Purchase (`wcaRules`).
- [V] Las etiquetas del navegador (GTM-WQHZZSPS) mandan a Meta justamente los tres eventos bloqueados: `CompleteRegistration` (con «purchase» de la agenda web), `Contact` y `Lead`. **Hoy Meta no recibe ninguna conversión útil del sitio.**
- [V] Meta dice que estas restricciones «pueden ser por país o región, o globales» (business/help/511197658391698). No hay texto oficial que limite la restricción de Purchase a EE. UU. **Falta confirmarlo para Chile en el Administrador de eventos.** Hoy el píxel muestra Purchase permitido.
- [V] Entre la información prohibida, Meta lista la salud mental. Por eso el evento lleva **solo**:
  - el monto y CLP;
  - el código del clic del anuncio;
  - un identificador con hash y sal secreta.

  Nunca lleva nombre, teléfono, correo, servicio, modalidad ni URL.

### El puente capig.datah04.com (error 422 de agosto)

- [V] Ya **no aparece** en ninguna parte del sitio:
  - el código no lo menciona;
  - el contenedor GTM publicado hoy no lo trae;
  - la configuración del píxel no tiene la extensión de puerta de enlace (no hay `capig` ni `datah04`).
- [V] El dominio sigue vivo, detrás de Cloudflare: responde con una redirección 302.
- [I] Por eso el error 422 ya no sale desde el sitio: el puente quedó desconectado. No se pudo ver si sigue creado en el Administrador de eventos, porque eso pide iniciar sesión.
  - Si existe y cobra una suscripción (las puertas de enlace se alojan en la nube de un proveedor), conviene darlo de baja.
  - No hace falta para esta solución.

### Cómo se une una conversación de WhatsApp con el anuncio

- [V] Cuando alguien toca un anuncio que abre WhatsApp, el **primer mensaje** trae `referral.ctwa_clid`. Solo llega por la API (webhook), nunca a la app del teléfono. Hoy los chats llegan a la app de Vale, así que **Meta no tiene cómo saber qué conversación terminó en pago**.
- [V] La rama `asistente-whatsapp` ya guarda `ctwa_clid`:
  - en `asistente_conversaciones.origen`, por teléfono;
  - en `bookings.origen` cuando el asistente crea la hora (`origenReserva`).
- [V] El camino recomendado en esa rama es Kapso (coexistencia). Su webhook «crudo» (`kind: "meta"`) reenvía el aviso original de Meta, con el mismo formato que ya lee `asistente/webhook.ts`. Su puente `api.kapso.ai/meta/whatsapp/v24.0/{dataset}/events` reenvía el evento a Meta con la app de Kapso.
- [V] Para mandar eventos de WhatsApp directo a Meta, la clave necesita `whatsapp_business_manage_events` con acceso avanzado. Eso exige que Meta revise la app de Vale. Con Kapso ese permiso ya lo tiene su app [I: confirmarlo con Kapso, también en coexistencia].
- Lo que se agregó aquí: si Vale agenda desde el panel (o la persona reserva en la web) a alguien que llegó por un anuncio a WhatsApp, el clic se toma de su conversación con el asistente, buscándola por teléfono. Solo si la conversación empezó antes del pago y hace 28 días o menos.

### Qué evento

- **`Purchase`**, estándar.
  - [V] Es uno de los 14 eventos de la API para mensajería y se puede optimizar en anuncios que abren WhatsApp.
  - [V] Meta no lo bloquea hoy en este píxel.
  - Un evento personalizado no sirve para optimizar, y Meta revisa y bloquea los que imitan una compra.
- Solo la **primera sesión pagada** de cada persona. Se compara por correo **o** teléfono, en cualquier formato y con todo su historial.
- WhatsApp: `action_source: business_messaging`, `messaging_channel: whatsapp`, `ctwa_clid` y el id de la cuenta de WhatsApp Business.
- Sitio: `action_source: system_generated`, porque el pago ocurre en Flow, SumUp, la transferencia o el panel, no en una página con el píxel. Lleva `fbc`, armado con el `fbclid` de la visita.

## 2. Qué hace el código

- **Cuándo corre:** cada 5 minutos, al final del cron `boletas-pendientes`, con tiempo propio. No toca ningún flujo de pago.
- **Qué revisa:** todas las reservas pagadas (`paid_at`) de los últimos 7 días (Meta rechaza eventos más antiguos), por cualquier medio:
  - Flow
  - SumUp
  - transferencia
  - pago marcado en el panel
  - link a una hora (`/hora/<token>`)
  - asistente
- **Una sola vez por persona:**
  - un registro `meta-compra:<persona>` en `tareas_envio`;
  - un `event_id` fijo (`pago-<reserva>`) que Meta usa para descartar repetidos.
  - El prefijo `meta-` queda fuera del cron de envíos: no atrasa confirmaciones, boletas ni Pasos.
- **Se apaga solo si falta cualquier cosa:**
  - el interruptor de Configuración;
  - el id del conjunto de datos;
  - la clave.

  Si Meta rechaza la clave o el conjunto de datos, se bloquea hasta que Vale pegue una clave nueva.
- **Código de prueba:** los avisos van a «Probar eventos» con otro nombre de registro (`meta-prueba:`). Al borrar el código, salen de verdad.
- **El sitio ahora guarda el `fbclid`:** va aparte de los toques (`vo_origen.fb`), así que no cambia el canal ni los clics de Google.
- **Medición:** `/admin/origen-pagos` (Más → «De dónde vino cada pago»), con `?formato=json` para la revisión diaria. Muestra cada pago con:
  - su origen: Anuncio de Meta, Anuncio de Google, Orgánico o Sin confirmar (nunca se adivina);
  - qué lo confirma: clic, UTM, mensaje del anuncio o marcado por Vale;
  - cómo se agendó: web, panel, link a una hora o asistente;
  - si se le avisó a Meta.

## 3. Pruebas

- `src/lib/conversionesMetaUtil.test.ts`: 29 pruebas junto con `origen.test.ts`; suite completa 710 de 710. Cubren:
  - qué viaja y qué no;
  - primera sesión con distintos formatos;
  - plazos;
  - apagado, bloqueo y reintentos;
  - el clic de la conversación;
  - `fbclid` aparte.
- Suite completa: ver el último commit. El build pasa y ninguna llave secreta queda en `.vercel/output`.
- **Pendiente:** la revisión visual de Configuración y de `/admin/origen-pagos` con datos reales. Necesita las claves de Supabase en local, o verlo en el sitio una vez publicado.

## 4. Para encenderlo (necesita el OK de Vale; nada de esto está hecho)

| Paso | Quién | Consecuencias verificadas |
|---|---|---|
| A. Confirmar en el Administrador de eventos que Purchase no está restringido para Chile | Claude con Chrome, solo lectura | Ninguna |
| B. Generar la clave de la API de conversiones del conjunto de datos (Administrador de eventos → Configuración → API de conversiones → Generar token) y pegarla en Configuración | Vale (es una clave) | Crea un «usuario del sistema» en su portafolio. No cambia campañas ni presupuesto. Se puede revocar |
| C. Para WhatsApp: conectar Kapso (decisión del 27–28 nov), elegir «Por Kapso», pegar su clave y vincular un conjunto de datos a la cuenta de WhatsApp (`/{WABA}/dataset`) | Vale, con la sesión del asistente | El vínculo del conjunto de datos con WhatsApp hereda la clasificación de salud [I]. Falta confirmar con Kapso que su app tiene el permiso de eventos en coexistencia |
| D. Optimizar campañas por compras | **No ahora** | Cambiar el objetivo reinicia el aprendizaje, y la revisión diaria lo prohíbe. Con pocas primeras sesiones por semana, Meta no sale del aprendizaje (pide unas 50 por semana). Primero medir 2 a 3 semanas |

Sin el paso C, solo se avisan los pagos de quienes llegaron al **sitio** desde Facebook o Instagram, que hoy son pocos (los anuncios abren WhatsApp). El valor principal de inmediato es la **medición** en `/admin/origen-pagos`.

Después de publicar, actualizar la tarea `anuncios-revision-diaria` para que lea `/admin/origen-pagos?formato=json&dias=14`.

## 5. Riesgos aceptados (de las dos revisiones independientes)

- **Teléfono compartido o de relleno.** Un teléfono familiar, o uno como 999999999, une a dos personas: una paciente nueva puede quedar como antigua y no se le avisa a Meta. Se acepta, porque es mejor no avisar que avisar dos veces.
- **El clic de la conversación es por teléfono.** Si dos personas escriben desde el mismo número, el clic del anuncio se atribuye a la que paga.
- **`/hora/<token>` no reenvía el `fbclid` del link.** Casi nunca lo trae, porque esos links se mandan por WhatsApp.
- **Lectura del historial.** El historial completo de pagos se lee cada 5 minutos mientras haya pagos en los últimos 7 días. Con el volumen de la consulta son pocas filas.

## 6. Revisión en el Administrador de eventos (27 nov 2026, solo lectura, con OK de Vale)

- [V] Categoría del conjunto de datos: **«Estado de salud y bienestar»**. «Configuración de Core: Activada».
- [V] Lo único que el conjunto de datos recibió en los últimos 30 días es **PageView** (412). Meta descartó Contact, Lead y CompleteRegistration: ni siquiera aparecen.
- [V] La configuración activa del píxel (27 nov) bloquea solo CompleteRegistration, Contact y Lead. **Purchase se acepta.** Esa lista es la que Meta aplica al conjunto de datos y no distingue país. Los paneles «Administrar categorías» y «Administrar bloqueo de eventos» no abrieron en Chrome (la pestaña no respondía).
- [V] **El conjunto de datos solo está compartido con la cuenta publicitaria antigua «VQS Anuncios» (1415433016150476)**, no con la que tiene las campañas activas («Vínculos Que Sostienen - Ads», 1721602462450014). Para que esas campañas vean los pagos, hay que compartirlo también con la cuenta activa: Configuración → Contenido compartido → «Compartir con cuenta publicitaria». No cambia anuncios ni presupuesto.
- [V] «API de conversiones con Meta: Conexión pendiente». Es otra integración de Meta (la puerta de enlace administrada), que quedó a medias. No se tocó y no hace falta.
- **No se generó la clave.** Meta la muestra una sola vez, y la tarjeta donde se pega todavía no está en el sitio publicado. Se genera recién al publicar, en «Configurar integración directa» → «Configurar sin Dataset Quality API» → «Generar token de acceso».

## 7. Publicado (29 nov 2026, con OK de Vale: «si a los 2»)

- En `main` desde el commit `e6bb7c3`. En vivo: la región sigue siendo pdx1, `/admin/origen-pagos` pide iniciar sesión, la portada guarda `vo_origen.fb` sin crear un toque nuevo y no hay errores en la consola. El aviso queda **apagado** hasta que estén el interruptor, el id del conjunto de datos y la clave.
- Meta: el conjunto de datos 5567168393508475 se conectó a la cuenta publicitaria «Vínculos Que Sostienen - Ads» (Configuración del negocio → Conjuntos de datos → Activos conectados). La cuenta «VQS Anuncios» sigue conectada; no se tocó nada más.
- Ya existe un «Conversions API System User» con acceso parcial al conjunto de datos, creado antes. La clave nueva se genera en Administrador de eventos → Configuración → «Configurar integración directa» → «Configurar sin Dataset Quality API» → «Generar token de acceso», y Vale la pega en el panel, en Configuración → «Meta: avisar los pagos que vienen de anuncios», junto con el id 5567168393508475.
- **Pendiente:** la revisión visual de Configuración y de `/admin/origen-pagos` con la sesión de Vale iniciada (en celular y computador).
