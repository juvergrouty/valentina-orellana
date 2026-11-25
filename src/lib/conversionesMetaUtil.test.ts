// Pruebas del aviso a Meta de primera sesión pagada (23 nov 2026). Correr: pnpm test
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  armarEvento, primerasSesiones, clasificarOrigen, comoAgendo, llavePersona, idConHash, fbcDesde, errorDeAcceso, fbclidDe,
  VENTANA_MS, type Pagada,
} from './conversionesMetaUtil';

const CTWA = 'ARAkLkA8rmlFeiCktEJQ-QTwRiyYHAFDLMNDBH0CD3qpjd0HR4irJ6LEkR7JwFF4XvnO2E4Nx0-eM-GABDLOPaOdRMv-_zfUQ2a';
const FBCLID = 'IwAR2F4-dbP0l7Mn1IawQQGCINEz7PYXQvwjNwB_qa2ofrHyiLjcbCRxTDMgE';
const AHORA = Date.parse('2026-11-23T15:00:00Z');
const WABA = '123456789012345';
const SAL = 'llave-de-prueba';

test('WhatsApp: ctwa_clid → business_messaging, solo valor, moneda e identificadores', () => {
  const r = armarEvento({ bookingId: 'b1', pagoMs: AHORA - 3600e3, valor: 65000, persona: 't:56912345678', wabaId: WABA, ahoraMs: AHORA, sal: SAL,
    origen: { canal: 'WhatsApp (anuncio)', asistente: true, ctwa_clid: CTWA, first: { utm_source: 'whatsapp', utm_medium: 'anuncio', utm_content: '120' } } });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.tipo, 'whatsapp');
  assert.deepEqual(r.evento, {
    event_name: 'Purchase', event_time: Math.floor((AHORA - 3600e3) / 1000), event_id: 'pago-b1',
    action_source: 'business_messaging', messaging_channel: 'whatsapp',
    custom_data: { value: 65000, currency: 'CLP' },
    user_data: { external_id: [idConHash('t:56912345678', SAL)], ctwa_clid: CTWA, whatsapp_business_account_id: WABA },
  });
  // Nada de datos personales ni de salud en lo que viaja.
  const texto = JSON.stringify(r.evento);
  for (const prohibido of ['56912345678', '@', 'online', 'presencial', 'pareja', 'terapia', 'valentinaorellana.cl/']) assert.ok(!texto.includes(prohibido), prohibido);
});

test('WhatsApp sin WABA: no se manda', () => {
  const r = armarEvento({ bookingId: 'b1', pagoMs: AHORA, valor: 65000, persona: 'e:a@b.cl', wabaId: null, ahoraMs: AHORA, sal: SAL, origen: { ctwa_clid: CTWA } });
  assert.deepEqual(r, { ok: false, motivo: 'sin_waba' });
});

test('Sitio: fbclid → fbc con la hora del clic, sin URL ni navegador', () => {
  const clic = AHORA - 86400e3;
  const r = armarEvento({ bookingId: 'b2', pagoMs: AHORA - 1000, valor: 70000, persona: 'e:ana@x.cl', wabaId: null, ahoraMs: AHORA, sal: SAL,
    origen: { canal: 'Instagram', last: { referrer_host: 'l.instagram.com' }, fb: { fbclid: FBCLID, ts: clic } } });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.tipo, 'web');
  assert.equal(r.evento.action_source, 'system_generated');
  assert.equal(r.evento.user_data.fbc, `fb.1.${clic}.${FBCLID}`);
  assert.ok(!('event_source_url' in r.evento));
  assert.ok(!JSON.stringify(r.evento).includes('ana@x.cl'));
});

test('fbc: un clic "después" del pago usa la hora del pago', () => {
  assert.equal(fbcDesde('abc', 1700000000123.9), 'fb.1.1700000000123.abc');
  const r = armarEvento({ bookingId: 'b', pagoMs: AHORA - 5000, valor: 1, persona: 'e:a@b.cl', wabaId: null, ahoraMs: AHORA, sal: SAL, origen: { last: { fbclid: FBCLID, ts: AHORA } } });
  assert.ok(r.ok && r.evento.user_data.fbc === `fb.1.${AHORA - 5000}.${FBCLID}`);
});

