-- Proceso con plan claro (7 dic 2026): servicio de 12 sesiones de psicoterapia
-- individual que se paga completo al inicio ($1.200.000, Flow, tarjeta en cuotas).
--
-- Es una sección COMPLETAMENTE APARTE de las reservas y de la vitrina:
--   * tabla propia (proceso_inscripciones); no toca bookings ni services_catalog;
--   * pagos con orden "PC-<id>" y endpoints propios (/api/proceso/flow-confirm);
--     el webhook de reservas (/api/flow/confirm) nunca recibe estos pagos;
--   * NO emite boleta automática: Valentina emite UNA boleta de honorarios por
--     el total el día del pago y anota aquí el folio; los certificados de
--     atención (sesiones 4, 8 y 12) usan las fechas reales anotadas en `sesiones`.
--   * Apagado por defecto (proceso_activo = 'false'): el público ve un 404.
--
-- Migración solo aditiva: se puede correr en el SQL Editor de Supabase sin
-- afectar nada existente. Para deshacerla: drop table public.proceso_inscripciones;
-- y borrar las 3 filas de settings.

create table if not exists public.proceso_inscripciones (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  email                 text not null,
  phone                 text,
  rut                   text,                 -- para la boleta (null = sin RUT chileno)
  status                text not null default 'pending_payment'
                        check (status in ('pending_payment', 'paid', 'finished', 'cancelled', 'expired')),
  amount                integer not null check (amount >= 0),
  -- Medio elegido: 'flow' (tarjeta, hasta 6 cuotas) o 'transferencia' (precio menor;
  -- el cupo se guarda 48 h esperando la transferencia y se confirma a mano).
  metodo                text not null default 'flow' check (metodo in ('flow', 'transferencia')),
  flow_token            text unique,
  flow_order            text,
  paid_at               timestamptz,
  payment_note          text,
  confirmation_sent_at  timestamptz,
  -- Condiciones aceptadas antes de pagar (respaldo ante un contracargo).
  terms_version         text not null,
  terms_accepted_at     timestamptz not null,
  terms_ip              text,
  -- Boleta única por el total (emitida a mano, fuera del sistema automático).
  boleta_folio          text,
  boleta_fecha          date,
  -- Fechas reales de las sesiones realizadas ("YYYY-MM-DD"), para los certificados.
  sesiones              jsonb not null default '[]'::jsonb,
  -- Inasistencias ("YYYY-MM-DD"): se descuentan de las 12 sesiones pero NUNCA
  -- aparecen en el certificado (que solo acredita sesiones realizadas).
  faltas                jsonb not null default '[]'::jsonb,
  -- Certificados de atención entregados: {"4": "2027-01-10", "8": …, "12": …}
  certificados          jsonb not null default '{}'::jsonb,
  admin_note            text,                 -- notas administrativas, nunca clínicas
  origen                jsonb,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists proceso_inscripciones_status_idx on public.proceso_inscripciones (status, created_at);
create index if not exists proceso_inscripciones_email_idx  on public.proceso_inscripciones (lower(email));

alter table public.proceso_inscripciones enable row level security;
revoke all on public.proceso_inscripciones from anon, authenticated;
grant select, insert, update, delete on public.proceso_inscripciones to service_role;

insert into public.settings (key, value) values
  ('proceso_activo', 'false'),
  ('proceso_cupos',  '2'),
  ('proceso_precio', '1302000'),                 -- con tarjeta (Flow, hasta 6 cuotas sin interés)
  ('proceso_precio_transferencia', '1200000'),   -- por transferencia
  ('proceso_datos_transferencia', '')            -- datos bancarios que ve quien elige transferencia
on conflict (key) do nothing;
