import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unirMensaje, type OpcionWa } from './whatsappMensaje.ts';

const ops: OpcionWa[] = [
  { clave: 'recordatorio', etiqueta: 'Recordatorio', texto: 'Te recuerdo tu sesión.' },
  { clave: 'pago', etiqueta: 'Link de pago', texto: 'Paga tu sesión del martes: P', conRecordatorio: 'Paga: P' },
  { clave: 'pasos', etiqueta: 'Pasos a seguir', texto: 'Pasos: S' },
  { clave: 'consentimiento', etiqueta: 'Consentimiento', motivo: 'Ya está firmado' },
  { clave: 'boleta', etiqueta: 'Boleta', texto: 'Te mando el PDF.', conLink: 'Boleta: B' },
];

test('varias cosas: un saludo, un título por cosa y un cierre, sin repetir la fecha', () => {
  assert.equal(unirMensaje('Ana', ops, ['boleta', 'pago', 'recordatorio']),
    'Hola Ana:\n\nTe recuerdo tu sesión.\n\n*Link de pago*\nPaga: P\n\n*Boleta*\nTe mando el PDF.\n\n¿Me confirmas que nos vemos?');
});
test('una sola cosa va sin título; la boleta puede ir con link', () => {
  assert.equal(unirMensaje('Ana', ops, ['pago']), 'Hola Ana:\n\nPaga tu sesión del martes: P\n\n¿Me avisas cuando esté listo?');
  assert.equal(unirMensaje('', ops, ['boleta'], { boletaConLink: true }), 'Hola:\n\nBoleta: B\n\nCualquier duda, me escribes.');
});
test('lo que no está disponible nunca entra', () => {
  assert.equal(unirMensaje('Ana', ops, ['consentimiento']), '');
  assert.equal(unirMensaje('Ana', ops, []), '');
});
