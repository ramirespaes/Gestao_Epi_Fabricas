'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { abrirPagina, ler } = require('./helpers/dom-pagina');
const P = require('../js/permissoes-efetivas');

// Grupo C: a moldura (topo, botão e menu lateral) vem de js/moldura-paginas.js.
// Assinatura: SHA-256 da sequência de seções e links do menu estático antes da extração
// (href, data-pagina, item ativo, pendentes, rótulos e ícones).
const GRUPO_C = {
  'epi-ficha.html': { pagina: 'epiFicha', assinatura: 'b112c9f375ee363e67cfd2ad9bb7b5c5d632a537126fb68d7bd993e15e5086e9', protegido: 'fichaBuscaCard' },
  'funcionarios.html': { pagina: 'funcionarios', assinatura: 'fc8d616c48d47072446b77d379096769be3f145d230e07cd49d7dbad7a107b9f', protegido: 'conteudoProtegido', idBotao: 'menuCelular', overlay: 'menuFundo' },
  'request.html': { pagina: 'request', assinatura: 'cfe35ca41c5cf5136d02c7a9ca790f05c1c0c0b2d73d0b64b8f9862b23a36f66', protegido: 'conteudoProtegido' },
  'stock-requests.html': { pagina: 'stockRequests', assinatura: 'b97d5d16796feed4ffca3b564b7d93557300a6cb2f7d5b273e617c5db79cb8ce', protegido: 'conteudoProtegido' },
  'supervisor-approval.html': { pagina: 'supervisorApproval', assinatura: '0f15c05154dc97c366d4dd3a14fe2a5d9ca61f03885d54e842d7dbac92406d2c', protegido: 'conteudoProtegido' },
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

const CTX = { status: 'ok', usuario: { id: 7, nome: 'Pessoa', perfil: 'ADMINISTRADOR' }, empresa: { id: 3, nome: 'Empresa', cnpj: '11222333000181' }, preferencias: { tema: 'claro', modoVisual: 'padrao' } };
const area = () => ({ consultar: false, alterar: false });
function permissoes(pagina, extra = {}) {
  const recursos = {};
  const acoes = {};
  for (const r of P.PAGINAS[pagina].abrir) {
    if (r.acao) { acoes[r.acao] = true; continue; }
    recursos[r.recurso] = recursos[r.recurso] || { visualizar: false, criar: false, editar: false, excluir: false };
    recursos[r.recurso][r.operacao] = true;
  }
  return { status: 'ok', empresaId: 3, usuarioId: 7, perfil: 'ADMINISTRADOR', recursos: { ...recursos, ...extra }, acoes,
    administracao: { gruposAcesso: area(), permissoesGrupo: area(), vinculosGrupo: area(), usuarios: area(), vinculosSst: area(),
      autorizacoesIndividuais: { consultar: false, concederDireta: false, delegar: false } } };
}
const NEGADO = { status: 'ok', empresaId: 3, usuarioId: 7, perfil: 'ADMINISTRADOR', recursos: {}, acoes: {}, administracao: {
  gruposAcesso: area(), permissoesGrupo: area(), vinculosGrupo: area(), usuarios: area(), vinculosSst: area(),
  autorizacoesIndividuais: { consultar: false, concederDireta: false, delegar: false } } };
const GLOBAL = { status: 200, corpo: { status: 'ok', empresas: [{ id: 3 }] } };
// Fora a sessão e o indicador do menu de suporte (mesmo critério do gate A+B), nenhuma chamada sem permissão.
const dados = (pg) => pg.chamadas.filter((c) => !c.chave.startsWith('GET /auth/') && c.chave !== 'GET /suporte/notificacoes');

for (const [arquivo, c] of Object.entries(GRUPO_C)) {
  describe(`moldura compartilhada — grupo C — ${arquivo}`, () => {
    test('main.content nasce oculto mesmo sem CSS e JavaScript', () => {
      const htmlSemRecursos = ler(`pages/${arquivo}`)
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<link\b[^>]*rel="stylesheet"[^>]*>/gi, '');
      const pg = abrirPagina(`pages/${arquivo}`, { html: htmlSemRecursos });
      const principal = pg.consulta('main.content')[0];
      assert.ok(principal, 'área principal presente');
      assert.equal(principal.style.display, 'none', 'bloqueio já presente no HTML');
      assert.equal(pg.visivelNo(principal), false, 'área principal inacessível');
      assert.equal(pg.visivel('telaSessao'), true, 'tela estática permanece visível');
      assert.deepEqual(pg.chamadas, [], 'sem requisições na ausência de JavaScript');
    });

    test('marcação: sem moldura estática nem manipulador inline; módulo depois da base e antes da inicialização; tela estática opaca sem CSS', () => {
      const html = ler(`pages/${arquivo}`);
      assert.doesNotMatch(html, /class="mobile-topbar"/);
      assert.doesNotMatch(html, /class="mobile-global-menu"/);
      assert.doesNotMatch(html, /<aside class="sidebar">/);
      assert.doesNotMatch(html, /\sonclick=/);
      assert.match(html, /<script src="\.\.\/js\/pagina-base\.js"><\/script>\s*(?:<script src="[^"]+"><\/script>\s*)*<script src="\.\.\/js\/moldura-paginas\.js"><\/script>/);
      assert.ok(html.indexOf('../js/moldura-paginas.js') < html.indexOf('<script>\n'), 'módulo antes do script da página');
      assert.match(html, /id="telaSessao"[^>]*background:var\(--surface,#fff\)/);
      assert.match(html, new RegExp(`id="${c.protegido}"[^>]*display:none`), 'conteúdo protegido nasce oculto');
      if (c.overlay) assert.match(html, new RegExp(`<div class="mobile-overlay" id="${c.overlay}"></div>`));
    });

    test('menu inteiro equivale ao DOM histórico; um topo, um botão, uma marca; item ativo da própria página', () => {
      const pg = abrirPagina(`pages/${arquivo}`);
      assert.equal(assinaturaMenu(pg), c.assinatura);
      assert.equal(pg.consulta('.mobile-topbar').length, 1);
      assert.equal(pg.consulta('.mobile-global-menu').length, 1);
      assert.equal(pg.consulta('.sidebar .brand').length, 1);
      assert.equal(pg.consulta('.sidebar').length, 1);
      assert.equal(pg.consulta('.mobile-overlay').length, 1);
      assert.equal(pg.consulta('#telaSessao').length, 1);
      const ativo = pg.consulta('.nav a.active');
      assert.equal(ativo.length, 1);
      assert.equal(ativo[0].getAttribute('data-pagina'), c.pagina);
      assert.equal(ativo[0].getAttribute('aria-current'), 'page');
      assert.equal(ativo[0].getAttribute('tabindex'), '0');
      assert.equal(ativo[0].hasAttribute('href'), false);
      if (c.idBotao) assert.equal(pg.consulta('.mobile-global-menu')[0].id, c.idBotao, 'ID do botão preservado');
      if (c.overlay) assert.equal(pg.consulta('.mobile-overlay')[0].id, c.overlay, 'ID do fundo preservado');
    });

    test('botão móvel: tipo, nome acessível, sem onclick; cada clique alterna uma única vez', async () => {
      const pg = abrirPagina(`pages/${arquivo}`);
      const botao = pg.consulta('.mobile-global-menu')[0];
      assert.equal(botao.type, 'button');
      assert.equal(botao.getAttribute('aria-label'), 'Abrir menu');
      assert.equal(botao.hasAttribute('onclick'), false);
      const aberto = () => pg.documento.body.classList.contains('mobile-menu-open');
      assert.equal(aberto(), false);
      await botao.click();
      assert.equal(aberto(), true, 'um clique abre');
      await botao.click();
      assert.equal(aberto(), false, 'segundo clique fecha');
    });

    test('falha do módulo da moldura ou de pagina-base.js: nenhuma requisição e conteúdo protegido oculto', async () => {
      for (const rel of ['js/moldura-paginas.js', 'js/pagina-base.js']) {
        const pg = abrirPagina(`pages/${arquivo}`, { transformar: (r, codigo) => (r === rel ? '' : codigo) });
        await pg.esperar();
        assert.equal(pg.chamadas.length, 0, `${rel}: sem API`);
        assert.equal(pg.visivel('telaSessao'), true, rel);
        assert.equal(pg.visivel(c.protegido), false, rel);
        assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), false, `${rel}: main oculto`);
      }
    });

    test('sem CSS: tela estática visível e conteúdo protegido oculto', async () => {
      const html = abrirPagina(`pages/${arquivo}`).html;
      const cssAusente = Object.fromEntries([...html.matchAll(/<link rel="stylesheet" href="\.\.\/css\/([^"]+)">/g)].map((m) => [`css/${m[1]}`, '']));
      assert.ok(Object.keys(cssAusente).length > 0);
      const pg = abrirPagina(`pages/${arquivo}`, { arquivos: cssAusente, rotas: { 'GET /auth/me': { status: 401, corpo: { status: 'error' } } } });
      await pg.esperar();
      assert.equal(pg.visivel('telaSessao'), true);
      assert.equal(pg.visivel(c.protegido), false);
      assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), false, 'sem CSS, main oculto');
    });

    test('sessão pendente, inválida ou expirada: só a consulta da sessão; conteúdo protegido oculto', async () => {
      let resolver;
      const pendente = new Promise((r) => { resolver = r; });
      const aguardando = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': () => pendente } });
      await aguardando.esperar();
      assert.deepEqual(aguardando.chamadas.map((x) => x.chave), ['GET /auth/me']);
      assert.equal(aguardando.visivel('telaSessao'), true);
      assert.equal(aguardando.visivel(c.protegido), false);
      assert.equal(aguardando.visivelNo(aguardando.consulta('main.content')[0]), false, 'main oculto com sessão pendente');
      resolver({ status: 401, corpo: { status: 'error' } });
      await aguardando.esperar();

      const invalida = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': { status: 401, corpo: { status: 'error' } } } });
      await invalida.esperar();
      assert.equal(invalida.visivel('telaSessao'), true);
      assert.equal(invalida.visivel(c.protegido), false);
      assert.equal(invalida.visivelNo(invalida.consulta('main.content')[0]), false, 'main oculto com sessão inválida');
      assert.equal(invalida.chamadas.some((x) => x.chave === 'GET /auth/permissoes'), false);
      assert.equal(dados(invalida).length, 0);
    });

    test('permissão pendente e negada: conteúdo protegido oculto e nenhuma chamada de dados', async () => {
      let resolver;
      const pendente = new Promise((r) => { resolver = r; });
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': { status: 200, corpo: CTX }, 'GET /auth/global/me': GLOBAL, 'GET /auth/permissoes': () => pendente } });
      await pg.esperar();
      assert.equal(pg.visivel(c.protegido), false, 'RBAC pendente');
      assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), false, 'main oculto com RBAC pendente');
      assert.equal(pg.visivel('telaSessao'), true, 'estado de carregamento visível');
      assert.match(pg.el('telaSessaoMensagem').textContent, /permiss/i);
      assert.equal(dados(pg).length, 0);
      resolver({ status: 200, corpo: NEGADO });
      await pg.esperar();
      assert.equal(pg.visivel(c.protegido), false, 'RBAC negado');
      assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), false, 'main oculto com RBAC negado');
      assert.equal(pg.visivel('telaSessao'), true, 'negação visível');
      assert.match(pg.el('telaSessaoMensagem').textContent, /permiss/i);
      assert.equal(pg.visivel('telaSessaoPortal'), true, 'retorno ao Portal disponível');
      assert.equal(dados(pg).length, 0, 'sem dados sem permissão');
    });

    test('permissão concedida: conteúdo protegido liberado e tela estática oculta', async () => {
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': { status: 200, corpo: CTX }, 'GET /auth/global/me': GLOBAL, 'GET /auth/permissoes': { status: 200, corpo: permissoes(c.pagina) } } });
      await pg.esperar();
      assert.equal(pg.visivel('telaSessao'), false);
      assert.equal(pg.visivel(c.protegido), true);
      assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), true, 'main liberado após sessão e RBAC');
    });

    test('falha da consulta de permissões mantém main oculto e comunica erro visível', async () => {
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: {
        'GET /auth/me': { status: 200, corpo: CTX },
        'GET /auth/global/me': GLOBAL,
        'GET /auth/permissoes': { status: 500, corpo: { status: 'error' } },
      } });
      await pg.esperar();
      assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), false);
      assert.equal(pg.visivel(c.protegido), false);
      assert.equal(pg.visivel('telaSessao'), true);
      assert.ok(pg.el('telaSessaoMensagem').textContent.length > 0);
      assert.equal(pg.el('telaSessaoMensagem').getAttribute('role'), 'alert');
      assert.equal(pg.visivel('telaSessaoPortal'), true);
      assert.equal(dados(pg).length, 0);
    });

    test('volta pelo histórico: conteúdo oculto até sessão e RBAC; falha ou RBAC alterado não o reexibem', async () => {
      const abrir = () => {
        const filas = { me: [], perm: [] };
        const pg = abrirPagina(`pages/${arquivo}`, { rotas: {
          'GET /auth/me': () => (filas.me.length ? filas.me.shift() : { status: 200, corpo: CTX }),
          'GET /auth/global/me': GLOBAL,
          'GET /auth/permissoes': () => (filas.perm.length ? filas.perm.shift() : { status: 200, corpo: permissoes(c.pagina) }),
        } });
        const pendente = (fila) => { let r; filas[fila].push(new Promise((x) => { r = x; })); return (v) => r(v); };
        return { pg, pendente, visivel: () => pg.visivel(c.protegido) && pg.visivelNo(pg.consulta('.content')[0]) };
      };
      const ok = abrir();
      await ok.pg.esperar();
      assert.equal(ok.visivel(), true, 'liberada antes da volta');
      const sessao = ok.pendente('me');
      const perm = ok.pendente('perm');
      const volta = ok.pg.eventoDaJanela('pageshow', { persisted: true });
      await ok.pg.esperar();
      assert.equal(ok.visivel(), false, 'sessão pendente');
      assert.equal(ok.pg.visivel('telaSessao'), true);
      sessao({ status: 200, corpo: CTX });
      await ok.pg.esperar();
      assert.equal(ok.visivel(), false, 'RBAC pendente');
      perm({ status: 200, corpo: permissoes(c.pagina) });
      await volta;
      await ok.pg.esperar();
      assert.equal(ok.visivel(), true, 'sessão e RBAC confirmados');

      const falha = abrir();
      await falha.pg.esperar();
      falha.pendente('me')({ status: 500, corpo: { status: 'error' } });
      await falha.pg.eventoDaJanela('pageshow', { persisted: true });
      await falha.pg.esperar();
      assert.equal(falha.visivel(), false, 'falha de sessão');
      assert.equal(falha.pg.visivel('telaSessao'), true);

      const alterado = abrir();
      await alterado.pg.esperar();
      const antes = alterado.pg.navegacoes.length;
      alterado.pendente('perm')({ status: 200, corpo: permissoes(c.pagina, { config: { visualizar: true, criar: false, editar: false, excluir: false } }) });
      await alterado.pg.eventoDaJanela('pageshow', { persisted: true });
      await alterado.pg.esperar();
      assert.equal(alterado.visivel(), false, 'RBAC alterado');
      assert.equal(alterado.pg.navegacoes.length, antes + 1, 'recarrega');
    });
  });
}

