'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');
const comentarios = (html) => [...html.matchAll(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g)].map((m) => m[0]);

describe('funcionarios.html — cabeçalho e estilos fora do miolo protegido', () => {
  const html = ler('pages/funcionarios.html');

  test('nenhum comentário cita a tag <html> (PageWithoutTitleCheck e S5254 vinham daí); lang e title seguem no documento', () => {
    assert.equal(comentarios(html).some((c) => /<html\b/i.test(c)), false);
    assert.match(html, /<html lang="pt-BR">/);
    assert.match(html, /<title>[^<]+<\/title>/);
  });

  test("a fonte de ícones da página termina em família genérica serif (S4649)", () => {
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\/\*[\s\S]*?\*\//g, '');
    const usos = [...css.matchAll(/font-family\s*:\s*([^;}]*Material Symbols Outlined[^;}]*)/g)].map((m) => m[1].trim());
    assert.ok(usos.length > 0);
    for (const v of usos) assert.match(v, /^'Material Symbols Outlined',\s*serif$/, v);
  });

  // Segunda etapa do C03 (autorizada em 29/11/2026): as duas ocorrências do miolo protegido.
  test('#q tem nome acessível próprio (InputWithoutLabelCheck) e mantém id, classe, tipo e placeholder', () => {
    assert.ok(html.includes('<input id="q" class="input" type="search" placeholder="Buscar por nome, matrícula, setor, cargo ou GHE" aria-label="Buscar colaboradores">'));
  });

  test('o rótulo de cData tem texto acessível por padrão (S6853): "Data efetiva", prefixo verdadeiro de todos os rótulos dinâmicos', () => {
    assert.ok(html.includes('<label for="cData" id="cDataRotulo">Data efetiva</label>'));
    assert.match(html, /<div class="field" id="cCampoData" hidden>/, 'o campo continua oculto até a janela de situação pedir data');
    const js = ler('js/gestao-funcionarios.js');
    assert.match(js, /\$\('cDataRotulo'\)\.textContent = rotuloData \|\| '';/, 'o script continua sobrescrevendo o rótulo');
    for (const r of ['Data efetiva do desligamento', 'Data efetiva do afastamento', 'Data efetiva do retorno']) assert.ok(js.includes(`'${r}'`), r);
  });
});

