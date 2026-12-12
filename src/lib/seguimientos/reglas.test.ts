// Pruebas de los seguimientos automáticos (18 nov 2026). Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fechaEnPalabras, sumarDias, diasEntre, enHorarioDeEnvio, primerNombre, normalizarTelefono, mismoTelefono,
  detectarCodigo, intervaloHabitual, pasoConsulta, pasoPaciente, cobroPendienteVencido, pagoPendienteProximo, elegirCanal,
  enviadosRecientes, sePuedeReintentar, DIA_MS, codigoDeAnuncio, mediodiaChile, unirSesiones, eventosDePersona,
  segundoRequiereAprobacion, envioTrabado, mismoNombreFuerte, reservaVigente, decisionSegundo, decisionConAprobacion, debeDescartar, type Consulta,
} from './reglas';
import { textoWhatsapp, correoTextoPlano, PLANTILLAS, variablesPlantilla } from './textos';

// Reloj de pared de Chile (como lo entrega nowCL): campos locales = hora de Chile.
const reloj = (iso: string) => { const [d, t] = iso.split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return new Date(y, m - 1, dd, h, mi); };

test('fecha en palabras', () => {
  assert.equal(fechaEnPalabras('2026-11-17'), 'martes 17 de noviembre');
  assert.equal(fechaEnPalabras('2026-11-01'), 'domingo 1 de noviembre');
  assert.equal(sumarDias('2026-12-30', 3), '2027-01-02');
  assert.equal(diasEntre('2026-11-01', '2026-12-01'), 30);
});

test('horario de envío: lunes a sábado de 10:00 a 20:00, sin feriados', () => {
  assert.equal(enHorarioDeEnvio(reloj('2026-11-16T10:00')), true);   // lunes
  assert.equal(enHorarioDeEnvio(reloj('2026-11-16T09:59')), false);
  assert.equal(enHorarioDeEnvio(reloj('2026-11-16T19:59')), true);
  assert.equal(enHorarioDeEnvio(reloj('2026-11-16T20:00')), false);
  assert.equal(enHorarioDeEnvio(reloj('2026-11-21T12:00')), true);   // sábado
  assert.equal(enHorarioDeEnvio(reloj('2026-11-22T12:00')), false);  // domingo
  assert.equal(enHorarioDeEnvio(reloj('2026-12-08T12:00'), new Set(['2026-12-08'])), false); // feriado
});

test('nombres, teléfonos y código del sitio', () => {
  assert.equal(primerNombre('maría josé pérez'), 'María');
  assert.equal(primerNombre(''), '');
  assert.equal(primerNombre('+56912345678'), '');
  assert.equal(normalizarTelefono('+56 9 1234 5678'), '56912345678');
  assert.equal(normalizarTelefono('912345678'), '56912345678');
  assert.equal(normalizarTelefono('12'), null);
  assert.equal(mismoTelefono('56912345678', '9 1234 5678'), true);
  assert.equal(mismoTelefono('56912345678', '56912345679'), false);
  assert.equal(detectarCodigo('Hola Valentina, me gustaría saber más. (código G-7K3Q)'), 'G-7K3Q');
  assert.equal(detectarCodigo('codigo m7k3q'), null);           // solo el formato exacto del sitio
  assert.equal(detectarCodigo('Leí el código penal'), null);    // antes daba P-ENAL
  assert.equal(detectarCodigo('(código G-7K3O)'), null);        // la O no existe en el alfabeto del sitio
  assert.equal(detectarCodigo('(código Z-7K3Q)'), null);        // letra de canal inexistente
  assert.equal(detectarCodigo('Hola, soy tu prima'), null);
  // Solo un anuncio pagado crea consulta: G (Google Ads). Orgánico, directo, redes, etc., no.
  assert.equal(codigoDeAnuncio('G-7K3Q'), true);
  for (const l of ['S', 'X', 'O', 'P', 'D', 'I', 'M']) assert.equal(codigoDeAnuncio(`${l}-7K3Q`), false, l);
  assert.equal(codigoDeAnuncio(null), false);
});

