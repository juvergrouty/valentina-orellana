-- Medición semanal de canales (Meta vs Google). Correr en el editor SQL de Supabase.

-- 1) Calidad de consultas por canal y semana de llegada
select to_char(date_trunc('week', creado_at at time zone 'America/Santiago'),'YYYY-MM-DD') semana,
  canal, calificacion, motivo_descarte, count(*)
from seguimiento_personas where tipo = 'consulta'
group by 1,2,3,4 order by 1,2,3,4;

-- 2) Primeras sesiones pagadas por canal y semana (últimos 60 días).
-- Canal: el de la consulta registrada en el Embudo (por los últimos 8 dígitos del teléfono);
-- si no hay consulta registrada, el origen web de la reserva; si no, «Sin confirmar».
with pagadas as (
  select b.*, row_number() over (
    partition by right(regexp_replace(coalesce(b.patient_phone,''),'\D','','g'),8) order by b.paid_at) rn
  from bookings b where b.paid_at is not null
), primeras as (select * from pagadas where rn = 1 and paid_at >= now() - interval '60 days')
select to_char(date_trunc('week', p.paid_at at time zone 'America/Santiago'),'YYYY-MM-DD') semana,
  coalesce(s.canal, p.origen->>'canal', 'Sin confirmar') canal, count(*) primeras
from primeras p
left join lateral (
  select canal from seguimiento_personas s
  where s.tipo = 'consulta'
    and right(s.telefono,8) = right(regexp_replace(coalesce(p.patient_phone,''),'\D','','g'),8)
  limit 1) s on true
group by 1,2 order by 1,2;
