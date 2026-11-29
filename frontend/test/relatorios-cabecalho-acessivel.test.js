'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { ler } = require('./helpers/dom-pagina');
const R = require('../js/relatorios');

/**
 * S5256 (9 tabelas de reports.html): o cabeçalho de coluna mantém o papel nativo (sem role nem tabindex no th), a ordenação
 * é um <button> dentro do th, aria-sort só no cabeçalho da ordenação ativa e a seta fica fora do nome acessível. Cada
 * <thead> traz na marcação os mesmos rótulos que o render gera, para a tabela ter cabeçalho mesmo sem JavaScript.
 */

const TABELAS = ['estoque', 'proximoVencimento', 'vencidos', 'episEntregues', 'auditoriaSolicitacoes', 'auditoriaReprovadas', 'auditoriaLog', 'auditoriaCaVencidos', 'fiscalPacotes'];

// Documento mínimo: só o que render.cabecalho usa.
const elemento = (tag) => ({
  tagName: tag.toUpperCase(), atributos: {}, filhos: [],
  setAttribute(k, v) { this.atributos[k] = String(v); },
  appendChild(f) { this.filhos.push(f); return f; },
});
const DOC = { createElement: elemento, createTextNode: (t) => ({ texto: String(t) }) };
const texto = (n, comOcultos = true) => (n.texto !== undefined ? n.texto
  : (!comOcultos && n.atributos['aria-hidden'] === 'true') ? '' : n.filhos.map((f) => texto(f, comOcultos)).join(''));
const ths = (id, ordenacao) => R.render.cabecalho(DOC, id, ordenacao).filhos;

// Rótulos estáticos de cada <thead id="cabecalho-<id>"> em reports.html.
function cabecalhosEstaticos(html) {
  const mapa = {};
  for (const m of html.matchAll(/<thead id="cabecalho-([A-Za-z]+)">([\s\S]*?)<\/thead>/g)) {
    mapa[m[1]] = { bruto: m[2], rotulos: [...m[2].matchAll(/<th>([^<]*)<\/th>/g)].map((t) => t[1]) };
  }
  return mapa;
}
function divergencias(html) {
  const estaticos = cabecalhosEstaticos(html);
  return TABELAS.filter((id) => {
    const e = estaticos[id];
    return !e || JSON.stringify(e.rotulos) !== JSON.stringify(R.ABAS[id].colunas.map((c) => c.rotulo));
  });
}

describe('render.cabecalho — semântica dos cabeçalhos', () => {
  for (const id of TABELAS) {
    test(`${id}: th nativo, botão só nas colunas ordenáveis, aria-sort só na ativa`, () => {
      const colunas = R.ABAS[id].colunas;
      const lista = ths(id, null);
      assert.equal(lista.length, colunas.length);
      for (const [i, th] of lista.entries()) {
        assert.equal(th.tagName, 'TH');
        for (const proibido of ['role', 'tabindex', 'style']) assert.equal(th.atributos[proibido], undefined, `${id}[${i}] sem ${proibido}`);
        const botoes = th.filhos.filter((f) => f.tagName === 'BUTTON');
        if (!colunas[i].ordem) {
          assert.equal(botoes.length, 0);
          assert.equal(texto(th), colunas[i].rotulo);
          assert.equal(th.atributos['aria-sort'], undefined);
          continue;
        }
        assert.equal(botoes.length, 1);
        assert.equal(th.filhos.length, 1, 'o botão é o único conteúdo do th');
        assert.deepEqual(botoes[0].atributos, { type: 'button', class: 'ordenar-coluna' });
        assert.equal(texto(botoes[0], false), colunas[i].rotulo, 'nome acessível = rótulo, sem a seta');
        assert.equal(th.atributos['data-ordem'], colunas[i].ordem);
      }
      const ativos = lista.filter((th) => th.atributos['aria-sort'] !== undefined);
      const padrao = R.modelo.ordenacao(R.ABAS[id], null);
      if (colunas.some((c) => c.ordem)) {
        assert.equal(ativos.length, 1, 'aria-sort em exatamente um cabeçalho');
        assert.equal(ativos[0].atributos['aria-sort'], padrao.direcao === 'asc' ? 'ascending' : 'descending');
        const seta = ativos[0].filhos[0].filhos.find((f) => f.atributos && f.atributos['aria-hidden'] === 'true');
        assert.equal(texto(seta), padrao.direcao === 'asc' ? ' ▲' : ' ▼');
      } else {
        assert.equal(ativos.length, 0);
      }
    });
  }

  test('a coluna ativa acompanha a ordenação pedida, inclusive a direção', () => {
    const lista = ths('proximoVencimento', { ordem: 'setor', direcao: 'desc' });
    const ativos = lista.filter((th) => th.atributos['aria-sort'] !== undefined);
    assert.deepEqual(ativos.map((th) => [th.atributos['data-ordem'], th.atributos['aria-sort']]), [['setor', 'descending']]);
    assert.equal(texto(ativos[0]), 'Setor ▼');
  });
});

describe('reports.html — cabeçalhos estáticos com paridade', () => {
  const html = ler('pages/reports.html');

  test('cada uma das 9 tabelas tem na marcação uma linha de cabeçalho com os mesmos rótulos do render', () => {
    assert.deepEqual(divergencias(html), []);
  });

  test('o cabeçalho estático é só texto: uma linha, th sem botão, papel, tabindex, aria-sort ou estilo', () => {
    const estaticos = cabecalhosEstaticos(html);
    for (const id of TABELAS) {
      const bruto = estaticos[id].bruto;
      assert.equal((bruto.match(/<tr>/g) || []).length, 1, id);
      assert.doesNotMatch(bruto, /<button|role=|tabindex|aria-sort|style=|data-ordem/, id);
    }
  });

  test('controles negativos: rótulo alterado, coluna a mais e cabeçalho ausente reprovam a paridade', () => {
    const alterado = html.replace('<th>Setor</th>', '<th>Setores</th>');
    assert.ok(divergencias(alterado).length >= 1, 'rótulo alterado');
    const comExtra = html.replace(/(<thead id="cabecalho-estoque"><tr>)/, '$1<th>Extra</th>');
    assert.deepEqual(divergencias(comExtra), ['estoque'], 'coluna a mais');
    const semCabecalho = html.replace(/<thead id="cabecalho-fiscalPacotes">[\s\S]*?<\/thead>/, '<thead id="cabecalho-fiscalPacotes"></thead>');
    assert.deepEqual(divergencias(semCabecalho), ['fiscalPacotes'], 'cabeçalho vazio');
  });

  test('o teclado fica com o botão nativo: nenhum ouvinte de keydown nos cabeçalhos', () => {
    assert.doesNotMatch(html, /\$\('cabecalho-' \+ id\)\.addEventListener\('keydown'/);
    assert.match(html, /\$\('cabecalho-' \+ id\)\.addEventListener\('click'/);
  });
});
