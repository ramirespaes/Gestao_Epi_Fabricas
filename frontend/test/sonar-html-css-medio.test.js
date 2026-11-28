'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

describe('L7 — fundo do menu no celular sem onclick, fechado pelo script comum', () => {
  for (const nome of PAGINAS_OVERLAY) {
    test(`${nome}.html: overlay sem manipulador inline e pagina-base.js carregado`, () => {
      const html = ler(`pages/${nome}.html`);
      assert.match(html, /<div class="mobile-overlay"><\/div>/);
      assert.equal(/class="mobile-overlay"[^>]*onclick/.test(html), false);
      assert.match(html, /<script src="\.\.\/js\/pagina-base\.js"><\/script>/);
    });
  }

  function montar() {
    const ouvintes = [];
    const classes = new Set(['mobile-menu-open']);
    const body = { classList: { remove: (c) => classes.delete(c), toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c)), contains: (c) => classes.has(c) } };
    const documento = { body, addEventListener: (tipo, fn) => ouvintes.push({ tipo, fn }) };
    const janela = { document: documento };
    vm.runInNewContext(ler('js/pagina-base.js'), { window: janela, globalThis: janela });
    const elemento = (cls) => ({ classList: { contains: (c) => c === cls } });
    const clicar = (alvo) => ouvintes.filter((o) => o.tipo === 'click').forEach((o) => o.fn({ target: alvo }));
    return { janela, ouvintes, classes, elemento, clicar };
  }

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
