-- 0031_contacto_decisiones.sql - historial de decisiones por contacto en el Embudo (pedido por Vale el 7 dic 2026).
--
-- Ejecutar UNA VEZ en el SQL Editor de Supabase. Aditiva e idempotente: solo crea una tabla nueva.
-- ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024).
-- Sin esta migracion el sitio funciona igual: el Embudo no muestra historial y el boton "Anotar" avisa
-- que falta la 0031.
--
-- Privacidad (Ley 21.719 y etica clinica): solo decisiones administrativas con frases fijas
-- ("Le diste el precio", "Busca Fonasa", "Le ofreciste 3 horas: ..."). Nunca el texto de un mensaje
-- ni lo que la persona conto. La nota manual tiene tope de 200 caracteres (src/lib/decisiones.ts).
-- Se borra sola con la persona (on delete cascade).
create table if not exists public.contacto_decisiones (
  id          bigserial primary key,
  persona_id  uuid not null references public.seguimiento_personas(id) on delete cascade,
  tipo        text not null check (tipo in ('horas_ofrecidas', 'link_enviado', 'agenda_enviada', 'precio', 'eligio_hora',
                'pidio_otras', 'dijo', 'descartada', 'retomar', 'no_escribir', 'reactivada', 'respondio', 'pasa_a_vale', 'seguimiento', 'nota')),
  detalle     text not null check (char_length(detalle) between 1 and 200),
  autor       text not null default 'vale' check (autor in ('vale', 'persona', 'asistente', 'claude', 'sistema')),
  creado_at   timestamptz not null default now()
);
create index if not exists contacto_decisiones_persona on public.contacto_decisiones (persona_id, creado_at desc);
comment on table public.contacto_decisiones is 'Decisiones de cada chat de consulta (sin contenido clinico). Ver src/lib/decisiones.ts.';

alter table public.contacto_decisiones enable row level security;
revoke all on public.contacto_decisiones from public, anon, authenticated;
grant select, insert, delete on public.contacto_decisiones to service_role;
grant usage, select on sequence public.contacto_decisiones_id_seq to service_role;

-- Punto de partida: quien ya estaba marcada "No escribir" queda con esa decision en su historial.
insert into public.contacto_decisiones (persona_id, tipo, detalle, autor, creado_at)
select p.id, 'no_escribir', 'Marcada como no escribir', 'sistema', p.actualizado_at
from public.seguimiento_personas p
where p.tipo = 'consulta' and p.no_escribir
  and not exists (select 1 from public.contacto_decisiones d where d.persona_id = p.id and d.tipo = 'no_escribir');
