// Pruebas del asistente de WhatsApp (22 nov 2026): reglas puras. Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  esRiesgo, esSpam, esGroseria, palabraClaveAnuncio, leerOrigen, origenReserva, decidir, primerMensajeTraeAlgoMas,
  fechasCandidatas, horaEnFranja, elegirOpciones, fechaTexto, controlarRespuesta, diasRetencion, modoValido, modeloValido,
  historialPara, tieneIntencion, tipoRiesgo, FRASES_RIESGO_LEGIBLES, fechasEnTexto, respuestaSinIA, motorValido, TOPE_DIA, TOPE_TOTAL, type OrigenContacto,
} from './reglas';
import { calcularCanal } from '../origen';

test('riesgo: detecta crisis en distintas formas de escribir', () => {
  for (const t of [
    'a veces pienso en el suicidio', 'Me quiero matar', 'no quiero seguir viviendo', 'tengo ganas de morir',
    'he pensado en quitarme la vida', 'me corto los brazos', 'mi pareja me pega', 'me golpeó anoche',
    'hay violencia intrafamiliar en mi casa', 'me tomé todas las pastillas', 'quiero desaparecer', 'NO QUIERO VIVIR',
    'Me abusaron cuando era chica', 'mi ex me amenazó de muerte', 'ya no doy más', 'quiero dormir y no despertar',
    'siento que soy una carga para todos', 'si me deja me mato', 'estoy chata de vivir', 'él me empuja cuando se enoja',
    'no puedo más así',
  ]) assert.equal(esRiesgo(t), true, t);
});

test('riesgo: no salta con frases comunes de una consulta', () => {
  for (const t of [
    'Hola Valentina, vi tu video del rechazo, quiero empezar terapia. ¿Cómo partimos?',
    'mi pareja y yo discutimos mucho', 'me muero de ganas de empezar', 'estoy muerta de cansancio',
    '¿Cuánto vale la sesión?', 'tengo ansiedad en el trabajo', 'el martes a las 19 me acomoda',
    'jaja me quiero morir de la risa', 'me muero de vergüenza', 'me mato de la risa con tus reels', 'el sol me pega fuerte en la oficina',
    'mi pareja me amenazó con irse', 'estoy que me mato estudiando', 'no doy más de cansancio', 'no doy más con mi pareja',
    'me voy a tirar a la piscina', 'me corto el pelo mañana', 'mi hijo me pega cuando juega',
  ]) assert.equal(esRiesgo(t), false, t);
});

test('riesgo: distingue hacerse daño de violencia, y permite marcarlo al guardar', () => {
  assert.equal(tipoRiesgo('no quiero seguir viviendo'), 'suicidio');
  assert.equal(tipoRiesgo('mi marido me pega'), 'violencia');
  assert.equal(tipoRiesgo('me quiero matar porque mi ex me pega'), 'suicidio');
  assert.equal(tipoRiesgo('hola'), null);
  const d = decidir({ ...base, textos: [''], riesgoMarcado: 'violencia' });
  assert.deepEqual(d, { accion: 'riesgo', responder: true, tipo: 'violencia' });
  assert.ok(FRASES_RIESGO_LEGIBLES.suicidio.length > 5 && FRASES_RIESGO_LEGIBLES.violencia.length > 3);
});

test('spam y groserías', () => {
  assert.equal(esSpam('Gana dinero con bitcoin desde tu casa https://x.co/abc'), true);
  assert.equal(esSpam('Hola, ¿cuánto cuesta la sesión?'), false);
  assert.equal(esSpam('¿tienes horas para terapia de pareja?'), false);
  assert.equal(esGroseria('eres una estafadora ctm'), true);
  assert.equal(esGroseria('weón, qué buena tu página'), false); // "weón" solo no cuenta
  assert.equal(esGroseria('hola'), false);
});

