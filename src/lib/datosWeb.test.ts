// Cambios de datos del 10 dic 2026 (rama claude/datos-web-2026-12-10, ver CAMBIOS-DATOS.md):
//   H2: reserva tomada con Google Calendar caído o desconectado → "revisar: posible choque de agenda".
//   H3: baja del correo masivo (token firmado, preferencia guardada, exclusión de bajas, quejas y rebotes).
// Base en memoria (SupabaseMemoria); no se envía nada ni se toca ninguna base real.
// Correr: pnpm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { SupabaseMemoria } from './transcriptor/pruebas/supabaseMemoria';

const STUB = pathToFileURL(join(import.meta.dirname, 'transcriptor', 'pruebas', 'supabaseGlobal.ts')).href;
register(`data:text/javascript,${encodeURIComponent(`
  let stub;
  export function initialize(d) { stub = d.stub; }
  export async function resolve(spec, ctx, next) {
    const r = await next(spec, ctx);
    return /\\/src\\/lib\\/supabase\\.ts$/.test(r.url) ? { ...r, url: stub, shortCircuit: true } : r;
  }`)}`, { data: { stub: STUB } });

process.env.ADMIN_SECRET = 'secreto-admin-de-prueba-0123456789';

const baja = await import('./bajaCorreo');
const agenda = await import('./revisarAgenda');

