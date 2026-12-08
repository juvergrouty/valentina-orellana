# Respaldo semanal cifrado de pacientes (7 dic 2026)

Pedido por Valentina: sacar una copia de los datos de sus pacientes a una nube aparte, bien cifrada,
en una casilla de Gmail creada solo para eso (`respaldo1pacientes@gmail.com`).

## Cómo funciona

- **Llave**: Valentina la crea en `/admin/respaldo` (Más → Respaldo de pacientes). Se genera en su
  navegador con [age](https://age-encryption.org) (paquete `age-encryption`). La llave privada
  (`AGE-SECRET-KEY-1…`) se muestra una sola vez y nunca se envía; ella la guarda en la app Contraseñas
  y en papel. Al servidor llega solo la pública (`age1…`, settings `respaldo_llave_publica`).
- **Contenido**: todas las tablas públicas (menos `TABLAS_OMITIDAS` y los ajustes con secretos) y, por
  cada paciente con contenido clínico, la ficha completa (`recopilarFicha`: PDF + JSON con resúmenes y
  transcripciones descifrados). Cada ficha leída queda en la bitácora del transcriptor (`exportar`,
  fase `respaldo`).
- **Envío**: ZIP → cifrado age → adjunto por Resend a `CORREO_RESPALDO` (fijo en el código). Si pasa de
  ~15 MB se divide en varios correos (cada parte se abre sola).
- **Abrir (restauración)**: en el mismo panel, sección 3: se elige el `.age` y se pega la llave
  privada; se descifra en el navegador. Sin panel: `age -d -i llave.txt archivo.zip.age > archivo.zip`.
- **Fallas**: quedan en settings `respaldo_ultimo` (se ve en el panel) y como alerta del transcriptor
  (`respaldo:semanal`).

Código: `src/lib/respaldo.ts` (puro, probado), `src/lib/respaldoEjecutar.ts`,
`src/pages/api/cron/respaldo.ts`, `src/pages/api/admin/respaldo.ts`, `src/pages/admin/respaldo.astro`.

## Programar (después de publicar y de crear la llave)

Domingo 08:00 UTC (05:00 de Chile en verano, 04:00 en invierno), una hora después de la limpieza
semanal (job 4):

```sql
select cron.schedule(
  'respaldo-semanal-cifrado',
  '0 8 * * 0',
  $$
  select net.http_get(
    url := 'https://www.valentinaorellana.cl/api/cron/respaldo',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select value from public.settings where key = 'cron_interno_secret')
    ),
    timeout_milliseconds := 290000
  ) as request_id;
  $$
);
```

Quitar: `select cron.unschedule('respaldo-semanal-cifrado');`

## Reglas

- Perder la llave privada = respaldos ilegibles para siempre. Por eso se pide guardarla en dos lugares
  y confirmar los últimos 6 caracteres antes de activar.
- La ficha clínica se conserva al menos 15 años (Ley 20.584): no borrar respaldos de la casilla.
- Antes de sacar contenido de sesiones antiguas de la página, hacer y abrir con éxito al menos un
  respaldo (prueba de restauración).
