-- 0032_seguimiento_paso_4p.sql - permitir el paso '4P' (aviso de pago antes de la sesion) en seguimiento_envios.
--
-- El PR #21 (17 dic 2026) agrego el aviso 4P en el codigo, pero la tabla solo aceptaba
-- '1A','1B','2A','3A','4A','resumen'. Cada vuelta del motor (cada 5 min) intentaba registrar el 4P,
-- la base lo rechazaba y quedaba un error "No se pudo registrar un seguimiento" en Registros:
-- 242 errores entre el 18 y el 21 dic y ningun aviso de pago enviado. Aplicada el 21 dic 2026.
--
-- Ejecutar UNA VEZ en el SQL Editor de Supabase. Idempotente. ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024).
alter table public.seguimiento_envios drop constraint if exists seguimiento_envios_paso_check;
alter table public.seguimiento_envios add constraint seguimiento_envios_paso_check
  check (paso in ('1A', '1B', '2A', '3A', '4A', '4P', 'resumen'));
