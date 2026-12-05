'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { abrirPagina } = require('./helpers/dom-pagina');

// SHA-256 da sequência completa de seções e links do DOM antes da extração.
// Inclui href, data-pagina, item ativo, estados pendentes, rótulos e ícones.
const GRUPO_A = {
  'dashboard.html': 'a06cb243001f2e7e14290525cdeeffc1257f555d7dbd1c642c65b8f187084f51',
  'operations.html': 'fad5899872927b914db300153718df7ea426629d28029a6a2346906361b41d92',
  'reports.html': '0066f4526d10a90626423bfe1eac55e7f3630b78858a31f66520bab5110028c6',
  'employee-history.html': 'ebb1ef5744ca2e6e722017d86eaf49bb7569985f9c88df24231735943eb1cad0',
  'available-items.html': '72e171e26cda55c006f6454049f821c8c7d94d37e07a040b40089588655a4fd4',
};

function assinaturaMenu(pg) {
  const nav = pg.documento.querySelector('.sidebar .nav');
  assert.ok(nav, 'menu lateral montado');
  const itens = Array.from(nav.children, (el) => ({
    tag: el.localName,
    attrs: Object.fromEntries(Object.entries(el.atributos).sort(([a], [b]) => a.localeCompare(b))),
    text: el.textContent.replace(/\s+/g, ' ').trim(),
    icon: el.querySelector('.nav-icon')?.className ?? null,
    iconText: el.querySelector('.nav-icon')?.textContent ?? null,
  }));
  return crypto.createHash('sha256').update(JSON.stringify(itens)).digest('hex');
}

