// Pruebas del historial de decisiones por contacto (7 dic 2026). Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionesDeMensaje, limpiarDetalle, esRepetida, historialContacto, type DecisionGuardada } from './decisiones';

const HOY = '2026-12-07';

test('mensaje de Vale con 3 links por hora: horas ofrecidas con día, hora y modalidad', () => {
  const t = 'Tengo estas 3 horas.\n\n• Martes 9 dic\nvalentinaorellana.cl/r/9dic-08h-presencial\n\nvalentinaorellana.cl/r/10dic-19h-online\n\nvalentinaorellana.cl/r/11dic-20h30-online\n\n¿Te acomoda alguna?';
  const d = decisionesDeMensaje(t, true, HOY);
  assert.equal(d.length, 1);
  assert.equal(d[0].tipo, 'horas_ofrecidas');
  assert.match(d[0].detalle, /^Le ofreciste 3 horas: Miércoles 9 dic, 8:00 presencial; Jueves 10 dic, 19:00 online; Viernes 11 dic, 20:30 online$/);
});

test('un solo link: link para reservar; agenda y precio', () => {
  assert.deepEqual(decisionesDeMensaje('Perfecto, aquí reservas: valentinaorellana.cl/r/pareja-10dic-20h30-online', true, HOY).map((x) => x.tipo), ['link_enviado']);
  const d = decisionesDeMensaje('La sesión es de 50 minutos y cuesta $65.000. Mi agenda: https://valentinaorellana.cl/agenda?grupo=individual', true, HOY);
  assert.deepEqual(d.map((x) => x.tipo), ['agenda_enviada', 'precio']);
});

test('mensaje de la consulta: solo Fonasa, caro o por ahora no; nada más se lee', () => {
  assert.deepEqual(decisionesDeMensaje('Hola, ¿atiendes por FONASA?', false, HOY).map((x) => x.detalle), ['Preguntó por Fonasa']);
  assert.deepEqual(decisionesDeMensaje('Gracias, pero es muy caro para mí', false, HOY).map((x) => x.detalle), ['Dijo que le parece caro']);
  assert.deepEqual(decisionesDeMensaje('Lo voy a pensar, más adelante te escribo', false, HOY).map((x) => x.tipo), ['dijo']);
  assert.deepEqual(decisionesDeMensaje('Me siento muy angustiada últimamente', false, HOY), []);
  assert.deepEqual(decisionesDeMensaje('Hola, soy Carolina', false, HOY), []);
  // Lo que Vale escribe con links no se toma como si lo dijera la consulta, ni al revés.
  assert.deepEqual(decisionesDeMensaje('valentinaorellana.cl/r/9dic-08h-presencial', false, HOY), []);
});

test('nota manual: sin teléfonos, sin correos, una línea y con tope', () => {
  assert.equal(limpiarDetalle('  Le ofrecí\n jueves   ;  escribir a +56 9 1234 5678 o ana@correo.cl '), 'Le ofrecí jueves ; escribir a [teléfono] o [correo]');
  assert.equal(limpiarDetalle('x'.repeat(500)).length, 200);
  assert.equal(limpiarDetalle(null), '');
});

test('no repite la misma decisión dentro de 24 horas', () => {
  const ahora = Date.parse('2026-12-07T20:00:00Z');
  const previas: DecisionGuardada[] = [{ tipo: 'precio', detalle: 'Le diste el precio', autor: 'vale', creado_at: '2026-12-07T10:00:00Z' }];
  assert.equal(esRepetida({ tipo: 'precio', detalle: 'Le diste el precio' }, previas, ahora), true);
  assert.equal(esRepetida({ tipo: 'precio', detalle: 'Le diste el precio' }, previas, ahora + 24 * 3600e3), false);
});

test('historial: une decisiones y seguimientos enviados, del más nuevo al más viejo', () => {
  const h = historialContacto(
    [{ tipo: 'horas_ofrecidas', detalle: 'Le ofreciste 3 horas', autor: 'vale', creado_at: '2026-12-01T12:00:00Z' }],
    [{ paso: '1A', estado: 'enviado', enviado_at: '2026-12-04T13:00:00Z' }, { paso: '1B', estado: 'omitido', enviado_at: null }],
  );
  assert.deepEqual(h.map((x) => x.tipo), ['seguimiento', 'horas_ofrecidas']);
  assert.equal(h[0].autor, 'sistema');
});