test('Sin clic de Meta, sin valor, viejo o de prueba: no se manda nada', () => {
  const base = { bookingId: 'b', pagoMs: AHORA, valor: 65000, persona: 'e:a@b.cl', wabaId: WABA, ahoraMs: AHORA, sal: SAL };
  assert.deepEqual(armarEvento({ ...base, origen: { canal: 'Google Ads', last: { gclid: 'x'.repeat(30) } } }), { ok: false, motivo: 'sin_clic_meta' });
  assert.deepEqual(armarEvento({ ...base, origen: { canal: 'Anuncio de Instagram o Facebook', manual: true } }), { ok: false, motivo: 'sin_clic_meta' });
  assert.deepEqual(armarEvento({ ...base, origen: null }), { ok: false, motivo: 'sin_clic_meta' });
  assert.deepEqual(armarEvento({ ...base, origen: { ctwa_clid: 'test_123456789012345678901' } }), { ok: false, motivo: 'sin_clic_meta' });
  assert.deepEqual(armarEvento({ ...base, origen: { ctwa_clid: 'corto' } }), { ok: false, motivo: 'sin_clic_meta' });
  assert.deepEqual(armarEvento({ ...base, valor: 0, origen: { ctwa_clid: CTWA } }), { ok: false, motivo: 'sin_valor' });
  assert.deepEqual(armarEvento({ ...base, pagoMs: AHORA - VENTANA_MS - 1, origen: { ctwa_clid: CTWA } }), { ok: false, motivo: 'fuera_de_plazo' });
  assert.deepEqual(armarEvento({ ...base, persona: null, origen: { ctwa_clid: CTWA } }), { ok: false, motivo: 'sin_persona' });
});

test('Pago con hora futura (reloj desfasado): el evento sale con la hora actual', () => {
  const r = armarEvento({ bookingId: 'b', pagoMs: AHORA + 60e3, valor: 1, persona: 'e:a@b.cl', wabaId: WABA, ahoraMs: AHORA, sal: SAL, origen: { ctwa_clid: CTWA } });
  assert.ok(r.ok && r.evento.event_time === AHORA / 1000);
});

test('Persona: correo en minúsculas o teléfono normalizado; hash con sal y estable', () => {
  assert.equal(llavePersona(' Ana@X.cl ', '+56 9 1234 5678'), 'e:ana@x.cl');
  assert.equal(llavePersona(null, '+56 9 1234 5678'), 't:56912345678');
  assert.equal(llavePersona('', '912345678'), 't:56912345678');
  assert.equal(llavePersona('', '123'), null);
  assert.equal(idConHash('e:ana@x.cl', SAL), idConHash('E:ANA@x.cl', SAL));
  assert.match(idConHash('e:ana@x.cl', SAL), /^[0-9a-f]{64}$/);
  // Con sal secreta: otra llave da otro identificador, y no es el sha256 del correo.
  assert.notEqual(idConHash('e:ana@x.cl', SAL), idConHash('e:ana@x.cl', 'otra'));
  assert.notEqual(idConHash('e:ana@x.cl', SAL), createHash('sha256').update('ana@x.cl').digest('hex'));
});

const pago = (id: string, quien: string, paid_at: string, amount = 65000, origen: Pagada['origen'] = null): Pagada =>
  ({ id, patient_email: quien.includes('@') ? quien : null, patient_phone: quien.includes('@') ? null : quien, amount, paid_at, origen });

test('Primera sesión: solo el primer pago de cada persona, mirando su historial', () => {
  const recientes = [
    pago('nueva', 'nueva@x.cl', '2026-11-22T12:00:00Z', 65000, { ctwa_clid: CTWA }),
    pago('nueva-2', 'nueva@x.cl', '2026-11-23T12:00:00Z'), // segunda sesión de la misma persona: no
    pago('antigua', 'antigua@x.cl', '2026-11-22T12:00:00Z'),
    pago('tel', '+56 9 1111 2222', '2026-11-21T12:00:00Z', 60000),
  ];
  const historial = [pago('vieja', 'Antigua@x.cl', '2026-10-01T12:00:00Z')];
  const r = primerasSesiones(recientes, historial);
  assert.deepEqual(r.map(x => x.bookingId).sort(), ['nueva', 'tel']);
  assert.equal(r.find(x => x.bookingId === 'tel')!.persona, 't:56911112222');
});