test('Ficha de EPI preserva acesso parcial: só consulta, só entrega e nenhuma autoridade', async () => {
  for (const [consulta, entrega] of [[true, false], [false, true], [false, false]]) {
    const p = permissoes('epiFicha');
    p.recursos.epiFicha.visualizar = consulta;
    p.acoes.REALIZAR_ENTREGA = entrega;
    const pg = abrirPagina('pages/epi-ficha.html', { rotas: {
      'GET /auth/me': { status: 200, corpo: CTX },
      'GET /auth/global/me': GLOBAL,
      'GET /auth/permissoes': { status: 200, corpo: p },
    } });
    await pg.esperar();
    assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), consulta || entrega);
    assert.equal(pg.visivel('fichaBuscaCard'), consulta);
    assert.equal(pg.visivel('btnNovaEntrega'), entrega);
    assert.equal(pg.visivel('telaSessao'), !(consulta || entrega));
    if (!consulta && !entrega) assert.equal(pg.visivel('telaSessaoPortal'), true);
    assert.equal(dados(pg).length, 0, 'sem consultas protegidas na abertura');
  }
});

// Grupo D: as quatro consumidoras de estado-pagina.js fora de C passaram a usar `principal`. O caminho sem a opção
// continua coberto por estado-pagina.test.js; aqui fica a regra de acesso e o estado original de cada página.
describe('estado-pagina.js nas consumidoras fora do grupo C (migradas no grupo D)', () => {
  for (const arquivo of ['atendimento-token.html', 'company-data.html', 'lgpd.html', 'support.html']) {
    test(`${arquivo}: com a opção principal, preserva a regra de acesso e o estado original`, async () => {
      const html = ler(`pages/${arquivo}`);
      assert.match(html, /principal:\s*document\.querySelector\('main\.content'\)/);
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: {
        'GET /auth/me': { status: 200, corpo: CTX },
        'GET /auth/global/me': GLOBAL,
        'GET /auth/permissoes': { status: 200, corpo: NEGADO },
      } });
      await pg.esperar();
      if (arquivo === 'support.html') {
        assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), true, 'Suporte abre para sessão válida sem permissão própria');
        assert.equal(pg.visivel('conteudoProtegido'), true);
        assert.equal(pg.visivel('estadoPagina'), false, 'estado limpo após abertura');
        return;
      }
      assert.equal(pg.visivelNo(pg.consulta('main.content')[0]), false, 'main oculto sem permissão');
      assert.equal(pg.visivel('conteudoProtegido'), false, 'dados protegidos ocultos');
      assert.match(pg.el('estadoPagina').textContent, /permiss/i, 'estado original registrado');
      assert.match(pg.el('telaSessaoMensagem').textContent, /permiss/i, 'negação visível na tela de sessão');
      assert.equal(dados(pg).length, 0, 'sem carregamento protegido');
    });
  }
});