test('intervalo habitual entre sesiones', () => {
  assert.equal(intervaloHabitual(['2026-11-01']), 7);
  assert.equal(intervaloHabitual(['2026-10-01', '2026-10-15', '2026-10-29']), 14);
  assert.equal(intervaloHabitual(['2026-10-01', '2026-10-08', '2026-10-15', '2026-11-12']), 7); // mediana, no promedio
  assert.equal(intervaloHabitual(['2026-10-01', '2026-10-01']), 7); // misma fecha repetida
});

// ─── Secuencia 1 ───
const T0 = Date.parse('2026-11-02T15:00:00Z'); // respuesta de Vale
const base: Consulta = { estado: 'activa', no_escribir: false, ultimo_entrante_at: '2026-11-02T14:00:00Z', ultima_respuesta_vale_at: new Date(T0).toISOString() };

test('1A: solo después de su respuesta, a los 3 días y sin mensaje nuevo', () => {
  assert.equal(pasoConsulta({ ...base, ultima_respuesta_vale_at: null }, [], false, T0 + 10 * DIA_MS).paso, null);
  assert.equal(pasoConsulta(base, [], false, T0 + 3 * DIA_MS - 1).paso, null);
  assert.equal(pasoConsulta(base, [], false, T0 + 3 * DIA_MS).paso, '1A');
  // Le escribió después de la respuesta de Vale: le toca a Vale.
  assert.equal(pasoConsulta({ ...base, ultimo_entrante_at: new Date(T0 + DIA_MS).toISOString() }, [], false, T0 + 5 * DIA_MS).paso, null);
});

test('1B: 7 días después de 1A; después "No siguió"', () => {
  const a = { paso: '1A', enviado_at: new Date(T0 + 3 * DIA_MS).toISOString() };
  assert.equal(pasoConsulta(base, [a], false, T0 + 9 * DIA_MS).paso, null);
  assert.equal(pasoConsulta(base, [a], false, T0 + 10 * DIA_MS).paso, '1B');
  const b = { paso: '1B', enviado_at: new Date(T0 + 10 * DIA_MS).toISOString() };
  const d = pasoConsulta(base, [a, b], false, T0 + 30 * DIA_MS);
  assert.equal(d.paso, null);
  assert.equal(d.nuevoEstado, 'no_siguio');
});

test('Secuencia 1 se detiene: agenda, responde o "No escribir"', () => {
  const a = { paso: '1A', enviado_at: new Date(T0 + 3 * DIA_MS).toISOString() };
  const agendo = pasoConsulta(base, [], true, T0 + 5 * DIA_MS);
  assert.equal(agendo.paso, null); assert.equal(agendo.nuevoEstado, 'agendo');
  const respondio = pasoConsulta({ ...base, ultimo_entrante_at: new Date(T0 + 4 * DIA_MS).toISOString() }, [a], false, T0 + 20 * DIA_MS);
  assert.equal(respondio.paso, null); assert.equal(respondio.nuevoEstado, 'respondio');
  assert.equal(pasoConsulta({ ...base, no_escribir: true }, [], false, T0 + 5 * DIA_MS).paso, null);
  assert.equal(pasoConsulta({ ...base, estado: 'respondio' }, [], false, T0 + 5 * DIA_MS).paso, null);
});

test('1A con error anterior (sin enviado_at) se puede reintentar', () => {
  assert.equal(pasoConsulta(base, [{ paso: '1A', enviado_at: null }], false, T0 + 4 * DIA_MS).paso, '1A');
});

// ─── Secuencias 2 y 3 ───
const s = (session_date: string, extra: Record<string, unknown> = {}) => ({ session_date, vigente: true, ...extra });

