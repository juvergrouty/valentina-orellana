-- Calidad de las consultas (30 nov 2026, pedido de Vale para medir anuncios el 7 y 14 dic).
-- Aplicada a mano en Supabase el 30 nov 2026; este archivo deja el registro.
-- Sin datos clínicos: solo si la consulta calificó o por qué se descartó.
alter table seguimiento_personas add column if not exists calificacion text
  check (calificacion in ('calificada','descartada','pendiente'));
alter table seguimiento_personas add column if not exists motivo_descarte text
  check (motivo_descarte in ('fonasa','no_puede_pagar','no_responde','otro'));
comment on column seguimiento_personas.calificacion is
  'Consultas: calificada = aceptó precio y es particular; descartada = ver motivo_descarte; pendiente = sin definir aún';
update seguimiento_personas set calificacion = 'pendiente' where tipo = 'consulta' and calificacion is null;