test('Un pago que cubrió dos sesiones: valor sumado, evento con la primera y el origen con clic', () => {
  const r = primerasSesiones([
    pago('a', 'p@x.cl', '2026-11-22T12:00:00Z', 65000, null),
    pago('b', 'p@x.cl', '2026-11-22T12:00:00Z', 65000, { last: { fbclid: FBCLID, ts: 1 } }),
  ], []);
  assert.equal(r.length, 1);
  assert.equal(r[0].bookingId, 'a');
  assert.equal(r[0].valor, 130000);
  assert.deepEqual(r[0].ids, ['a', 'b']);
  assert.equal(r[0].origen?.last?.fbclid, FBCLID);
});

test('Origen del pago: 4 grupos y nunca inventa', () => {
  assert.deepEqual(clasificarOrigen({ canal: 'WhatsApp (anuncio)', ctwa_clid: CTWA, first: { utm_source: 'whatsapp', utm_medium: 'anuncio', utm_campaign: 'rechazo', utm_content: '120' } }),
    { grupo: 'Anuncio de Meta', evidencia: 'clic del anuncio', detalle: 'WhatsApp (anuncio) · rechazo · 120' });
  assert.equal(clasificarOrigen({ canal: 'WhatsApp (anuncio)', first: { utm_source: 'whatsapp', utm_medium: 'anuncio' } }).evidencia, 'mensaje del anuncio');
  assert.equal(clasificarOrigen({ canal: 'WhatsApp (anuncio)', first: { utm_source: 'whatsapp', utm_medium: 'mensaje_anuncio' } }).grupo, 'Sin confirmar');
  assert.deepEqual(clasificarOrigen({ canal: 'Anuncio de Instagram o Facebook', manual: true, first: null, last: null }),
    { grupo: 'Anuncio de Meta', evidencia: 'marcado por Vale', detalle: 'Anuncio de Instagram o Facebook' });
  assert.equal(clasificarOrigen({ canal: 'Facebook', last: { utm_source: 'facebook', utm_medium: 'paid' } }).grupo, 'Anuncio de Meta');
  assert.equal(clasificarOrigen({ canal: 'Instagram', last: { fbclid: FBCLID, referrer_host: 'l.instagram.com' } }).grupo, 'Sin confirmar');
  assert.equal(clasificarOrigen({ canal: 'Google Ads', last: { gclid: 'x'.repeat(30) } }).grupo, 'Anuncio de Google');
  assert.equal(clasificarOrigen({ canal: 'Anuncio de Google', manual: true }).evidencia, 'marcado por Vale');
  assert.equal(clasificarOrigen({ canal: 'Google orgánico', last: { referrer_host: 'www.google.com' } }).grupo, 'Orgánico');
  assert.equal(clasificarOrigen({ canal: 'Recomendación', manual: true }).grupo, 'Orgánico');
  assert.equal(clasificarOrigen({ canal: 'WhatsApp', manual: true }).grupo, 'Sin confirmar');
  assert.deepEqual(clasificarOrigen(null), { grupo: 'Sin confirmar', evidencia: '', detalle: 'sin registro de origen' });
});

test('Cómo se agendó', () => {
  assert.equal(comoAgendo({ asistente: true }, {}), 'Asistente');
  assert.equal(comoAgendo({ manual: true, via: 'asistente' }, { notes: 'HoraLink 2026 asistente' }), 'Asistente');
  assert.equal(comoAgendo({ manual: true, via: 'panel' }, { notes: 'x\nHoraLink 2026-11-22T10:00:00Z panel' }), 'Link a una hora');
  assert.equal(comoAgendo({ manual: true, via: 'panel' }, {}), 'Panel');
  assert.equal(comoAgendo(null, { created_by_admin: true }), 'Panel');
  assert.equal(comoAgendo({ canal: 'Instagram' }, {}), 'Web');
});

