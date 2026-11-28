'use strict';

/**
 * Lote Medium 01 (SonarCloud, base 908603e) — frontend.
 * S7773: as formas globais (isNaN, isFinite, parseInt, NaN) trocadas pelas de Number, só onde o argumento já é número.
 * S8786: expressões com retrocesso super-linear trocadas por varreduras lineares, com a expressão antiga como oráculo.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAIZ_REPO = path.join(__dirname, '..', '..');
const ler = (rel) => fs.readFileSync(path.join(RAIZ_REPO, rel), 'utf8');

/** Compila funções de nível de módulo (por nome) do arquivo, juntas, num contexto isolado. */
function funcoes(rel, nomes) {
  const fonte = ler(rel);
  const trechos = nomes.map((nome) => {
    const inicio = fonte.indexOf(`function ${nome}(`);
    assert.ok(inicio !== -1, `${rel}: função ${nome} ausente`);
    let i = fonte.indexOf('{', inicio);
    let nivel = 0;
    for (; i < fonte.length; i += 1) {
      if (fonte[i] === '{') nivel += 1;
      else if (fonte[i] === '}') { nivel -= 1; if (nivel === 0) break; }
    }
    return fonte.slice(inicio, i + 1);
  });
  const ctx = vm.createContext({});
  vm.runInContext(`${trechos.join('\n')}\nthis.__f = { ${nomes.join(', ')} };`, ctx);
  return ctx.__f;
}

function emMenosDe(ms, fn) {
  const t0 = process.hrtime.bigint();
  fn();
  const gasto = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(gasto < ms, `levou ${gasto.toFixed(1)} ms (limite ${ms} ms)`);
}

/** Gerador determinístico (LCG) de textos sobre um alfabeto. */
function corpus(alfabeto, quantidade, tamanhoMax, semente = 7) {
  let s = semente;
  const prox = () => { s = (s * 1103515245 + 12345) % 2147483648; return s; };
  const saida = [];
  for (let k = 0; k < quantidade; k += 1) {
    let t = '';
    const n = prox() % (tamanhoMax + 1);
    for (let j = 0; j < n; j += 1) t += alfabeto[prox() % alfabeto.length];
    saida.push(t);
  }
  return saida;
}

const S7773 = [
  'frontend/js/aprovacao-sst.js', 'frontend/js/configuracoes.js', 'frontend/js/entregas-epi-historico.js', 'frontend/js/epi-ficha.js',
  'frontend/js/estoque-minimos.js', 'frontend/js/funcionarios.js', 'frontend/js/importacao-ghe.js', 'frontend/js/operacoes-estoque.js',
  'frontend/js/pedido-epi.js', 'frontend/js/portal-cliente.js', 'frontend/js/sessao-empresarial.js', 'frontend/js/usuarios.js',
];
const GLOBAL_SOLTO = /(?<![.\w])(?:isNaN|isFinite|parseInt|parseFloat)\s*\(|(?<![.\w])NaN\b/;
const ehComentario = (linha) => /^\s*(?:\/\/|\/\*|\*)/.test(linha);

describe('S7773 — Number.* no lugar das formas globais', () => {
  test('nenhuma forma global solta nos arquivos do lote', () => {
    for (const rel of S7773) {
      const soltas = ler(rel).split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !ehComentario(l) && GLOBAL_SOLTO.test(l));
      assert.deepEqual(soltas, [], rel);
    }
  });

  test('equivalência para argumentos numéricos (o único tipo que chega a essas linhas)', () => {
    const numeros = [0, -0, 1, -1, 0.5, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, Infinity, -Infinity, NaN, new Date('x').getTime(), new Date(0).getTime()];
    for (const n of numeros) {
      assert.equal(Number.isNaN(n), isNaN(n), String(n));
      assert.equal(Number.isFinite(n), isFinite(n), String(n));
    }
    assert.equal(Number.parseInt, parseInt);
    assert.ok(Object.is(Number.NaN, NaN));
  });
});