describe('moldura compartilhada — grupo A', () => {
  for (const [arquivo, assinatura] of Object.entries(GRUPO_A)) {
    test(`${arquivo}: menu inteiro equivale ao DOM histórico e módulo precede a inicialização`, () => {
      const pg = abrirPagina(`pages/${arquivo}`);
      assert.match(pg.html, /<script src="\.\.\/js\/moldura-paginas\.js"><\/script>/);
      assert.equal(assinaturaMenu(pg), assinatura);
      assert.equal(pg.consulta('.mobile-topbar').length, 1);
      assert.equal(pg.consulta('.mobile-global-menu').length, 1);
      assert.equal(pg.consulta('.sidebar .brand').length, 1);
      assert.equal(pg.consulta('#telaSessao').length, 1);
    });

    test(`${arquivo}: sessão, CSS e JavaScript falham fechados até a permissão`, async () => {
      const html = abrirPagina(`pages/${arquivo}`).html;
      assert.match(html, /id="telaSessao"[^>]*background:var\(--surface,#fff\)/);
      assert.match(html, /<main class="content" style="display:none">/);

      const pg = abrirPagina(`pages/${arquivo}`, {
        transformar: (rel, codigo) => rel === 'js/moldura-paginas.js' ? '' : codigo,
      });
      assert.equal(pg.chamadas.length, 0);
      assert.equal(pg.visivel('telaSessao'), true);
      assert.equal(pg.visivelNo(pg.consulta('.content')[0]), false);

      const semBase = abrirPagina(`pages/${arquivo}`, {
        transformar: (rel, codigo) => rel === 'js/pagina-base.js' ? '' : codigo,
      });
      assert.equal(semBase.chamadas.length, 0, 'falha de outro script não inicia API');
      assert.equal(semBase.visivel('telaSessao'), true);
      assert.equal(semBase.visivelNo(semBase.consulta('.content')[0]), false);

      const cssAusente = Object.fromEntries([...html.matchAll(/<link rel="stylesheet" href="\.\.\/css\/([^"]+)">/g)].map((m) => [`css/${m[1]}`, '']));
      assert.ok(Object.keys(cssAusente).length > 0);
      const semCss = abrirPagina(`pages/${arquivo}`, { arquivos: cssAusente });
      await semCss.esperar();
      assert.equal(semCss.visivel('telaSessao'), true);
      assert.equal(semCss.visivelNo(semCss.consulta('.content')[0]), false);

      let resolverSessao;
      const sessaoPendente = new Promise((resolve) => { resolverSessao = resolve; });
      const aguardandoSessao = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': () => sessaoPendente } });
      await aguardandoSessao.esperar();
      assert.equal(aguardandoSessao.visivel('telaSessao'), true, 'sessão pendente mantém a tela estática');
      assert.equal(aguardandoSessao.visivelNo(aguardandoSessao.consulta('.content')[0]), false);
      assert.deepEqual(aguardandoSessao.chamadas.map((c) => c.chave), ['GET /auth/me']);
      resolverSessao({ status: 401, corpo: { status: 'error' } });
      await aguardandoSessao.esperar();

      const invalida = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': { status: 401, corpo: { status: 'error' } } } });
      await invalida.esperar();
      assert.equal(invalida.visivel('telaSessao'), true);
      assert.equal(invalida.visivelNo(invalida.consulta('.content')[0]), false);
      assert.equal(invalida.chamadas.some((c) => c.chave === 'GET /auth/permissoes'), false);

      const contexto = { status: 'ok', usuario: { id: 7, nome: 'Pessoa', perfil: 'MASTER' }, empresa: { id: 3, nome: 'Empresa' }, preferencias: { tema: 'claro', modoVisual: 'padrao' } };
      const acessoNegado = { status: 'ok', empresaId: 3, usuarioId: 7, perfil: 'MASTER', recursos: {}, acoes: {}, administracao: {} };
      let resolver;
      const pendente = new Promise((resolve) => { resolver = resolve; });
      const rotas = { 'GET /auth/me': { status: 200, corpo: contexto }, 'GET /auth/global/me': { status: 200, corpo: { status: 'ok', empresas: [{ id: 3 }] } }, 'GET /auth/permissoes': () => pendente };
      const aguardando = abrirPagina(`pages/${arquivo}`, { rotas });
      await aguardando.esperar();
      assert.equal(aguardando.visivel('telaSessao'), true, 'permissão pendente mantém a tela estática');
      assert.equal(aguardando.visivelNo(aguardando.consulta('.content')[0]), false);
      resolver({ status: 200, corpo: acessoNegado });
      await aguardando.esperar();
      assert.equal(aguardando.visivel('telaSessao'), true, 'acesso negado mantém a tela estática');
      assert.equal(aguardando.visivelNo(aguardando.consulta('.content')[0]), false);
      assert.equal(aguardando.chamadas.filter((c) => !c.chave.startsWith('GET /auth/')).length, 0, 'sem chamadas de dados sem permissão');
    });
  }

  test('botão móvel mantém tipo, nome acessível e alterna o menu pelo módulo de base', async () => {
    const pg = abrirPagina('pages/operations.html');
    const botao = pg.consulta('.mobile-global-menu')[0];
    assert.equal(botao.type, 'button');
    assert.equal(botao.getAttribute('aria-label'), 'Abrir menu');
    assert.equal(pg.documento.body.classList.contains('mobile-menu-open'), false);
    await botao.click();
    assert.equal(pg.documento.body.classList.contains('mobile-menu-open'), true);
    await botao.click();
    assert.equal(pg.documento.body.classList.contains('mobile-menu-open'), false);
  });
});

// Assinaturas do menu completo das cinco páginas antes da extração do grupo B.
const GRUPO_B = {
  'delivered-items.html': 'd8284168f80a3fa1a0608cdc1c58fa79e0b5ee4d1c5b2ac080f685a63057804a',
  'stock-validity.html': 'f4e2dfefd982c71c6a06bef4101dfac6bccbacd1aa8efb63da2adc82e99922a0',
  'employee-groups.html': 'b8abde95e6e4cc8f9fcc0c0d27efd2f0fe187e6b5043ee46e6d05ac4de5ea2f4',
  'import-employees.html': '4889bc9cef829a89c301bada1b1cf28f6f9af9aa20d15d8acd9a80049607cf03',
  'materials.html': 'df80f5b2c39747f1799f00a49ee3c7bffeafca3c95680a32c7fb7c05b0a155d0',
};

describe('moldura compartilhada — grupo B', () => {
  for (const [arquivo, assinatura] of Object.entries(GRUPO_B)) {
    test(`${arquivo}: menu inteiro equivale ao DOM histórico e módulo precede a inicialização`, () => {
      const pg = abrirPagina(`pages/${arquivo}`);
      assert.match(pg.html, /<script src="\.\.\/js\/moldura-paginas\.js"><\/script>/);
      assert.equal(assinaturaMenu(pg), assinatura);
      assert.equal(pg.consulta('.mobile-topbar').length, 1);
      assert.equal(pg.consulta('.mobile-global-menu').length, 1);
      assert.equal(pg.consulta('.sidebar .brand').length, 1);
      assert.equal(pg.consulta('#telaSessao').length, 1);
    });

    test(`${arquivo}: CSS, scripts, sessão e permissões falham fechados`, async () => {
      const html = abrirPagina(`pages/${arquivo}`).html;
      assert.match(html, /id="telaSessao"[^>]*background:var\(--surface,#fff\)/);
      assert.match(html, /<main class="content" style="display:none">/);

      for (const rel of ['js/moldura-paginas.js', 'js/pagina-base.js']) {
        const semScript = abrirPagina(`pages/${arquivo}`, {
          transformar: (arquivoScript, codigo) => arquivoScript === rel ? '' : codigo,
        });
        assert.equal(semScript.chamadas.length, 0, `${rel}: sem API antes da sessão`);
        assert.equal(semScript.visivel('telaSessao'), true);
        assert.equal(semScript.visivelNo(semScript.consulta('.content')[0]), false);
      }

      const cssAusente = Object.fromEntries([...html.matchAll(/<link rel="stylesheet" href="\.\.\/css\/([^"]+)">/g)].map((m) => [`css/${m[1]}`, '']));
      assert.ok(Object.keys(cssAusente).length > 0);
      const semCss = abrirPagina(`pages/${arquivo}`, { arquivos: cssAusente });
      await semCss.esperar();
      assert.equal(semCss.visivel('telaSessao'), true);
      assert.equal(semCss.visivelNo(semCss.consulta('.content')[0]), false);

      let resolverSessao;
      const sessaoPendente = new Promise((resolve) => { resolverSessao = resolve; });
      const aguardandoSessao = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': () => sessaoPendente } });
      await aguardandoSessao.esperar();
      assert.equal(aguardandoSessao.visivel('telaSessao'), true);
      assert.equal(aguardandoSessao.visivelNo(aguardandoSessao.consulta('.content')[0]), false);
      assert.deepEqual(aguardandoSessao.chamadas.map((c) => c.chave), ['GET /auth/me']);
      resolverSessao({ status: 401, corpo: { status: 'error' } });
      await aguardandoSessao.esperar();

      const invalida = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': { status: 401, corpo: { status: 'error' } } } });
      await invalida.esperar();
      assert.equal(invalida.visivel('telaSessao'), true);
      assert.equal(invalida.visivelNo(invalida.consulta('.content')[0]), false);
      assert.equal(invalida.chamadas.some((c) => c.chave === 'GET /auth/permissoes'), false);

      const contexto = { status: 'ok', usuario: { id: 7, nome: 'Pessoa', perfil: 'MASTER' }, empresa: { id: 3, nome: 'Empresa' }, preferencias: { tema: 'claro', modoVisual: 'padrao' } };
      const acessoNegado = { status: 'ok', empresaId: 3, usuarioId: 7, perfil: 'MASTER', recursos: {}, acoes: {}, administracao: {} };
      let resolver;
      const pendente = new Promise((resolve) => { resolver = resolve; });
      const rotas = { 'GET /auth/me': { status: 200, corpo: contexto }, 'GET /auth/global/me': { status: 200, corpo: { status: 'ok', empresas: [{ id: 3 }] } }, 'GET /auth/permissoes': () => pendente };
      const aguardando = abrirPagina(`pages/${arquivo}`, { rotas });
      await aguardando.esperar();
      assert.equal(aguardando.visivel('telaSessao'), true);
      assert.equal(aguardando.visivelNo(aguardando.consulta('.content')[0]), false);
      resolver({ status: 200, corpo: acessoNegado });
      await aguardando.esperar();
      assert.equal(aguardando.visivel('telaSessao'), true);
      assert.equal(aguardando.visivelNo(aguardando.consulta('.content')[0]), false);
      assert.equal(aguardando.chamadas.filter((c) => !c.chave.startsWith('GET /auth/')).length, 0);
    });

    test(`${arquivo}: botão móvel mantém acesso por teclado e alterna o menu`, async () => {
      const pg = abrirPagina(`pages/${arquivo}`);
      const botao = pg.consulta('.mobile-global-menu')[0];
      assert.equal(botao.type, 'button');
      assert.equal(botao.getAttribute('aria-label'), 'Abrir menu');
      assert.equal(botao.hasAttribute('onclick'), false);
      assert.equal(pg.documento.body.classList.contains('mobile-menu-open'), false);
      await botao.click();
      assert.equal(pg.documento.body.classList.contains('mobile-menu-open'), true);
      await botao.click();
      assert.equal(pg.documento.body.classList.contains('mobile-menu-open'), false);
    });
  }
});
