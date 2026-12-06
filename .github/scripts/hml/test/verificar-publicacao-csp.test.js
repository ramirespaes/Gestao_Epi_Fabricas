'use strict';
// CSP-02: o verificador de publicação não aprova HTML cujo inline não esteja coberto pela CSP efetivamente servida e, com o
// selo da CSP-01, exige a política selada exata de cada perfil (Portal, Painel, Atendimento Token e Prévia do Totem).
// Servidor simulado em memória (fetchImpl): nenhuma porta é aberta.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RAIZ = path.resolve(__dirname, '../../../..');
const { verificarPublicacao } = require(path.join(RAIZ, 'deploy/hml/verificacao/verificar-publicacao'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));

const COMMIT = '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84';
const ROTULO = 'hml-20261205T120000-972bce7';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let base; let relA; let relB; let seloA; let seloB;

function manifestoDe(dir, comp) {
  return Object.fromEntries(fs.readFileSync(path.join(dir, `manifesto-${comp}.sha256`), 'utf8').trim().split('\n').map((l) => { const [h, r] = l.split('  '); return [r, h]; }));
}
function versaoDe(dir, comp) {
  const rel = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8'));
  return { componente: comp, commit: rel.commit, rotulo: rel.rotulo, manifestoSha256: rel[comp].manifestoSha256 };
}
// Servidor em memória: serve os arquivos do componente com os cabeçalhos da HML; `csp(rel)` decide a política de cada HTML.
function servidor(dir, comp, { csp, corpo = {} } = {}) {
  const raiz = path.join(dir, comp);
  const versao = JSON.stringify(versaoDe(dir, comp));
  return async (url) => {
    const rel = decodeURIComponent(new URL(url).pathname.slice(1));
    const h = new Headers({ 'X-Content-Type-Options': 'nosniff' });
    let conteudo;
    if (rel === 'versao.json') conteudo = Buffer.from(versao);
    else if (Object.hasOwn(corpo, rel)) conteudo = Buffer.from(corpo[rel]);
    else { try { conteudo = fs.readFileSync(path.join(raiz, ...rel.split('/'))); } catch { return new Response('', { status: 404 }); } }
    if (/\.(html|js|css)$/.test(rel)) h.set('Cache-Control', rel === 'totem/previa.html' ? 'no-store' : 'no-cache');
    if (/\.html$/.test(rel)) { const p = csp(rel); if (p) h.set('Content-Security-Policy', p); }
    return new Response(conteudo, { status: 200, headers: h });
  };
}
const perfilDe = (comp, rel) => (comp === 'painel' ? 'painel' : rel === 'pages/atendimento-token.html' ? 'atendimento' : rel === 'totem/previa.html' ? 'previa' : 'portal');
const cspDoSelo = (selo, comp) => (rel) => selo.politicas[perfilDe(comp, rel)].politica;
async function verificar(dir, comp, opcoes, extra = {}) {
  return verificarPublicacao({ baseUrl: 'https://hml.exemplo.test', tipo: 'estatico', versaoEsperada: versaoDe(dir, comp), manifesto: manifestoDe(dir, comp), fetchImpl: servidor(dir, comp, opcoes), ...extra });
}
const cabecalhos = (r) => r.verificacoes.find((v) => v.nome === 'CABECALHOS');

