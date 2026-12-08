-- 0029_asistente_whatsapp.sql - asistente de WhatsApp (pedido de Vale, 22 nov 2026).
--
-- Ejecutar UNA VEZ en el SQL Editor de Supabase, cuando Vale lo apruebe (NO esta aplicada).
-- Aditiva e idempotente: crea dos tablas nuevas, una columna opcional en seguimiento_personas
-- (de 0027) y los ajustes del asistente, todos APAGADOS. ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024).
-- Numero 0029 porque la 0028 es del link de pago a una hora (rama link-pago-hora).
-- Sin esta migracion el sitio funciona igual: el webhook de WhatsApp sigue con los seguimientos
-- y el asistente no responde nada; /admin/asistente avisa que falta la 0029.
--
-- Privacidad (Ley 21.719): datos minimos.
--  * Se guarda el texto de los mensajes SOLO para que el asistente siga la conversacion y Vale vea
--    lo que respondio, y se BORRA solo a los N dias (settings.asistente_retencion_dias, 7 por
--    defecto). Las filas de mensajes se borran a los 30 dias. Lo hace /api/cron/asistente.
--  * Un mensaje con palabras de riesgo NUNCA se guarda: queda la fila sin texto (texto = null).
--  * El asistente pide no contar el motivo de consulta por chat (eso se ve en la sesion).
--  * Regla del proyecto: RLS sin politicas para anon/authenticated + permisos a service_role.

create table if not exists public.asistente_conversaciones (
  id                    uuid primary key default gen_random_uuid(),
  telefono              text not null check (telefono ~ '^[0-9]{8,15}$'),
  nombre                text check (nombre is null or char_length(nombre) <= 120),
  -- activa: el asistente responde | vale: Vale escribio o la tomo (el asistente se calla)
  -- riesgo: palabras de crisis (se calla y se avisa a Vale) | pausada: algo que no sabe, queja,
  -- tope de mensajes o error (espera a Vale) | ignorada: no es una consulta (familia, paciente
  -- actual, spam): nunca se responde
  estado                text not null default 'activa'
                        check (estado in ('activa', 'vale', 'riesgo', 'pausada', 'ignorada')),
  motivo                text check (motivo is null or char_length(motivo) <= 200),
  -- De donde llego: { tipo: anuncio|codigo|mensaje_anuncio|directo|prueba, anuncio_id, ctwa_clid,
  -- titular, url, palabra_clave, codigo }. Sirve para el costo por primera sesion pagada.
  origen                jsonb,
  -- Ultimas horas ofrecidas (opcion 1..3): reservar_hora solo puede tomar una de estas.
  opciones              jsonb,
  booking_id            uuid references public.bookings(id) on delete set null,
  link_url              text check (link_url is null or char_length(link_url) <= 500),
  link_vence_at         timestamptz,
  respuestas_total      int not null default 0,
  respuestas_dia        int not null default 0,
  dia_respuestas        date,
  groserias             int not null default 0,
  -- Aviso en el panel (riesgo o chat que paso a Vale) hasta que ella apriete "Ya lo vi".
  aviso_visto           boolean not null default true,
  -- Candado para no responder dos veces cuando llegan varios mensajes seguidos.
  procesando_hasta      timestamptz,
  procesando_token      text,  -- de quien tiene el candado (solo el dueno lo suelta)
  costo_usd             numeric(10,5) not null default 0,
  ultimo_entrante_at    timestamptz,
  ultima_respuesta_at   timestamptz,
  vale_at               timestamptz,
  creado_at             timestamptz not null default now(),
  actualizado_at        timestamptz not null default now()
);
create unique index if not exists asistente_conversaciones_telefono on public.asistente_conversaciones (telefono);
create index if not exists asistente_conversaciones_estado on public.asistente_conversaciones (estado, ultimo_entrante_at);

create table if not exists public.asistente_mensajes (
  id               bigserial primary key,
  conversacion_id  uuid not null references public.asistente_conversaciones(id) on delete cascade,
  -- Id del mensaje en WhatsApp (wamid): evita procesar dos veces el mismo aviso de Meta y
  -- reconocer el eco de un mensaje que mando el propio asistente.
  wamid            text check (wamid is null or char_length(wamid) <= 200),
  direccion        text not null check (direccion in ('entrante', 'asistente', 'vale')),
  tipo             text not null default 'text' check (char_length(tipo) <= 30),
  texto            text check (texto is null or char_length(texto) <= 4000),
  respondido       boolean not null default false,
  riesgo           boolean not null default false,
  riesgo_tipo      text check (riesgo_tipo is null or riesgo_tipo in ('suicidio', 'violencia')),
  creado_at        timestamptz not null default now()
);
create unique index if not exists asistente_mensajes_wamid on public.asistente_mensajes (wamid) where wamid is not null;
create index if not exists asistente_mensajes_conv on public.asistente_mensajes (conversacion_id, id);
create index if not exists asistente_mensajes_pendientes on public.asistente_mensajes (conversacion_id) where direccion = 'entrante' and respondido = false;

-- Origen del anuncio tambien en el CRM del sitio (seguimientos, 0027).
alter table public.seguimiento_personas add column if not exists origen_detalle jsonb;

alter table public.asistente_conversaciones enable row level security;
alter table public.asistente_mensajes enable row level security;
revoke all on public.asistente_conversaciones from public, anon, authenticated;
revoke all on public.asistente_mensajes from public, anon, authenticated;
grant select, insert, update, delete on public.asistente_conversaciones to service_role;
grant select, insert, update, delete on public.asistente_mensajes to service_role;
grant usage, select on sequence public.asistente_mensajes_id_seq to service_role;

-- Ajustes (todos apagados / por defecto). Vale los cambia en /admin/asistente.
--  asistente_modo: apagado | prueba (solo responde al telefono de prueba) | encendido
insert into public.settings (key, value) values
  ('asistente_modo', 'apagado'),
  ('asistente_telefono_prueba', ''),
  ('asistente_modelo', 'claude-opus-5-5'),
  ('asistente_retencion_dias', '7'),
  ('asistente_costo_conversacion', '2400'),
  ('asistente_responder_sin_anuncio', 'false')
on conflict (key) do nothing;

-- DESPUES de aplicar esta migracion: agregar /api/cron/asistente al job de pg_cron (cada 5 min,
-- misma forma que el de seguimientos de 0027). Responde los mensajes que hayan quedado sin
-- respuesta (si una funcion se corto), libera candados viejos y borra textos vencidos:
--
-- select cron.schedule(
--   'asistente-cada-5-min',
--   '*/5 * * * *',
--   $$
--   select net.http_get(
--     url := 'https://www.valentinaorellana.cl/api/cron/asistente',
--     headers := jsonb_build_object(
--       'Authorization', 'Bearer ' || (select value from public.settings where key = 'cron_interno_secret')
--     ),
--     timeout_milliseconds := 60000
--   ) as request_id;
--   $$
-- );