test('2A: intervalo habitual + 3 días, sin próxima hora', () => {
  const ses = [s('2026-10-20'), s('2026-10-27'), s('2026-11-03')]; // cada 7
  assert.deepEqual(pasoPaciente(ses, '2026-11-12'), { tipo: null, motivo: 'Al día (cada 7 días)' });
  const d = pasoPaciente(ses, '2026-11-13'); // 10 días = 7 + 3
  assert.equal(d.tipo, '2A');
  assert.equal(d.tipo && d.referencia, '2026-11-03');
  assert.equal(pasoPaciente([...ses, s('2026-11-20')], '2026-11-13').tipo, null); // tiene próxima hora
  assert.equal(pasoPaciente([...ses, s('2026-11-20', { vigente: false })], '2026-11-13').tipo, '2A'); // reserva web abandonada
  assert.equal(pasoPaciente([s('2026-11-03')], '2026-11-13').tipo, '2A'); // una sola sesión: 7 + 3
});

test('3A: 30 días o más; nunca Sin costo ni inasistencias como última sesión', () => {
  assert.equal(pasoPaciente([s('2026-10-01')], '2026-10-31').tipo, '3A');
  assert.equal(pasoPaciente([s('2026-10-01')], '2026-10-30').tipo, '2A');
  assert.equal(pasoPaciente([s('2026-10-01', { payment_note: 'Sin costo' })], '2026-10-31').tipo, null);
  const d = pasoPaciente([s('2026-10-01'), s('2026-10-25', { no_show: true })], '2026-10-31');
  assert.equal(d.tipo && d.ultima, '2026-10-01');
});

test('Encuadrado: la próxima hora o la última sesión en Google Calendar cuentan (una por día)', () => {
  const ses = [s('2026-10-20'), s('2026-10-27'), s('2026-11-03')];
  const ev = (fecha: string, nombre = 'Ana Pérez', correos: string[] = []) => ({ fecha, nombre, correos });
  // Próxima hora solo en Encuadrado: no hay 2A.
  assert.equal(pasoPaciente(unirSesiones(ses, [ev('2026-11-20')]), '2026-11-13').tipo, null);
  // Última sesión solo en Encuadrado: no hay 3A falso.
  assert.equal(pasoPaciente(unirSesiones([s('2026-10-01')], [ev('2026-11-10')]), '2026-11-13').tipo, null);
  // Página + Encuadrado el mismo día: una sola sesión (no cambia el intervalo).
  assert.equal(unirSesiones([s('2026-11-03')], [ev('2026-11-03')]).length, 1);
  // Calce por correo de invitado o por nombre fuerte (mismo primer nombre y un apellido en común).
  const lista = [ev('2026-11-20', 'Ana María Pérez Soto'), ev('2026-11-21', 'Pedro Rojas', ['ana@correo.cl']), ev('2026-11-22', 'Ana Contreras'), ev('2026-11-23', 'Ana')];
  assert.deepEqual(eventosDePersona(lista, { nombre: 'Ana Pérez', email: null }).map((e) => e.fecha), ['2026-11-20']);
  assert.deepEqual(eventosDePersona(lista, { nombre: null, email: 'ANA@correo.cl' }).map((e) => e.fecha), ['2026-11-21']);
  // Un nombre de una sola palabra no toma eventos de nadie (ni en la persona ni en el evento).
  assert.deepEqual(eventosDePersona(lista, { nombre: 'Ana', email: null }), []);
  assert.equal(mismoNombreFuerte('Luis Medina', 'Luis Rafael Medina Mendez'), true);
  assert.equal(mismoNombreFuerte('Luis', 'Luis Medina'), false);
  assert.equal(mismoNombreFuerte('Luis Soto', 'Luis Medina'), false);
});

test('pendiente de pago (cobrable) cuenta como sesión realizada: no 3A falso', () => {
  // Agendada por el panel, sin pagar (pending_payment cobrable → vigente) hace 5 días.
  assert.equal(pasoPaciente([s('2026-10-01'), s('2026-11-08')], '2026-11-13').tipo, null);
});

