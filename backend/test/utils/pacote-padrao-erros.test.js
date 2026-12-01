'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nomeSeguro } = require('../../src/utils/pacote-padrao-erros');

test('nomeSeguro escapa U+FFFD recebido como caractere', () => {
  assert.equal(nomeSeguro('antes\uFFFDdepois'), 'antes\\ufffddepois');
});

test('nomeSeguro escapa U+FFFD produzido por Buffer com UTF-8 malformado', () => {
  assert.equal(nomeSeguro(Buffer.from([0x61, 0xff, 0x62])), 'a\\ufffdb');
});

test('nomeSeguro escapa controles, formatação bidirecional e separadores de linha', () => {
  assert.equal(nomeSeguro('a\u0000\nb\u202ec\u2028d\u2029e'), 'a\\u0000\\u000ab\\u202ec\\u2028d\\u2029e');
});

test('nomeSeguro preserva texto válido', () => {
  assert.equal(nomeSeguro('Luva de Proteção 🧤'), 'Luva de Proteção 🧤');
});