test('Errores de Meta que apagan el aviso (clave o permiso), no los de un evento', () => {
  for (const c of [190, 102, 10, 200, 294]) assert.ok(errorDeAcceso(c), String(c));
  assert.ok(errorDeAcceso(100, 33)); // conjunto de datos equivocado o sin acceso
  for (const c of [100, 1, 2, 4, 17, undefined]) assert.ok(!errorDeAcceso(c), String(c));
});

// ── Barrido completo con base y Meta falsas ──────────────────────────────────
import { barrido, type DepsBarrido, type EventoMeta } from './conversionesMetaUtil';

function falso(opts: { config?: Partial<Awaited<ReturnType<DepsBarrido['config']>>>; recientes?: Pagada[] | null; historial?: Pagada[] | null; respuestas?: Awaited<ReturnType<DepsBarrido['enviar']>>[] } = {}) {
  const enviados: EventoMeta[] = [];
  const hechos = new Set<string>();
  const registro = { bloqueo: null as string | null, avisos: [] as string[], terminados: [] as [string, boolean][], personas: [] as string[] };
  const respuestas = [...(opts.respuestas ?? [])];
  const deps: DepsBarrido = {
    config: async () => ({ activo: true, datasetId: '5567168393508475', token: 'x', wabaId: WABA, bloqueo: null, sal: SAL, ...opts.config }),
    recientes: async () => opts.recientes === undefined ? [] : opts.recientes,
    historial: async () => opts.historial === undefined ? [] : opts.historial,
    reservar: async (id, persona) => { registro.personas.push(persona); return !hechos.has(id) && (hechos.add(id), true); },
    terminar: async (id, ok) => { registro.terminados.push([id, ok]); if (!ok) hechos.delete(id); },
    enviar: async (e) => { enviados.push(e); return respuestas.shift() ?? { ok: true }; },
    bloquear: async (e) => { registro.bloqueo = e; },
    aviso: async (m) => { registro.avisos.push(m); },
    ahora: () => AHORA,
  };
  return { deps, enviados, registro };
}
const HASTA = AHORA + 60e3;
const reciente = (id: string, quien: string, origen: Pagada['origen']) => pago(id, quien, new Date(AHORA - 3600e3).toISOString(), 65000, origen);

test('Barrido: apagado sin interruptor, sin conjunto de datos o sin clave (no lee ni manda nada)', async () => {
  for (const config of [{ activo: false }, { datasetId: null }, { token: null }]) {
    const f = falso({ config, recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA })] });
    assert.equal((await barrido(f.deps, HASTA)).estado, 'apagado');
    assert.equal(f.enviados.length, 0);
  }
  const b = falso({ config: { bloqueo: '401 190/ clave vencida' }, recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA })] });
  assert.equal((await barrido(b.deps, HASTA)).estado, 'bloqueado');
  assert.equal(b.enviados.length, 0);
});

test('Barrido: manda solo primeras sesiones con clic de Meta, una sola vez', async () => {
  const f = falso({
    recientes: [
      reciente('wa', 'nueva@x.cl', { ctwa_clid: CTWA }),
      reciente('sin', 'otra@x.cl', { canal: 'Recomendación', manual: true }),
      reciente('vieja', 'antigua@x.cl', { ctwa_clid: CTWA }),
    ],
    historial: [pago('h', 'antigua@x.cl', '2026-09-01T12:00:00Z')],
  });
  assert.deepEqual(await barrido(f.deps, HASTA), { estado: 'ok', enviados: 1, fallidos: 0, sinClic: 1 });
  assert.deepEqual(f.enviados.map(e => e.event_id), ['pago-wa']);
  // Segunda vuelta del cron: ya estaba hecho, no se repite.
  assert.equal((await barrido(f.deps, HASTA)).enviados, 0);
  assert.equal(f.enviados.length, 1);
});

test('Barrido: si no se puede leer el historial, no manda nada (un paciente antiguo no cuenta como nuevo)', async () => {
  const f = falso({ recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA })], historial: null });
  assert.equal((await barrido(f.deps, HASTA)).estado, 'error');
  assert.equal(f.enviados.length, 0);
});

