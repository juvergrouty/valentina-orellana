-- 0030_consulta_canal.sql - canal de cada consulta nueva, para el Embudo (aprobado por Vale el 29 nov 2026).
--
-- Ejecutar UNA VEZ en el SQL Editor de Supabase. Aditiva e idempotente: solo agrega una columna.
-- ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024).
-- Sin esta migracion el sitio funciona igual: «Consulta nueva» guarda la consulta sin el canal y
-- /admin/embudo avisa que falta la 0030.
--
-- Privacidad (Ley 21.719): el canal dice por donde llego la persona (por ejemplo "Anuncio de Google"),
-- nunca por que consulta. No es un dato clinico. La tabla ya tiene RLS sin politicas (0027).
alter table public.seguimiento_personas add column if not exists canal text
  check (canal is null or char_length(canal) <= 60);
comment on column public.seguimiento_personas.canal is 'Por donde llego la consulta (lista CANALES_CONSULTA en src/lib/embudo.ts). Nunca contenido clinico.';