let db: SupabaseMemoria;
beforeEach(() => {
  db = new SupabaseMemoria();
  (globalThis as { __voSupabasePrueba?: unknown }).__voSupabasePrueba = db;
});
const RAIZ = join(import.meta.dirname, '..', '..');
const leer = (p: string) => readFileSync(join(RAIZ, p), 'utf8');
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const masDias = (n: number) => new Date(Date.parse(hoy() + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// ─── H3: token de baja ───────────────────────────────────────────────────────────────────────────
test('H3 token: se firma el id (no el correo), se verifica y no se puede alterar', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const t = baja.tokenBaja(id)!;
  assert.ok(t.startsWith(id + '.'));
  assert.doesNotMatch(t, /@/);
  assert.equal(baja.leerTokenBaja(t), id);
  assert.equal(baja.leerTokenBaja(t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')), null, 'firma alterada');
  assert.equal(baja.leerTokenBaja('22222222-2222-4333-8444-555555555555.' + t.split('.')[1]), null, 'otro id con la misma firma');
  assert.equal(baja.leerTokenBaja(t, 'otro-secreto'), null, 'otro secreto');
  assert.equal(baja.leerTokenBaja('no-es-token'), null);
  assert.equal(baja.tokenBaja('camila@ejemplo.cl'), null, 'solo ids, nunca un correo');
  assert.equal(baja.urlPaginaBaja(t), `https://www.valentinaorellana.cl/baja?t=${encodeURIComponent(t)}`);
  assert.deepEqual(baja.cabecerasBaja(t), {
    'List-Unsubscribe': `<https://www.valentinaorellana.cl/api/baja?t=${encodeURIComponent(t)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
});

// ─── H3: a quién se le manda ─────────────────────────────────────────────────────────────────────
test('H3 envío: excluye bajas, quejas y rebotes (tabla y aviso del panel); crea la fila de quien no tenía', async () => {
  db.tablas.preferencias_correo = [
    { id: 'a0000000-0000-4000-8000-000000000001', email: 'baja@ejemplo.cl', recibe_informativos: false, baja_origen: 'enlace', rebotado_at: null },
    { id: 'a0000000-0000-4000-8000-000000000002', email: 'queja@ejemplo.cl', recibe_informativos: false, baja_origen: 'queja', rebotado_at: null },
    { id: 'a0000000-0000-4000-8000-000000000003', email: 'rebota@ejemplo.cl', recibe_informativos: true, rebotado_at: '2026-12-01T00:00:00Z' },
    { id: 'a0000000-0000-4000-8000-000000000004', email: 'sigue@ejemplo.cl', recibe_informativos: true, rebotado_at: null },
  ];
  db.tablas.settings = [{ key: 'correos_rebotados', value: JSON.stringify([{ correo: 'panel@ejemplo.cl', fecha: '', asunto: '', motivo: '' }]) }];
  const r = await baja.prepararDestinatarios([
    { name: 'Baja', email: 'BAJA@ejemplo.cl' }, { name: 'Queja', email: 'queja@ejemplo.cl' }, { name: 'Rebota', email: 'rebota@ejemplo.cl' },
    { name: 'Panel', email: 'panel@ejemplo.cl' }, { name: 'Sigue', email: 'sigue@ejemplo.cl' }, { name: 'Nueva', email: 'Nueva@Ejemplo.cl' },
    { name: 'Nueva repetida', email: 'nueva@ejemplo.cl' },
  ]);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.enviar.map((d) => d.email).sort(), ['nueva@ejemplo.cl', 'sigue@ejemplo.cl']);
  assert.deepEqual(r.excluidos, { baja: 2, rebote: 2 });
  for (const d of r.enviar) assert.ok(baja.leerTokenBaja(d.token), 'token válido');
  const nueva = db.tabla('preferencias_correo').find((f) => f.email === 'nueva@ejemplo.cl');
  assert.ok(nueva && nueva.recibe_informativos === true, 'fila nueva, suscrita');
  assert.equal(db.tabla('preferencias_correo').find((f) => f.email === 'baja@ejemplo.cl')!.recibe_informativos, false, 'no pisa una baja');
});

test('H3 envío: falla cerrado sin ADMIN_SECRET (no hay masivo sin enlace de baja)', async () => {
  const antes = process.env.ADMIN_SECRET;
  delete process.env.ADMIN_SECRET;
  try {
    const r = await baja.prepararDestinatarios([{ name: 'X', email: 'x@ejemplo.cl' }]);
    assert.deepEqual(r, { ok: false, error: 'sin_secreto' });
  } finally { process.env.ADMIN_SECRET = antes; }
});

// ─── H3: baja, vuelta y avisos de Resend ─────────────────────────────────────────────────────────
test('H3 baja: el enlace guarda la preferencia con fecha y origen; se puede deshacer; es idempotente', async () => {
  const id = 'b0000000-0000-4000-8000-000000000001';
  db.tablas.preferencias_correo = [{ id, email: 'camila@ejemplo.cl', recibe_informativos: true, baja_at: null, baja_origen: null }];
  const t = baja.tokenBaja(id)!;
  assert.deepEqual(await baja.darDeBaja(t, 'un_clic'), { ok: true, yaEstaba: false });
  const f = db.tabla('preferencias_correo')[0];
  assert.equal(f.recibe_informativos, false);
  assert.equal(f.baja_origen, 'un_clic');
  assert.ok(f.baja_at);
  const primera = f.baja_at;
  assert.deepEqual(await baja.darDeBaja(t, 'enlace'), { ok: true, yaEstaba: true });
  assert.equal(db.tabla('preferencias_correo')[0].baja_at, primera, 'no cambia la fecha de la primera baja');
  assert.deepEqual(await baja.volverASuscribir(t), { ok: true, yaEstaba: false });
  assert.equal(db.tabla('preferencias_correo')[0].recibe_informativos, true);
  assert.deepEqual(await baja.darDeBaja('b0000000-0000-4000-8000-000000000001.malo', 'enlace'), { ok: false, error: 'token' });
  // El registro no lleva el correo.
  assert.doesNotMatch(JSON.stringify(db.tabla('admin_logs')), /camila@ejemplo\.cl/);
});

test('H3 Resend: un rebote y una queja de spam quedan fuera del masivo; la queja no se deshace con el enlace', async () => {
  await baja.registrarEventoCorreo('Camila <camila@ejemplo.cl>', 'rebote');
  await baja.registrarEventoCorreo('ana@ejemplo.cl', 'queja');
  const c = db.tabla('preferencias_correo').find((f) => f.email === 'camila@ejemplo.cl')!;
  const a = db.tabla('preferencias_correo').find((f) => f.email === 'ana@ejemplo.cl')!;
  assert.ok(c.rebotado_at);
  assert.equal(a.recibe_informativos, false);
  assert.equal(a.baja_origen, 'queja');
  assert.deepEqual(await baja.volverASuscribir(baja.tokenBaja(a.id)!), { ok: false, error: 'no_existe' });
  assert.equal(db.tabla('preferencias_correo').find((f) => f.email === 'ana@ejemplo.cl')!.recibe_informativos, false);
});

test('H3 alcance: la baja solo toca el correo masivo; los correos de la atención no la miran', () => {
  const em = leer('src/lib/email.ts');
  const masivo = em.slice(em.indexOf('export async function sendBulkEmail'), em.indexOf('export async function sendBulkTestEmail'));
  assert.match(masivo, /headers: cabecerasBaja\(r\.token\)/);
  const resto = em.replace(masivo, '');
  assert.doesNotMatch(resto, /cabecerasBaja\(|preferencias_correo|prepararDestinatarios/, 'confirmación, pago y recordatorio no llevan baja');
  const api = leer('src/pages/api/admin/comunicaciones.ts');
  assert.ok(api.indexOf('prepararDestinatarios(') > 0 && api.indexOf('prepararDestinatarios(') < api.indexOf('sendBulkEmail(\n'), 'se filtra antes de enviar');
  assert.doesNotMatch(leer('src/lib/correoMasivo.ts'), /api\/abierto/, 'sin imagen de apertura');
  assert.doesNotMatch(leer('src/pages/api/abierto/[id].ts'), /marcar_apertura|supabase/, 'ya no registra aperturas');
  assert.match(leer('src/layouts/BaseLayout.astro'), /const cargarGTM = !\['\/reagendar', '\/recuperar', '\/baja'\]/, 'sin GTM en /baja (token en el link)');
});

// ─── H2: reserva con Google Calendar caído ───────────────────────────────────────────────────────
test('H2 marca: solo cuando Google no se pudo leer; nunca lanza', async () => {
  await agenda.marcarRevisarAgenda('r-ok', 'ok', 'agenda');
  assert.equal(db.tabla('settings').length, 0, 'con Google bien, no se marca');
  await agenda.marcarRevisarAgenda('r-desc', 'desconectado', 'agenda');
  await agenda.marcarRevisarAgenda('r-falla', 'fallando', 'reagendar');
  await agenda.marcarRevisarAgenda('r-nulo', null, 'agenda');
  const claves = db.tabla('settings').map((s) => s.key).sort();
  assert.deepEqual(claves, ['revisar_agenda:r-desc', 'revisar_agenda:r-falla', 'revisar_agenda:r-nulo']);
  assert.equal(JSON.parse(db.tabla('settings').find((s) => s.key === 'revisar_agenda:r-desc')!.value).motivo, 'desconectado');
  // Si la base falla, no lanza (la reserva y el cobro siguen).
  (globalThis as { __voSupabasePrueba?: unknown }).__voSupabasePrueba = { from: () => { throw new Error('base caída'); } };
  await agenda.marcarRevisarAgenda('r-x', 'fallando', 'agenda');
});

test('H2 panel: muestra las reservas activas y futuras marcadas, en orden, hasta "Ya lo revisé"', async () => {
  db.tablas.bookings = [
    { id: 'b1', patient_name: 'Ana Pérez', session_date: masDias(2), session_time: '18:00:00', status: 'confirmed', paid_at: '2026-12-10T10:00:00Z' },
    { id: 'b2', patient_name: 'Luis Soto', session_date: masDias(1), session_time: '10:00:00', status: 'pending_payment', paid_at: null },
    { id: 'b3', patient_name: 'Anulada', session_date: masDias(3), session_time: '10:00:00', status: 'cancelled', paid_at: null },
    { id: 'b4', patient_name: 'Pasada', session_date: masDias(-2), session_time: '10:00:00', status: 'confirmed', paid_at: 'x' },
    { id: 'b5', patient_name: 'Sin marca', session_date: masDias(2), session_time: '11:00:00', status: 'confirmed', paid_at: 'x' },
  ];
  for (const id of ['b1', 'b2', 'b3', 'b4']) await agenda.marcarRevisarAgenda(id, 'desconectado', 'agenda');
  let lista = await agenda.avisosRevisarAgenda();
  assert.deepEqual(lista.map((a) => a.id), ['b2', 'b1']);
  assert.equal(lista[1].pagada, true);
  assert.equal(lista[0].pagada, false);
  assert.match(agenda.detalleRevisarAgenda(lista[0]), /desconectado.*Encuadrado.*aún sin pagar/);
  assert.equal(agenda.TEXTO_REVISAR, 'revisar: posible choque de agenda');
  assert.deepEqual(await agenda.marcarAgendaRevisada('b1'), { ok: true });
  lista = await agenda.avisosRevisarAgenda();
  assert.deepEqual(lista.map((a) => a.id), ['b2']);
  assert.ok(JSON.parse(db.tabla('settings').find((s) => s.key === 'revisar_agenda:b1')!.value).revisada_at, 'queda el registro');
  assert.deepEqual(await agenda.marcarAgendaRevisada('no-existe'), { ok: false });
});

test('H2 cableado: la venta no se bloquea y cada camino de la paciente marca la reserva', () => {
  const reserva = leer('src/pages/api/bookings.ts');
  assert.match(reserva, /const \{ libre, google: googleAlReservar \} = await revisarHora\(/);
  assert.ok(reserva.indexOf("marcarRevisarAgenda(booking.id, googleAlReservar, 'agenda')") > reserva.indexOf("logInfo('bookings/creada'"), 'se marca después de crear');
  assert.match(leer('src/pages/api/reschedule.ts'), /marcarRevisarAgenda\(bookingId, googleAlReagendar, 'reagendar'\)/);
  assert.match(leer('src/pages/recuperar.astro'), /marcarRevisarAgenda\(reactivated\.id, googleAlRecuperar, 'recuperar'\)/);
  assert.match(leer('src/lib/horaLink.ts'), /if \(origen !== 'panel'\) await marcarRevisarAgenda/);
  const disp = leer('src/lib/disponibilidad.ts');
  assert.match(disp, /google = 'fallando';/);
  assert.match(disp, /return \{ slots: \[\.\.\.new Set\(available\)\]\.sort\(\), google \};/);
  // El estado de Google no sale en la respuesta pública de la agenda.
  assert.match(leer('src/pages/api/availability.ts'), /\{ slots: r\.slots, \.\.\.\(r\.blocked \? \{ blocked: true \} : \{\}\) \}/);
  const inicio = leer('src/pages/admin/index.astro');
  assert.match(inicio, /action: '\/api\/admin\/agenda-revisada'/);
  assert.match(inicio, /chip: TEXTO_REVISAR/);
});
