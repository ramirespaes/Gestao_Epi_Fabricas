'use strict';
// CSP-01: o selo das quatro políticas CSP (Portal, Painel, Atendimento Token e Prévia do Totem) é gerado do pacote exato da
// release e vinculado à sua identidade, num artefato separado: a release, o protocolo e o agente não mudam.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RAIZ = path.resolve(__dirname, '../../../..');
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));
const { conferirRelease } = require(path.join(RAIZ, 'deploy/hml/cd/protocolo'));

const COMMIT = '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84';
const ROTULO = 'hml-20261205T120000-972bce7';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const b64 = (t) => `'sha256-${crypto.createHash('sha256').update(t).digest('base64')}'`;
let base;
let tmp;
let release;
let identidade;
let selo;

const codigo = (fn, esperado) => assert.throws(fn, (e) => { assert.equal(e.codigo, esperado, e.message); return true; });
// Copia a release e devolve o diretório; a cópia continua íntegra pelo protocolo.
function copia(nome) { const d = path.join(tmp, nome); fs.cpSync(release, d, { recursive: true }); return d; }
// Selo adulterado com o SHA-256 da política recalculado (só a política difere do pacote).
function adulterar(perfil, trocar) {
  const s = JSON.parse(selo.toString('utf8'));
  s.politicas[perfil].politica = trocar(s.politicas[perfil].politica);
  s.politicas[perfil].sha256 = sha(s.politicas[perfil].politica);
  return Buffer.from(`${JSON.stringify(s, null, 2)}\n`);
}
const verificar = (seloBytes, extra = {}) => S.verificarSelo({ dir: release, selo: seloBytes, ...identidade, ...extra });

