'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('mensagens compartilhadas preservam prioridade do primeiro detalhe e dos códigos locais', () => {
  const { deErro } = require('../js/mensagens-grupos');
  const textos = { CONHECIDO: 'Texto aprovado' };
  assert.equal(deErro(null, textos), '');
  assert.equal(deErro({ ok: true }, textos), '');
  assert.equal(deErro({ ok: false, status: 400, codigo: 'CONHECIDO', detalhes: [{ codigo: 'CONHECIDO', mensagem: 'servidor' }] }, textos), 'Texto aprovado');
  assert.equal(deErro({ ok: false, status: 400, codigo: 'CONHECIDO', detalhes: [{ codigo: 'NOVO', mensagem: 'primeiro detalhe' }] }, textos), 'primeiro detalhe');
  assert.equal(deErro({ ok: false, status: 400, codigo: 'CONHECIDO', detalhes: [null] }, textos), 'Texto aprovado');
  assert.equal(deErro({ ok: false, status: 500 }, textos), 'Não foi possível concluir a operação.');
});
