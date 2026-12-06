'use strict';
// P1.2: corte explícito (estado do operador, não horário): depois de ativado, pedido frontend v1/v2 é RECUSADO sem mutação,
// com recibo do próprio protocolo; o corte fica durável no estado e não volta por edição da configuração.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const raiz = path.resolve(__dirname, '../../../..');
const modulo = rel => require(path.join(raiz, rel));
const ancora = modulo('deploy/hml/instalador/ancora');
const N = modulo('deploy/hml/instalador/nucleo');
const I = modulo('deploy/hml/instalador/instalar-release');
const V = modulo('deploy/hml/verificacao/verificar-publicacao');
const P = modulo('deploy/hml/cd/protocolo');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const originais = { ancora: ancora.criarAncora, instalar: I.instalar, reverter: I.reverter, identificar: I.identificar, contexto: N.abrirContexto, meta: N.lerMeta, verificar: V.verificarPublicacao, env: process.env.NODE_ENV };
process.env.NODE_ENV = 'test';
let atual;
ancora.criarAncora = op => originais.ancora(process.platform === 'linux' ? op : { ...op, modo: 'caminho', semGarantiaDeCorrida: true });
I.identificar = async ({ componente }) => ({ ...atual.estado[componente] });
I.instalar = async ({ componente, release }) => {
  atual.chamadas.push(`instalar:${componente}`);
  const r = JSON.parse(fs.readFileSync(path.join(release, 'release.json')));
  atual.estado[componente] = { ...atual.baseline, rotulo: r.rotulo, commit: r.commit, anterior: atual.baseline.rotulo };
};
I.reverter = async ({ componente }) => { atual.chamadas.push(`reverter:${componente}`); atual.estado[componente] = { ...atual.baseline }; };
N.abrirContexto = (A, comp) => ({ comp });
N.lerMeta = ctx => ({ ...atual.estado[ctx.comp.nome], manifesto: { 'index.html': hash('sintético') }, manifestoSha256: hash('manifesto') });
V.verificarPublicacao = async () => ({ ok: true });
const agente = modulo('deploy/hml/cd/agente');
after(() => {
  ancora.criarAncora = originais.ancora;
  Object.assign(I, { instalar: originais.instalar, reverter: originais.reverter, identificar: originais.identificar });
  Object.assign(N, { abrirContexto: originais.contexto, lerMeta: originais.meta });
  V.verificarPublicacao = originais.verificar;
  if (originais.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originais.env;
});
let sequencia = 700;
function fixture(t, { estadoDir, versao = 1, corte } = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hml-p1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (!estadoDir) { estadoDir = path.join(dir, 'estado'); fs.mkdirSync(estadoDir, { mode: 0o700 }); }
  const commit = 'a'.repeat(40), rotulo = 'hml-20261107T120000-aaaaaaa';
  const release = { commit, rotulo, atual: true, geradoEm: new Date().toISOString() };
  const origem = path.join(dir, 'release'); fs.mkdirSync(origem);
  for (const c of ['portal', 'painel']) {
    fs.mkdirSync(path.join(origem, c));
    fs.writeFileSync(path.join(origem, c, 'index.html'), c);
    const m = `${hash(c)}  index.html\n`;
    fs.writeFileSync(path.join(origem, `manifesto-${c}.sha256`), m);
    release[c] = { arquivos: 1, manifestoSha256: hash(m) };
  }
  fs.writeFileSync(path.join(origem, 'release.json'), JSON.stringify(release));
  const releaseSha256 = hash(fs.readFileSync(path.join(origem, 'release.json')));
  const blob = P.empacotar(origem, { commit, rotulo, releaseSha256 });
  const id = `${++sequencia}-1`, agora = Date.now();
  const corpo = { repositorio: P.REPO, id, commit, rotulo, releaseSha256, blobSha256: hash(blob), permitirAnterior: false, criadoEm: new Date(agora).toISOString(), expiraEm: new Date(agora + 480000).toISOString() };
  const pedido = versao === 2 ? { versao: 2, escopo: 'frontend', ...corpo } : { versao: 1, ...corpo };
  const objetos = new Map([[`hml/pedidos/${id}.json`, Buffer.from(JSON.stringify(pedido))], [`hml/blobs/${id}.json`, blob]]);
  const baseline = { instalado: true, integro: true, consistente: true, garantiaContraCorrida: true, commit: 'b'.repeat(40), rotulo: 'hml-20261106T120000-bbbbbbb', anterior: null };
  const cfg = { estadoDir, instalador: { raizesPersistentes: [], componentes: { portal: { tipo: 'estatico', nome: 'portal', base: path.join(dir, 'portal') }, painel: { tipo: 'estatico', nome: 'painel', base: path.join(dir, 'painel') } } },
    urls: { portal: 'https://portal.example.test', painel: 'https://painel.example.test' }, ...(corte === undefined ? {} : { csp: { corteV3: corte } }) };
  const f = { cfg, id, pedido, objetos, baseline, chamadas: [], estado: { portal: { ...baseline }, painel: { ...baseline } } };
  f.s3 = { get: async k => objetos.get(k) || null, put: async (k, b) => { objetos.set(k, b); } };
  f.processar = () => { atual = f; return agente.processar({ cfg, id, s3: f.s3 }); };
  f.recibo = () => JSON.parse(objetos.get(`hml/recibos/${id}.json`));
  f.trava = () => fs.existsSync(path.join(estadoDir, '.trava-cd'));
  f.marcador = path.join(estadoDir, 'corte-v3.json');
  return f;
}

// Correção bloqueante 6 (Codex): o agente definitivo recusa SEMPRE novos pedidos frontend v1/v2, sem configuração,
// sem marcador e sem depender de horário; a recuperação de releases legadas não passa por aqui.
const recusadoSemMutacao = (f, r) => {
  assert.equal(r.estado, 'RECUSADO'); assert.equal(r.motivo, 'PROTOCOLO_LEGADO_APOS_CORTE'); assert.equal(r.mutacao, 'NENHUMA');
  assert.deepEqual(f.chamadas, []);
  assert.equal(f.trava(), false);
  assert.equal(fs.existsSync(f.marcador), false, 'não depende de marcador');
};

test('nova instalação, sem configuração de corte nem marcador: v1 recusado sem mutação, recibo v1 sem escopo', async t => {
  const f = fixture(t);
  recusadoSemMutacao(f, await f.processar());
  assert.equal(f.recibo().escopo, undefined);
  assert.throws(() => P.validarRecibo(f.recibo(), f.pedido), (e) => e.codigo === 'DEPLOY_NAO_APROVADO', 'recibo bem formado para v1, apenas não aprovado');
});

test('v2 frontend recusado com recibo que repete o escopo', async t => {
  const f = fixture(t, { versao: 2 });
  recusadoSemMutacao(f, await f.processar());
  assert.equal(f.recibo().escopo, 'frontend');
  assert.throws(() => P.validarRecibo(f.recibo(), f.pedido), (e) => e.codigo === 'DEPLOY_NAO_APROVADO');
});

test('nenhum valor de configuração reabre v1/v2 (desativado, ausente, inválido, outro estadoDir)', async t => {
  for (const corte of ['DESATIVADO', 'sim', '', false, null]) {
    const f = fixture(t, { corte });
    recusadoSemMutacao(f, await f.processar());
  }
});

test('o agente continua sem conhecer escopo nem backend', () => {
  const fonte = fs.readFileSync(path.join(raiz, 'deploy/hml/cd/agente.js'), 'utf8');
  assert.doesNotMatch(fonte, /hml-backend|escopo|ESCOPOS|'backend'/);
});
