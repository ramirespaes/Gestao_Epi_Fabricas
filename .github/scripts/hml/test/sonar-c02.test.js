'use strict';

/**
 * Lote Claude 02 (SonarCloud, base 37835b7) — CD HML.
 * S7773: Number.NaN em coordenacao-por-guardiao.js, compatibilidade.js e coordenacao.js (mesmo valor, mesma recusa).
 * S8786: a busca de javascript: em gerar-csp.js sem quantificadores sobrepostos, com a expressão antiga como oráculo.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..', '..', '..');
const ler = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

function emMenosDe(ms, fn) {
  const t0 = process.hrtime.bigint();
  fn();
  const gasto = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(gasto < ms, `levou ${gasto.toFixed(1)} ms (limite ${ms} ms)`);
}

function corpus(pedacos, quantidade, tamanhoMax, semente = 3) {
  let s = semente;
  const prox = () => { s = (s * 1103515245 + 12345) % 2147483648; return s; };
  return Array.from({ length: quantidade }, () => {
    let t = '';
    const n = prox() % (tamanhoMax + 1);
    for (let j = 0; j < n; j += 1) t += pedacos[prox() % pedacos.length];
    return t;
  });
}

describe('S7773 — Number.NaN nos três módulos do CD', () => {
  test('nenhum NaN global solto', () => {
    for (const rel of ['deploy/hml/cd/coordenacao-por-guardiao.js', 'deploy/hml/instalador/compatibilidade.js', 'deploy/hml/instalador/coordenacao.js']) {
      const soltos = ler(rel).split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(?:\/\/|\/\*|\*)/.test(l) && /(?<![.\w])NaN\b/.test(l));
      assert.deepEqual(soltos, [], rel);
    }
    assert.ok(Object.is(Number.NaN, NaN));
  });
});

describe('S8786 — gerar-csp.js: javascript: em link ou formulário', () => {
  const ANTIGA = /\b(?:href|action|formaction|src)\s*=\s*["']?\s*javascript:/i;
  const atual = () => {
    const linha = ler('deploy/hml/csp/gerar-csp.js').split('\n').find((l) => l.includes("codigo: 'JAVASCRIPT_URL'"));
    assert.ok(linha, 'linha do JAVASCRIPT_URL');
    const m = /if \(\/(.+)\/(\w*)\.test\(resto\)\)/.exec(linha);
    assert.ok(m, 'expressão da linha do JAVASCRIPT_URL');
    return new RegExp(m[1], m[2]);
  };

  test('mesma decisão da expressão antiga', () => {
    const re = atual();
    const casos = ['href="javascript:x"', "href='javascript:x'", 'href=javascript:x', 'HREF = " javascript:', 'src =\t\'\tjavascript:',
      'action=""javascript:', 'formaction= "  JavaScript:', 'xhref="javascript:', 'href="java script:', 'href=" "javascript:', 'data-href=javascript:',
      ...corpus(['href', 'src', 'action', 'x', '=', ' ', '\t', '\n', '"', "'", 'javascript:', 'JAVASCRIPT:', '-'], 20000, 8)];
    for (const c of casos) assert.equal(re.test(c), ANTIGA.test(c), JSON.stringify(c));
  });

  test('linear com espaços adversários (a antiga leva ~0,56 s com 40 mil espaços)', () => {
    const re = atual();
    emMenosDe(50, () => re.test(`src=${' '.repeat(40000)}x`));
    emMenosDe(50, () => re.test(`src="${' '.repeat(40000)}x`));
  });
});
