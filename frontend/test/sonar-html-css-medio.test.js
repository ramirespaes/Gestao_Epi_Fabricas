'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { abrirPagina } = require('./helpers/dom-pagina');

/**
 * Lote Medium HTML/CSS do SonarCloud (28/11/2026). Fora do escopo, por proteção: funcionarios.html, materials.html,
 * reports.html (baseline 12K-D) e o Totem.
 */

const RAIZ = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');
const semComentariosCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const PAGINAS_OVERLAY = ['atendimento-token', 'available-items', 'dashboard', 'delivered-items', 'employee-groups', 'employee-history',
  'epi-ficha', 'gestao-usuarios', 'import-employees', 'operations', 'request', 'stock-requests', 'stock-validity', 'supervisor-approval'];

function regras(css) {
  return [...semComentariosCss(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ seletor: m[1].trim(), corpo: m[2] }));
}

describe('L1 — comentários sem marcação que o analisador confunda com HTML', () => {
  test('gestao-usuarios.html não cita a tag <html> dentro de comentário', () => {
    const html = ler('pages/gestao-usuarios.html');
    const comentarios = [...html.matchAll(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g)].map((m) => m[0]);
    assert.equal(comentarios.some((c) => /<html\b/i.test(c)), false);
    assert.match(html, /<html lang="pt-BR">/);
    assert.match(html, /<title>[^<]+<\/title>/);
  });
});

describe('L2 — main.css sem border repetido na mesma regra', () => {
  for (const seletor of ['.sidebar-toggle-btn', '.hero-menu-btn', '.modal-close']) {
    test(`${seletor} declara border uma única vez e mantém a borda efetiva`, () => {
      const regra = regras(ler('css/main.css')).find((r) => r.seletor === seletor);
      assert.ok(regra, seletor);
      const borders = regra.corpo.split(';').map((d) => d.trim()).filter((d) => /^border\s*:/.test(d));
      assert.equal(borders.length, 1, borders.join(' | '));
      assert.match(borders[0], /^border\s*:\s*1px solid /);
    });
  }
});

describe('L3 — fontes de ícones com família genérica, sem trocar a fonte principal', () => {
  const alvos = [['css/main.css', ler('css/main.css')], ['pages/atendimento-token.html', ler('pages/atendimento-token.html')]];
  for (const [rel, texto] of alvos) {
    test(`${rel}: todo font-family 'Material Symbols Outlined' termina em serif`, () => {
      const usos = [...semComentariosCss(texto).matchAll(/font-family\s*:\s*([^;}]*Material Symbols Outlined[^;}]*)/g)].map((m) => m[1].trim());
      assert.ok(usos.length > 0);
      for (const valor of usos) assert.match(valor, /^'Material Symbols Outlined',\s*serif$/, valor);
    });
  }
});

describe('L4 — employee-groups.html usa Number.NaN', () => {
  test('nenhum NaN solto no script da página', () => {
    const html = ler('pages/employee-groups.html');
    assert.equal(/(?<![.\w])NaN\b/.test(html.replace(/Number\.NaN/g, '')), false);
    assert.equal((html.match(/: Number\.NaN;/g) || []).length, 2);
  });
});

describe('L6 — campos com nome acessível', () => {
  const casos = [
    ['pages/import-employees.html', 'importFileInput'],
    ['pages/lgpd.html', 'dpo-inicioEm-seletor'],
    ['pages/lgpd.html', 'dpo-atoData-seletor'],
    ['pages/lgpd.html', 'dpo-fimEm-seletor'],
    ['painel-privado/empresas.html', 'busca'],
    ['painel-privado/empresas.html', 'email-master'],
  ];
  for (const [rel, id] of casos) {
    test(`${rel} #${id} tem aria-label não vazio`, () => {
      const tag = new RegExp(`<input\\b[^>]*\\bid="${id}"[^>]*>`).exec(ler(rel));
      assert.ok(tag, id);
      assert.match(tag[0], /\baria-label="[^"]+"/);
    });
  }
});

