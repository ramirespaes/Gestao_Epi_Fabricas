'use strict';
// P4 — permissões das gerações do Nginx. O lançador roda o executor com umask 077; a geração precisa de modos explícitos
// para o worker do Nginx (sem root) ler o versao.json servido por alias: diretórios 0755, versao.json 0644 e as
// configurações (lidas só pelo master root) 0600. Gerações existentes com modos diferentes são recusadas, sem reparo.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const AT = require(path.join(RAIZ, 'deploy/hml/nginx/ativacao-csp'));
const EX = require(path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado'));
const { releaseV3 } = require('./apoio-v3');
const apoio = require('./apoio-executor-p4');

const BASES = { portal: '/var/www/safework/hml/portal-base', painel: '/var/www/safework/hml/painel-base' };
const PUBLICOS = ['painel/versao.json', 'portal/versao.json'];
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const recusaSync = (fn, codigo) => assert.throws(fn, (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
const recusa = async (p, codigo) => assert.rejects(p, (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
let base; let selo;
before(() => { base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p4perm-')); selo = JSON.parse(releaseV3().selo); });
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

// `geracoes` como na instalação: 0755 (o Nginx atravessa até o versao.json).
const novaGeracoes = () => { const g = fs.mkdtempSync(path.join(base, 'geracoes-')); fs.chmodSync(g, 0o755); return g; };
const preparar = (geracoes) => AT.prepararGeracao({ selo, bases: BASES, geracoes, valores: apoio.VALORES });
const comUmask = (m, fn) => { const antigo = process.umask(m); try { return fn(); } finally { process.umask(antigo); } };
const modo = (p) => fs.statSync(p).mode & 0o777;
// Modo de cada entrada da geração: { 'portal': 0o755, 'portal/versao.json': 0o644, 'portal.conf': 0o600, ... }.
function modos(dir, rel = '') {
  const r = {};
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const n = rel ? `${rel}/${e.name}` : e.name;
    r[n] = modo(path.join(dir, n));
    if (e.isDirectory()) Object.assign(r, modos(dir, n));
  }
  return r;
}
const esperado = (g) => {
  const r = {};
  for (const n of Object.keys(modos(g.dir))) r[n] = fs.statSync(path.join(g.dir, n)).isDirectory() ? 0o755 : (PUBLICOS.includes(n) ? 0o644 : 0o600);
  return r;
};

describe('permissões da geração sob umask 077', () => {
  test('diretórios 0755, versao.json 0644 e configurações 0600, com o dono de geracoes', () => {
    const geracoes = novaGeracoes();
    const g = comUmask(0o077, () => preparar(geracoes));
    assert.equal(modo(g.dir), 0o755);
    assert.deepEqual(modos(g.dir), esperado(g));
    for (const n of PUBLICOS) assert.equal(modos(g.dir)[n], 0o644, n);
    assert.ok(Object.keys(modos(g.dir)).filter((n) => n.endsWith('.conf')).every((n) => modos(g.dir)[n] === 0o600));
    const dono = fs.statSync(geracoes).uid;
    assert.ok(Object.keys(modos(g.dir)).every((n) => fs.statSync(path.join(g.dir, n)).uid === dono));
  });

  test('os modos já estão corretos antes de a geração ser disponibilizada (rename)', () => {
    const geracoes = novaGeracoes();
    const orig = fs.renameSync; let visto = null;
    fs.renameSync = (de, para) => { if (String(para).startsWith(geracoes)) visto = { raiz: modo(de), arvore: modos(de) }; return orig(de, para); };
    let g;
    try { g = comUmask(0o077, () => preparar(geracoes)); } finally { fs.renameSync = orig; }
    assert.ok(visto, 'a geração é publicada por rename');
    assert.equal(visto.raiz, 0o755);
    assert.deepEqual(visto.arvore, esperado(g));
  });

  test('manifesto e arquivos gravados idênticos ao conteúdo renderizado do selo (integridade preservada)', () => {
    const opcoes = { selo, bases: BASES, geracoes: novaGeracoes(), valores: apoio.VALORES };
    const { arquivos } = AT.conteudoDaGeracao(opcoes);
    const g = comUmask(0o077, () => AT.prepararGeracao(opcoes));
    assert.deepEqual(Object.keys(g.manifesto).sort(), Object.keys(arquivos).sort());
    for (const [n, texto] of Object.entries(arquivos)) {
      assert.equal(g.manifesto[n], sha256(texto), n);
      assert.equal(sha256(fs.readFileSync(path.join(g.dir, n))), sha256(texto), n);
    }
    AT.conferirGeracao({ dir: g.dir, manifesto: g.manifesto });
  });
});

describe('gerações reutilizadas e conferidas', () => {
  test('reutilizada com os modos corretos: aceita', () => {
    const geracoes = novaGeracoes();
    comUmask(0o077, () => preparar(geracoes));
    assert.equal(comUmask(0o077, () => preparar(geracoes)).reutilizada, true);
  });

  for (const [alvo, m, titulo] of [['portal', 0o700, 'diretório 0700'], ['portal/versao.json', 0o600, 'versao.json 0600'], ['portal.conf', 0o644, 'configuração ampliada para 0644'], ['', 0o700, 'raiz da geração 0700']]) {
    test(`reutilizada com ${titulo}: recusa GERACAO_PERMISSOES_INVALIDAS, sem reparar`, () => {
      const geracoes = novaGeracoes();
      const g = comUmask(0o077, () => preparar(geracoes));
      fs.chmodSync(path.join(g.dir, alvo), m);
      try {
        recusaSync(() => preparar(geracoes), 'GERACAO_PERMISSOES_INVALIDAS');
        recusaSync(() => AT.conferirGeracao({ dir: g.dir, manifesto: g.manifesto }), 'GERACAO_PERMISSOES_INVALIDAS');
        assert.equal(modo(path.join(g.dir, alvo)), m, 'nenhum reparo automático');
      } finally { fs.chmodSync(g.dir, 0o755); }
    });
  }

  test('geracoes sem travessia para o Nginx (0700): recusa GERACAO_INACESSIVEL_AO_NGINX sem gravar', () => {
    const geracoes = fs.mkdtempSync(path.join(base, 'geracoes-fechado-'));
    fs.chmodSync(geracoes, 0o700);
    recusaSync(() => preparar(geracoes), 'GERACAO_INACESSIVEL_AO_NGINX');
    assert.deepEqual(fs.readdirSync(geracoes), []);
  });

  test('geracoes gravável por grupo ou outros: recusa', () => {
    const geracoes = novaGeracoes();
    fs.chmodSync(geracoes, 0o777);
    recusaSync(() => preparar(geracoes), 'GERACAO_INACESSIVEL_AO_NGINX');
  });
});

describe('cadeia de diretórios até a raiz, conferida pela configuração do executor (lerConfig)', () => {
  const ancestrais = (p) => { const r = []; for (let d = path.dirname(p); ; d = path.dirname(d)) { r.push(d); if (path.dirname(d) === d) break; } return r; };
  const ler = (a) => EX.lerConfig(a.arquivo, { uid: process.getuid() });

  test('cadeia atravessável por qualquer usuário até a raiz: aceita', async () => {
    const a = await apoio.preparado(base);
    assert.ok([a.cfg.geracoes, ...ancestrais(a.cfg.geracoes)].every((d) => (modo(d) & 0o111) === 0o111), 'pré-condição do fixture');
    assert.equal(ancestrais(a.cfg.geracoes).at(-1), '/');
    assert.equal(ler(a).geracoes, a.cfg.geracoes);
  });

  test('travessia não exige leitura: ancestral 0711 é aceito', async () => {
    const a = await apoio.preparado(base);
    const pai = path.dirname(a.cfg.geracoes);
    fs.chmodSync(pai, 0o711);
    try { assert.equal(ler(a).geracoes, a.cfg.geracoes); } finally { fs.chmodSync(pai, 0o755); }
  });

  for (const [nivel, m] of [[1, 0o700], [1, 0o750], [1, 0o705], [3, 0o700]]) {
    test(`ancestral a ${nivel} nível(is) de geracoes com ${m.toString(8)}: recusa antes de qualquer mutação, sem alterar o modo`, async () => {
      const a = await apoio.preparado(base);
      const alvo = ancestrais(a.cfg.geracoes)[nivel - 1];
      fs.chmodSync(alvo, m);
      try {
        recusaSync(() => ler(a), 'GERACAO_INACESSIVEL_AO_NGINX');
        assert.equal(modo(alvo), m, 'nenhuma alteração automática');
      } finally { fs.chmodSync(alvo, 0o755); }
      assert.equal(a.ativa(), a.legado);
      assert.equal(fs.existsSync(a.trava), false);
    });
  }

  test('geracoes sem travessia para todos (0750): recusa', async () => {
    const a = await apoio.preparado(base);
    fs.chmodSync(a.cfg.geracoes, 0o750);
    try { recusaSync(() => ler(a), 'GERACAO_INACESSIVEL_AO_NGINX'); } finally { fs.chmodSync(a.cfg.geracoes, 0o755); }
  });

  test('link simbólico na cadeia continua recusado pelo controle existente', async () => {
    const a = await apoio.preparado(base);
    const atalho = path.join(path.dirname(path.dirname(a.cfg.geracoes)), 'atalho');
    fs.symlinkSync(path.dirname(a.cfg.geracoes), atalho);
    const cfg = JSON.parse(fs.readFileSync(a.arquivo, 'utf8'));
    fs.writeFileSync(a.arquivo, JSON.stringify({ ...cfg, geracoes: path.join(atalho, 'geracoes') }));
    recusaSync(() => ler(a), 'CONFIG_NAO_PRIVILEGIADA');
  });
});

describe('executor real sob umask 077 (arquivos sensíveis, barreira e recuperação)', () => {
  test('preparar e ativar: geração legível, custódia, registros, manifesto, trava e marcador continuam restritos', async () => {
    const antigo = process.umask(0o077);
    try {
      const a = await apoio.preparado(base, {}, { comando: (bin, args, op, amb) => {
        if (args[0] !== 'reload' || amb.recargas() < 2) return null;
        amb.nginx.aoRecarregar(); amb.nginx.avancar(op.timeout); return apoio.SEM_RESPOSTA;
      } });
      const g = path.join(a.cfg.geracoes, path.basename(a.nova));
      assert.equal(modo(g), 0o755);
      for (const n of PUBLICOS) assert.equal(modo(path.join(g, n)), 0o644, n);
      assert.equal(modo(path.join(a.cfg.custodia, '900-1')), 0o700);
      assert.equal(modo(path.join(a.cfg.registros, '900-1.json')), 0o600);
      for (const m of fs.readdirSync(a.cfg.manifestos)) assert.equal(modo(path.join(a.cfg.manifestos, m)), 0o600, m);
      assert.equal((await a.ativar()).ativa, a.nova, 'barreira confirmada');
      assert.equal(modo(path.join(a.cfg.registros, '900-1.anterior.json')), 0o600);
      await recusa(a.restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA');
      assert.equal(modo(a.marcador), 0o600, 'marcador de estado incerto');
      await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO_PENDENTE');
    } finally { process.umask(antigo); }
  });
});
