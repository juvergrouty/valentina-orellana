import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fechaHoraEnPalabras, descripcionSesion, lugarRecordatorio, variablesLinkPago, variablesRecordatorio, textoFinal, tocaRecordatorio, diaEnvioRecordatorio, PLANTILLA_LINK_PAGO, PLANTILLA_RECORDATORIO } from './whatsappMensajes';

test('fecha y hora en palabras', () => {
  assert.equal(fechaHoraEnPalabras('2026-12-17', '18:00:00'), 'jueves 17 de diciembre a las 18:00');
  assert.equal(fechaHoraEnPalabras('2027-01-04', '09:30'), 'lunes 4 de enero a las 09:30');
});

test('descripción y lugar según el tipo de sesión', () => {
  assert.equal(descripcionSesion('online'), 'terapia individual online');
  assert.equal(descripcionSesion('presencial'), 'terapia individual presencial en Las Condes');
  assert.equal(descripcionSesion('pareja-online'), 'terapia de pareja online');
  assert.equal(descripcionSesion('pareja-presencial'), 'terapia de pareja presencial en Las Condes');
  assert.equal(lugarRecordatorio('online', 'Estoril 50'), 'online por videollamada');
  assert.equal(lugarRecordatorio('presencial', 'Estoril 50, oficina 811b, Las Condes'), 'presencial en Estoril 50, oficina 811b, Las Condes');
});

test('link de pago: texto exacto que recibe el paciente', () => {
  const v = variablesLinkPago({ nombre: 'Camila Rojas', fecha: '2026-12-17', hora: '18:00', sessionType: 'online', valor: 65000, totalAPagar: 65000, link: 'https://www.valentinaorellana.cl/pagar/abc' });
  assert.equal(textoFinal(PLANTILLA_LINK_PAGO.texto, v),
    'Hola Camila, aquí está el link para pagar tu sesión del jueves 17 de diciembre a las 18:00 (terapia individual online). Valor: $65.000. Tu hora queda confirmada apenas se registre el pago: https://www.valentinaorellana.cl/pagar/abc ¡Gracias! Ps. Valentina Orellana');
  const deuda = variablesLinkPago({ nombre: 'Camila', fecha: '2026-12-17', hora: '18:00', sessionType: 'online', valor: 65000, totalAPagar: 130000, link: 'x' });
  assert.equal(deuda[3], '$130.000 (incluye otras sesiones pendientes de pago)');
});

test('recordatorio: texto exacto que recibe el paciente', () => {
  const v = variablesRecordatorio({ nombre: 'Camila', fecha: '2026-12-17', hora: '18:00', sessionType: 'presencial', direccion: 'Estoril 50, oficina 811b, Las Condes' });
  assert.equal(textoFinal(PLANTILLA_RECORDATORIO.texto, v),
    'Hola Camila, te recuerdo tu sesión del jueves 17 de diciembre a las 18:00, presencial en Estoril 50, oficina 811b, Las Condes. Si necesitas cambiarla, respóndeme por aquí. Ps. Valentina Orellana');
});

test('plantillas: tantas variables como ejemplos, sin empezar ni terminar con variable (regla de Meta)', () => {
  for (const p of [PLANTILLA_LINK_PAGO, PLANTILLA_RECORDATORIO]) {
    const n = (p.texto.match(/\{\{\d+\}\}/g) ?? []).length;
    assert.equal(n, p.ejemplo.length, p.nombre);
    assert.ok(!/^\{\{/.test(p.texto) && !/\}\}$/.test(p.texto), p.nombre);
    assert.ok(p.texto.length <= 1024);
  }
});

test('día de envío: 24 h antes; domingo o feriado pasa al día hábil anterior (sábado es hábil)', () => {
  const sin = new Set<string>();
  assert.equal(diaEnvioRecordatorio('2026-12-17', sin), '2026-12-16'); // jueves → miércoles
  assert.equal(diaEnvioRecordatorio('2026-12-21', sin), '2026-12-19'); // lunes → sábado (se salta el domingo)
  assert.equal(diaEnvioRecordatorio('2026-12-20', sin), '2026-12-19'); // domingo → sábado
  // Sábado 2 de enero con viernes 1 feriado: sale el jueves 31 de diciembre.
  assert.equal(diaEnvioRecordatorio('2027-01-02', new Set(['2027-01-01'])), '2026-12-31');
  assert.equal(diaEnvioRecordatorio('2026-12-26', new Set(['2026-12-25'])), '2026-12-24'); // sábado tras Navidad → jueves 24
});

test('recordatorio: el día de envío, a la hora de la sesión, entre 8:00 y 21:50', () => {
  const sin = new Set<string>();
  const base = { sesionFecha: '2026-12-17', hoy: '2026-12-16', feriados: sin };
  assert.equal(tocaRecordatorio({ ...base, sesionHora: '18:00', ahoraMin: 17 * 60 + 59 }), false);
  assert.equal(tocaRecordatorio({ ...base, sesionHora: '18:00', ahoraMin: 18 * 60 }), true);
  assert.equal(tocaRecordatorio({ ...base, sesionHora: '07:00', ahoraMin: 8 * 60 }), true);
  assert.equal(tocaRecordatorio({ ...base, sesionHora: '07:00', ahoraMin: 7 * 60 }), false);
  assert.equal(tocaRecordatorio({ ...base, sesionHora: '22:00', ahoraMin: 21 * 60 }), true);
  assert.equal(tocaRecordatorio({ ...base, sesionHora: '18:00', ahoraMin: 22 * 60 }), false);
  assert.equal(tocaRecordatorio({ ...base, sesionFecha: '2026-12-18', sesionHora: '18:00', ahoraMin: 18 * 60 }), false);
  // Sesión del lunes 21: sale el sábado 19 a la hora de la sesión.
  assert.equal(tocaRecordatorio({ sesionFecha: '2026-12-21', hoy: '2026-12-19', feriados: sin, sesionHora: '10:00', ahoraMin: 10 * 60 }), true);
  assert.equal(tocaRecordatorio({ sesionFecha: '2026-12-21', hoy: '2026-12-20', feriados: sin, sesionHora: '10:00', ahoraMin: 10 * 60 }), false);
});
