-- 0033_orden_items.sql - lista de la pagina "Mi orden" del panel (pedida por Vale el 26 dic 2026).
--
-- Ejecutar UNA VEZ en el SQL Editor de Supabase. Aditiva e idempotente: solo crea una tabla nueva.
-- ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024).
-- Sin esta migracion el sitio funciona igual: /admin/orden avisa que falta la 0033 y Hoy no muestra su franja.
--
-- tipo:
--   decision  - algo que espera el si de Vale (enlace = donde responder)
--   contenido - publicacion con fecha (programado = ya quedo cargada en la red)
--   idea      - lo que Vale anota desde el panel, con su carpeta
-- clave: nombre fijo de lo que carga Claude, para que cargarlo dos veces no lo duplique ni reabra lo ya hecho.
-- Privacidad (Ley 21.719): aqui NUNCA van nombres ni datos de pacientes. Son tareas del negocio.
create table if not exists public.orden_items (
  id              uuid primary key default gen_random_uuid(),
  tipo            text not null check (tipo in ('decision', 'contenido', 'idea')),
  clave           text unique check (clave is null or char_length(clave) between 3 and 120),
  titulo          text not null check (char_length(titulo) between 1 and 500),
  detalle         text check (detalle is null or char_length(detalle) <= 500),
  carpeta         text check (carpeta is null or char_length(carpeta) <= 40),
  enlace          text check (enlace is null or (enlace like 'https://%' and char_length(enlace) <= 500)),
  fecha           date,
  hora            text check (hora is null or hora ~ '^[0-2][0-9]:[0-5][0-9]$'),
  programado      boolean not null default false,
  estado          text not null default 'abierto' check (estado in ('abierto', 'hecho')),
  creado_at       timestamptz not null default now(),
  actualizado_at  timestamptz not null default now(),
  check (tipo <> 'contenido' or fecha is not null)
);
create index if not exists orden_items_abiertos on public.orden_items (tipo, fecha) where estado = 'abierto';
comment on table public.orden_items is 'Pagina Mi orden del panel: decisiones, publicaciones e ideas. Sin datos de pacientes.';

alter table public.orden_items enable row level security;
revoke all on public.orden_items from public, anon, authenticated;
grant select, insert, update on public.orden_items to service_role;
