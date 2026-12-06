import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codigoHora, leerCodigoHora, etiquetaHora, bloqueHoras, urlAgendaHora } from './linkHora.ts';

test('código corto individual y pareja', () => {
  assert.equal(codigoHora({ tipo: 'individual', modalidad: 'presencial', fecha: '2026-12-09', hora: '09:00' }), '9dic-09h-presencial');
  assert.equal(codigoHora({ tipo: 'pareja', modalidad: 'online', fecha: '2026-12-10', hora: '20:30' }), 'pareja-10dic-20h30-online');
});

test('ida y vuelta', () => {
  const h = { tipo: 'pareja', modalidad: 'online', fecha: '2026-12-10', hora: '20:30' } as const;
  assert.deepEqual(leerCodigoHora(codigoHora(h), '2026-12-05'), h);
});

test('año: enero desde diciembre es el año siguiente', () => {
  assert.equal(leerCodigoHora('5ene-10h-online', '2026-12-05')?.fecha, '2027-01-05');
});

test('día recién pasado queda en este año (la agenda dirá que ya no está)', () => {
  assert.equal(leerCodigoHora('1dic-10h-online', '2026-12-05')?.fecha, '2026-12-01');
});

test('códigos inválidos', () => {
  for (const c of ['', 'hola', '9dic-25h-online', '9xyz-10h-online', '31feb-10h-online', '9dic-10h-zoom', '9dic-10h60-online']) {
    assert.equal(leerCodigoHora(c, '2026-12-05'), null, c);
  }
});

test('mayúsculas y espacios', () => {
  assert.equal(leerCodigoHora(' 9DIC-09h-Presencial ', '2026-12-05')?.hora, '09:00');
});

test('etiqueta en español', () => {
  assert.equal(etiquetaHora('2026-12-09', '09:00'), 'Miércoles 9 dic, 9:00');
  assert.equal(etiquetaHora('2026-12-11', '19:30'), 'Viernes 11 dic, 19:30');
});

test('el bloque termina con pregunta para elegir', () => {
  const b = bloqueHoras([
    { tipo: 'individual', modalidad: 'presencial', fecha: '2026-12-09', hora: '09:00' },
    { tipo: 'individual', modalidad: 'online', fecha: '2026-12-10', hora: '20:00' },
  ]);
  assert.match(b, /^Tengo estas 2 horas/);
  assert.match(b, /• Miércoles 9 dic, 9:00, presencial en Las Condes\nvalentinaorellana\.cl\/r\/9dic-09h-presencial/);
  assert.match(b, /¿Te acomoda alguna\?[^\n]*$/);
});

test('url de agenda sin datos personales', () => {
  const u = urlAgendaHora({ tipo: 'individual', modalidad: 'online', fecha: '2026-12-10', hora: '20:00' }, 'abc');
  assert.equal(u, '/agenda?servicio=abc&modalidad=online&fecha=2026-12-10&hora=20%3A00&utm_source=whatsapp&utm_medium=respuesta&utm_campaign=horas-directas');
});

test('bloque de horas de pareja en plural', () => {
  const b = bloqueHoras([
    { tipo: 'pareja', modalidad: 'online', fecha: '2026-12-09', hora: '21:00' },
    { tipo: 'pareja', modalidad: 'presencial', fecha: '2026-12-10', hora: '09:00' },
  ]);
  assert.match(b, /^Tengo estas 2 horas\. Toquen la que les acomode para reservarla:/);
  assert.match(b, /¿Les acomoda alguna\? Si prefieren, me dicen cuál y yo se la reservo\.$/);
});
