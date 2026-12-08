// Pruebas de la lectura del aviso de WhatsApp para el asistente (22 nov 2026). Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leerEventosAsistente } from './webhook';

const aviso = (field: string, value: unknown) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field, value }] }] });

test('mensaje entrante desde un anuncio: texto, wamid, nombre y referral', () => {
  const ev = leerEventosAsistente(aviso('messages', {
    contacts: [{ wa_id: '56912345678', profile: { name: 'María José' } }],
    messages: [{
      from: '56912345678', id: 'wamid.ABC', timestamp: '1763800000', type: 'text',
      text: { body: 'Hola Valentina, vi tu video del rechazo, quiero empezar terapia. ¿Cómo partimos?' },
      referral: { source_url: 'https://fb.me/x', source_id: '120210000', source_type: 'ad', headline: 'Terapia', ctwa_clid: 'ARAk' },
    }],
  }));
  assert.equal(ev.length, 1);
  const e = ev[0];
  assert.equal(e.tipo, 'entrante');
  if (e.tipo !== 'entrante') return;
  assert.equal(e.wamid, 'wamid.ABC');
  assert.equal(e.telefono, '56912345678');
  assert.equal(e.nombre, 'María José');
  assert.equal(e.clase, 'text');
  assert.match(e.texto ?? '', /rechazo/);
  assert.equal(e.referral?.source_id, '120210000');
  assert.equal(e.at, new Date(1763800000 * 1000).toISOString());
});

test('audio y botones', () => {
  const ev = leerEventosAsistente(aviso('messages', {
    messages: [
      { from: '56912345678', id: 'w1', timestamp: '1', type: 'audio', audio: { id: 'm' } },
      { from: '56912345678', id: 'w2', timestamp: '2', type: 'button', button: { text: 'Sí' } },
      { from: '56912345678', id: 'w3', timestamp: '3', type: 'interactive', interactive: { button_reply: { title: 'Opción 1' } } },
    ],
  }));
  assert.deepEqual(ev.map((e) => e.tipo === 'entrante' ? [e.clase, e.texto] : null), [['audio', null], ['button', 'Sí'], ['interactive', 'Opción 1']]);
});

test('eco de Vale (coexistencia): se reconoce a quién le escribió; ediciones y borrados no cuentan', () => {
  const ev = leerEventosAsistente(aviso('smb_message_echoes', {
    message_echoes: [
      { from: '56972735696', to: '56912345678', id: 'wamid.E1', timestamp: '10', type: 'text', text: { body: 'Hola, soy Vale' } },
      { from: '56972735696', to: '56912345678', id: 'wamid.E2', timestamp: '11', type: 'revoke' },
      { from: '56972735696', to: '56912345678', id: 'wamid.E3', timestamp: '12', type: 'edit' },
    ],
  }));
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0], { tipo: 'eco', wamid: 'wamid.E1', telefono: '56912345678', at: new Date(10_000).toISOString(), texto: 'Hola, soy Vale' });
});

test('avisos que no son de WhatsApp o mal formados no rompen nada', () => {
  assert.deepEqual(leerEventosAsistente(null), []);
  assert.deepEqual(leerEventosAsistente({ object: 'page', entry: [] }), []);
  assert.deepEqual(leerEventosAsistente(aviso('statuses', { statuses: [{ id: 'x' }] })), []);
  assert.deepEqual(leerEventosAsistente(aviso('messages', { messages: [{ from: 'abc', type: 'text' }] })), []);
});