describe('L7 — fundo do menu no celular criado e fechado pelo script comum, sem marcação repetida', () => {
  // PR #149: a linha do overlay ficava dentro do bloco de 20 linhas copiado nas 14 páginas (duplicação no código novo).
  for (const nome of PAGINAS_OVERLAY) {
    test(`${nome}.html: sem overlay na marcação, com topbar e pagina-base.js depois dela`, () => {
      const html = ler(`pages/${nome}.html`);
      assert.equal(html.includes('mobile-overlay'), false);
      const script = html.indexOf('<script src="../js/pagina-base.js"></script>');
      if (['available-items', 'dashboard', 'delivered-items', 'employee-groups', 'employee-history', 'import-employees', 'operations', 'stock-validity',
        'epi-ficha', 'request', 'stock-requests', 'supervisor-approval', 'atendimento-token', 'gestao-usuarios'].includes(nome)) {
        const moldura = html.indexOf('<script src="../js/moldura-paginas.js"></script>');
        assert.ok(script > 0 && moldura > script, `${nome}: ordem dos scripts`);
        const pg = abrirPagina(`pages/${nome}.html`);
        const topo = pg.consulta('.mobile-topbar')[0];
        const overlay = pg.consulta('.mobile-overlay')[0];
        assert.ok(topo && overlay, `${nome}: topbar e overlay reais`);
        assert.ok(pg.documento.body.children.indexOf(overlay) < pg.documento.body.children.indexOf(topo), `${nome}: overlay antes da topbar`);
      } else {
        const topbar = html.indexOf('<div class="mobile-topbar">');
        assert.ok(topbar > 0 && script > topbar);
      }
    });
  }

  // reports.html saiu desta lista no lote C03 (29/11/2026): o overlay passou a ser criado por pagina-base.js (sonar-c03-html.test.js).
  for (const nome of ['funcionarios', 'materials', 'config', 'support', 'lgpd', 'company-data']) {
    test(`${nome}.html continua com o seu único overlay na marcação`, () => {
      assert.equal((ler(`pages/${nome}.html`).match(/class="mobile-overlay"/g) || []).length, 1);
    });
  }

  test('pagina-base.js cria o overlay sem HTML em texto', () => {
    const js = ler('js/pagina-base.js');
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(js), false);
    assert.match(js, /createElement\('div'\)/);
  });

  // DOM mínimo: body com a topbar e, opcionalmente, um overlay já presente na marcação.
  function montar({ comTopbar = true, comOverlay = false, carregando = false } = {}) {
    const ouvintes = [];
    const classes = new Set(['mobile-menu-open']);
    const filhos = [];
    const novo = (cls) => {
      const el = { className: cls, parentNode: null };
      el.classList = { contains: (c) => el.className.split(' ').includes(c) };
      return el;
    };
    const body = {
      classList: { remove: (c) => classes.delete(c), toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c)), contains: (c) => classes.has(c) },
      insertBefore: (el, ref) => { el.parentNode = body; filhos.splice(filhos.indexOf(ref), 0, el); return el; },
    };
    const anexar = (el) => { el.parentNode = body; filhos.push(el); };
    if (comOverlay) anexar(novo('mobile-overlay'));
    if (comTopbar) anexar(novo('mobile-topbar'));
    anexar(novo('content'));
    const documento = {
      body,
      readyState: carregando ? 'loading' : 'interactive',
      addEventListener: (tipo, fn) => ouvintes.push({ tipo, fn }),
      createElement: (tag) => { const el = novo(''); el.tagName = tag.toUpperCase(); return el; },
      querySelector: (sel) => filhos.find((f) => f.classList.contains(sel.slice(1))) || null,
    };
    const janela = { document: documento };
    vm.runInNewContext(ler('js/pagina-base.js'), { window: janela, globalThis: janela });
    const elemento = (cls) => ({ classList: { contains: (c) => c === cls } });
    const clicar = (alvo) => ouvintes.filter((o) => o.tipo === 'click').forEach((o) => o.fn({ target: alvo }));
    const disparar = (tipo) => ouvintes.filter((o) => o.tipo === tipo).forEach((o) => o.fn({}));
    const overlays = () => filhos.filter((f) => f.classList.contains('mobile-overlay'));
    return { janela, ouvintes, classes, elemento, clicar, disparar, filhos, overlays };
  }

  test('página com topbar e sem overlay: cria exatamente um DIV.mobile-overlay imediatamente antes da topbar', () => {
    const m = montar();
    assert.equal(m.overlays().length, 1);
    assert.equal(m.overlays()[0].tagName, 'DIV');
    assert.equal(m.overlays()[0].className, 'mobile-overlay');
    assert.deepEqual(m.filhos.map((f) => f.className), ['mobile-overlay', 'mobile-topbar', 'content']);
  });

  test('o clique no overlay criado fecha o menu', () => {
    const m = montar();
    m.clicar(m.overlays()[0]);
    assert.equal(m.classes.has('mobile-menu-open'), false);
  });

  test('página que já tem overlay na marcação não ganha um segundo', () => {
    const m = montar({ comOverlay: true });
    assert.equal(m.overlays().length, 1);
    assert.deepEqual(m.filhos.map((f) => f.className), ['mobile-overlay', 'mobile-topbar', 'content']);
  });

  test('página sem topbar do celular não ganha overlay', () => {
    const m = montar({ comTopbar: false });
    assert.equal(m.overlays().length, 0);
  });

  test('documento ainda carregando: cria só no DOMContentLoaded, uma única vez', () => {
    const m = montar({ carregando: true });
    assert.equal(m.overlays().length, 0);
    m.disparar('DOMContentLoaded');
    assert.equal(m.overlays().length, 1);
    m.disparar('DOMContentLoaded');
    assert.equal(m.overlays().length, 1);
  });

  test('clique no overlay fecha o menu; clique em outro elemento não altera o estado', () => {
    const m = montar();
    assert.equal(m.ouvintes.filter((o) => o.tipo === 'click').length, 1);
    m.clicar(m.elemento('content'));
    assert.equal(m.classes.has('mobile-menu-open'), true);
    m.clicar(null);
    assert.equal(m.classes.has('mobile-menu-open'), true);
    m.clicar(m.elemento('mobile-overlay'));
    assert.equal(m.classes.has('mobile-menu-open'), false);
    m.clicar(m.elemento('mobile-overlay'));
    assert.equal(m.classes.has('mobile-menu-open'), false, 'idempotente com páginas que ainda usam onclick');
  });

  test('os nomes globais do HTML continuam: toggleSidebar abre e fecha, closeMobileMenu fecha', () => {
    const m = montar();
    m.janela.toggleSidebar();
    assert.equal(m.classes.has('mobile-menu-open'), false);
    m.janela.toggleSidebar();
    assert.equal(m.classes.has('mobile-menu-open'), true);
    m.janela.closeMobileMenu();
    assert.equal(m.classes.has('mobile-menu-open'), false);
  });

  test('sem document (require em Node) o módulo carrega sem registrar ouvinte', () => {
    const contexto = {};
    contexto.globalThis = contexto;
    vm.runInNewContext(ler('js/pagina-base.js'), contexto);
    assert.equal(typeof contexto.EpiPaginaBase.closeMobileMenu, 'function');
  });
});