describe('S8786 — expressões lineares, equivalentes às antigas', () => {
  const ADVERSARIO = 20000;

  test('pagina-base.js: EpiPaginaBase.milhar igual ao replace antigo e linear', () => {
    const { milhar } = require('../js/pagina-base');
    const antigo = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const entradas = [0, 7, 999, 1000, 12345, 1234567, 1e21, 123456789012345, -1234, 1234.5678, 'a123', '_1234', '-123', ...corpus('0123456789a_.- ', 3000, 14)];
    for (const e of entradas) assert.equal(milhar(e), antigo(e), JSON.stringify(e));
    // A expressão antiga é quadrática: 40 mil dígitos levam cerca de 800 ms (medido no Node 22).
    emMenosDe(100, () => milhar('1'.repeat(ADVERSARIO * 2) + 'x'));
  });

  test('milhar tem uma única implementação (pagina-base.js); dashboard e itens disponíveis a usam', () => {
    const js = path.join(RAIZ_REPO, 'frontend', 'js');
    const comMilhar = fs.readdirSync(js).filter((f) => f.endsWith('.js') && /function milhar\(/.test(ler(`frontend/js/${f}`)));
    assert.deepEqual(comMilhar, ['pagina-base.js']);
    for (const rel of ['frontend/js/dashboard.js', 'frontend/js/itens-disponiveis.js']) assert.match(ler(rel), /EpiPaginaBase/, rel);
  });

  test('itens disponíveis formata o aviso de exportação pelo milhar central em Node', () => {
    const EpiItens = require('../js/itens-disponiveis');
    assert.match(EpiItens.mensagens.erroExportacao({ motivo: 'LIMITE_EXPORTACAO', total: 1234567, limite: 50000 }), /teria 1\.234\.567 itens, acima do limite de 50\.000\./);
  });

  test('configuracoes.js: iniciais remove marcação como o replace antigo e é linear', () => {
    const { semMarcacao } = funcoes('frontend/js/configuracoes.js', ['semMarcacao']);
    const antigo = (t) => t.replace(/<[^>]*>/g, ' ');
    for (const e of ['', 'Ana', '<b>Ana</b> Souza', 'a<b', 'a>b', '<<x>>', '<>', 'x<y<z>w>v', ...corpus('ab<> ', 3000, 12)]) assert.equal(semMarcacao(e), antigo(e), JSON.stringify(e));
    emMenosDe(200, () => semMarcacao('<'.repeat(ADVERSARIO)));
  });

  const EMAILS = [
    'a@b.c', 'a@b.cd', 'nome@dominio.com.br', '@b.c', 'a@.c', 'a@b.', 'a@b', 'a@@b.c', 'a@b@c.d', 'a b@c.d', 'a@b .c', 'a@b.c ',
    'a@.b.c', 'a@b..c', 'a@b.c.', 'a@bc.', 'a@b\t.c', 'a@b. c', 'ab', '', '.@a.b', 'a@b.c\n', 'a.b@c', ...corpus('ab.@ ', 5000, 9),
  ];
  for (const [rel, antigo] of [
    ['frontend/js/configuracoes.js', /^[^@\s]+@[^@\s]+\.[^@\s]+$/],
    ['frontend/js/gestao-usuarios.js', /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
    ['frontend/js/dados-empresa.js', /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/],
  ]) {
    test(`${rel}: formatoDeEmail aceita e recusa exatamente o que a expressão antiga aceitava`, () => {
      const { formatoDeEmail } = funcoes(rel, ['formatoDeEmail']);
      for (const e of EMAILS) assert.equal(formatoDeEmail(e), antigo.test(e), JSON.stringify(e));
      emMenosDe(200, () => formatoDeEmail(`a@${'.'.repeat(ADVERSARIO * 5)}@`));
      const codigo = ler(rel).split('\n').filter((l) => !ehComentario(l)).join('\n');
      assert.doesNotMatch(codigo, /\[\^(?:@\\s|\\s@)\]\+\\\./, 'a expressão super-linear saiu do código');
    });
  }

  for (const rel of ['frontend/js/api-http.js', 'frontend/js/imagens-material.js']) {
    test(`${rel}: semBarrasNoFim igual a replace(/\\/+$/, '') e linear`, () => {
      const { semBarrasNoFim } = funcoes(rel, ['semBarrasNoFim']);
      for (const e of ['', '/', '//', 'a', 'a/', 'a//', '/a/', 'http://h/api/', 'http://h/api///', ...corpus('a/', 2000, 10)]) assert.equal(semBarrasNoFim(e), e.replace(/\/+$/, ''), JSON.stringify(e));
      emMenosDe(200, () => semBarrasNoFim(`${'/'.repeat(ADVERSARIO * 5)}x`));
    });
  }

  test('api-http.js: configurar com baseUrl adversária termina rápido e mantém a base sem barras finais', () => {
    const EpiHttp = require('../js/api-http');
    emMenosDe(200, () => EpiHttp.configurar({ baseUrl: `${'/'.repeat(ADVERSARIO * 2)}x` }));
    EpiHttp.configurar({ baseUrl: 'http://localhost:3000/api///' });
  });
});