// ─── Secuencia 4 ───
test('4A: sin pagar, 2 a 7 días después, sin Sin costo, transferencias ni pago en consulta', () => {
  const b = { session_date: '2026-11-16', status: 'confirmed', amount: 45000, paid_at: null, notes: '' };
  assert.equal(cobroPendienteVencido(b, '2026-11-18', false), false); // no cobrable (p. ej. reserva web abandonada)
  assert.equal(cobroPendienteVencido(b, '2026-11-17', true), false);
  assert.equal(cobroPendienteVencido(b, '2026-11-18', true), true);
  assert.equal(cobroPendienteVencido(b, '2026-11-23', true), true);
  assert.equal(cobroPendienteVencido(b, '2026-11-24', true), false);
  assert.equal(cobroPendienteVencido({ ...b, paid_at: '2026-11-16T12:00:00Z' }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, payment_note: 'Sin costo' }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, amount: 0 }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, debt_voided: true }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, notes: 'ComprobanteTransferencia 2026-11-16T10:00 x.pdf' }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, notes: 'TransferenciaPorRevisar 2026-11-16' }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, notes: 'PagoEnConsulta', payment_method: 'manual' }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, status: 'cancelled' }, '2026-11-18', true), false);
  assert.equal(cobroPendienteVencido({ ...b, session_date: '2099-12-31' }, '2026-11-18', true), false);
});

test('4P: sin pagar, desde 3 días antes (o 2 si ese día no se pudo), nunca recién agendada', () => {
  const ahora = Date.parse('2026-12-12T15:00:00Z');
  const b = { session_date: '2026-12-15', status: 'pending_payment', amount: 65000, paid_at: null, notes: '', created_at: '2026-12-10T21:51:16Z' };
  assert.equal(pagoPendienteProximo(b, '2026-12-11', true, ahora), false); // 4 días antes: todavía no
  assert.equal(pagoPendienteProximo(b, '2026-12-12', true, ahora), true);  // 3 días antes
  assert.equal(pagoPendienteProximo(b, '2026-12-13', true, ahora), true);  // 2 días antes (si el día 3 no se pudo)
  assert.equal(pagoPendienteProximo(b, '2026-12-14', true, ahora), false); // el día anterior ya no
  assert.equal(pagoPendienteProximo(b, '2026-12-12', false, ahora), false); // no cobrable
  assert.equal(pagoPendienteProximo({ ...b, paid_at: '2026-12-11T12:00:00Z' }, '2026-12-12', true, ahora), false);
  assert.equal(pagoPendienteProximo({ ...b, notes: 'TransferenciaPorRevisar 2026-12-11' }, '2026-12-12', true, ahora), false);
  assert.equal(pagoPendienteProximo({ ...b, notes: 'PagoEnConsulta', payment_method: 'manual' }, '2026-12-12', true, ahora), false);
  assert.equal(pagoPendienteProximo({ ...b, created_at: '2026-12-12T10:00:00Z' }, '2026-12-12', true, ahora), false); // link recién enviado
  assert.equal(pagoPendienteProximo({ ...b, status: 'confirmed' }, '2026-12-12', true, ahora), true);
});

test('4P: texto y plantilla; no cuenta para el tope', () => {
  const d = { nombre: 'Ana', fecha: 'lunes 14 de diciembre a las 19:00', enlace: 'https://x.cl/pagar/1' };
  assert.match(textoWhatsapp('4P', d), /^Hola Ana, ¿cómo estás\? Te recuerdo que tu sesión del lunes 14 de diciembre a las 19:00 todavía aparece pendiente de pago\./);
  assert.match(correoTextoPlano('4P', d), /https:\/\/x\.cl\/pagar\/1/);
  assert.deepEqual(variablesPlantilla('4P', d), ['Ana', 'lunes 14 de diciembre a las 19:00', 'https://x.cl/pagar/1']);
  const ahora = Date.parse('2026-12-12T15:00:00Z');
  const env = (paso: string) => ({ paso, estado: 'enviado', enviado_at: '2026-12-10T15:00:00Z', telefono: null, email: 'a@b.cl' });
  assert.equal(enviadosRecientes([env('4P'), env('4P'), env('4P')], null, 'a@b.cl', ahora), 0);
});

