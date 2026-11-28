'use strict';
// S2871: os 37 sort() apontados nos módulos de backup e restauração usam um comparador explícito com a mesma ordem do
// sort() padrão (unidades UTF-16 de String(valor)), nunca localeCompare. Os sort() não apontados ficam como estavam.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAIZ = path.join(__dirname, '..');
const DEFINICAO = 'const porCodigoUtf16 = (a, b) => { const x = String(a); const y = String(b); return Number(x > y) - Number(x < y); };';
// arquivo → [sort(porCodigoUtf16) esperados, sort() sem comparador que permanecem]
const ALVOS = {
  'scripts/backup-operar.js': [1, 0],
  'src/services/backup-ambiente-verificacao.service.js': [1, 0],
  'src/services/backup-executor-credenciais.service.js': [1, 0],
  'src/services/backup-executor-evidencia.service.js': [3, 0],
  'src/services/backup-executor-operacional.service.js': [1, 0],
  'src/services/backup-executor-politica.service.js': [1, 0],
  'src/services/backup-fontes-adaptadores.service.js': [1, 0],
  'src/services/backup-fontes-catalogo.service.js': [1, 0],
  'src/services/backup-fontes-cifra-envelope.service.js': [2, 0],
  'src/services/backup-fontes-composicao-l2.service.js': [3, 0],
  'src/services/backup-fontes-consistencia.service.js': [3, 0],
  'src/services/backup-fontes-dr.service.js': [1, 0],
  'src/services/backup-fontes-manifesto-l2.service.js': [3, 1],
  'src/services/backup-fontes-regras.service.js': [4, 0],
  'src/services/backup-recibo-duravel.service.js': [1, 0],
  'src/services/imagem-backup-chaveiro.service.js': [3, 0],
  'src/services/imagem-backup-diario-execucao.service.js': [3, 3],
  'src/services/imagem-backup-publicacao.service.js': [2, 0],
  'src/services/imagem-backup-registro-publicacao.service.js': [1, 0],
  'src/services/imagem-backup-restauracao.service.js': [1, 0],
};
const contar = (texto, re) => (texto.match(re) || []).length;
const comparadorDe = (texto) => vm.runInNewContext(`${texto.split('\n').find((l) => l.startsWith('const porCodigoUtf16 ='))}; porCodigoUtf16`);

// Mesmo critério de amostras para a prova de equivalência com o sort() padrão.
const AMOSTRAS = [
  ['b', 'a', 'B', 'A', '_', '-', '/', '.', '0', '9', '10', '2', 'á', 'a', 'Z', 'z', '', ' '],
  ['\u{1F600}', '￿', '\uD83D', 'é', 'é', 'ß', 'ss', 'İ', 'i'],
  ['migrations/010.sql', 'migrations/9.sql', 'src/a.js', 'src/A.js', 'package.json', 'package-lock.json'],
  ['TOKEN_X', 'token_x', 'PGHOST', 'PG_A', 'PGA', 'LIGACAO_OPERACIONAL_AUSENTE'],
  [10, 9, 1, 100, -1, 0, 2.5, '10', '9'],
  [true, false, null, 'null', 'true', 1, '1'],
  [undefined, 'b', undefined, 'a'],
];

describe('S2871 — backup e restauração: comparador explícito equivalente ao sort() padrão', () => {
  for (const [rel, [esperados, restantes]] of Object.entries(ALVOS)) {
    test(rel, () => {
      const texto = fs.readFileSync(path.join(RAIZ, rel), 'utf8');
      assert.equal(contar(texto, /\.sort\(porCodigoUtf16\)/g), esperados, 'sort(porCodigoUtf16) nos pontos apontados');
      assert.equal(contar(texto, /\.sort\(\)/g), restantes, 'sort() sem comparador fora do lote');
      assert.equal(texto.split('\n').filter((l) => l === DEFINICAO).length, 1, 'definição única e idêntica');
      assert.doesNotMatch(texto, /localeCompare/);
    });
  }

  test('a ordem é idêntica à do sort() padrão, inclusive coerção, duplicados e undefined', () => {
    const comparar = comparadorDe(fs.readFileSync(path.join(RAIZ, 'src/services/backup-fontes-regras.service.js'), 'utf8'));
    const amostras = [...AMOSTRAS];
    let semente = 2871;
    const aleatorio = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente; };
    for (let n = 0; n < 300; n += 1) amostras.push(Array.from({ length: 1 + (aleatorio() % 25) }, () => String.fromCharCode(...Array.from({ length: aleatorio() % 4 }, () => aleatorio() % 0x10000))));
    for (const amostra of amostras) {
      const padrao = [...amostra].sort();
      const explicito = [...amostra].sort(comparar);
      assert.equal(padrao.length, explicito.length);
      for (let i = 0; i < padrao.length; i += 1) assert.ok(Object.is(padrao[i], explicito[i]), `posição ${i} de ${JSON.stringify(amostra)}`);
    }
  });
});