before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'selo-csp-'));
  tmp = path.join(base, 'trabalho');
  fs.mkdirSync(tmp);
  release = path.join(base, 'release');
  gerarRelease({ saida: release, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z') });
  identidade = { commit: COMMIT, rotulo: ROTULO, releaseSha256: sha(fs.readFileSync(path.join(release, 'release.json'))) };
  selo = S.gerarSelo({ dir: release, commit: COMMIT, rotulo: ROTULO });
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('CSP-01 — geração do selo a partir do pacote exato', () => {
  test('determinístico: duas gerações da mesma release dão os mesmos bytes; sem data nem caminho local', () => {
    assert.ok(Buffer.isBuffer(selo));
    assert.deepEqual(S.gerarSelo({ dir: release, commit: COMMIT, rotulo: ROTULO }), selo);
    const texto = selo.toString('utf8');
    assert.doesNotMatch(texto, /geradoEm|"\/|\\\\|tmp|Users/);
  });

  test('vincula commit, rótulo, releaseSha256, SHA-256 dos dois manifestos e das quatro políticas', () => {
    const s = JSON.parse(selo.toString('utf8'));
    const rel = JSON.parse(fs.readFileSync(path.join(release, 'release.json'), 'utf8'));
    assert.equal(s.versao, 1);
    assert.equal(s.tipo, 'selo-csp');
    assert.deepEqual(s.release, {
      commit: COMMIT, rotulo: ROTULO, releaseSha256: identidade.releaseSha256,
      portal: { arquivos: rel.portal.arquivos, manifestoSha256: rel.portal.manifestoSha256 },
      painel: { arquivos: rel.painel.arquivos, manifestoSha256: rel.painel.manifestoSha256 },
    });
    assert.deepEqual(Object.keys(s.politicas), ['portal', 'painel', 'atendimento', 'previa']);
    for (const p of Object.values(s.politicas)) assert.equal(p.sha256, sha(p.politica));
  });

  test('quatro perfis: Totem derivado do Portal; Painel com política própria; páginas de cada variante declaradas', () => {
    const s = JSON.parse(selo.toString('utf8'));
    const { derivarCspTotem } = require(path.join(RAIZ, 'deploy/hml/csp/gerar-csp'));
    const t = derivarCspTotem(s.politicas.portal.politica);
    assert.equal(s.politicas.atendimento.politica, t.atendimento);
    assert.equal(s.politicas.previa.politica, t.previa);
    assert.deepEqual(s.politicas.atendimento.paginas, ['pages/atendimento-token.html']);
    assert.deepEqual(s.politicas.previa.paginas, ['totem/previa.html']);
    assert.notEqual(s.politicas.painel.politica, s.politicas.portal.politica);
    assert.match(s.politicas.painel.politica, /script-src-attr 'none'/);
  });

  test('hashes inline por perfil conferidos por extração independente do pacote', () => {
    const s = JSON.parse(selo.toString('utf8'));
    for (const perfil of ['portal', 'painel']) {
      const inline = S.inlineDoPacote(path.join(release, perfil));
      assert.deepEqual(s.politicas[perfil].inline, inline, perfil);
      assert.ok(inline.script.length > 0 && inline.style.length > 0, perfil);
    }
  });

  test('a release fica intacta: as mesmas 5 entradas, o mesmo release.json e aceita pelo protocolo atual', () => {
    assert.equal(fs.readdirSync(release).sort().join(','), 'manifesto-painel.sha256,manifesto-portal.sha256,painel,portal,release.json');
    assert.equal(sha(fs.readFileSync(path.join(release, 'release.json'))), identidade.releaseSha256);
    conferirRelease({ dir: release, ...identidade });
  });

  test('nenhuma política entra nos diretórios públicos: saída do selo dentro da release é recusada', () => {
    codigo(() => S.gravarSelo({ dir: release, saida: path.join(release, 'portal', 'selo-csp.json'), selo }), 'SAIDA_INVALIDA');
    codigo(() => S.gravarSelo({ dir: release, saida: path.join(release, 'selo-csp.json'), selo }), 'SAIDA_INVALIDA');
  });

  test('release adulterada (byte fora do manifesto) é recusada antes de gerar', () => {
    const d = copia('adulterada');
    fs.appendFileSync(path.join(d, 'portal', 'pages', 'dashboard.html'), '<!-- x -->');
    assert.throws(() => S.gerarSelo({ dir: d, commit: COMMIT, rotulo: ROTULO }), (e) => /RELEASE|HASH|DIVERGENTE/.test(e.codigo));
  });
});

describe('CSP-01 — verificação independente do selo contra o pacote', () => {
  test('selo íntegro: aceito, com o seu SHA-256', () => {
    const r = verificar(selo);
    assert.equal(r.seloSha256, sha(selo));
    assert.equal(r.release.releaseSha256, identidade.releaseSha256);
  });

  test('identidade divergente (commit, rótulo ou releaseSha256) é recusada', () => {
    codigo(() => verificar(selo, { commit: 'a'.repeat(40) }), 'IDENTIDADE_INVALIDA');
    codigo(() => verificar(selo, { rotulo: 'hml-20261205T120000-aaaaaaa' }), 'IDENTIDADE_INVALIDA');
    codigo(() => verificar(selo, { releaseSha256: 'b'.repeat(64) }), 'IDENTIDADE_INVALIDA');
  });

  test('SHA-256 de política adulterado sem trocar o texto é recusado', () => {
    const s = JSON.parse(selo.toString('utf8'));
    s.politicas.portal.sha256 = 'c'.repeat(64);
    codigo(() => verificar(Buffer.from(JSON.stringify(s))), 'POLITICA_HASH');
  });

  test('conteúdo alterado com a mesma contagem de hashes: um hash de script trocado por outro é recusado', () => {
    const s = JSON.parse(selo.toString('utf8'));
    const antigo = s.politicas.portal.inline.script[0];
    const trocado = adulterar('portal', (p) => p.replace(antigo, b64('outro conteúdo com a mesma contagem')));
    assert.equal((JSON.parse(trocado.toString()).politicas.portal.politica.match(/'sha256-/g) || []).length, (s.politicas.portal.politica.match(/'sha256-/g) || []).length);
    codigo(() => verificar(trocado), 'INLINE_DIVERGENTE');
  });

  test('pacote com script alterado e manifestos coerentes contra o selo antigo: recusado', () => {
    const d = path.join(base, 'release-b');
    const front = path.join(tmp, 'frontend-b');
    fs.cpSync(path.join(RAIZ, 'frontend'), front, { recursive: true, filter: (o) => !o.includes(`${path.sep}node_modules`) && !o.includes(`${path.sep}test${path.sep}`) });
    const pagina = path.join(front, 'pages', 'dashboard.html');
    const html = fs.readFileSync(pagina, 'utf8');
    const i = html.lastIndexOf('</script>');
    fs.writeFileSync(pagina, `${html.slice(0, i)}\n;${html.slice(i)}`);
    gerarRelease({ saida: d, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z'), frontend: front });
    const idB = { commit: COMMIT, rotulo: ROTULO, releaseSha256: sha(fs.readFileSync(path.join(d, 'release.json'))) };
    // Mesmas contagens de arquivos e de hashes; só um script mudou.
    const s = JSON.parse(selo.toString('utf8'));
    s.release.releaseSha256 = idB.releaseSha256;
    s.release.portal.manifestoSha256 = JSON.parse(fs.readFileSync(path.join(d, 'release.json'), 'utf8')).portal.manifestoSha256;
    codigo(() => S.verificarSelo({ dir: d, selo: Buffer.from(JSON.stringify(s)), ...idB }), 'INLINE_DIVERGENTE');
    const novo = S.gerarSelo({ dir: d, commit: COMMIT, rotulo: ROTULO });
    assert.equal(S.verificarSelo({ dir: d, selo: novo, ...idB }).seloSha256, sha(novo));
    assert.notDeepEqual(JSON.parse(novo).politicas.portal.inline.script, JSON.parse(selo).politicas.portal.inline.script);
  });

  test('hash antigo mantido ao lado do novo (conjunto transitório) é recusado', () => {
    const extra = adulterar('portal', (p) => p.replace("script-src 'self' https://challenges.cloudflare.com ", `script-src 'self' https://challenges.cloudflare.com ${b64('script antigo')} `));
    codigo(() => verificar(extra), 'INLINE_DIVERGENTE');
  });

  test('variante incorreta do Totem é recusada: Atendimento e Prévia trocados, ou Prévia igual ao Portal', () => {
    const s = JSON.parse(selo.toString('utf8'));
    const trocadas = JSON.parse(selo.toString('utf8'));
    [trocadas.politicas.atendimento, trocadas.politicas.previa] = [{ ...s.politicas.previa, paginas: s.politicas.atendimento.paginas }, { ...s.politicas.atendimento, paginas: s.politicas.previa.paginas }];
    codigo(() => verificar(Buffer.from(JSON.stringify(trocadas))), 'VARIANTE_TOTEM');
    const igual = adulterar('previa', () => s.politicas.portal.politica);
    codigo(() => verificar(igual), 'VARIANTE_TOTEM');
  });

  test('ampliação de diretiva é recusada: unsafe-inline, unsafe-eval, origem nova, curinga ou diretiva removida', () => {
    for (const [perfil, trocar] of [
      ['portal', (p) => p.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")],
      ['portal', (p) => p.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")],
      ['painel', (p) => p.replace("connect-src 'self'", "connect-src 'self' https://exemplo.invalid")],
      ['painel', (p) => p.replace("img-src 'self' data:", 'img-src *')],
      ['portal', (p) => p.replace("default-src 'none'; ", '')],
      ['painel', (p) => p.replace("frame-ancestors 'none'", "frame-ancestors 'self'")],
    ]) {
      codigo(() => verificar(adulterar(perfil, trocar)), 'DIRETIVA_NAO_PERMITIDA');
    }
  });

  test('restrição mais forte aceita na estrutura: script-src-attr \'none\' sem manipuladores', () => {
    assert.equal(S.estruturaPermitida('portal', `default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' https://challenges.cloudflare.com ${b64('a')}; script-src-attr 'none'; style-src 'self' https://fonts.googleapis.com ${b64('b')}; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; upgrade-insecure-requests`), true);
    assert.equal(S.estruturaPermitida('portal', "default-src 'none'; script-src-attr 'unsafe-hashes'"), false);
  });

  test('lista inline declarada no selo diferente do pacote (política intacta) é recusada', () => {
    const s = JSON.parse(selo.toString('utf8'));
    s.politicas.painel.inline.style = s.politicas.painel.inline.style.slice(1);
    codigo(() => verificar(Buffer.from(`${JSON.stringify(s, null, 2)}\n`)), 'INLINE_DIVERGENTE');
  });

  test('o selo tem forma canônica: o mesmo conteúdo serializado de outro jeito é recusado (o SHA-256 identifica um único arquivo)', () => {
    codigo(() => verificar(Buffer.from(JSON.stringify(JSON.parse(selo.toString('utf8'))))), 'SELO_DIVERGENTE');
  });

  test('selo com campo desconhecido, versão errada ou JSON inválido é recusado', () => {
    const s = JSON.parse(selo.toString('utf8'));
    codigo(() => verificar(Buffer.from(JSON.stringify({ ...s, extra: 1 }))), 'SELO_INVALIDO');
    codigo(() => verificar(Buffer.from(JSON.stringify({ ...s, versao: 2 }))), 'SELO_INVALIDO');
    codigo(() => verificar(Buffer.from('{')), 'SELO_INVALIDO');
  });
});

describe('CSP-01 — linha de comando para o CI', () => {
  test('gerar grava fora da release e verificar confere o arquivo; o SHA-256 do selo é impresso', () => {
    const saida = path.join(tmp, 'cli', 'selo-csp.json');
    const cli = path.join(RAIZ, 'deploy/hml/csp/selo-csp.js');
    const g = execFileSync(process.execPath, [cli, 'gerar', '--release', release, '--commit', COMMIT, '--rotulo', ROTULO, '--saida', saida], { encoding: 'utf8' });
    const bytes = fs.readFileSync(saida);
    assert.match(g, new RegExp(`selo_sha256=${sha(bytes)}`));
    const v = execFileSync(process.execPath, [cli, 'verificar', '--release', release, '--selo', saida, '--commit', COMMIT, '--rotulo', ROTULO, '--release-sha256', identidade.releaseSha256], { encoding: 'utf8' });
    assert.match(v, /SELO_CSP_OK/);
    fs.writeFileSync(saida, adulterar('painel', (p) => p.replace("connect-src 'self'", 'connect-src *')));
    assert.throws(() => execFileSync(process.execPath, [cli, 'verificar', '--release', release, '--selo', saida, '--commit', COMMIT, '--rotulo', ROTULO, '--release-sha256', identidade.releaseSha256], { stdio: 'pipe' }));
  });
});


describe('CSP-01 — HTML válido que o extrator não pode ignorar', () => {
  let n = 0;
  function htmlInline(conteudo) {
    const pasta = path.join(tmp, `html-extra-${++n}`);
    fs.mkdirSync(pasta);
    fs.writeFileSync(path.join(pasta, 'caso.html'), conteudo);
    return S.inlineDoPacote(pasta);
  }

  test('atributo de evento sem aspas entra na cobertura', () => {
    assert.deepEqual(htmlInline('<button onclick=alert(1)>ok</button>').manipuladores, [b64('alert(1)')]);
  });

  test('aspas, > no atributo e comentário dentro do script preservam os bytes executados', () => {
    const js = 'const marcador = "<!-- comentário -->"; console.log(marcador);';
    const extraido = htmlInline(`<script data-note=">">${js}</script><button onclick='alert(2)'>ok</button>`);
    assert.deepEqual(extraido.script, [b64(js)]);
    assert.deepEqual(extraido.manipuladores, [b64('alert(2)')]);
  });

  test('entidades em atributos são decodificadas ou recusadas explicitamente', () => {
    const extraido = htmlInline('<button onclick="alert(&#65;)" onfocus=alert(3)>ok</button><!-- <script>ignorar()</script> -->');
    assert.deepEqual(extraido.manipuladores, [b64('alert(3)'), b64('alert(A)')].sort());
    assert.deepEqual(extraido.script, []);
    assert.throws(() => htmlInline('<button onclick="alert(&entidadeDesconhecida;)">ok</button>'));
  });

  test('tipo JavaScript com parâmetro MIME permanece coberto ou é recusado', () => {
    const js = 'console.log(8)';
    assert.deepEqual(htmlInline(`<script type="text/javascript; charset=utf-8">${js}</script>`).script, [b64(js)]);
  });

  test('geração recusa pacote íntegro cujo inline o gerador oficial não cobre', () => {
    const front = path.join(tmp, 'frontend-html-extra');
    const d = path.join(tmp, 'release-html-extra');
    fs.cpSync(path.join(RAIZ, 'frontend'), front, { recursive: true, filter: (o) => !o.includes(`${path.sep}node_modules`) && !o.includes(`${path.sep}test${path.sep}`) });
    fs.appendFileSync(path.join(front, 'pages', 'dashboard.html'), '<button onclick=alert(7)>ok</button>');
    gerarRelease({ saida: d, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z'), frontend: front });
    assert.throws(() => S.gerarSelo({ dir: d, commit: COMMIT, rotulo: ROTULO }));
  });
});

describe('CSP-01 — destino real do selo', () => {
  test('pai simbólico que resolve dentro da release é recusado antes da gravação', () => {
    const atalho = path.join(tmp, 'atalho-release');
    fs.symlinkSync(release, atalho, 'dir');
    const destino = path.join(atalho, 'selo-csp.json');
    assert.throws(() => S.gravarSelo({ dir: release, saida: destino, selo }));
    assert.equal(fs.existsSync(path.join(release, 'selo-csp.json')), false);
    conferirRelease({ dir: release, ...identidade });
  });
});