describe('Totem — títulos com conteúdo acessível (S6850), com paridade entre index.html e previa.html', () => {
  const real = ler('totem/index.html');
  const previa = ler('totem/previa.html');
  // Mesma normalização do K7-A4 (totem-k7-previa.test.js:50): sem comentários, sem scripts, espaços colapsados.
  const corpo = (h) => (/<body[^>]*>([\s\S]*)<\/body>/i.exec(h.replace(/<!--[\s\S]*?-->/g, ''))?.[1] ?? '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/\s+/g, ' ').trim();

  for (const [nome, h] of [['index.html', real], ['previa.html', previa]]) {
    test(`${nome}: #ola começa com "Olá" e #detNome com "Produto", dentro das telas ocultas até o script ativá-las`, () => {
      assert.ok(h.includes('<h1 id="ola">Olá</h1>'));
      assert.ok(h.includes('<h2 id="detNome">Produto</h2>'));
      assert.equal(/<h[1-6][^>]*>\s*<\/h[1-6]>/.test(h), false, 'nenhum título vazio');
    });
  }

  test('o script continua definindo os textos reais e as telas continuam ocultas por padrão', () => {
    const js = ler('totem/totem.js');
    assert.match(js, /\$\('ola'\)\.textContent = 'Olá, ' \+ nome;/);
    assert.match(js, /\$\('detNome'\)\.textContent = m\.nome;/);
    const css = ler('totem/totem.css');
    assert.match(css, /\.tela\{display:none;min-width:0\}/);
    assert.match(css, /\.tela\.on\{display:block\}/);
    for (const h of [real, previa]) {
      assert.match(h, /<section class="tela" id="telaProdutos">/);
      assert.match(h, /<section class="tela" id="telaTamanhos">/);
    }
  });

  test('paridade: o corpo da prévia continua igual ao do Totem real', () => {
    assert.equal(corpo(previa), corpo(real));
  });
});

describe('reports.html — overlay pelo script comum e ternário simplificado', () => {
  const html = ler('pages/reports.html');

  test('sem overlay na marcação (S6848); a topbar e o pagina-base.js, que cria o overlay antes dela, continuam', () => {
    assert.equal(html.includes('mobile-overlay'), false);
    const { abrirPagina } = require('./helpers/dom-pagina');
    const pagina = abrirPagina('pages/reports.html');
    assert.equal(pagina.consulta('.mobile-topbar').length, 1);
    assert.equal(pagina.consulta('.mobile-overlay').length, 1);
    assert.ok(html.indexOf('<script src="../js/pagina-base.js"></script>') < html.indexOf('<script src="../js/moldura-paginas.js"></script>'));
  });

  test('a mensagem de lista vazia usa R.ABAS[id].vazio sem condição de ramos iguais (S3923)', () => {
    assert.equal(/\?\s*R\.ABAS\[id\]\.vazio\s*:\s*R\.ABAS\[id\]\.vazio/.test(html), false);
    assert.match(html, /pintarCorpo\(id, \[R\.render\.mensagem\(document, id, R\.ABAS\[id\]\.vazio\)\]\);/);
  });

  test('equivalência: antes da mensagem, pintarCabecalho(id) já valida o id por aba(id); para id válido comFiltro não tem efeito', () => {
    const R = require('../js/relatorios.js');
    const doc = { createElement: () => ({ setAttribute() {}, appendChild() {}, style: {} }), createTextNode: () => ({}) };
    for (const id of ['toString', 'constructor', 'inexistente']) assert.throws(() => R.render.cabecalho(doc, id, null), TypeError, id);
    const corpo = html.slice(html.indexOf('pintarCabecalho(id);', html.indexOf("if (id === 'estoque') pintarEstoqueResumo(d);")));
    assert.ok(corpo.indexOf('pintarCabecalho(id);') < corpo.indexOf('R.render.mensagem(document, id, R.ABAS[id].vazio)'));
    for (const id of Object.keys(R.ABAS)) {
      const filtros = [undefined, {}, Object.fromEntries((R.ABAS[id].filtros || []).map((f) => [f.campo, 'x']))];
      for (const f of filtros) {
        const antes = JSON.stringify(f);
        const r = R.modelo.comFiltro(id, f);
        assert.equal(typeof r, 'boolean');
        assert.equal(JSON.stringify(f), antes, 'comFiltro não altera o filtro');
      }
    }
  });

  // S5256 (29/11/2026): as nove tabelas passaram a trazer o cabeçalho estático; a paridade com o render está em
  // relatorios-cabecalho-acessivel.test.js. Este controle confere cada tabela pelo identificador.
  const CABECALHOS_S5256 = ['estoque', 'proximoVencimento', 'vencidos', 'episEntregues', 'auditoriaSolicitacoes', 'auditoriaReprovadas', 'auditoriaLog', 'auditoriaCaVencidos', 'fiscalPacotes'];
  const problemasDosCabecalhos = (texto) => {
    const problemas = [];
    for (const id of CABECALHOS_S5256) {
      const achados = [...texto.matchAll(new RegExp(`<thead id="cabecalho-${id}">([\\s\\S]*?)</thead>`, 'g'))];
      if (achados.length !== 1) { problemas.push(`${id}: ${achados.length} ocorrências`); continue; }
      const linha = /^<tr>((?:<th>[^<]*<\/th>)+)<\/tr>$/.exec(achados[0][1]);
      if (!linha) { problemas.push(`${id}: sem uma linha só de <th>`); continue; }
      const rotulos = [...linha[1].matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1].trim());
      if (rotulos.some((r) => r === '')) problemas.push(`${id}: <th> vazio`);
    }
    const ids = [...texto.matchAll(/<thead id="cabecalho-([a-zA-Z]+)">/g)].map((m) => m[1]);
    if (JSON.stringify([...ids].sort()) !== JSON.stringify([...CABECALHOS_S5256].sort())) problemas.push(`identificadores: ${ids.join(',')}`);
    return problemas;
  };

  test('controle: as nove tabelas S5256 trazem, cada uma pelo seu identificador, uma linha de cabeçalho com <th> não vazios', () => {
    assert.deepEqual(problemasDosCabecalhos(html), []);
    assert.equal((html.match(/<thead id="cabecalho-[a-zA-Z]+"><\/thead>/g) || []).length, 0, 'nenhum cabeçalho vazio');
  });

  test('controle negativo: cabeçalho ausente, vazio, com <th> vazio ou duplicado reprova', () => {
    const ausente = html.replace(/<thead id="cabecalho-vencidos">[\s\S]*?<\/thead>/, '');
    assert.ok(problemasDosCabecalhos(ausente).some((p) => p.startsWith('vencidos: 0')), 'ausente');
    const vazio = html.replace(/<thead id="cabecalho-auditoriaLog">[\s\S]*?<\/thead>/, '<thead id="cabecalho-auditoriaLog"></thead>');
    assert.ok(problemasDosCabecalhos(vazio).some((p) => p.startsWith('auditoriaLog: sem uma linha')), 'vazio');
    const thVazio = html.replace('<thead id="cabecalho-fiscalPacotes"><tr><th>Pacote</th>', '<thead id="cabecalho-fiscalPacotes"><tr><th> </th>');
    assert.ok(problemasDosCabecalhos(thVazio).includes('fiscalPacotes: <th> vazio'), 'th vazio');
    const bloco = /<thead id="cabecalho-estoque">[\s\S]*?<\/thead>/.exec(html)[0];
    const duplicado = html.replace(bloco, bloco + bloco);
    assert.ok(problemasDosCabecalhos(duplicado).some((p) => p.startsWith('estoque: 2')), 'duplicado');
  });
});
