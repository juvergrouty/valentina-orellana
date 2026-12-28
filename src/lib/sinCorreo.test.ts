import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nuevoCorreoInterno, esCorreoInterno, correoReal, tokenBoleta, leerTokenBoleta, DIAS_LINK_BOLETA,
  boletaPorWhatsapp, recordatorioWaHecho, mensajeRecordatorioSesion, mensajeBoletaWhatsapp,
} from './sinCorreo';

const ID = '11111111-2222-4333-8444-555555555555';
const DIA = 86400_000;

test('correo interno: único, reconocible y nunca se trata como real', () => {
  const a = nuevoCorreoInterno();
  assert.notEqual(a, nuevoCorreoInterno());
  assert.ok(esCorreoInterno(a) && esCorreoInterno(a.toUpperCase()) && esCorreoInterno(`Ana <${a}>`));
  assert.equal(correoReal(a), '');
  assert.equal(correoReal(null), '');
  assert.equal(correoReal(' ana@gmail.com '), 'ana@gmail.com');
  assert.ok(!esCorreoInterno('ana@sin-correo.invalid.cl'));
});

test('link de la boleta: firmado, ligado al folio y con vencimiento', () => {
  const t0 = Date.UTC(2027, 0, 8);
  const t = tokenBoleta(ID, 320, 'clave', t0)!;
  assert.deepEqual(leerTokenBoleta(t, 'clave', t0), { ok: true, bookingId: ID, folio: 320 });
  assert.deepEqual(leerTokenBoleta(t, 'otra', t0), { ok: false, motivo: 'invalido' });
  assert.deepEqual(leerTokenBoleta(t.replace('.320.', '.321.'), 'clave', t0), { ok: false, motivo: 'invalido' });
  assert.equal(leerTokenBoleta(t, 'clave', t0 + DIAS_LINK_BOLETA * DIA).ok, true);
  assert.deepEqual(leerTokenBoleta(t, 'clave', t0 + (DIAS_LINK_BOLETA + 1) * DIA), { ok: false, motivo: 'vencido' });
  assert.equal(tokenBoleta(ID, 320, undefined), null);
  assert.equal(leerTokenBoleta(t, undefined).ok, false);
});

test('boleta por WhatsApp: pendiente hasta mandar ESE folio', () => {
  const n = 'Boleta Folio 320\nBoletaWhatsappPendiente 2027-01-08T12:00:00Z 320';
  assert.ok(boletaPorWhatsapp(n, 320));
  assert.ok(!boletaPorWhatsapp(n, 32));
  assert.ok(!boletaPorWhatsapp(`${n}\nBoletaWhatsappEnviada 2027-01-08T13:00:00Z 320`, 320));
  const reemitida = `${n}\nBoletaWhatsappEnviada 2027-01-08T13:00:00Z 320\nBoletaWhatsappPendiente 2027-01-09T12:00:00Z 321`;
  assert.ok(boletaPorWhatsapp(reemitida, 321));
  assert.ok(!boletaPorWhatsapp(null, 320) && !boletaPorWhatsapp(n, null));
});

test('recordatorio: vale solo para la fecha en que se mandó', () => {
  assert.ok(recordatorioWaHecho('x\nRecordatorioWhatsappHecho 2027-01-08', '2027-01-08'));
  assert.ok(!recordatorioWaHecho('RecordatorioWhatsappHecho 2027-01-08', '2027-01-15'));
});

test('mensajes: nombre, datos y una pregunta para responder', () => {
  const m = mensajeRecordatorioSesion({ nombre: 'ana prueba', cuando: 'mañana', hora: '09:00', online: false, direccion: 'Calle 1. Hay estacionamiento.' });
  assert.equal(m, 'Hola Ana, te recuerdo tu sesión de mañana a las 09:00. Te espero en Calle 1. Hay estacionamiento.\n¿Me confirmas que vienes?');
  assert.match(mensajeRecordatorioSesion({ nombre: null, cuando: 'hoy', hora: '18:00', online: true, meet: 'https://meet.google.com/a' }), /^Hola, .*https:\/\/meet\.google\.com\/a\n¿Me confirmas que te conectas\?$/s);
  assert.match(mensajeBoletaWhatsapp({ nombre: 'Ana', folio: 320, url: 'https://x.cl/b' }), /N° 320: https:\/\/x\.cl\/b/);
});