test('Barrido: Meta rechaza la clave → se bloquea solo y deja de mandar', async () => {
  const f = falso({
    recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA }), reciente('b', 'b@x.cl', { ctwa_clid: CTWA })],
    respuestas: [{ ok: false, acceso: true, error: '401 190/463 Error validating access token' }],
  });
  const r = await barrido(f.deps, HASTA);
  assert.equal(r.estado, 'bloqueado');
  assert.equal(f.enviados.length, 1);
  assert.match(f.registro.bloqueo ?? '', /190/);
  assert.deepEqual(f.registro.terminados, [['a', false]]);
});

test('Barrido: un evento rechazado (parámetro) no apaga los demás y se reintenta después', async () => {
  const f = falso({
    recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA }), reciente('b', 'b@x.cl', { ctwa_clid: CTWA })],
    respuestas: [{ ok: false, acceso: false, error: '400 100/ Invalid parameter' }],
  });
  assert.deepEqual(await barrido(f.deps, HASTA), { estado: 'ok', enviados: 1, fallidos: 1, sinClic: 0 });
  assert.equal(f.registro.bloqueo, null);
  assert.equal((await barrido(f.deps, HASTA)).enviados, 1); // 'a' sale en la vuelta siguiente
});

// ── Clic guardado en la conversación del asistente (reserva hecha en el panel o en la web) ──────
import { conClicDeConversacion, nueveDigitos } from './conversionesMetaUtil';

test('Clic de la conversación: por teléfono, solo si empezó antes del pago y hace 28 días o menos', () => {
  const pagoMs = AHORA;
  const conv = new Map([['912345678', { ctwa_clid: CTWA, desdeMs: AHORA - 2 * 86400e3 }]]);
  assert.equal(nueveDigitos('+56 9 1234 5678'), '912345678');
  const o = conClicDeConversacion({ canal: 'Anuncio de Instagram o Facebook', manual: true }, '+56 9 1234 5678', pagoMs, conv);
  assert.equal(o?.ctwa_clid, CTWA);
  assert.equal(o?.canal, 'Anuncio de Instagram o Facebook'); // conserva lo que eligió Vale
  assert.match(clasificarOrigen(o).detalle, /conversación del asistente/);
  assert.equal(conClicDeConversacion(null, '56912345678', pagoMs, conv)?.canal, 'WhatsApp (anuncio)');
  // Otro teléfono, conversación posterior al pago o demasiado antigua: no se usa.
  assert.equal(conClicDeConversacion(null, '+56 9 9999 0000', pagoMs, conv), null);
  assert.equal(conClicDeConversacion(null, '912345678', AHORA - 3 * 86400e3, conv), null);
  const vieja = new Map([['912345678', { ctwa_clid: CTWA, desdeMs: AHORA - 29 * 86400e3 }]]);
  assert.equal(conClicDeConversacion(null, '912345678', pagoMs, vieja), null);
  // Si la reserva ya trae su propio clic, no se toca.
  const propio = { last: { fbclid: FBCLID } };
  assert.equal(conClicDeConversacion(propio, '912345678', pagoMs, conv), propio);
});

test('Barrido: reserva del panel sin clic + conversación del asistente desde un anuncio → se avisa por WhatsApp', async () => {
  const f = falso({ recientes: [{ ...reciente('panel', '+56 9 1234 5678', { canal: 'Anuncio de Instagram o Facebook', manual: true }), created_by_admin: true }] });
  let pedidos: string[] = [];
  f.deps.conversaciones = async (t) => { pedidos = t; return new Map([['912345678', { ctwa_clid: CTWA, desdeMs: AHORA - 86400e3 }]]); };
  assert.equal((await barrido(f.deps, HASTA)).enviados, 1);
  assert.deepEqual(pedidos, ['912345678']);
  assert.equal(f.enviados[0].action_source, 'business_messaging');
  assert.equal(f.enviados[0].user_data.ctwa_clid, CTWA);
});

