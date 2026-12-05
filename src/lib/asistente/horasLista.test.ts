import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elegirTresHoras, listaHoras, leerEleccion, textoLinkElegida, textoSaludoHoras, tipoDesde, tituloFila, textoOtrasHoras, TITULO_OTRAS } from './horasLista';
import type { Candidata } from './reglas';

const c = (fecha: string, hora: string, modalidad: 'presencial' | 'online'): Candidata => ({ fecha, hora, modalidad });

test('elige 1 presencial y 2 online en días distintos, en orden', () => {
  const ops = elegirTresHoras([
    c('2026-12-07', '18:00', 'online'), c('2026-12-07', '19:00', 'online'),
    c('2026-12-09', '09:00', 'presencial'), c('2026-12-09', '10:00', 'presencial'),
    c('2026-12-10', '20:00', 'online'),
  ], 'individual');
  assert.deepEqual(ops.map((o) => `${o.fecha} ${o.hora} ${o.modalidad}`), [
    '2026-12-07 18:00 online', '2026-12-09 09:00 presencial', '2026-12-10 20:00 online',
  ]);
  assert.deepEqual(ops.map((o) => o.n), [1, 2, 3]);
});

test('sin presenciales completa con online; con pocas horas devuelve las que hay', () => {
  assert.equal(elegirTresHoras([c('2026-12-07', '18:00', 'online'), c('2026-12-07', '19:00', 'online'), c('2026-12-08', '18:00', 'online'), c('2026-12-08', '19:00', 'online')], 'pareja').length, 3);
  assert.equal(elegirTresHoras([c('2026-12-07', '18:00', 'online')], 'individual').length, 1);
  assert.equal(elegirTresHoras([], 'individual').length, 0);
});

test('detecta pareja por el mensaje o el anuncio', () => {
  assert.equal(tipoDesde(['Hola, vi tu video de terapia de pareja']), 'pareja');
  assert.equal(tipoDesde(['Hola'], { headline: 'Terapia de Pareja en Las Condes' }), 'pareja');
  assert.equal(tipoDesde(['Hola, quiero empezar terapia']), 'individual');
});

test('la lista cumple los límites de WhatsApp (10 filas, 24 y 72 caracteres, botón 20, pie 60)', () => {
  const ops = elegirTresHoras([c('2026-12-09', '09:00', 'presencial'), c('2026-12-10', '20:30', 'online'), c('2026-12-11', '19:00', 'online')], 'pareja');
  const l = listaHoras(ops);
  const filas = l.action.sections[0].rows;
  assert.equal(filas.length, 4);
  assert.equal(filas[3].title, TITULO_OTRAS);
  for (const f of filas) { assert.ok(f.title.length <= 24, f.title); assert.ok(f.description.length <= 72); assert.ok(f.id.length <= 200); }
  assert.ok(l.action.button.length <= 20);
  assert.ok(l.footer.text.length <= 60);
  assert.equal(filas[0].title, 'Mié 9 dic · 9:00');
  assert.equal(filas[1].title, 'Jue 10 dic · 20:30');
  assert.match(filas[0].description, /Presencial en Las Condes · pareja/);
  assert.match(l.body.text, /\?$/); // termina con pregunta (regla de Vale)
});

test('lee la elección por el título de la fila; texto libre no es elección', () => {
  const ops = elegirTresHoras([c('2026-12-09', '09:00', 'presencial'), c('2026-12-10', '20:30', 'online')], 'individual');
  const e = leerEleccion([tituloFila(ops[1])], ops);
  assert.equal(e?.tipo, 'hora');
  assert.equal(e && e.tipo === 'hora' ? e.opcion.hora : '', '20:30');
  assert.deepEqual(leerEleccion([TITULO_OTRAS], ops), { tipo: 'otras' });
  assert.equal(leerEleccion(['¿tienes el sábado?'], ops), null);
  assert.equal(leerEleccion([tituloFila(ops[0])], null), null);
});

test('el link de la hora elegida es el corto /r/ y cierra con pregunta', () => {
  const [op] = elegirTresHoras([c('2026-12-10', '20:30', 'online')], 'pareja');
  const t = textoLinkElegida(op);
  assert.match(t, /valentinaorellana\.cl\/r\/pareja-10dic-20h30-online/);
  assert.match(t, /Jueves 10 dic, 20:30, online/);
  assert.match(t, /\?$/);
  assert.match(textoOtrasHoras('pareja'), /agenda\?grupo=pareja&utm_source=whatsapp/);
});

test('saludo con precio según tipo, no Fonasa e Isapre', () => {
  const i = textoSaludoHoras('Ana', 'individual');
  assert.match(i, /¡Hola, Ana!/);
  assert.match(i, /\$65\.000/);
  assert.doesNotMatch(i, /75\.000/);
  assert.match(i, /no Fonasa/);
  assert.match(i, /Isapre/);
  assert.match(textoSaludoHoras('', 'pareja'), /^¡Hola! .*\n[\s\S]*pareja cuesta \$75\.000/);
});