// ─── Canal, tope e idempotencia ───
test('canal: correo si hay; WhatsApp texto en 24 h; plantilla solo si está aprobada', () => {
  const ahora = Date.parse('2026-11-18T15:00:00Z');
  const p = { email: null, telefono: '56912345678', whatsappConectado: true, ultimoEntrante: null, plantillaAprobada: false, ahora };
  assert.deepEqual(elegirCanal({ ...p, email: 'a@b.cl' }), { canal: 'correo' });
  assert.deepEqual(elegirCanal({ ...p, ultimoEntrante: new Date(ahora - 3600e3).toISOString() }), { canal: 'whatsapp_texto' });
  assert.equal(elegirCanal(p).canal, null);
  assert.deepEqual(elegirCanal({ ...p, plantillaAprobada: true }), { canal: 'whatsapp_plantilla' });
  assert.equal(elegirCanal({ ...p, whatsappConectado: false, plantillaAprobada: true }).canal, null);
  assert.equal(elegirCanal({ ...p, telefono: null }).canal, null);
});

test('tope: máximo 2 automáticos en 30 días por teléfono o correo (3A y resumen no cuentan)', () => {
  const ahora = Date.parse('2026-11-18T15:00:00Z');
  const e = (paso: string, dias: number, extra: Record<string, unknown> = {}) => ({ paso, estado: 'enviado', enviado_at: new Date(ahora - dias * DIA_MS).toISOString(), telefono: '56912345678', email: null, ...extra });
  assert.equal(enviadosRecientes([e('1A', 10), e('1B', 3)], '912345678', null, ahora), 2);
  assert.equal(enviadosRecientes([e('1A', 40)], '56912345678', null, ahora), 0);
  assert.equal(enviadosRecientes([e('3A', 1), e('resumen', 1)], '56912345678', null, ahora), 0);
  assert.equal(enviadosRecientes([e('2A', 1, { telefono: null, email: 'Ana@Correo.cl' })], null, 'ana@correo.cl', ahora), 1);
  assert.equal(enviadosRecientes([e('2A', 1, { estado: 'error' })], '56912345678', null, ahora), 0);
});

test('idempotencia: nunca dos veces', () => {
  assert.equal(sePuedeReintentar({ estado: 'enviado', intentos: 1, tomada_en: null }), false);
  assert.equal(sePuedeReintentar({ estado: 'en_curso', intentos: 1, tomada_en: '2026-01-01T00:00:00Z' }), false); // aunque haya quedado cortado
  assert.equal(sePuedeReintentar({ estado: 'por_aprobar', intentos: 1, tomada_en: null }), false);
  assert.equal(sePuedeReintentar({ estado: 'descartado', intentos: 1, tomada_en: null }), false);
  assert.equal(sePuedeReintentar({ estado: 'error', intentos: 2, tomada_en: null }), true);
  assert.equal(sePuedeReintentar({ estado: 'error', intentos: 3, tomada_en: null }), false);
  assert.equal(sePuedeReintentar({ estado: 'aprobado', intentos: 1, tomada_en: null }), true);
});