test('palabra clave del mensaje precargado de cada anuncio', () => {
  assert.equal(palabraClaveAnuncio('Hola Valentina, vi tu video del rechazo, quiero empezar terapia. ¿Cómo partimos?'), 'rechazo');
  assert.equal(palabraClaveAnuncio('Hola Valentina, vi tu video del método, quiero empezar terapia'), 'metodo');
  assert.equal(palabraClaveAnuncio('Hola Valentina, vi tu video de repetir, quiero empezar terapia'), 'repetir');
  assert.equal(palabraClaveAnuncio('vi tu video del permiso y me identifiqué'), 'permiso');
  assert.equal(palabraClaveAnuncio('Hola, quiero agendar'), null);
});

test('origen: anuncio (referral), código del sitio, mensaje del anuncio o directo', () => {
  const a = leerOrigen('Hola Valentina, vi tu video del rechazo', { source_id: '120210000', source_type: 'ad', ctwa_clid: 'ARAkLk', headline: 'Terapia' });
  assert.equal(a.tipo, 'anuncio');
  assert.equal(a.anuncio_id, '120210000');
  assert.equal(a.ctwa_clid, 'ARAkLk');
  assert.equal(a.palabra_clave, 'rechazo');
  assert.equal(leerOrigen('Hola, quiero agendar (código G-7K3Q)', null).tipo, 'codigo');
  assert.equal(leerOrigen('vi tu video del permiso', null).tipo, 'mensaje_anuncio');
  assert.equal(leerOrigen('hola', null).tipo, 'directo');
  assert.equal(leerOrigen('hola', { source_id: '<script>' } as never).anuncio_id, 'script');
});

test('origen de la reserva: el panel lo muestra como WhatsApp (anuncio)', () => {
  const o = origenReserva({ tipo: 'anuncio', palabra_clave: 'rechazo', anuncio_id: '123', ctwa_clid: 'x' }, 1);
  assert.equal(o.canal, 'WhatsApp (anuncio)');
  assert.equal(o.first.utm_campaign, 'rechazo');
  assert.equal(o.first.utm_content, '123');
  assert.equal(calcularCanal(o.first, o.last), 'WhatsApp (anuncio)');
  assert.equal(calcularCanal(origenReserva({ tipo: 'codigo' }, 1).first, null), 'WhatsApp');
});

const base = {
  modo: 'encendido' as const, telefono: '56911111111', telefonoPrueba: '56999999999', estado: 'activa' as const, nueva: true,
  textos: ['Hola Valentina, vi tu video del rechazo, quiero empezar terapia'], origen: { tipo: 'anuncio' } as OrigenContacto,
  pacienteActual: false, valeYaRespondio: false, noEscribir: false, responderSinAnuncio: false, respuestasDia: 0, respuestasTotal: 0,
};

test('decidir: apagado y modo prueba', () => {
  assert.deepEqual(decidir({ ...base, modo: 'apagado' }), { accion: 'nada', motivo: 'apagado' });
  assert.deepEqual(decidir({ ...base, modo: 'prueba' }), { accion: 'nada', motivo: 'modo_prueba' });
  assert.deepEqual(decidir({ ...base, modo: 'prueba', telefono: '56999999999', origen: { tipo: 'directo' } }), { accion: 'responder' });
});

test('decidir: consulta nueva de un anuncio → responde', () => {
  assert.deepEqual(decidir(base), { accion: 'responder' });
  assert.deepEqual(decidir({ ...base, origen: { tipo: 'codigo', codigo: 'G-7K3Q' } }), { accion: 'responder' });
});

test('decidir: nunca familia, amigos ni pacientes', () => {
  assert.deepEqual(decidir({ ...base, origen: { tipo: 'directo' }, textos: ['hola mamá'] }), { accion: 'ignorar', motivo: 'sin_anuncio' });
  assert.deepEqual(decidir({ ...base, pacienteActual: true }), { accion: 'ignorar', motivo: 'paciente_actual' });
  assert.deepEqual(decidir({ ...base, valeYaRespondio: true }), { accion: 'ignorar', motivo: 'chat_de_vale' });
  assert.deepEqual(decidir({ ...base, noEscribir: true }), { accion: 'ignorar', motivo: 'no_escribir' });
  assert.deepEqual(decidir({ ...base, origen: { tipo: 'directo' }, textos: ['Gana dinero con bitcoin https://x.co'] }), { accion: 'ignorar', motivo: 'spam' });
});