before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'csp02-'));
  relA = path.join(base, 'a');
  gerarRelease({ saida: relA, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z') });
  // Release B: o mesmo frontend com o script inline do Dashboard alterado (mesmas contagens de arquivos e de hashes).
  const front = path.join(base, 'frontend-b');
  fs.cpSync(path.join(RAIZ, 'frontend'), front, { recursive: true, filter: (o) => !o.includes(`${path.sep}node_modules`) && !o.includes(`${path.sep}test${path.sep}`) });
  const pagina = path.join(front, 'pages', 'dashboard.html');
  const html = fs.readFileSync(pagina, 'utf8');
  const i = html.lastIndexOf('</script>');
  fs.writeFileSync(pagina, `${html.slice(0, i)}\n;${html.slice(i)}`);
  relB = path.join(base, 'b');
  gerarRelease({ saida: relB, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z'), frontend: front });
  seloA = JSON.parse(S.gerarSelo({ dir: relA, commit: COMMIT, rotulo: ROTULO }));
  seloB = JSON.parse(S.gerarSelo({ dir: relB, commit: COMMIT, rotulo: ROTULO }));
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('CSP-02 — cobertura do inline servido pela CSP servida (sem selo, como o agente chama hoje)', () => {
  test('incidente da PR #169: HTML novo com a CSP do pacote anterior (mesmas contagens) é reprovado', async () => {
    assert.equal(seloA.politicas.portal.inline.script.length, seloB.politicas.portal.inline.script.length);
    const r = await verificar(relB, 'portal', { csp: cspDoSelo(seloA, 'portal') });
    assert.equal(r.ok, false);
    assert.match(cabecalhos(r).detalhe, /pages\/dashboard\.html: CSP não cobre script inline/);
    assert.equal(r.verificacoes.find((v) => v.nome === 'ARQUIVOS').ok, true, 'o pacote servido é o da release');
  });

  test('pacote e CSP coerentes: aprovado (Portal com Atendimento e Prévia, e Painel)', async () => {
    assert.equal((await verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal') })).ok, true);
    assert.equal((await verificar(relB, 'painel', { csp: cspDoSelo(seloB, 'painel') })).ok, true);
  });

  test('devolve as políticas CSP realmente recebidas em cada HTML para o ponto de retorno', async () => {
    const r = await verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal') });
    assert.equal(r.ok, true);
    assert.deepEqual(Object.keys(r.politicasCsp).sort(), Object.keys(manifestoDe(relB, 'portal')).filter(n => n.endsWith('.html')).sort());
    assert.equal(r.politicasCsp['pages/dashboard.html'], seloB.politicas.portal.politica);
    assert.equal(r.politicasCsp['pages/atendimento-token.html'], seloB.politicas.atendimento.politica);
  });

  test('conteúdo divergente servido: além de ARQUIVOS, o inline servido descoberto reprova a CSP', async () => {
    const original = fs.readFileSync(path.join(relB, 'portal', 'pages', 'config.html'), 'utf8');
    const r = await verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal'), corpo: { 'pages/config.html': original.replace('</body>', '<script>alert(1)</script></body>') } });
    assert.equal(r.verificacoes.find((v) => v.nome === 'ARQUIVOS').ok, false);
    assert.match(cabecalhos(r).detalhe, /pages\/config\.html: CSP não cobre script inline/);
  });

  test('manipulador inline sem cobertura (script-src-attr \'none\') é reprovado', async () => {
    const original = fs.readFileSync(path.join(relB, 'portal', 'pages', 'support.html'), 'utf8');
    const r = await verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal'), corpo: { 'pages/support.html': original.replace('<body', '<body onload="abrir()"') } });
    assert.match(cabecalhos(r).detalhe, /pages\/support\.html: CSP não cobre manipulador inline/);
  });

  test('hash do manipulador sem \'unsafe-hashes\' não cobre (o navegador bloquearia) e é reprovado', async () => {
    const original = fs.readFileSync(path.join(relB, 'portal', 'pages', 'support.html'), 'utf8');
    const hash = `'sha256-${crypto.createHash('sha256').update('abrir()').digest('base64')}'`;
    // Todos os manipuladores do pacote mais o novo, com e sem 'unsafe-hashes'.
    const hashes = [...seloB.politicas.portal.inline.manipuladores, hash].join(' ');
    const csp = (rel) => seloB.politicas[perfilDe('portal', rel)].politica.replace(/script-src-attr [^;]*/, `script-src-attr ${hashes}`);
    const r = await verificar(relB, 'portal', { csp, corpo: { 'pages/support.html': original.replace('<body', '<body onload="abrir()"') } });
    // O detalhe mostra só as primeiras falhas: todas as páginas com manipulador reprovam, não só a alterada.
    assert.equal(r.ok, false);
    assert.match(cabecalhos(r).detalhe, /CSP não cobre manipulador inline/);
    const comUnsafe = (rel) => seloB.politicas[perfilDe('portal', rel)].politica.replace(/script-src-attr [^;]*/, `script-src-attr 'unsafe-hashes' ${hashes}`);
    const ok = await verificar(relB, 'portal', { csp: comUnsafe, corpo: { 'pages/support.html': original.replace('<body', '<body onload="abrir()"') } });
    assert.doesNotMatch(cabecalhos(ok).detalhe, /manipulador inline/);
  });

  test('estilo inline sem cobertura é reprovado', async () => {
    const original = fs.readFileSync(path.join(relB, 'painel', 'painel-privado', 'index.html'), 'utf8');
    const r = await verificar(relB, 'painel', { csp: cspDoSelo(seloB, 'painel'), corpo: { 'painel-privado/index.html': original.replace('</head>', '<style>body{color:red}</style></head>') } });
    assert.match(cabecalhos(r).detalhe, /painel-privado\/index\.html: CSP não cobre estilo inline/);
  });

  test('diretiva efetiva: script-src-elem sem os hashes prevalece sobre script-src e reprova', async () => {
    const r = await verificar(relB, 'portal', { csp: (rel) => seloB.politicas[perfilDe('portal', rel)].politica.replace("script-src-attr", "script-src-elem 'self'; script-src-attr") });
    assert.match(cabecalhos(r).detalhe, /CSP não cobre script inline/);
  });

  test('HTML servido não analisável reprova (falha fechada)', async () => {
    const r = await verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal'), corpo: { 'pages/lgpd.html': '<a onclick="f(&hellip;)">x</a>' } });
    assert.match(cabecalhos(r).detalhe, /pages\/lgpd\.html: HTML não analisável/);
  });
});

describe('CSP-02 — política selada exata por perfil (com o selo da CSP-01)', () => {
  test('pacote e política selados servidos: aprovado nos dois componentes', async () => {
    assert.equal((await verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal') }, { selo: seloB })).ok, true);
    assert.equal((await verificar(relB, 'painel', { csp: cspDoSelo(seloB, 'painel') }, { selo: seloB })).ok, true);
  });

  test('CSP desatualizada mas ainda cobrindo (hash antigo a mais) é reprovada pela comparação exata', async () => {
    const extra = (rel) => seloB.politicas[perfilDe('portal', rel)].politica.replace("script-src 'self' https://challenges.cloudflare.com ", `script-src 'self' https://challenges.cloudflare.com ${seloA.politicas.portal.inline.script.find((h) => !seloB.politicas.portal.inline.script.includes(h))} `);
    const semSelo = await verificar(relB, 'portal', { csp: extra });
    assert.equal(semSelo.ok, true, 'sem selo, só a cobertura é exigível');
    const r = await verificar(relB, 'portal', { csp: extra }, { selo: seloB });
    assert.equal(r.ok, false);
    assert.match(cabecalhos(r).detalhe, /CSP difere da política selada do perfil portal/);
  });

  test('variante errada do Totem é reprovada: Atendimento com a política do Portal; Prévia com a do Atendimento', async () => {
    const trocada = (rel) => (rel === 'pages/atendimento-token.html' ? seloB.politicas.portal.politica : rel === 'totem/previa.html' ? seloB.politicas.atendimento.politica : cspDoSelo(seloB, 'portal')(rel));
    const r = await verificar(relB, 'portal', { csp: trocada }, { selo: seloB });
    assert.equal(r.ok, false);
    assert.match(cabecalhos(r).detalhe, /pages\/atendimento-token\.html: CSP difere da política selada do perfil atendimento/);
    assert.match(cabecalhos(r).detalhe, /totem\/previa\.html: CSP difere da política selada do perfil previa/);
  });

  test('Painel com a política do Portal é reprovado', async () => {
    const r = await verificar(relB, 'painel', { csp: () => seloB.politicas.portal.politica }, { selo: seloB });
    assert.match(cabecalhos(r).detalhe, /CSP difere da política selada do perfil painel/);
  });

  test('selo de outra release (manifesto, commit ou rótulo diferentes) é recusado como entrada', async () => {
    await assert.rejects(verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal') }, { selo: seloA }), (e) => e.codigo === 'VERIFICACAO_ENTRADA_INVALIDA');
    await assert.rejects(verificar(relB, 'portal', { csp: cspDoSelo(seloB, 'portal') }, { selo: { ...seloB, release: { ...seloB.release, commit: 'a'.repeat(40) } } }), (e) => e.codigo === 'VERIFICACAO_ENTRADA_INVALIDA');
  });
});

describe('CSP-02 — linha de comando com --selo (reusa a verificação da CSP-01)', () => {
  test('--selo exige --release e confere o selo contra a release antes de verificar', () => {
    const cli = path.join(RAIZ, 'deploy/hml/verificacao/verificar-publicacao.js');
    const seloArq = path.join(base, 'selo-a.json');
    fs.writeFileSync(seloArq, `${JSON.stringify(seloA, null, 2)}\n`);
    const falha = (args) => { try { execFileSync(process.execPath, [cli, ...args], { stdio: 'pipe', encoding: 'utf8' }); return ''; } catch (e) { return e.stderr; } };
    assert.match(falha(['--base-url', 'https://hml.exemplo.test', '--tipo', 'estatico', '--componente', 'portal', '--selo', seloArq]), /--release/);
    // Selo da release A contra a release B: recusado pela verificação da CSP-01, antes de qualquer requisição.
    assert.match(falha(['--base-url', 'https://127.0.0.1:9', '--tipo', 'estatico', '--release', relB, '--componente', 'portal', '--selo', seloArq]), /Verificação recusada \((IDENTIDADE_INVALIDA|SELO_[A-Z_]+|INLINE_DIVERGENTE)\)/);
    assert.equal(sha(fs.readFileSync(seloArq)), sha(`${JSON.stringify(seloA, null, 2)}\n`));
  });
});
