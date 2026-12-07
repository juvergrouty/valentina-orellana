import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ocupaCupoProceso, cuposLibres, enteroSetting, ordenFlowProceso, idDesdeOrdenProceso,
  agregarSesion, quitarSesion, normalizarSesiones, certificadosPendientes, etapaActual,
  sesionesDelCertificado, fechaValida, fechaCL, PROCESO_EXPIRA_MS,
} from './procesoUtils';
import { idDesdeOrden } from './vitrinaUtils';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('orden de Flow PC-<id> ida y vuelta, y no se confunde con la vitrina ni con reservas', () => {
  assert.equal(ordenFlowProceso(ID), `PC-${ID}`);
  assert.equal(idDesdeOrdenProceso(`PC-${ID}`), ID);
  assert.equal(idDesdeOrdenProceso(`pc-${ID.toUpperCase()}`), ID);
  assert.equal(idDesdeOrdenProceso(`VT-${ID}`), null);
  assert.equal(idDesdeOrdenProceso(ID), null); // orden de una reserva
  assert.equal(idDesdeOrdenProceso('deuda-abc'), null);
  assert.equal(idDesdeOrden(`PC-${ID}`), null); // la vitrina no reconoce órdenes del proceso
});

test('cupos: en curso y pendiente reciente ocupan; terminado, cancelado y vencido liberan', () => {
  const ahora = Date.parse('2026-12-07T12:00:00Z');
  const hace = (ms: number) => new Date(ahora - ms).toISOString();
  assert.equal(ocupaCupoProceso({ status: 'paid', created_at: hace(1e10) }, ahora), true);
  assert.equal(ocupaCupoProceso({ status: 'pending_payment', created_at: hace(60_000) }, ahora), true);
  assert.equal(ocupaCupoProceso({ status: 'pending_payment', created_at: hace(PROCESO_EXPIRA_MS + 1) }, ahora), false);
  for (const s of ['finished', 'cancelled', 'expired']) assert.equal(ocupaCupoProceso({ status: s, created_at: hace(0) }, ahora), false);
  assert.equal(cuposLibres(2, 1), 1);
  assert.equal(cuposLibres(2, 3), 0);
});

test('settings numéricos con defecto', () => {
  assert.equal(enteroSetting('1200000', 5), 1200000);
  assert.equal(enteroSetting('1.200.000', 5), 1200000);
  assert.equal(enteroSetting('$1.200.000', 5), 1200000);
  assert.equal(enteroSetting('', 5), 5);
  assert.equal(enteroSetting('abc', 5), 5);
  assert.equal(enteroSetting('0', 2), 2);
  assert.equal(enteroSetting('3', 2, 1, 10), 3);
});

test('sesiones: agrega fechas reales, ordena, sin repetir, sin futuras, máximo 12', () => {
  let s: string[] = [];
  const r1 = agregarSesion(s, '2027-01-10', '2027-01-10');
  assert.ok(r1.ok); s = r1.ok ? r1.sesiones : s;
  const r2 = agregarSesion(s, '2027-01-03', '2027-01-10');
  assert.ok(r2.ok); s = r2.ok ? r2.sesiones : s;
  assert.deepEqual(s, ['2027-01-03', '2027-01-10']);
  assert.equal(agregarSesion(s, '2027-01-10', '2027-01-10').ok, false);
  assert.equal(agregarSesion(s, '2027-01-11', '2027-01-10').ok, false);
  assert.equal(agregarSesion(s, '2027-02-30', '2027-03-10').ok, false);
  const doce = Array.from({ length: 12 }, (_, i) => `2027-0${1 + Math.floor(i / 4)}-${String(1 + (i % 4) * 7).padStart(2, '0')}`);
  assert.equal(normalizarSesiones(doce).length, 12);
  assert.equal(agregarSesion(doce, '2027-05-01', '2027-06-01').ok, false);
  assert.deepEqual(quitarSesion(s, '2027-01-03'), ['2027-01-10']);
  assert.deepEqual(normalizarSesiones(['x', 3, '2027-01-01', '2027-01-01']), ['2027-01-01']);
  assert.deepEqual(normalizarSesiones(null), []);
});

