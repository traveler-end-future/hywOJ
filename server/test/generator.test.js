import test from 'node:test';
import assert from 'node:assert/strict';
import { derivePointSeed, normalizeDataMode, parseSeed } from '../src/core/generator.js';

test('derivePointSeed is deterministic within the 32-bit unsigned range', () => {
  const a = derivePointSeed(123456789, 42, 3);
  const b = derivePointSeed(123456789, 42, 3);
  assert.equal(a, b);
  assert.ok(Number.isInteger(a) && a >= 0 && a <= 0xffffffff);
  assert.notEqual(a, derivePointSeed(123456790, 42, 3));
});

test('derivePointSeed separates problem, point and base seed', () => {
  const base = derivePointSeed(7, 1, 1);
  assert.notEqual(base, derivePointSeed(7, 2, 1));
  assert.notEqual(base, derivePointSeed(7, 1, 2));
  assert.notEqual(base, derivePointSeed(8, 1, 1));
});

test('parseSeed accepts only 0..4294967295', () => {
  assert.equal(parseSeed(0), 0);
  assert.equal(parseSeed('4294967295'), 4294967295);
  assert.throws(() => parseSeed(-1), /seed/);
  assert.throws(() => parseSeed('4294967296'), /seed/);
  assert.throws(() => parseSeed('abc'), /seed/);
  assert.throws(() => parseSeed(''), /seed/);
});

test('normalizeDataMode defaults to static and keeps generated', () => {
  assert.equal(normalizeDataMode('generated'), 'generated');
  assert.equal(normalizeDataMode('static'), 'static');
  assert.equal(normalizeDataMode(''), 'static');
  assert.equal(normalizeDataMode('weird'), 'static');
});