test('decidir: "responder sin anuncio" solo con intención de terapia', () => {
  const sin = { ...base, origen: { tipo: 'directo' } as OrigenContacto, responderSinAnuncio: true };
  assert.deepEqual(decidir({ ...sin, textos: ['Hola, ¿cuánto vale una sesión?'] }), { accion: 'responder' });
  assert.deepEqual(decidir({ ...sin, textos: ['hola, ¿vamos el sábado al asado?'] }), { accion: 'ignorar', motivo: 'sin_anuncio' });
  assert.equal(tieneIntencion('busco terapia de pareja'), true);
  assert.equal(tieneIntencion('¿cómo te fue en la terapia?'), false);
});

test('decidir: Vale tomó el chat → el asistente se calla', () => {
  for (const estado of ['vale', 'pausada', 'riesgo'] as const) assert.equal(decidir({ ...base, estado, nueva: false }).accion, 'nada');
  // Ignorada "sin anuncio" vuelve a evaluarse si ahora llega desde un anuncio.
  assert.deepEqual(decidir({ ...base, estado: 'ignorada', nueva: false }), { accion: 'responder' });
  assert.equal(decidir({ ...base, estado: 'ignorada', nueva: false, origen: { tipo: 'directo' } }).accion, 'nada');
});

test('decidir: riesgo va primero; en chats de Vale o pacientes solo se le avisa', () => {
  const r = { ...base, textos: ['no quiero vivir más'] };
  assert.deepEqual(decidir(r), { accion: 'riesgo', responder: true, tipo: 'suicidio' });
  // Un número que no llega desde un anuncio ni el sitio (familia, amigos): solo se le avisa a Vale.
  assert.deepEqual(decidir({ ...r, origen: { tipo: 'directo' } }), { accion: 'riesgo', responder: false, tipo: 'suicidio' });
  assert.deepEqual(decidir({ ...r, pacienteActual: true }), { accion: 'riesgo', responder: false, tipo: 'suicidio' });
  assert.deepEqual(decidir({ ...r, estado: 'vale', nueva: false }), { accion: 'riesgo', responder: false, tipo: 'suicidio' });
  // Un chat ya marcado con riesgo: no se escribe, pero se le vuelve a avisar a Vale.
  assert.deepEqual(decidir({ ...r, estado: 'riesgo', nueva: false }), { accion: 'riesgo', responder: false, tipo: 'suicidio' });
  assert.deepEqual(decidir({ ...r, modo: 'apagado' }), { accion: 'nada', motivo: 'apagado' });
});

test('decidir: topes por día y en total', () => {
  assert.deepEqual(decidir({ ...base, nueva: false, respuestasDia: TOPE_DIA }), { accion: 'nada', motivo: 'tope_dia' });
  assert.deepEqual(decidir({ ...base, nueva: false, respuestasTotal: TOPE_TOTAL }), { accion: 'nada', motivo: 'tope_total' });
});

test('primer mensaje: el texto del anuncio o un saludo no piden más que la bienvenida', () => {
  assert.equal(primerMensajeTraeAlgoMas('Hola Valentina, vi tu video del rechazo, quiero empezar terapia. ¿Cómo partimos?'), false);
  assert.equal(primerMensajeTraeAlgoMas('Hola, buenas tardes'), false);
  assert.equal(primerMensajeTraeAlgoMas('Hola Valentina, quiero agendar mi hora de terapia. ¿Me ayudas a coordinarla? (código G-7K3Q)'), false);
  assert.equal(primerMensajeTraeAlgoMas('Hola, ¿tienes hora el martes en la tarde para pareja online?'), true);
  assert.equal(primerMensajeTraeAlgoMas('vi tu video del permiso. ¿Atiendes con Isapre Colmena?'), true);
});

test('fechas candidatas: solo los días pedidos, dentro de 21 días', () => {
  const f = fechasCandidatas('2026-11-23', { diasSemana: [2, 4] }); // lunes 23 → martes y jueves
  assert.deepEqual(f.slice(0, 3), ['2026-11-24', '2026-11-26', '2026-12-01']);
  assert.equal(f.every((x) => x <= '2026-12-14'), true);
  assert.deepEqual(fechasCandidatas('2026-11-23', { diasSemana: [], desde: '2026-11-30', hasta: '2026-12-01' }), ['2026-11-30', '2026-12-01']);
  assert.equal(fechasCandidatas('2026-11-23', { diasSemana: [] }).length, 22);
});

