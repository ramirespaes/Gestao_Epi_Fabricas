'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { abrirPagina, ler } = require('./helpers/dom-pagina');

/**
 * S6848 (materials.html:194): o fundo do menu do celular é um <button> nativo, sem manipulador inline, fechado pelo
 * clique delegado de pagina-base.js. Fechado, ele fica fora do foco e oculto das tecnologias assistivas; aberto, recebe
 * foco e fecha com um único fechamento, devolvendo o foco ao botão que abre o menu. Páginas com overlay em <div> não mudam.
 */

const OVERLAY_BOTAO = '<button type="button" class="mobile-overlay" aria-label="Fechar menu" tabindex="-1" aria-hidden="true"></button>';
const OUTRAS = {
  'company-data': '<div class="mobile-overlay" id="menuFundo"></div>',
  config: '<div class="mobile-overlay" id="menuMobileOverlay"></div>',
  funcionarios: '<div class="mobile-overlay" id="menuFundo"></div>',
  lgpd: '<div class="mobile-overlay" id="menuFundo"></div>',
  support: '<div class="mobile-overlay" id="menuFundo"></div>',
};

describe('materials.html — overlay do menu como botão nativo', () => {
  const html = ler('pages/materials.html');

  test('um único overlay, botão nativo com rótulo, fora do foco e oculto enquanto o menu está fechado', () => {
    assert.equal((html.match(/class="mobile-overlay"/g) || []).length, 1);
    assert.equal(html.split(OVERLAY_BOTAO).length, 2, 'marcação exata do overlay');
    assert.doesNotMatch(html, /closeMobileMenu\(\)/, 'sem manipulador inline: o clique delegado fecha (CSP sem esse hash)');
    const gatilho = abrirPagina('pages/materials.html').consulta('.mobile-global-menu')[0];
    assert.equal(gatilho.type, 'button');
    assert.equal(gatilho.getAttribute('aria-label'), 'Abrir menu');
    assert.equal(gatilho.hasAttribute('onclick'), false);
  });

  test('as outras cinco páginas mantêm o overlay em <div>, sem alteração', () => {
    for (const [nome, overlay] of Object.entries(OUTRAS)) {
      const texto = ler(`pages/${nome}.html`);
      assert.equal(texto.split(overlay).length, 2, nome);
      assert.equal((texto.match(/class="mobile-overlay"/g) || []).length, 1, nome);
    }
  });
});

describe('pagina-base.js — estado do overlay em botão e fechamento único', () => {
  const abrir = () => {
    const pg = abrirPagina('pages/materials.html');
    const doc = pg.documento;
    const overlay = doc.querySelector('.mobile-overlay');
    const gatilho = doc.querySelector('.mobile-global-menu');
    // Conta os fechamentos: cada vez que a classe mobile-menu-open sai do body.
    let fechamentos = 0;
    const gravar = doc.body.setAttribute.bind(doc.body);
    doc.body.setAttribute = (nome, valor) => {
      const antes = doc.body.classList.contains('mobile-menu-open');
      gravar(nome, valor);
      if (nome === 'class' && antes && !doc.body.classList.contains('mobile-menu-open')) fechamentos += 1;
    };
    return { pg, doc, overlay, gatilho, fechamentos: () => fechamentos };
  };

  test('abrir torna o overlay focável e exposto; o clique fecha uma vez, oculta de novo e devolve o foco ao botão do menu', async () => {
    const { pg, doc, overlay, gatilho, fechamentos } = abrir();
    assert.equal(doc.querySelectorAll('.mobile-overlay').length, 1, 'garantirOverlay não cria um segundo');
    assert.equal(overlay.tagName, 'BUTTON');
    pg.janela.toggleSidebar();
    assert.equal(doc.body.classList.contains('mobile-menu-open'), true);
    assert.equal(overlay.getAttribute('tabindex'), '0');
    assert.equal(overlay.hasAttribute('aria-hidden'), false);
    overlay.focus();
    await overlay.disparar('click');
    assert.equal(fechamentos(), 1, 'um único fechamento por ativação');
    assert.equal(doc.body.classList.contains('mobile-menu-open'), false);
    assert.equal(overlay.getAttribute('tabindex'), '-1');
    assert.equal(overlay.getAttribute('aria-hidden'), 'true');
    assert.equal(doc.activeElement, gatilho, 'foco volta ao botão que abre o menu');
  });

  test('fechar por outro caminho (closeMobileMenu) também oculta o overlay sem mover o foco', () => {
    const { pg, doc, overlay } = abrir();
    pg.janela.toggleSidebar();
    const busca = doc.querySelector('input');
    busca.focus();
    pg.janela.closeMobileMenu();
    assert.equal(overlay.getAttribute('tabindex'), '-1');
    assert.equal(overlay.getAttribute('aria-hidden'), 'true');
    assert.equal(doc.activeElement, busca);
  });

  for (const nome of Object.keys(OUTRAS)) {
    test(`controle negativo: ${nome}.html (overlay em <div>) não ganha tabindex nem aria-hidden e continua fechando pelo clique`, async () => {
      const pg = abrirPagina(`pages/${nome}.html`);
      const doc = pg.documento;
      const overlay = doc.querySelector('.mobile-overlay');
      assert.equal(overlay.tagName, 'DIV');
      assert.equal(doc.querySelectorAll('.mobile-overlay').length, 1);
      const foco = doc.activeElement;
      pg.janela.toggleSidebar();
      assert.equal(overlay.hasAttribute('tabindex'), false);
      await overlay.disparar('click');
      assert.equal(doc.body.classList.contains('mobile-menu-open'), false, 'o clique delegado continua fechando');
      assert.equal(overlay.hasAttribute('tabindex'), false);
      assert.equal(overlay.hasAttribute('aria-hidden'), false);
      assert.equal(doc.activeElement, foco, 'overlay em <div> não move o foco');
    });
  }
});