test('textos aprobados, con mayúscula inicial', () => {
  assert.equal(textoWhatsapp('1A', { nombre: 'Ana' }), 'Hola Ana, ¿cómo estás? Cuéntame qué días y horarios te acomodan, y coordinamos tu primera sesión.');
  assert.equal(textoWhatsapp('4A', { nombre: 'Ana', fecha: 'martes 17 de noviembre', enlace: 'https://x.cl/pagar/1' }),
    'Hola Ana, ¿cómo estás? La sesión del martes 17 de noviembre me aparece pendiente de pago. Si ya la pagaste, avísame y lo reviso. Te dejo el enlace: https://x.cl/pagar/1');
  assert.equal(correoTextoPlano('1A', { nombre: 'Ana' }),
    'Hola Ana:\nTe escribo para saber si todavía quieres empezar terapia. Cuéntame qué días y horarios te acomodan y coordinamos tu primera sesión.\nUn abrazo,\nValentina Orellana, Psicóloga');
  assert.equal(correoTextoPlano('1B', { nombre: 'Ana' }), 'Hola Ana:\nSi todavía quieres empezar, me escribes con los días que te sirven y lo vemos.\nSi prefieres que no te escriba más, me lo dices y no lo vuelvo a hacer.\nUn abrazo,\nValentina Orellana, Psicóloga');
  for (const paso of ['1A', '1B', '2A', '3A', '4A'] as const) {
    assert.match(textoWhatsapp(paso, { nombre: '' }), /^Hola, /);
  }
});

test('plantillas: Meta no acepta variables al inicio ni al final; cantidad de variables = ejemplo', () => {
  for (const p of PLANTILLAS) {
    assert.doesNotMatch(p.cuerpo, /^\s*\{\{/);
    assert.doesNotMatch(p.cuerpo, /\}\}\s*[.!?]?\s*$/);
    const n = (p.cuerpo.match(/\{\{\d\}\}/g) ?? []).length;
    assert.equal(p.ejemplo.length, n, p.nombre);
    assert.equal(variablesPlantilla(p.paso, { nombre: 'Ana', fecha: 'x', enlace: 'y' }).length, n);
    assert.match(p.nombre, /^[a-z0-9_]+$/);
  }
});

test('mediodía de Chile según el horario vigente', () => {
  assert.equal(mediodiaChile('2026-11-18'), '2026-11-18T15:00:00.000Z'); // verano (UTC-3)
  assert.equal(mediodiaChile('2026-07-15'), '2026-07-15T16:00:00.000Z'); // invierno (UTC-4)
});

test('1B por correo espera aprobación salvo que Vale ya lo confirmó; WhatsApp no', () => {
  assert.equal(segundoRequiereAprobacion({ email: 'a@b.cl' }), true);
  assert.equal(segundoRequiereAprobacion({ email: 'a@b.cl', segundo_aprobado: true }), false);
  assert.equal(segundoRequiereAprobacion({ email: null }), false);
});

test('envío trabado: en curso hace más de 1 hora', () => {
  const ahora = Date.parse('2026-11-18T15:00:00Z');
  assert.equal(envioTrabado({ estado: 'en_curso', tomada_en: '2026-11-18T13:30:00Z' }, ahora), true);
  assert.equal(envioTrabado({ estado: 'en_curso', tomada_en: '2026-11-18T14:30:00Z' }, ahora), false);
  assert.equal(envioTrabado({ estado: 'error', tomada_en: '2026-11-18T10:00:00Z' }, ahora), false);
});

test('reserva vigente: pagada sin aviso, transferencia, pagada, del panel o deuda anulada cuentan', () => {
  const web = { status: 'pending_payment', paid_at: null, created_by_admin: false, debt_voided: false, notes: '' };
  assert.equal(reservaVigente(web, false), false); // reserva web abandonada
  assert.equal(reservaVigente(web, true), true);   // dentro de sus 30 min
  assert.equal(reservaVigente({ ...web, notes: 'PagoSinAviso 123' }, false), true);
  assert.equal(reservaVigente({ ...web, notes: 'ComprobanteTransferencia x y' }, false), true);
  assert.equal(reservaVigente({ ...web, notes: 'TransferenciaPorRevisar' }, false), true);
  assert.equal(reservaVigente({ ...web, paid_at: '2026-11-01T00:00:00Z' }, false), true);
  assert.equal(reservaVigente({ ...web, created_by_admin: true }, false), true);
  assert.equal(reservaVigente({ ...web, status: 'confirmed', debt_voided: true }, false), true);
  assert.equal(reservaVigente({ ...web, status: 'cancelled', paid_at: 'x' }, true), false);
});