test('franja horaria', () => {
  assert.equal(horaEnFranja('18:00', '18:00', null), true);
  assert.equal(horaEnFranja('17:30', '18:00', null), false);
  assert.equal(horaEnFranja('20:10', null, '20:00'), false);
  assert.equal(horaEnFranja('09:00', null, null), true);
});

test('hasta 3 opciones, en días distintos primero', () => {
  const o = elegirOpciones([
    { fecha: '2026-11-24', hora: '18:00', modalidad: 'online' },
    { fecha: '2026-11-24', hora: '19:00', modalidad: 'online' },
    { fecha: '2026-11-26', hora: '18:00', modalidad: 'presencial' },
    { fecha: '2026-11-24', hora: '20:00', modalidad: 'online' },
  ], 'individual');
  assert.equal(o.length, 3);
  assert.deepEqual(o.map((x) => `${x.fecha} ${x.hora}`), ['2026-11-24 18:00', '2026-11-24 19:00', '2026-11-26 18:00']);
  assert.equal(o[2].texto, 'jueves 26 de noviembre a las 18:00 (presencial)');
  assert.deepEqual(o.map((x) => x.n), [1, 2, 3]);
  assert.equal(elegirOpciones([], 'pareja').length, 0);
  assert.equal(fechaTexto('2026-12-01'), 'martes 1 de diciembre');
});

const ops = elegirOpciones([{ fecha: '2026-11-24', hora: '18:00', modalidad: 'online' }], 'individual');

test('control: la fecha y hora hasta la que queda retenida también se pueden decir', () => {
  const r = controlarRespuesta('Te la dejé guardada hasta el martes 24 de noviembre a las 12:00.', { opciones: ops, linksPermitidos: [], vence: { fecha: '2026-11-24', hora: '12:00' } });
  assert.equal(r.ok, true);
  assert.equal(controlarRespuesta('Te la dejé guardada hasta el martes 24 de noviembre a las 12:00.', { opciones: ops, linksPermitidos: [] }).ok, false);
});

test('control de la respuesta: pasa lo normal, con mayúscula inicial y sin punto y coma', () => {
  const r = controlarRespuesta('tengo el martes 24 de noviembre a las 18:00 online; ¿te acomoda?', { opciones: ops, linksPermitidos: [] });
  assert.deepEqual(r, { ok: true, texto: 'Tengo el martes 24 de noviembre a las 18:00 online, ¿te acomoda?' });
  assert.equal(controlarRespuesta('La sesión individual es de $65.000.', { opciones: [], linksPermitidos: [] }).ok, true);
  assert.equal(controlarRespuesta('Aquí puedes ver la agenda: https://www.valentinaorellana.cl/agenda', { opciones: [], linksPermitidos: [] }).ok, true);
});

test('control de la respuesta: bloquea horas inventadas, montos, enlaces y frases prohibidas', () => {
  const c = (t: string, l: string[] = []) => controlarRespuesta(t, { opciones: ops, linksPermitidos: l });
  assert.equal(c('Tengo el miércoles a las 10:00').ok, false);
  assert.equal(c('La sesión cuesta $50.000').ok, false);
  assert.equal(c('Paga aquí https://flow.cl/xyz').ok, false);
  assert.equal(c('Paga aquí https://flow.cl/xyz', ['https://flow.cl/xyz']).ok, true);
  assert.equal(c('Te propongo dos horarios: martes o jueves').ok, false);
  assert.equal(c('Por lo que cuentas, podrías tener ansiedad generalizada').ok, false);
  assert.equal(c('La terapia te va a ayudar mucho').ok, false);
  assert.equal(c('Aprovecha, quedan pocas horas').ok, false);
  assert.equal(c('Tengo el jueves 27 de noviembre a las 18:00').ok, false); // fecha no ofrecida
  assert.equal(c('Tengo el martes 24 de noviembre a las 6 de la tarde').ok, true);
  assert.equal(c('Tengo el martes a las 11 de la mañana').ok, false);
  assert.equal(c('Tengo el martes 24 de noviembre a las 6 de la mañana').ok, false); // se ofreció 18:00, no 06:00
  assert.equal(c('Son 35 mil por sesión').ok, false);
  assert.equal(c('Son 65 mil la individual').ok, true);
  assert.equal(c('Mira https://www.valentinaorellana.cl/hora/inventado').ok, false);
  assert.equal(c('Puedes reagendar avisando con 24 horas de anticipación').ok, true);
  assert.equal(c('Aquí está cómo cuido tus datos: https://www.valentinaorellana.cl/condiciones#asistente-whatsapp').ok, true);
  assert.equal(c('Te la reservo altiro').ok, false);
  assert.equal(c('Es una inversión en ti').ok, false);
  assert.equal(c('No hago diagnósticos por aquí, eso lo vemos en sesión').ok, true);
  assert.equal(c('Te recomiendo que respires profundo').ok, false);
  assert.equal(c('').ok, false);
  assert.equal(c('x'.repeat(1000)).ok, false);
});

