import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Decrypter, Encrypter, generateIdentity, identityToRecipient } from 'age-encryption';
import {
  agruparEnPartes, carpetaFicha, enCurso, esClaveSecreta, esLlavePublicaAge, leerEstado, limpiarSettings,
  llavePrimaria, nombreRespaldo, tablasDeOpenApi, textoCorreo, textoLeeme, TABLAS_OMITIDAS, MAX_EN_CURSO_MS,
} from './respaldo';
import { esAjusteReservado } from './transcriptor/acceso';
import { crearZip } from './transcriptor/zip';

test('tablas del OpenAPI: solo tablas, sin rpc ni omitidas, ordenadas', () => {
  const spec = { paths: { '/': {}, '/patients': {}, '/bookings': {}, '/rpc/algo': {}, '/admin_codigos_respaldo': {}, '/transcriptor_bot_sesion': {} } };
  assert.deepEqual(tablasDeOpenApi(spec), ['bookings', 'patients']);
  assert.deepEqual(tablasDeOpenApi(null), []);
  assert.ok(Object.keys(TABLAS_OMITIDAS).includes('admin_codigos_respaldo'));
});

test('llave primaria desde el OpenAPI', () => {
  const spec = { definitions: { patients: { properties: { id: { description: 'Note:\nThis is a Primary Key.<pk/>' }, name: {} } } } };
  assert.deepEqual(llavePrimaria(spec, 'patients'), ['id']);
  assert.deepEqual(llavePrimaria(spec, 'otra'), []);
});

test('settings: se quitan los secretos y quedan los ajustes normales', () => {
  for (const k of ['cron_interno_secret', 'google_refresh_token', 'instagram_access_token', 'recaptcha_secret_key', 'whatsapp_webhook_verify_token', 'kapso_api_key']) assert.ok(esClaveSecreta(k), k);
  for (const k of ['clinic_address', 'flow_enabled', 'respaldo_llave_publica', 'transcriptor_activo', 'seguimientos_activos']) assert.ok(!esClaveSecreta(k), k);
  const r = limpiarSettings([{ key: 'clinic_address', value: 'x' }, { key: 'cron_interno_secret', value: 'y' }]);
  assert.equal(r.omitidas, 1);
  assert.deepEqual(r.filas.map((f) => f.key), ['clinic_address']);
});

test('llave pública age válida e inválida', async () => {
  const id = await generateIdentity();
  const pub = await identityToRecipient(id);
  assert.ok(esLlavePublicaAge(pub));
  assert.ok(!esLlavePublicaAge(id));
  assert.ok(!esLlavePublicaAge('age1abc'));
  assert.ok(!esLlavePublicaAge(pub + 'x'));
});

test('partes: LEEME y tablas en la 1, el resto se reparte bajo el tope', () => {
  const a = [
    { nombre: 'fichas/a/datos.json', tamano: 6 },
    { nombre: '00-tablas/patients.json', tamano: 3 },
    { nombre: 'fichas/b/datos.json', tamano: 6 },
    { nombre: 'fichas/c/datos.json', tamano: 20 },
  ];
  const p = agruparEnPartes(a, 10);
  assert.deepEqual(p.map((x) => x.map((y) => y.nombre)), [
    ['00-tablas/patients.json', 'fichas/a/datos.json'],
    ['fichas/b/datos.json'],
    ['fichas/c/datos.json'],
  ]);
  assert.equal(agruparEnPartes([{ nombre: '00-tablas/x.json', tamano: 1 }], 10).length, 1);
});

test('nombres de archivo y carpetas', () => {
  assert.equal(nombreRespaldo('2026-12-13'), 'respaldo-pacientes-2026-12-13.zip.age');
  assert.equal(nombreRespaldo('2026-12-13', 2, 3), 'respaldo-pacientes-2026-12-13-parte-2-de-3.zip.age');
  assert.equal(carpetaFicha('María José Peña', '1234567890ab'), 'fichas/maria-jose-pena-12345678');
  assert.equal(carpetaFicha(null, 'abcdefghij'), 'fichas/sin-nombre-abcdefgh');
});

test('estado y candado', () => {
  assert.equal(leerEstado(''), null);
  assert.equal(leerEstado('{malo'), null);
  assert.equal(leerEstado(JSON.stringify({ at: '2026-12-13T08:00:00Z', ok: true, motivo: 'semanal' }))?.ok, true);
  const ahora = Date.parse('2026-12-13T08:00:00Z');
  assert.ok(enCurso('2026-12-13T07:58:00Z', ahora));
  assert.ok(!enCurso(new Date(ahora - MAX_EN_CURSO_MS - 1).toISOString(), ahora));
  assert.ok(!enCurso('', ahora));
});

test('LEEME y correo no llevan datos de pacientes y explican cómo abrir', () => {
  const r = { fecha: '2026-12-13', tablas: 40, filas: 1234, fichas: 12, fichasConError: 1, settingsOmitidas: 5, parte: 1, totalPartes: 1, huella: 'abcd1234' };
  const l = textoLeeme(r);
  assert.match(l, /AGE-SECRET-KEY-1/);
  assert.match(l, /admin_codigos_respaldo/);
  assert.match(l, /1 no se pudieron armar/);
  const c = textoCorreo(r, 2 * 1024 * 1024);
  assert.match(c, /12 fichas/);
  assert.match(c, /2,0 MB/);
  assert.doesNotMatch(c, /\n\n\n/);
});

test('ida y vuelta: zip cifrado con la pública se abre solo con su privada', async () => {
  const id = await generateIdentity();
  const pub = await identityToRecipient(id);
  const zip = crearZip([{ nombre: '00-LEEME.txt', datos: new TextEncoder().encode('hola') }]);
  const e = new Encrypter();
  e.addRecipient(pub);
  const cif = await e.encrypt(zip);
  const d = new Decrypter();
  d.addIdentity(id);
  assert.deepEqual(await d.decrypt(cif), zip);
  const otra = new Decrypter();
  otra.addIdentity(await generateIdentity());
  await assert.rejects(otra.decrypt(cif));
});

test('el formulario general de ajustes no puede tocar la llave del respaldo', () => {
  assert.ok(esAjusteReservado('respaldo_llave_publica'));
  assert.ok(esAjusteReservado('respaldo_ultimo'));
});
