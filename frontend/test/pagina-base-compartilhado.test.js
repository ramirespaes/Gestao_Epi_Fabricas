'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Base = require('../js/pagina-base');

test('cliente HTTP compartilhado preserva a instância e a mensagem de ausência de cada módulo', () => {
  const anterior = globalThis.EpiHttp;
  const cliente = { requisitar() {} };
  try {
    globalThis.EpiHttp = cliente;
    assert.strictEqual(Base.obterHttp('usuarios'), cliente);
    delete globalThis.EpiHttp;
    assert.throws(() => Base.obterHttp('usuarios'), {
      message: 'EpiHttp não carregado: inclua js/api-http.js antes de js/usuarios.js',
    });
  } finally {
    if (anterior === undefined) delete globalThis.EpiHttp;
    else globalThis.EpiHttp = anterior;
  }
});

test('nós compartilhados mantêm atributos e filhos seguros como texto', () => {
  const doc = {
    createElement(tag) {
      return {
        tag, atributos: {}, filhos: [],
        setAttribute(nome, valor) { this.atributos[nome] = valor; },
        appendChild(filho) { this.filhos.push(filho); },
      };
    },
    createTextNode(valor) { return { texto: valor }; },
  };
  const filho = doc.createElement('span');
  const no = Base.criarNo(doc, 'td', { title: '<b>literal</b>', hidden: false, colspan: 0 },
    ['<img src=x onerror=alert(1)>', null, false, filho]);
  assert.deepEqual(no.atributos, { title: '<b>literal</b>', colspan: '0' });
  assert.deepEqual(no.filhos, [{ texto: '<img src=x onerror=alert(1)>' }, filho]);
});

test('nós e avisos das solicitações preservam texto literal, atributos booleanos e visibilidade', () => {
  const doc = {
    createElement(tag) {
      return {
        tag, atributos: {}, filhos: [], textContent: '', style: {},
        setAttribute(nome, valor) { this.atributos[nome] = valor; },
        appendChild(filho) { this.filhos.push(filho); },
      };
    },
    createTextNode(valor) { return { texto: valor }; },
  };
  const filho = doc.createElement('span');
  const no = Base.criarNoSolicitacao(doc, 'div', { texto: '<img src=x>', hidden: true, ignorar: false, title: 0 }, ['<script>', filho]);
  assert.equal(no.textContent, '<img src=x>');
  assert.deepEqual(no.atributos, { hidden: '', title: '0' });
  assert.deepEqual(no.filhos, [{ texto: '<script>' }, filho]);

  const caixa = doc.createElement('section');
  const mostrar = (el, sim) => { el.style.display = sim ? '' : 'none'; };
  Base.avisoSolicitacao(doc, caixa, 'erro', '<b>falha</b>', { erro: 'color:red' }, mostrar);
  assert.equal(caixa.filhos[0].textContent, '<b>falha</b>');
  assert.equal(caixa.filhos[0].atributos.role, 'alert');
  assert.equal(caixa.style.display, '');
  Base.avisoSolicitacao(doc, caixa, 'erro', '', { erro: 'color:red' }, mostrar);
  assert.equal(caixa.style.display, 'none');
});

test('paginação compartilhada preserva limites inválidos, lista vazia e total oficial', () => {
  assert.deepEqual(Base.paginacao({ pagina: 2, limite: 15, total: 40 }, 15, 15),
    { texto: '16–30 de 40', anterior: true, proxima: true });
  assert.deepEqual(Base.paginacao({ pagina: 0, limite: 0, total: -1 }, 0, 15),
    { texto: '', anterior: false, proxima: false });
  assert.deepEqual(Base.paginacao({ pagina: 0, limite: 0, total: -1 }, 3, 15),
    { texto: '1–3 de 3', anterior: false, proxima: false });
});
