// Pruebas del embudo de pacientes (29 nov 2026). Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pacientesNuevos, consultasConEstado, porSemana, lunesDe, sumarDias, pct, sesionCuenta, type ReservaEmbudo, type ConsultaEmbudo } from './embudo';

const r = (p: Partial<ReservaEmbudo> & { id: string; session_date: string }): ReservaEmbudo => ({
  patient_name: 'Ana Pérez', patient_email: 'ana@correo.cl', patient_phone: null, status: 'confirmed',
  paid_at: null, amount: 65000, created_by_admin: true, notes: null, origen: null, ...p,
});
const pago = (dia: string) => `${dia}T15:00:00Z`;
const HOY = '2026-11-29';

test('fechas: lunes de la semana y suma de días', () => {
  assert.equal(lunesDe('2026-11-29'), '2026-11-23'); // domingo → lunes anterior
  assert.equal(lunesDe('2026-11-23'), '2026-11-23');
  assert.equal(sumarDias('2026-11-30', 2), '2026-12-02');
});

test('primera sesión y siguió: segunda sesión dentro de 21 días', () => {
  const rs = [
    r({ id: '1', session_date: '2026-11-10', paid_at: pago('2026-11-09') }),
    r({ id: '2', session_date: '2026-11-17', paid_at: pago('2026-11-16') }),
    r({ id: '3', session_date: '2026-12-01', paid_at: null }),
  ];
  const [p] = pacientesNuevos(rs, '2026-11-01', HOY, HOY);
  assert.equal(p.primeraFecha, '2026-11-10');
  assert.equal(p.siguio, true);
  assert.equal(p.sesiones, 3);
  assert.equal(p.proxima, '2026-12-01');
  assert.equal(p.ultima, '2026-11-17');
  assert.equal(p.forma, false);
});

test('una sola sesión: «no siguió» solo después de 21 días; antes queda pendiente', () => {
  const viejo = pacientesNuevos([r({ id: '1', session_date: '2026-11-05', paid_at: pago('2026-11-04') })], '2026-11-01', HOY, HOY);
  assert.equal(viejo[0].siguio, false);
  const reciente = pacientesNuevos([r({ id: '1', session_date: '2026-11-20', paid_at: pago('2026-11-19') })], '2026-11-01', HOY, HOY);
  assert.equal(reciente[0].siguio, null);
});

test('paciente antigua no es nueva aunque pague en el período', () => {
  const rs = [
    r({ id: '1', session_date: '2026-09-01', paid_at: pago('2026-08-31') }),
    r({ id: '2', session_date: '2026-11-20', paid_at: pago('2026-11-19'), patient_email: null, patient_phone: '+56 9 1234 5678' }),
    r({ id: '3', session_date: '2026-09-08', paid_at: pago('2026-09-07'), patient_phone: '912345678' }), // une correo y teléfono
  ];
  assert.equal(pacientesNuevos(rs, '2026-11-01', HOY, HOY).length, 0);
});

test('pagos de prueba (menos de $10.000) no cuentan como primera sesión', () => {
  const rs = [r({ id: '1', session_date: '2026-11-20', paid_at: pago('2026-11-20'), amount: 100 })];
  assert.equal(pacientesNuevos(rs, '2026-11-01', HOY, HOY).length, 0);
});

test('canceladas y expiradas no cuentan como sesión', () => {
  assert.equal(sesionCuenta(r({ id: '1', session_date: '2026-11-20', status: 'cancelled' })), false);
  assert.equal(sesionCuenta(r({ id: '1', session_date: '2099-12-31', paid_at: pago('2026-11-20') })), false);
});

test('canal: si la reserva no lo trae, se usa el de la consulta registrada', () => {
  const rs = [r({ id: '1', session_date: '2026-11-20', paid_at: pago('2026-11-19'), patient_phone: '912345678' })];
  const cs: ConsultaEmbudo[] = [{ id: 'c', nombre: 'Ana', email: null, telefono: '56912345678', canal: 'Anuncio de Instagram o Facebook', origen: 'manual', estado: 'activa', no_escribir: false, creado_at: '2026-11-15T15:00:00Z' }];
  const [p] = pacientesNuevos(rs, '2026-11-01', HOY, HOY, cs);
  assert.equal(p.grupo, 'Anuncio de Meta');
  const [c] = consultasConEstado(cs, rs);
  assert.equal(c.agendo, true);
});

test('por semana: consultas y primeras sesiones en su semana', () => {
  const rs = [r({ id: '1', session_date: '2026-11-25', paid_at: pago('2026-11-24') })];
  const cs: ConsultaEmbudo[] = [
    { id: 'a', nombre: 'X', email: null, telefono: '56911111111', canal: null, origen: 'manual', estado: 'activa', no_escribir: false, creado_at: '2026-11-23T14:00:00Z' },
    { id: 'b', nombre: 'Y', email: null, telefono: '56922222222', canal: null, origen: 'manual', estado: 'activa', no_escribir: false, creado_at: '2026-11-16T14:00:00Z' },
  ];
  const nuevos = pacientesNuevos(rs, '2026-11-01', HOY, HOY, cs);
  const [actual, anterior] = porSemana('2026-11-23', 2, cs, nuevos);
  assert.deepEqual([actual.consultas, actual.primeras, actual.pendientesSiguio], [1, 1, 1]);
  assert.deepEqual([anterior.consultas, anterior.primeras], [1, 0]);
  assert.equal(pct(1, 3), 33);
  assert.equal(pct(1, 0), null);
});
