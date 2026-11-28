'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const raiz = path.resolve(__dirname, '..', '..', '..', '..');
const casos = [
  ['deploy/hml/cd/agente.js', 'Object.keys(instalador.componentes).sort(compararUtf16)'],
  ['deploy/hml/cd/protocolo.js', 'Object.keys(release).sort(compararUtf16)'],
  ['deploy/hml/instalador/compatibilidade.js', '.filter((n) => !doCodigo.has(n)).sort(compararUtf16)'],
  ['deploy/hml/instalador/compatibilidade.js', '.filter((n) => !doBanco.has(n)).sort(compararUtf16)'],
  ['frontend/js/materiais.js', 'Object.keys(c).sort(compararUtf16)'],
];

for (const [arquivo, expressao] of casos) {
  test(`${arquivo}: ${expressao} usa comparador explícito`, () => {
    const fonte = fs.readFileSync(path.join(raiz, arquivo), 'utf8');
    assert.ok(fonte.includes(expressao), `${arquivo}: ordenação sem comparador UTF-16 explícito`);
  });
}
