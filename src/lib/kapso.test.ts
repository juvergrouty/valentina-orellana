// Pruebas del adaptador de Kapso (29 nov 2026). Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { firmaKapsoValida, idMetaValido } from './kapso';
import { leerEventosAsistente } from './asistente/webhook';

const SECRETO = 'clave-de-prueba';
const firmar = (c: string, s = SECRETO) => createHmac('sha256', s).update(c, 'utf8').digest('hex');

test('firma de Kapso: hex sin prefijo, del cuerpo crudo', () => {
  const cuerpo = '{"object":"whatsapp_business_account","entry":[]}';
  assert.equal(firmaKapsoValida(cuerpo, firmar(cuerpo), SECRETO), true);
  assert.equal(firmaKapsoValida(cuerpo, firmar(cuerpo).toUpperCase(), SECRETO), true);
});

test('firma de Kapso: falla cerrado', () => {
  const cuerpo = '{"a":1}';
  assert.equal(firmaKapsoValida(cuerpo, null, SECRETO), false);
  assert.equal(firmaKapsoValida(cuerpo, firmar(cuerpo), undefined), false);
  assert.equal(firmaKapsoValida(cuerpo, firmar(cuerpo, 'otra'), SECRETO), false);
  assert.equal(firmaKapsoValida(cuerpo, `sha256=${firmar(cuerpo)}`, SECRETO), false);
  assert.equal(firmaKapsoValida('{"a":2}', firmar(cuerpo), SECRETO), false);
  assert.equal(firmaKapsoValida(cuerpo, 'abc', SECRETO), false);
});

test('el aviso «meta» que reenvía Kapso se lee igual que el de Meta (entrante y eco de Vale)', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ id: '123', changes: [
      { field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '999' },
        contacts: [{ wa_id: '56911112222', profile: { name: 'Ana' } }],
        messages: [{ from: '56911112222', id: 'wamid.K1', timestamp: '1764400000', type: 'text', text: { body: 'Hola, ¿tienes hora?' },
          referral: { source_type: 'ad', source_id: '1202', ctwa_clid: 'CLID' } }] } },
      { field: 'smb_message_echoes', value: { message_echoes: [{ from: '56972735696', to: '56911112222', id: 'wamid.K2', timestamp: '1764400100', type: 'text', text: { body: 'Hola Ana, te escribo yo' } }] } },
    ] }],
  };
  const ev = leerEventosAsistente(JSON.parse(JSON.stringify(payload)));
  assert.equal(ev.length, 2);
  assert.equal(ev[0].tipo, 'entrante');
  assert.equal(ev[1].tipo, 'eco');
  if (ev[0].tipo === 'entrante') assert.equal(ev[0].referral?.ctwa_clid, 'CLID');
});

test('id del número: solo dígitos', () => {
  assert.equal(idMetaValido(' 1234567890 '), '1234567890');
  assert.equal(idMetaValido('abc'), null);
  assert.equal(idMetaValido(''), null);
});
