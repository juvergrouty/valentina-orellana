import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agrupar, avanceMes, ideaValida, type OrdenItem } from './orden';

const item = (p: Partial<OrdenItem>): OrdenItem => ({
  id: 'x', tipo: 'idea', titulo: 't', detalle: null, carpeta: null, enlace: null, fecha: null, hora: null,
  programado: false, creado_at: '2026-12-26T10:00:00Z', actualizado_at: '2026-12-26T10:00:00Z', ...p,
});

test('agrupar: solo publicaciones de hoy a 6 días más, por día y hora, cruzando el año', () => {
  const r = agrupar([
    item({ id: 'ayer', tipo: 'contenido', fecha: '2026-12-27' }),
    item({ id: 'tarde', tipo: 'contenido', fecha: '2026-12-28', hora: '20:00' }),
    item({ id: 'manana', tipo: 'contenido', fecha: '2026-12-28', hora: '11:00' }),
    item({ id: 'ultimo', tipo: 'contenido', fecha: '2027-01-03' }),
    item({ id: 'fuera', tipo: 'contenido', fecha: '2027-01-04' }),
  ], '2026-12-28');
  assert.deepEqual(r.contenido.map((c) => c.id), ['manana', 'tarde', 'ultimo']);
  assert.deepEqual(r.porDia.map(([d, l]) => [d, l.length]), [['2026-12-28', 2], ['2027-01-03', 1]]);
});

test('agrupar: decisiones de la más antigua a la más nueva, ideas al revés', () => {
  const a = '2026-12-20T10:00:00Z', b = '2026-12-25T10:00:00Z';
  const r = agrupar([
    item({ id: 'd2', tipo: 'decision', creado_at: b }), item({ id: 'd1', tipo: 'decision', creado_at: a }),
    item({ id: 'i1', creado_at: a }), item({ id: 'i2', creado_at: b }),
  ], '2026-12-26');
  assert.deepEqual(r.decisiones.map((x) => x.id), ['d1', 'd2']);
  assert.deepEqual(r.ideas.map((x) => x.id), ['i2', 'i1']);
});

test('avanceMes: falta, sesiones y ritmo', () => {
  const r = avanceMes(2_560_000, '2026-12-26');
  assert.equal(r.falta, 3_440_000);
  assert.equal(r.sesionesQueFaltan, 53);
  assert.equal(r.porcentaje, 42);
  assert.equal(r.proyeccion, 3_050_000);
});

test('avanceMes: sin proyección al empezar el mes ni el último día; meta cumplida no pasa de 100', () => {
  assert.equal(avanceMes(300_000, '2027-01-07').proyeccion, null);
  assert.equal(avanceMes(300_000, '2027-02-28').proyeccion, null);
  const r = avanceMes(6_500_000, '2027-01-20');
  assert.deepEqual([r.falta, r.porcentaje, r.sesionesQueFaltan], [0, 100, 0]);
});

test('ideaValida: vacía o muy larga no se guarda; carpeta rara cae en la primera', () => {
  assert.equal(ideaValida('   ', 'Consulta'), null);
  assert.equal(ideaValida('a'.repeat(501), 'Consulta'), null);
  assert.deepEqual(ideaValida(' Reel del termo ', 'Otra'), { titulo: 'Reel del termo', carpeta: 'Contenido' });
});
