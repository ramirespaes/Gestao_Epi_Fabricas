'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { abrirPagina, ler } = require('./helpers/dom-pagina');
const P = require('../js/permissoes-efetivas');

// Grupo D: a moldura vem de js/moldura-paginas.js, inclusive nas páginas abertas pelo menu dinâmico
// (Atendimento Token, Dados da Empresa, LGPD e Suporte), que trazem o próprio item no lugar do pendente.
// Assinatura: SHA-256 do menu estático antes da extração (mesma função dos grupos A+B e C).
// `qualquerSessao`: a página abre com sessão válida, sem permissão própria (PAGINAS[pagina].abrir vazio).
const GRUPO_D = {
  'atendimento-token.html': { pagina: 'atendimentoToken', assinatura: '6c3af2495eedaf6db770a05194b9926c4f9b1e79ba9b65730e93fd82edb1689d' },
  'company-data.html': { pagina: 'companyData', assinatura: '42678e08325e7a8148cab2a29f489f878a90ab718003ef3722bd8763b1ea6973', idBotao: 'menuCelular', overlay: 'menuFundo' },
  'config.html': { pagina: 'config', assinatura: 'e2d276c8a1d95e57d503eef403f6ceba2700f40143047a22da1d26266a037c3b', idBotao: 'botaoMenuMobile', overlay: 'menuMobileOverlay', qualquerSessao: true },
  'gestao-usuarios.html': { pagina: 'gestaoUsuarios', assinatura: '44fdbb1a968c7b009e1174ff24a28b59c055ee50efcc4f50a054164f5d649442' },
  'lgpd.html': { pagina: 'lgpd', assinatura: '4bc35b430b21b6a90cbfdc2a30f9bc2aa7be2ff3ac494f88fd44ec5e4878d3fe', idBotao: 'menuCelular', overlay: 'menuFundo' },
  'support.html': { pagina: 'support', assinatura: 'b8da4abd027aa19d0f4e4fddc5057b0b5803055a1bc6826ae323e9e510c9230c', idBotao: 'menuCelular', overlay: 'menuFundo', qualquerSessao: true },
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
const administracao = () => ({ gruposAcesso: area(), permissoesGrupo: area(), vinculosGrupo: area(), usuarios: area(), vinculosSst: area(),
  autorizacoesIndividuais: { consultar: false, concederDireta: false, delegar: false } });
// Concede exatamente o que abre a página: recurso/operação, ação ou área administrativa ([área, operação]).
function permissoes(pagina, extra = {}) {
  const recursos = {}; const acoes = {}; const adm = administracao();
  for (const r of P.PAGINAS[pagina].abrir) {
    if (Array.isArray(r)) { adm[r[0]][r[1]] = true; continue; }
    if (r.acao) { acoes[r.acao] = true; continue; }
    recursos[r.recurso] = recursos[r.recurso] || { visualizar: false, criar: false, editar: false, excluir: false };
    recursos[r.recurso][r.operacao] = true;
  }
  return { status: 'ok', empresaId: 3, usuarioId: 7, perfil: 'ADMINISTRADOR', recursos: { ...recursos, ...extra }, acoes, administracao: adm };
}
const NEGADO = { status: 'ok', empresaId: 3, usuarioId: 7, perfil: 'ADMINISTRADOR', recursos: {}, acoes: {}, administracao: administracao() };
const GLOBAL = { status: 200, corpo: { status: 'ok', empresas: [{ id: 3 }] } };
const rotas = (perm) => ({ 'GET /auth/me': { status: 200, corpo: CTX }, 'GET /auth/global/me': GLOBAL, 'GET /auth/permissoes': perm });
// Fora a sessão e o indicador do menu de suporte (critério dos gates A+B e C), nenhuma chamada sem permissão.
const dados = (pg) => pg.chamadas.filter((c) => !c.chave.startsWith('GET /auth/') && c.chave !== 'GET /suporte/notificacoes');
const main = (pg) => pg.visivelNo(pg.consulta('main.content')[0]);

for (const [arquivo, c] of Object.entries(GRUPO_D)) {
  describe(`moldura compartilhada — grupo D — ${arquivo}`, () => {
    test('main.content nasce oculto mesmo sem CSS e JavaScript', () => {
      const html = ler(`pages/${arquivo}`).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<link\b[^>]*rel="stylesheet"[^>]*>/gi, '');
      const pg = abrirPagina(`pages/${arquivo}`, { html });
      const principal = pg.consulta('main.content')[0];
      assert.equal(principal.style.display, 'none', 'bloqueio já presente no HTML');
      assert.equal(pg.visivelNo(principal), false);
      assert.equal(pg.visivel('telaSessao'), true);
      assert.deepEqual(pg.chamadas, []);
    });

    test('marcação: sem moldura estática nem manipulador inline; módulo depois da base e antes da inicialização; tela opaca sem CSS', () => {
      const html = ler(`pages/${arquivo}`);
      assert.doesNotMatch(html, /class="mobile-topbar"/);
      assert.doesNotMatch(html, /class="mobile-global-menu"/);
      assert.doesNotMatch(html, /<aside class="sidebar">/);
      assert.doesNotMatch(html, /\sonclick=/);
      assert.match(html, /<script src="\.\.\/js\/pagina-base\.js"><\/script>\s*(?:<script src="[^"]+"><\/script>\s*)*<script src="\.\.\/js\/moldura-paginas\.js"><\/script>/);
      assert.ok(html.indexOf('../js/moldura-paginas.js') < html.lastIndexOf('<script>'), 'módulo antes do script da página');
      assert.match(html, /id="telaSessao"[^>]*background:var\(--surface,#fff\)/);
      assert.match(html, /id="conteudoProtegido"[^>]*display:none/);
      if (c.overlay) assert.match(html, new RegExp(`<div class="mobile-overlay" id="${c.overlay}"></div>`));
    });

    test('menu inteiro equivale ao DOM histórico (inclusive o item dinâmico da página); um topo, um botão, uma marca; item ativo', () => {
      const pg = abrirPagina(`pages/${arquivo}`);
      assert.equal(assinaturaMenu(pg), c.assinatura);
      for (const s of ['.mobile-topbar', '.mobile-global-menu', '.sidebar', '.sidebar .brand', '.mobile-overlay', '#telaSessao']) assert.equal(pg.consulta(s).length, 1, s);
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

    test('falha do módulo da moldura ou de pagina-base.js: nenhuma requisição e main oculto', async () => {
      for (const rel of ['js/moldura-paginas.js', 'js/pagina-base.js']) {
        const pg = abrirPagina(`pages/${arquivo}`, { transformar: (r, codigo) => (r === rel ? '' : codigo) });
        await pg.esperar();
        assert.equal(pg.chamadas.length, 0, `${rel}: sem API`);
        assert.equal(pg.visivel('telaSessao'), true, rel);
        assert.equal(main(pg), false, `${rel}: main oculto`);
      }
    });

    test('sem CSS: tela estática visível e main oculto', async () => {
      const html = abrirPagina(`pages/${arquivo}`).html;
      const cssAusente = Object.fromEntries([...html.matchAll(/<link rel="stylesheet" href="\.\.\/css\/([^"]+)">/g)].map((m) => [`css/${m[1]}`, '']));
      assert.ok(Object.keys(cssAusente).length > 0);
      const pg = abrirPagina(`pages/${arquivo}`, { arquivos: cssAusente, rotas: { 'GET /auth/me': { status: 401, corpo: { status: 'error' } } } });
      await pg.esperar();
      assert.equal(pg.visivel('telaSessao'), true);
      assert.equal(main(pg), false);
    });

    test('sessão pendente ou inválida: só a consulta da sessão; main oculto', async () => {
      let resolver;
      const pendente = new Promise((r) => { resolver = r; });
      const aguardando = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': () => pendente } });
      await aguardando.esperar();
      assert.deepEqual(aguardando.chamadas.map((x) => x.chave), ['GET /auth/me']);
      assert.equal(aguardando.visivel('telaSessao'), true);
      assert.equal(main(aguardando), false);
      resolver({ status: 401, corpo: { status: 'error' } });
      await aguardando.esperar();
      const invalida = abrirPagina(`pages/${arquivo}`, { rotas: { 'GET /auth/me': { status: 401, corpo: { status: 'error' } } } });
      await invalida.esperar();
      assert.equal(main(invalida), false);
      assert.equal(invalida.chamadas.some((x) => x.chave === 'GET /auth/permissoes'), false);
      assert.equal(dados(invalida).length, 0);
    });

    test('permissão pendente: main oculto, carregamento visível na tela, sem dados', async () => {
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: rotas(() => new Promise(() => {})) });
      await pg.esperar();
      assert.equal(main(pg), false);
      assert.equal(pg.visivel('telaSessao'), true);
      assert.match(pg.el('telaSessaoMensagem').textContent, /permiss/i);
      assert.equal(dados(pg).length, 0);
    });

    if (c.qualquerSessao) {
      test('sem permissão própria: abre com qualquer sessão válida (regra preservada)', async () => {
        const pg = abrirPagina(`pages/${arquivo}`, { rotas: rotas({ status: 200, corpo: NEGADO }) });
        await pg.esperar();
        assert.equal(main(pg), true);
        assert.equal(pg.visivel('telaSessao'), false);
      });
    } else {
      test('permissão negada: main oculto, negação com alerta e caminho ao Portal, sem dados', async () => {
        const pg = abrirPagina(`pages/${arquivo}`, { rotas: rotas({ status: 200, corpo: NEGADO }) });
        await pg.esperar();
        assert.equal(main(pg), false);
        assert.equal(pg.visivel('conteudoProtegido'), false);
        assert.equal(pg.visivel('telaSessao'), true);
        assert.match(pg.el('telaSessaoMensagem').textContent, /permiss/i);
        assert.equal(pg.el('telaSessaoMensagem').getAttribute('role'), 'alert');
        assert.equal(pg.visivel('telaSessaoPortal'), true);
        assert.equal(dados(pg).length, 0);
      });
    }

    test('permissão concedida: main e conteúdo liberados, tela oculta', async () => {
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: rotas({ status: 200, corpo: permissoes(c.pagina) }) });
      await pg.esperar();
      assert.equal(pg.visivel('telaSessao'), false);
      assert.equal(main(pg), true);
      assert.equal(pg.visivel('conteudoProtegido'), true);
    });

    test('falha da consulta de permissões: main oculto e erro em alerta na tela', async () => {
      const pg = abrirPagina(`pages/${arquivo}`, { rotas: rotas({ status: 500, corpo: { status: 'error' } }) });
      await pg.esperar();
      assert.equal(main(pg), false);
      assert.equal(pg.visivel('telaSessao'), true);
      assert.ok(pg.el('telaSessaoMensagem').textContent.length > 0);
      assert.equal(pg.el('telaSessaoMensagem').getAttribute('role'), 'alert');
      assert.equal(pg.visivel('telaSessaoPortal'), true);
      assert.equal(dados(pg).length, 0);
    });

    test('volta pelo histórico: main oculto até sessão e RBAC; falha ou RBAC alterado não o reexibem', async () => {
      const abrir = () => {
        const filas = { me: [], perm: [] };
        const pg = abrirPagina(`pages/${arquivo}`, { rotas: {
          'GET /auth/me': () => (filas.me.length ? filas.me.shift() : { status: 200, corpo: CTX }),
          'GET /auth/global/me': GLOBAL,
          'GET /auth/permissoes': () => (filas.perm.length ? filas.perm.shift() : { status: 200, corpo: permissoes(c.pagina) }),
        } });
        const pendente = (fila) => { let r; filas[fila].push(new Promise((x) => { r = x; })); return (v) => r(v); };
        return { pg, pendente };
      };
      const ok = abrir();
      await ok.pg.esperar();
      assert.equal(main(ok.pg), true, 'liberada antes da volta');
      const sessao = ok.pendente('me');
      const perm = ok.pendente('perm');
      const volta = ok.pg.eventoDaJanela('pageshow', { persisted: true });
      await ok.pg.esperar();
      assert.equal(main(ok.pg), false, 'sessão pendente');
      sessao({ status: 200, corpo: CTX });
      await ok.pg.esperar();
      assert.equal(main(ok.pg), false, 'RBAC pendente');
      perm({ status: 200, corpo: permissoes(c.pagina) });
      await volta;
      await ok.pg.esperar();
      assert.equal(main(ok.pg), true, 'sessão e RBAC confirmados');

      const falha = abrir();
      await falha.pg.esperar();
      falha.pendente('me')({ status: 500, corpo: { status: 'error' } });
      await falha.pg.eventoDaJanela('pageshow', { persisted: true });
      await falha.pg.esperar();
      assert.equal(main(falha.pg), false, 'falha de sessão');
      assert.equal(falha.pg.visivel('telaSessao'), true);

      const alterado = abrir();
      await alterado.pg.esperar();
      const antes = alterado.pg.navegacoes.length;
      alterado.pendente('perm')({ status: 200, corpo: permissoes(c.pagina, { materials: { visualizar: true, criar: false, editar: false, excluir: false } }) });
      await alterado.pg.eventoDaJanela('pageshow', { persisted: true });
      await alterado.pg.esperar();
      assert.equal(main(alterado.pg), false, 'RBAC alterado');
      assert.equal(alterado.pg.navegacoes.length, antes + 1, 'recarrega');
    });
  });
}

// Menus dinâmicos: nas demais páginas, o item pendente vira link só com a permissão (permissoes-efetivas.js, inalterado).
describe('menus dinâmicos preservados a partir de uma página de D', () => {
  test('Gestão de Usuários: Atendimento Token, Dados da Empresa e LGPD aparecem só com permissão; Suporte com sessão válida', async () => {
    const p = permissoes('gestaoUsuarios', { atendimentoToken: { visualizar: true, criar: false, editar: false, excluir: false }, companyData: { visualizar: true, criar: false, editar: false, excluir: false }, lgpd: { visualizar: true, criar: false, editar: false, excluir: false } });
    const com = abrirPagina('pages/gestao-usuarios.html', { rotas: rotas({ status: 200, corpo: p }) });
    await com.esperar();
    const visiveis = (pg) => [...pg.documento.querySelectorAll('.nav a')].filter((a) => pg.visivelNo(a)).map((a) => a.getAttribute('href')).filter(Boolean);
    for (const href of ['atendimento-token.html', 'company-data.html', 'lgpd.html', 'support.html']) assert.ok(visiveis(com).includes(href), href);
    const sem = abrirPagina('pages/gestao-usuarios.html', { rotas: rotas({ status: 200, corpo: permissoes('gestaoUsuarios') }) });
    await sem.esperar();
    for (const href of ['atendimento-token.html', 'company-data.html', 'lgpd.html']) assert.equal(visiveis(sem).includes(href), false, href);
    assert.ok(visiveis(sem).includes('support.html'), 'Suporte para qualquer sessão válida');
  });
});
