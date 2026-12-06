'use strict';
// CSP-04: estado crítico bloqueia novas publicações de forma durável (além da trava) e a interrupção do agente
// (registro não terminal ou trava órfã) impede qualquer publicação. Arnês do processar-ciclo, sem rede nem Nginx.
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
const S = modulo('deploy/hml/csp/selo-csp');
const { gerarRelease } = modulo('.github/scripts/hml/gerar-release');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const originais = { ancora: ancora.criarAncora, instalar: I.instalar, reverter: I.reverter, identificar: I.identificar, contexto: N.abrirContexto, meta: N.lerMeta, verificar: V.verificarPublicacao, env: process.env.NODE_ENV };
process.env.NODE_ENV = 'test';
let atual;
ancora.criarAncora = op => originais.ancora(process.platform === 'linux' ? op : { ...op, modo: 'caminho', semGarantiaDeCorrida: true });
I.identificar = async ({ componente }) => ({ ...atual.estado[componente] });
I.instalar = async ({ componente, release }) => {
  atual.chamadas.push(`instalar:${componente}`);
  if (atual.falharInstalacao === componente) throw new Error('falha sintética');
  const r = JSON.parse(fs.readFileSync(path.join(release, 'release.json')));
  atual.estado[componente] = { ...atual.baseline, rotulo: r.rotulo, commit: r.commit, anterior: atual.baseline.rotulo };
};
I.reverter = async ({ componente }) => {
  atual.chamadas.push(`reverter:${componente}`);
  if (atual.falharRollback) throw new Error('recuperação recusada');
  atual.estado[componente] = { ...atual.baseline };
};
N.abrirContexto = (A, comp) => ({ comp });
// P1 (corte v3 permanente): pedidos v3 e cliente simulado do executor; a CSP só é habilitada onde o teste instala.
const apoio = require('./apoio-v3');
N.lerMeta = ctx => ({ ...atual.estado[ctx.comp.nome], manifesto: { 'index.html': hash('sintético') },
  manifestoSha256: atual.estado[ctx.comp.nome].rotulo === apoio.ROTULO ? apoio.releaseV3().manifestos[ctx.comp.nome] : hash('manifesto') });
V.verificarPublicacao = async () => ({ ok: true, politicasCsp: apoio.POLITICAS });
const CE = modulo('deploy/hml/nginx/cliente-executor');
CE.criarClienteExecutor = () => apoio.clienteSimulado(atual.nginx);
const agente = modulo('deploy/hml/cd/agente');
after(() => {
  ancora.criarAncora = originais.ancora;
  Object.assign(I, { instalar: originais.instalar, reverter: originais.reverter, identificar: originais.identificar });
  Object.assign(N, { abrirContexto: originais.contexto, lerMeta: originais.meta });
  V.verificarPublicacao = originais.verificar;
  if (originais.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originais.env;
});
let sequencia = 400;
function fixture(t, estadoDir, { csp = false } = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hml-csp04-'));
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
  const blob = apoio.releaseV3().blob;
  const id = `${++sequencia}-1`, agora = Date.now();
  const pedido = apoio.pedidoV3(id, agora);
  const objetos = new Map([[`hml/pedidos/${id}.json`, Buffer.from(JSON.stringify(pedido))], [`hml/blobs/${id}.json`, blob]]);
  const baseline = { instalado: true, integro: true, consistente: true, garantiaContraCorrida: true, commit: 'b'.repeat(40), rotulo: 'hml-20261106T120000-bbbbbbb', anterior: null };
  const cfg = { estadoDir, instalador: { raizesPersistentes: [], componentes: { portal: { tipo: 'estatico', nome: 'portal', base: path.join(dir, 'portal') }, painel: { tipo: 'estatico', nome: 'painel', base: path.join(dir, 'painel') } } }, urls: { portal: 'https://portal.example.test', painel: 'https://painel.example.test' }, ...(csp ? { csp: apoio.CSP_HABILITADA } : {}) };
  const f = { cfg, id, origem, objetos, pedido, baseline, chamadas: [], estado: { portal: { ...baseline }, painel: { ...baseline } }, nginx: apoio.nginxInicial() };
  f.s3 = { get: async k => objetos.get(k) || null, put: async (k, b) => { objetos.set(k, b); } };
  f.processar = () => { atual = f; return agente.processar({ cfg, id, s3: f.s3 }); };
  f.trava = () => fs.existsSync(path.join(estadoDir, '.trava-cd'));
  f.bloqueio = () => path.join(estadoDir, '.bloqueio-critico');
  return f;
}

test('CRITICO grava o bloqueio durável; sem a trava, a publicação seguinte ainda é recusada sem tocar no instalador', async t => {
  const f = fixture(t, undefined, { csp: true }); f.falharInstalacao = 'painel'; f.falharRollback = true;
  assert.equal((await f.processar()).estado, 'CRITICO');
  const bloqueio = JSON.parse(fs.readFileSync(f.bloqueio()));
  assert.equal(bloqueio.id, f.id); assert.equal(bloqueio.estado, 'CRITICO');
  fs.rmSync(path.join(f.cfg.estadoDir, '.trava-cd'), { recursive: true, force: true });
  const seguinte = fixture(t, f.cfg.estadoDir);
  await assert.rejects(seguinte.processar(), e => e.codigo === 'ESTADO_CRITICO_PENDENTE');
  assert.deepEqual(seguinte.chamadas, []);
  assert.ok(fs.existsSync(f.bloqueio()), 'o bloqueio só sai por resolução explícita');
});

test('recibo divergente grava bloqueio durável que impede nova publicação mesmo sem a trava', async t => {
  const f = fixture(t);
  const get = f.s3.get;
  f.s3.get = async k => k === `hml/recibos/${f.id}.json`
    ? Buffer.from(JSON.stringify({ id: f.id, estado: 'SUCESSO', verificado: true, divergente: true })) : get(k);
  await assert.rejects(f.processar(), e => e.codigo === 'RECIBO_DIVERGENTE');
  assert.equal(JSON.parse(fs.readFileSync(f.bloqueio())).motivo, 'RECIBO_DIVERGENTE');
  fs.rmSync(path.join(f.cfg.estadoDir, '.trava-cd'), { recursive: true, force: true });
  const seguinte = fixture(t, f.cfg.estadoDir);
  await assert.rejects(seguinte.processar(), e => e.codigo === 'ESTADO_CRITICO_PENDENTE');
  assert.deepEqual(seguinte.chamadas, []);
});

test('fila consulta o bloqueio local antes de aceitar recibo S3 existente', async t => {
  const f = fixture(t);
  fs.writeFileSync(f.bloqueio(), JSON.stringify({ fase: 'BLOQUEIO_CRITICO', id: f.id, estado: 'CRITICO', motivo: 'RECIBO_DIVERGENTE' }));
  const get = f.s3.get;
  f.s3.get = async k => k === `hml/recibos/${f.id}.json`
    ? Buffer.from(JSON.stringify({ id: f.id, estado: 'SUCESSO', verificado: true })) : get(k);
  await assert.rejects(agente.processarFila({ cfg: f.cfg, ids: [f.id], s3: f.s3 }), e => e.codigo === 'ESTADO_CRITICO_PENDENTE');
  assert.deepEqual(f.chamadas, []);
});

test('fila recusa registro local CRITICO mesmo quando o marcador e a trava estão ausentes', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.cfg.estadoDir, `${f.id}.json`), JSON.stringify({
    versao: 2, id: f.id, fase: 'TERMINAL', resultado: { estado: 'CRITICO', verificado: false, motivo: 'RECIBO_DIVERGENTE' },
  }));
  const get = f.s3.get;
  f.s3.get = async k => k === `hml/recibos/${f.id}.json`
    ? Buffer.from(JSON.stringify({ id: f.id, estado: 'SUCESSO', verificado: true })) : get(k);
  await assert.rejects(agente.processarFila({ cfg: f.cfg, ids: [f.id], s3: f.s3 }), e => e.codigo === 'ESTADO_CRITICO_PENDENTE');
  assert.deepEqual(f.chamadas, []);
});