test('certificados en las sesiones 4, 8 y 12, y etapas', () => {
  const f = (n: number) => Array.from({ length: n }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);
  assert.deepEqual(certificadosPendientes(f(3), {}), []);
  assert.deepEqual(certificadosPendientes(f(4), {}), [4]);
  assert.deepEqual(certificadosPendientes(f(9), { 4: '2027-01-05' }), [8]);
  assert.deepEqual(certificadosPendientes(f(12), {}), [4, 8, 12]);
  assert.equal(etapaActual(f(0)), 1);
  assert.equal(etapaActual(f(4)), 2);
  assert.equal(etapaActual(f(8)), 3);
  assert.deepEqual(sesionesDelCertificado(f(6), 4), f(4));
});

test('fechas', () => {
  assert.equal(fechaValida('2027-02-29'), false);
  assert.equal(fechaValida('2028-02-29'), true);
  assert.equal(fechaCL('2027-01-10'), '10-01-2027');
});

test('condiciones: incluyen el precio y la regla sin devolución', async () => {
  const { condicionesProceso } = await import('./procesoUtils');
  const c = condicionesProceso('$1.300.000', '$1.200.000');
  assert.ok(c[0].includes('$1.200.000') && c[0].includes('$1.300.000') && c[0].includes('descuento') && !c[0].includes('costo del pago'));
  assert.ok(c.some((x) => x.includes('no se devuelve')));
  assert.ok(c.some((x) => x.includes('*4141')));
  assert.ok(c.some((x) => x.includes('12 semanas')) && !c.some((x) => x.includes('16 semanas')));
  assert.ok(c.some((x) => x.includes('misma semana') && x.includes('online')));
});

test('inasistencias: comparten el tope de 12 con las realizadas y no repiten fecha', async () => {
  const { agregarSesion: ag, sesionesUsadas } = await import('./procesoUtils');
  const ses = Array.from({ length: 11 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);
  assert.equal(ag([], '2027-01-05', '2027-02-01', ses).ok, false); // fecha ya es sesión
  const r = ag([], '2027-01-20', '2027-02-01', ses);
  assert.ok(r.ok);
  assert.equal(sesionesUsadas(ses, r.ok ? r.sesiones : []), 12);
  assert.equal(ag(ses, '2027-01-25', '2027-02-01', ['2027-01-20']).ok, false); // ya van 12
});

test('certificado final con inasistencias', async () => {
  const { certificadoListo, certificadosPendientes: cp } = await import('./procesoUtils');
  const f = (n: number, d = 1) => Array.from({ length: n }, (_, i) => `2027-03-${String(i + d).padStart(2, '0')}`);
  assert.equal(certificadoListo(f(11), [], 12), false);
  assert.equal(certificadoListo(f(11), ['2027-04-01'], 12), true);
  assert.equal(certificadoListo(f(8), f(4, 20), 12), false); // ninguna realizada después de la 8
  assert.deepEqual(cp(f(11), { 4: 'x', 8: 'y' }, ['2027-04-01']), [12]);
});

test('transferencia guarda el cupo 48 h; cuota de 6', async () => {
  const { ocupaCupoProceso: oc, valorCuota } = await import('./procesoUtils');
  const ahora = Date.parse('2026-12-07T12:00:00Z');
  const hace = (h: number) => new Date(ahora - h * 3600_000).toISOString();
  assert.equal(oc({ status: 'pending_payment', metodo: 'transferencia', created_at: hace(30) }, ahora), true);
  assert.equal(oc({ status: 'pending_payment', metodo: 'transferencia', created_at: hace(49) }, ahora), false);
  assert.equal(oc({ status: 'pending_payment', metodo: 'flow', created_at: hace(1) }, ahora), false);
  assert.equal(valorCuota(1_302_000), 217_000);
  assert.equal(valorCuota(1_300_000), 216_667);
});

test('datos de transferencia desde Configuración → Pagos', async () => {
  const { datosTransferenciaDesdeSitio: d } = await import('./procesoUtils');
  assert.equal(d({}), '');
  assert.equal(d({ transfer_bank_name: 'Banco X' }), '');
  const t = d({ transfer_account_holder: 'Ana', transfer_bank_name: 'Banco X', transfer_account_number: ' 123 ', transfer_email: '' });
  assert.equal(t, 'Titular: Ana\nBanco: Banco X\nN° de cuenta: 123');
});