test('1B por correo: por aprobar → «No me respondió: enviar el segundo» → se mantiene y se envía (no se descarta)', () => {
  const clave = 'consulta:1';
  // Paso 1: toca el 1B a una consulta por correo, sin fila: va a "Esperando tu aprobación", no se envía.
  assert.deepEqual(decisionSegundo(true, null), { aprobacion: true, candidato: false });
  // Paso 2: la tarea la crea por_aprobar; sigue esperando.
  assert.deepEqual(decisionSegundo(true, { estado: 'por_aprobar', intentos: 0 }), { aprobacion: true, candidato: false });
  // Paso 3: Vale aprieta "No me respondió: enviar el segundo cuando toque" → segundo_aprobado = true y la fila pasa a aprobado.
  const requiere = segundoRequiereAprobacion({ email: 'a@b.cl', segundo_aprobado: true });
  assert.equal(requiere, false);
  const dec = decisionSegundo(requiere, { estado: 'aprobado', intentos: 0 });
  assert.deepEqual(dec, { aprobacion: true, candidato: true });
  // Como sigue en las aprobaciones del plan, la limpieza NO la descarta.
  const vigentes = new Set(dec.aprobacion ? [`${clave}|1B|`] : []);
  assert.equal(debeDescartar({ clave, paso: '1B', referencia: '', estado: 'aprobado' }, vigentes), false);
  // Si la persona agenda o responde, el 1B deja de corresponder y ahí sí se descarta.
  assert.equal(debeDescartar({ clave, paso: '1B', referencia: '', estado: 'aprobado' }, new Set()), true);
  // Ya enviado: nada más.
  assert.deepEqual(decisionSegundo(false, { estado: 'enviado', intentos: 1 }), { aprobacion: false, candidato: false });
  // WhatsApp (sin correo): automático.
  assert.deepEqual(decisionSegundo(false, null), { aprobacion: false, candidato: true });
  // Error con intentos: se reintenta y se sigue mostrando.
  assert.deepEqual(decisionSegundo(true, { estado: 'error', intentos: 1 }), { aprobacion: true, candidato: true });
  assert.deepEqual(decisionSegundo(true, { estado: 'error', intentos: 3 }), { aprobacion: true, candidato: false });
});

test('ex pacientes (2A «Tu próxima sesión»): nunca sale sin un «aprobado» (11 dic 2026)', () => {
  assert.deepEqual(decisionConAprobacion(null), { aprobacion: true, candidato: false });
  assert.deepEqual(decisionConAprobacion({ estado: 'por_aprobar', intentos: 0 }), { aprobacion: true, candidato: false });
  assert.deepEqual(decisionConAprobacion({ estado: 'aprobado', intentos: 0 }), { aprobacion: true, candidato: true });
  assert.deepEqual(decisionConAprobacion({ estado: 'en_curso', intentos: 1 }), { aprobacion: true, candidato: false });
  for (const estado of ['enviado', 'descartado', 'omitido']) assert.deepEqual(decisionConAprobacion({ estado, intentos: 1 }), { aprobacion: false, candidato: false });
  // Un 2A por aprobar que dejó de corresponder (agendó) se descarta; uno vigente no.
  assert.equal(debeDescartar({ clave: 'paciente:1', paso: '2A', referencia: '2026-11-01', estado: 'por_aprobar' }, new Set()), true);
  assert.equal(debeDescartar({ clave: 'paciente:1', paso: '2A', referencia: '2026-11-01', estado: 'aprobado' }, new Set(['paciente:1|2A|2026-11-01'])), false);
  // Consultas y sesión sin pagar no pasan por aquí: un 4A nunca se descarta por esta regla.
  assert.equal(debeDescartar({ clave: 'paciente:1', paso: '4A', referencia: 'b1', estado: 'por_aprobar' }, new Set()), false);
});