test('control: puede repetir una fecha que dijo la persona', () => {
  const dichas = fechasEnTexto(['¿tienes algo el 3 de diciembre?']);
  assert.deepEqual(dichas, ['3 de diciembre']);
  assert.equal(controlarRespuesta('Busqué el 3 de diciembre y no tengo horas ese día. ¿Te sirve otro día?', { opciones: [], linksPermitidos: [], fechasDichas: dichas }).ok, true);
  assert.equal(controlarRespuesta('Busqué el 4 de diciembre y no tengo horas.', { opciones: [], linksPermitidos: [], fechasDichas: dichas }).ok, false);
});

test('modo sin IA: preguntas frecuentes con textos fijos; lo demás pasa a Vale con el link de la agenda', () => {
  assert.equal(respuestaSinIA('¿Me sirve para la Isapre?').pasarAVale, false);
  assert.match(respuestaSinIA('¿Dónde queda?').texto, /Estoril 50/);
  assert.match(respuestaSinIA('¿Cuánto cuesta?').texto, /\$65\.000/);
  const otro = respuestaSinIA('El martes en la tarde me acomoda');
  assert.equal(otro.pasarAVale, true);
  assert.match(otro.texto, /\/agenda$/);
  assert.equal(motorValido('sin_ia'), 'sin_ia');
  assert.equal(motorValido('cualquiera'), 'horas');
  assert.equal(motorValido('horas'), 'horas');
  assert.equal(motorValido('claude-sonnet-5-5'), 'claude-sonnet-5-5');
});

test('ajustes con valores inválidos vuelven a lo seguro', () => {
  assert.equal(modoValido('encendido'), 'encendido');
  assert.equal(modoValido('sí'), 'apagado');
  assert.equal(modeloValido('gpt-5'), 'claude-opus-5-5');
  assert.equal(modeloValido('claude-haiku-5-5'), 'claude-haiku-5-5');
  assert.equal(diasRetencion('3'), 3);
  assert.equal(diasRetencion('999'), 7);
  assert.equal(diasRetencion('20'), 7); // la política de privacidad dice máximo 7 días
});

test('historial para Claude: junta mensajes seguidos, empieza por la persona y omite a Vale', () => {
  const h = historialPara([
    { direccion: 'asistente', tipo: 'text', texto: 'bienvenida vieja' },
    { direccion: 'entrante', tipo: 'text', texto: 'hola' },
    { direccion: 'entrante', tipo: 'audio', texto: null },
    { direccion: 'asistente', tipo: 'text', texto: 'Hola, ¿qué días te acomodan?' },
    { direccion: 'vale', tipo: 'eco', texto: null },
    { direccion: 'entrante', tipo: 'text', texto: 'los martes' },
    { direccion: 'entrante', tipo: 'text', texto: null }, // texto borrado por retención
  ]);
  assert.deepEqual(h, [
    { role: 'user', content: 'hola\n[La persona mandó un audio]' },
    { role: 'assistant', content: 'Hola, ¿qué días te acomodan?' },
    { role: 'user', content: 'los martes' },
  ]);
});
