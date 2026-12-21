-- 0032_preferencias_correo.sql - baja del correo masivo a pacientes (decision de Vale, 10 dic 2026, hallazgo H3).
--
-- APLICADA el 18 dic 2026 con el OK de Vale (tabla creada, RLS activo, sin politicas).
-- Aditiva e idempotente: solo crea una tabla nueva. ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024).
-- Sin esta migracion el envio masivo NO sale (el panel avisa que falta la 0032): no se puede mandar
-- un correo con enlace de baja si la baja no se puede guardar. Los correos de la atencion
-- (confirmacion, pago, recordatorio, boleta) no dependen de esta tabla y siguen saliendo.
--
-- Una fila por direccion de correo (en minusculas). Guarda solo la preferencia, sin datos de salud:
--  * recibe_informativos = false: la persona se dio de baja (enlace del correo, boton 1 clic del
--    programa de correo, o queja de spam avisada por Resend).
--  * rebotado_at: Resend aviso que la direccion rebota. Se excluye del masivo aunque Vale apriete
--    "Listo" en el aviso de rebote del panel.
-- El enlace de baja lleva el id de la fila firmado (HMAC con ADMIN_SECRET), nunca el correo.
-- Regla del proyecto: RLS sin politicas para anon/authenticated + permisos explicitos a service_role.
create table if not exists public.preferencias_correo (
  id                   uuid primary key default gen_random_uuid(),
  email                text not null check (char_length(email) between 3 and 200 and email = lower(email)),
  recibe_informativos  boolean not null default true,
  baja_at              timestamptz,
  baja_origen          text check (baja_origen is null or baja_origen in ('enlace', 'un_clic', 'queja', 'panel')),
  alta_at              timestamptz,
  rebotado_at          timestamptz,
  creado_at            timestamptz not null default now(),
  actualizado_at       timestamptz not null default now()
);
create unique index if not exists preferencias_correo_email on public.preferencias_correo (email);

alter table public.preferencias_correo enable row level security;
grant select, insert, update on public.preferencias_correo to service_role;
