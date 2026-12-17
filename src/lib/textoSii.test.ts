// Pruebas del texto que va al SII (17 dic 2026). Correr: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textoSii } from './textoSii';

test('glosa de pareja sin tildes, igual por lo demás', () => {
  assert.equal(
    textoSii('Sesión de psicoterapia de pareja, código 0902003, duración 50 minutos (17/12/2026)'),
    'Sesion de psicoterapia de pareja, codigo 0902003, duracion 50 minutos (17/12/2026)',
  );
});

test('individual, familia, ñ y diéresis', () => {
  assert.equal(textoSii('Sesión psicoterapia individual'), 'Sesion psicoterapia individual');
  assert.equal(textoSii('Sesión de terapia psicológica sistémica familiar'), 'Sesion de terapia psicologica sistemica familiar');
  assert.equal(textoSii('ÁÉÍÓÚ Ñandú pingüino'), 'AEIOU Nandu pinguino');
});

test('sin tildes queda igual', () => {
  assert.equal(textoSii('4 sesiones de terapia de pareja'), '4 sesiones de terapia de pareja');
});
