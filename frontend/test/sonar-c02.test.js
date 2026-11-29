'use strict';

/**
 * Lote Claude 02 (SonarCloud, base 37835b7) — frontend.
 * S7773 em atendimento-token-tela.js, permissoes-efetivas.js e suporte.js: só onde o argumento já é número.
 * S8786 em publicacao/empacotar.js e empacotar-painel.js: url(...) por um leitor linear num módulo neutro
 * (publicacao/css-referencias.js), com a expressão antiga como oráculo; nenhum empacotador importa o outro.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');
const ehComentario = (linha) => /^\s*(?:\/\/|\/\*|\*)/.test(linha);

function emMenosDe(ms, fn) {
  const t0 = process.hrtime.bigint();
  fn();
  const gasto = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(gasto < ms, `levou ${gasto.toFixed(1)} ms (limite ${ms} ms)`);
}

function corpus(pedacos, quantidade, tamanhoMax, semente = 5) {
  let s = semente;
  const prox = () => { s = (s * 1103515245 + 12345) % 2147483648; return s; };
  return Array.from({ length: quantidade }, () => {
    let t = '';
    const n = prox() % (tamanhoMax + 1);
    for (let j = 0; j < n; j += 1) t += pedacos[prox() % pedacos.length];
    return t;
  });
}

describe('S7773 — Number.* nas três telas do lote', () => {
  test('nenhuma forma global solta', () => {
    const solto = /(?<![.\w])(?:isNaN|isFinite|parseInt|parseFloat)\s*\(|(?<![.\w])NaN\b/;
    for (const rel of ['js/atendimento-token-tela.js', 'js/permissoes-efetivas.js', 'js/suporte.js']) {
      const soltas = ler(rel).split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !ehComentario(l) && solto.test(l));
      assert.deepEqual(soltas, [], rel);
    }
  });

  test('equivalência: parseInt(x, 10) devolve número, e Number.isNaN/isFinite coincidem com os globais para números', () => {
    assert.equal(Number.parseInt, parseInt);
    for (const v of [null, '', '5', ' 7 ', 'x', '12abc', '-3', '1e3', undefined]) {
      const s = Number.parseInt(v, 10);
      assert.equal(typeof s, 'number');
      assert.equal(Number.isNaN(s), isNaN(s), String(v));
    }
    for (const n of [0, -0, 1, Infinity, -Infinity, NaN, new Date('x').getTime(), Number.MAX_VALUE]) {
      assert.equal(Number.isNaN(n), isNaN(n));
      assert.equal(Number.isFinite(n), isFinite(n));
    }
  });
});

describe('S8786 — url(...) das folhas de estilo nos empacotadores', () => {
  const antigo = (css) => [...css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)].map((m) => m[2]);

  test('o leitor neutro devolve exatamente o que a expressão antiga devolvia', () => {
    const { urlsDeCss } = require('../publicacao/css-referencias');
    const casos = [
      '', 'url(a)', 'URL(a.png)', 'url( a )', 'url("a")', "url('a b')", 'url( "a" )', 'url("a\')', 'url("")', 'url()', 'url( )',
      'url(   )', 'url(\t)', 'url(a"b)', 'url("a)', 'url(a) url(b)', 'url(url(a))', 'url(url(a)', 'url("url(a)")', 'x{background:url(../img/a.svg)}',
      '@font-face{src:url("f.woff2") format("woff2")}', 'url(\na\n)', 'uRl(" a ")', 'url(a b)', 'url(" a" )',
      ...corpus(['url(', 'URL(', 'uRl(', ' ', '\t', '\n', '"', "'", ')', '(', 'a', 'u'], 20000, 10),
    ];
    for (const css of casos) assert.deepEqual(urlsDeCss(css), antigo(css), JSON.stringify(css));
  });

  test('linear com folhas adversárias (a expressão antiga leva ~19 s com url( + 5 mil espaços)', () => {
    const { urlsDeCss } = require('../publicacao/css-referencias');
    for (const css of [`url(${' '.repeat(100000)}`, 'url('.repeat(25000), `url("${'a'.repeat(100000)}`, 'url("url('.repeat(10000),
      `url(${'a '.repeat(50000)}`, `url(${' '.repeat(50000)}"${'a'.repeat(50000)}"${' '.repeat(50000)}`]) {
      emMenosDe(200, () => urlsDeCss(css));
    }
  });

  test('os dois empacotadores usam o módulo neutro, sem a expressão antiga e sem importar um ao outro', () => {
    for (const rel of ['publicacao/empacotar.js', 'publicacao/empacotar-painel.js']) {
      const codigo = ler(rel).split('\n').filter((l) => !ehComentario(l)).join('\n');
      assert.match(codigo, /require\('\.\/css-referencias'\)/, rel);
      assert.doesNotMatch(codigo, /url\\\(\\s\*/, rel);
    }
    assert.doesNotMatch(ler('publicacao/empacotar-painel.js'), /require\('\.\/empacotar'\)/);
    assert.doesNotMatch(ler('publicacao/empacotar.js'), /require\('\.\/empacotar-painel'\)/);
    assert.doesNotMatch(ler('publicacao/css-referencias.js'), /require\(/, 'o módulo neutro não depende de nada');
  });
});
