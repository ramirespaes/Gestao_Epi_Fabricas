'use strict';
// S2871: os 10 sort() apontados no empacotador e no núcleo do instalador usam comparador explícito com a mesma ordem do
// sort() padrão (unidades UTF-16 de String(valor)), nunca localeCompare; manifestos e listas saem byte a byte iguais.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAIZ = path.resolve(__dirname, '../../../..');
const DEFINICAO = 'const porCodigoUtf16 = (a, b) => { const x = String(a); const y = String(b); return Number(x > y) - Number(x < y); };';
const ALVOS = { 'deploy/hml/empacotar-backend.js': [4, 1], 'deploy/hml/instalador/nucleo.js': [6, 0] };
const contar = (texto, re) => (texto.match(re) || []).length;

describe('S2871 — empacotador e instalador: comparador explícito equivalente ao sort() padrão', () => {
  for (const [rel, [esperados, restantes]] of Object.entries(ALVOS)) {
    test(rel, () => {
      const texto = fs.readFileSync(path.join(RAIZ, rel), 'utf8');
      assert.equal(contar(texto, /\.sort\(porCodigoUtf16\)/g), esperados);
      assert.equal(contar(texto, /\.sort\(\)/g), restantes);
      assert.equal(texto.split('\n').filter((l) => l === DEFINICAO).length, 1);
      assert.doesNotMatch(texto, /localeCompare/);
    });
  }

  test('a ordem é idêntica à do sort() padrão para caminhos, migrations e chaves', () => {
    const texto = fs.readFileSync(path.join(RAIZ, 'deploy/hml/instalador/nucleo.js'), 'utf8');
    const comparar = vm.runInNewContext(`${texto.split('\n').find((l) => l.startsWith('const porCodigoUtf16 ='))}; porCodigoUtf16`);
    const amostras = [
      ['src/b.js', 'src/B.js', 'src/a-b.js', 'src/a_b.js', 'src/a/b.js', 'package.json', 'package-lock.json', '.npmrc', 'migrations/10.sql', 'migrations/9.sql'],
      ['commit', 'atual', 'rotulo', 'geradoEm', 'painel', 'portal', 'Commit'],
      ['é', 'é', '\u{1F600}', '￿', 'z', 'Z', '', 10, 9, undefined, null, 'null'],
    ];
    for (const a of amostras) {
      const padrao = [...a].sort();
      const explicito = [...a].sort(comparar);
      assert.ok(padrao.every((v, i) => Object.is(v, explicito[i])), JSON.stringify(a));
    }
  });
});