test('pedido v3 selado persiste a identidade de protocolo antes de qualquer instalação', async t => {
  const f = fixture(t);
  fs.rmSync(f.origem, { recursive: true });
  gerarRelease({ saida: f.origem, commit: f.pedido.commit, rotulo: f.pedido.rotulo, atual: true, agora: Date.now() });
  const selo = S.gerarSelo({ dir: f.origem, commit: f.pedido.commit, rotulo: f.pedido.rotulo });
  const releaseSha256 = hash(fs.readFileSync(path.join(f.origem, 'release.json')));
  const blob = P.empacotarComSelo(f.origem, { commit: f.pedido.commit, rotulo: f.pedido.rotulo, releaseSha256 }, selo);
  const pedido = { ...f.pedido, versao: 3, escopo: 'frontend', seloCspSha256: hash(selo), releaseSha256, blobSha256: hash(blob) };
  f.objetos.set(`hml/pedidos/${f.id}.json`, Buffer.from(JSON.stringify(pedido)));
  f.objetos.set(`hml/blobs/${f.id}.json`, blob);
  assert.equal((await f.processar()).estado, 'RECUSADO', 'o executor real continua desabilitado');
  assert.deepEqual(f.chamadas, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.cfg.estadoDir, `protocolo-v3-${pedido.rotulo}.json`))), {
    versao: 3, commit: pedido.commit, rotulo: pedido.rotulo, seloCspSha256: pedido.seloCspSha256,
  });
});

test('FALHOU com recuperação comprovada não grava bloqueio', async t => {
  const f = fixture(t, undefined, { csp: true }); f.falharInstalacao = 'painel';
  assert.equal((await f.processar()).estado, 'FALHOU');
  assert.equal(fs.existsSync(f.bloqueio()), false);
  assert.equal(f.trava(), false);
});

test('interrupção durante a ativação ou recuperação: registro não terminal bloqueia o mesmo pedido', async t => {
  for (const fase of ['CSP_ATIVANDO', 'RECUPERANDO']) {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.cfg.estadoDir, `${f.id}.json`), JSON.stringify({ versao: 2, id: f.id, fase, pontoDeRetorno: {} }));
    await assert.rejects(f.processar(), e => e.codigo === 'OPERACAO_PENDENTE_OU_CRITICA');
    assert.deepEqual(f.chamadas, []);
    assert.equal(f.trava(), true, 'a trava permanece até a resolução');
  }
});

test('interrupção com trava órfã: nenhuma outra publicação começa', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.cfg.estadoDir, '.trava-cd'), '');
  await assert.rejects(f.processar());
  assert.deepEqual(f.chamadas, []);
});
