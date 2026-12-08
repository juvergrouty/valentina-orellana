import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elegirTresHoras, listaHoras, leerEleccion, textoLinkElegida, textoRespuesta, preguntaDe, tipoDesde, tituloFila, textoOtrasHoras, TITULO_OTRAS, PREGUNTAS } from './horasLista';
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

test('reconoce las 6 preguntas de un toque aunque cambien tildes o signos', () => {
  for (const [k, v] of Object.entries(PREGUNTAS)) assert.equal(preguntaDe([v]), k);
  assert.equal(preguntaDe(['como es la primera sesion y que horas tienes']), 'a1');
  assert.equal(preguntaDe(['Hola']), null);
  assert.equal(tipoDesde([PREGUNTAS.b2]), 'pareja');
  assert.equal(tipoDesde([PREGUNTAS.a3], { headline: 'pareja' }), 'individual');
});

test('respuestas aprobadas por Vale: sin segundo saludo, Isapre sin tope, no Fonasa, terminan presentando las horas', () => {
  assert.equal(textoRespuesta('a2', 'individual'), 'Atiendo online y presencial, al lado de la Clínica Las Condes. Estas son las horas que tengo:');
  assert.match(textoRespuesta('a3', 'individual'), /^Sí, con tu boleta puedes reembolsar en tu Isapre sin tope\. No trabajo con Fonasa directamente/);
  assert.match(textoRespuesta('b2', 'pareja'), /^Sí, es necesario que vengan ambos\./);
  assert.match(textoRespuesta('b3', 'pareja'), /con su boleta pueden reembolsar/);
  const a1 = textoRespuesta('a1', 'individual');
  assert.doesNotMatch(a1, /Hola/);
  assert.match(a1, /^Te cuento cómo funciona la primera sesión:\n\n• Dura 50 minutos/);
  assert.match(a1, /Tengo estas 3 horas:$/);
  assert.match(textoRespuesta('b1', 'pareja'), /^Les cuento[\s\S]*Me cuentan lo que les está pasando[\s\S]*Recuerden que con su boleta/);
  assert.match(textoRespuesta(null, 'individual'), /^¡Hola! Qué bueno que me escribes\.\n\nTe cuento/);
  assert.match(textoRespuesta(null, 'pareja'), /^¡Hola! Qué bueno que me escriben\./);
  for (const k of [...Object.keys(PREGUNTAS), null] as (keyof typeof PREGUNTAS | null)[]) {
    const t = textoRespuesta(k, k?.startsWith('b') ? 'pareja' : 'individual');
    assert.match(t, /(horas que tengo|3 horas):$/, String(k));
    assert.doesNotMatch(t, /evaluaci[oó]n|gratis/i);
  }
});

test('pareja en plural en la lista y el link', () => {
  const [op] = elegirTresHoras([c('2026-12-10', '20:30', 'online')], 'pareja');
  assert.match(listaHoras([op]).body.text, /^Toquen «Ver horas» y elijan la que les acomode\. ¿Cuál les sirve\?$/);
  assert.match(textoLinkElegida(op), /reservan y pagan su hora[\s\S]*¿Les queda alguna duda\?$/);
  assert.match(listaHoras([op], { intro: 'Esa hora se acaba de tomar.' }).body.text, /^Esa hora se acaba de tomar\.\n\nToquen/);
});