test('Barrido: si falla la lectura de conversaciones, sigue con lo que trae cada reserva', async () => {
  const f = falso({ recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA }), reciente('b', '+56 9 1111 2222', null)] });
  f.deps.conversaciones = async () => { throw new Error('relation "asistente_conversaciones" does not exist'); };
  assert.deepEqual(await barrido(f.deps, HASTA), { estado: 'ok', enviados: 1, fallidos: 0, sinClic: 1 });
});

test('Primera sesión: un pago anterior con otro formato de teléfono o con correo también cuenta', () => {
  const recientes = [
    { ...pago('nuevo-tel', '56912345678', '2026-11-22T12:00:00Z'), patient_email: null },
    { ...pago('mayus', 'Ana@X.cl', '2026-11-22T12:00:00Z') },
  ];
  const historial = [
    { ...pago('antes', 'p@x.cl', '2026-09-01T12:00:00Z'), patient_phone: '+56 9 1234 5678' }, // mismo teléfono, con correo
    pago('antes2', 'ana@x.cl', '2026-08-01T12:00:00Z'),
  ];
  assert.deepEqual(primerasSesiones(recientes, historial), []);
});

test('Barrido: el registro es por persona (un aviso por persona)', async () => {
  const f = falso({ recientes: [reciente('a', 'a@x.cl', { ctwa_clid: CTWA })] });
  await barrido(f.deps, HASTA);
  assert.deepEqual(f.registro.personas, ['e:a@x.cl']);
});

import { limpiarOrigen, unirOrigen, origenManual } from './origen';
test('fbclid aparte de los toques: no cambia el canal y llega al aviso', () => {
  const o = limpiarOrigen({ first: { gclid: 'g'.repeat(30), ts: 1 }, last: { gclid: 'g'.repeat(30), ts: 1 }, fb: { fbclid: FBCLID, ts: 5 } });
  assert.equal(o.canal, 'Google Ads');
  assert.deepEqual(o.fb, { fbclid: FBCLID, ts: 5 });
  assert.equal(limpiarOrigen({ fb: { fbclid: 'x<script>' } }).fb, undefined);
  assert.equal(limpiarOrigen({ fb: { fbclid: 'a'.repeat(501) } }).fb, undefined);
  // Hora con link marcada por Vale: se le suma el clic de Meta del navegador.
  const g = origenManual({ canal: 'Anuncio de Instagram o Facebook', via: 'panel' });
  const unido = unirOrigen(g, { canal: 'Directo / desconocido', first: null, last: null, fb: { fbclid: FBCLID } });
  assert.equal(unido?.canal, 'Anuncio de Instagram o Facebook');
  assert.equal(unido?.fb?.fbclid, FBCLID);
  assert.equal(unirOrigen(null, { canal: 'x', first: null, last: null, fb: { fbclid: FBCLID } })?.fb?.fbclid, FBCLID);
  assert.equal(fbclidDe(o as never)?.fbclid, FBCLID);
});

test('Un pago que cubre una reserva con correo y otra con solo teléfono: un solo aviso', () => {
  const r = primerasSesiones([
    { ...pago('web', 'p@x.cl', '2026-11-22T12:00:00Z', 65000, { ctwa_clid: CTWA }), patient_phone: '+56 9 1234 5678' },
    { ...pago('panel', '56912345678', '2026-11-22T12:00:00Z', 65000), patient_email: null },
  ], []);
  assert.equal(r.length, 1);
  assert.equal(r[0].valor, 130000);
  assert.equal(r[0].persona, 'e:p@x.cl');
});

test('Persona unida por una reserva antigua: correo de antes + teléfono de ahora', () => {
  // Antes: correo A y teléfono T en la misma reserva. Ahora: otra reserva solo con T. No es nueva.
  const r = primerasSesiones([{ ...pago('n', '56912345678', '2026-11-22T12:00:00Z'), patient_email: null }],
    [{ ...pago('v', 'a@x.cl', '2026-09-01T12:00:00Z'), patient_phone: '9 1234 5678' }]);
  assert.deepEqual(r, []);
});

test('Conversación sin fecha válida: no se usa su clic', () => {
  const conv = new Map([['912345678', { ctwa_clid: CTWA, desdeMs: NaN }]]);
  assert.equal(conClicDeConversacion(null, '912345678', AHORA, conv), null);
});
