import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diaRecordatorioCorreo } from './recordatorioDia';

test('recordatorio por correo: día anterior; domingo o feriado pasan al día hábil anterior (sábado sí es hábil)', () => {
  assert.equal(diaRecordatorioCorreo('2026-12-15'), '2026-12-14'); // martes → lunes
  assert.equal(diaRecordatorioCorreo('2026-12-14'), '2026-12-12'); // lunes → sábado (domingo no)
  assert.equal(diaRecordatorioCorreo('2026-12-13'), '2026-12-12'); // domingo → sábado
  assert.equal(diaRecordatorioCorreo('2026-12-09', new Set(['2026-12-08'])), '2026-12-07'); // feriado martes 8 → lunes 7
  assert.equal(diaRecordatorioCorreo('2026-09-21', new Set(['2026-09-18', '2026-09-19'])), '2026-09-17'); // fiestas patrias + domingo
});
