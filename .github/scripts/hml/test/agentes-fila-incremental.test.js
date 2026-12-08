'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const raiz = path.resolve(__dirname, '../../../..');
const ancora = require(path.join(raiz, 'deploy/hml/instalador/ancora'));
const original = ancora.criarAncora;
const ambiente = process.env.NODE_ENV;
process.env.NODE_ENV = 'test';
ancora.criarAncora = op => original(process.platform === 'linux' ? op : { ...op, modo: 'caminho', semGarantiaDeCorrida: true });
const frontend = require(path.join(raiz, 'deploy/hml/cd/agente'));
const backend = require(path.join(raiz, 'deploy/hml/cd/agente-backend'));
const { abrirCache } = require(path.join(raiz, 'deploy/hml/cd/cache-recibos'));
const { criarS3 } = require(path.join(raiz, 'deploy/hml/cd/s3'));
after(() => {
  ancora.criarAncora = original;
  if (ambiente === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = ambiente;
});

function fixture(t, prefixo) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hml-fila-inc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const estadoDir = path.join(dir, 'estado');
  fs.mkdirSync(estadoDir, { mode: 0o700 });
  const ids = ['123-1', '124-1'];
  const objetos = new Map(ids.map(id => [`${prefixo}/recibos/${id}.json`, Buffer.from(JSON.stringify({ id, ...(prefixo === 'hml-backend' ? { escopo: 'backend' } : {}), estado: 'SUCESSO' }))]));
  const metadados = new Map([...objetos].map(([k, b]) => [k, { versionId: 'versao-1', etag: '"inicial"', tamanho: b.length, modificado: '2026-12-08T12:00:00Z' }]));
  const chamadas = [];
  const s3 = { get: async k => { chamadas.push(k); return objetos.get(k) ?? null; }, getReciboAtual: async k => { chamadas.push(k); return objetos.has(k) ? { bytes: objetos.get(k), versionId: metadados.get(k)?.versionId } : null; } };
  return { dir, cfg: { estadoDir }, ids, objetos, metadados, chamadas, s3, cache: path.join(estadoDir, 'recibos-validados.json') };
}

async function medirChamadas(t, agente, prefixo) {
  const f = fixture(t, prefixo);
  const ids = Array.from({ length: 12 }, (_, i) => `${123 + i}-1`);
  const exe = path.join(f.dir, 'aws-falso');
  const recibos = Object.fromEntries(ids.map(id => {
    const bytes = JSON.stringify({ id, ...(prefixo === 'hml-backend' ? { escopo: 'backend' } : {}), estado: 'SUCESSO' });
    return [`${prefixo}/recibos/${id}.json`, bytes];
  }));
  fs.writeFileSync(path.join(f.dir, 'objetos.json'), JSON.stringify(recibos));
  fs.writeFileSync(exe, `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2), base = process.argv[1];
const objetos = JSON.parse(fs.readFileSync(base.replace(/aws-falso$/, 'objetos.json')));
fs.appendFileSync(base + '.log', JSON.stringify(a) + '\\n');
if (a[0] === 'sts') console.log(JSON.stringify({Account:'111111111111'}));
else if (a[1] === 'list-objects-v2') {
  const prefixo = a[a.indexOf('--prefix') + 1];
  const chaves = prefixo.endsWith('/pedidos/') ? Object.keys(objetos).map(k => k.replace('/recibos/', '/pedidos/')) : Object.keys(objetos).filter(k => k.startsWith(prefixo));
  console.log(JSON.stringify({IsTruncated:false,KeyCount:chaves.length,Contents:chaves.map(k => ({Key:k,LastModified:'2026-12-08T12:00:00Z',ETag:'"synthetic"',Size:Buffer.byteLength(objetos[k.replace('/pedidos/','/recibos/')])}))}));
} else if (a[1] === 'list-object-versions') {
  console.log(JSON.stringify({IsTruncated:false,Versions:Object.keys(objetos).map(k => ({Key:k,VersionId:'versao-1',IsLatest:true,LastModified:'2026-12-08T12:00:00Z',ETag:'"synthetic"',Size:Buffer.byteLength(objetos[k])}))}));
} else if (a[1] === 'get-object') {
  const key = a[a.indexOf('--key') + 1];
  fs.writeFileSync(a[a.indexOf('--expected-bucket-owner') + 2], objetos[key]);
  console.log(JSON.stringify({VersionId:'versao-1'}));
} else console.log('{}');
`, { mode: 0o700 });
  const antes = Object.fromEntries(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'].map(k => [k, process.env[k]]));
  t.after(() => { for (const [k, v] of Object.entries(antes)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  for (const k of Object.keys(antes)) process.env[k] = 'sintetico';
  const ciclo = async () => {
    const s3 = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', prefixo, executavel: exe });
    return agente.processarFila({ cfg: f.cfg, ids: s3.listarPedidos(), recibos: s3.listarRecibos(), s3 });
  };
  const legado = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', prefixo, executavel: exe });
  assert.deepEqual(await agente.processarFila({ cfg: f.cfg, ids: legado.listarPedidos(), s3: legado }), { ok: true });
  const chamadas = () => fs.readFileSync(`${exe}.log`, 'utf8').trim().split('\n').length;
  assert.equal(chamadas(), 26);
  assert.deepEqual(await ciclo(), { ok: true });
  const primeiro = chamadas();
  assert.equal(primeiro - 26, 15);
  assert.deepEqual(await ciclo(), { ok: true });
  const segundo = chamadas() - primeiro;
  assert.equal(segundo, 3);
}
for (const [nome, agente, prefixo] of [['frontend', frontend, 'hml'], ['backend', backend, 'hml-backend']]) {
  test(`${nome}: delete marker remove cache e reabre recuperação existente`, async t => {
    const f = fixture(t, prefixo);
    const ciclo = () => agente.processarFila({ cfg: f.cfg, ids: f.ids, s3: f.s3, recibos: f.metadados });
    await ciclo();
    const k = `${prefixo}/recibos/${f.ids[0]}.json`;
    f.metadados.set(k, { versionId: 'marcador-1', excluido: true });
    const A = ancora.criarAncora({ exigirDurabilidade: true });
    try {
      const base = A.abrirBase(f.cfg.estadoDir);
      const cache = abrirCache({ A, base, recibos: f.metadados, prefixo, s3: f.s3 });
      assert.equal(await cache.verificar(f.ids[0], () => { throw Error('não deve validar'); }), false);
      cache.salvar();
    } finally { A.fecharTudo(); }
    assert.equal(JSON.parse(fs.readFileSync(f.cache, 'utf8')).entradas[f.ids[0]], undefined);
  });
  test(`${nome}: troca de VersionId com ETag, tamanho e data iguais recusa recibo`, async t => {
    const f = fixture(t, prefixo);
    const ciclo = () => agente.processarFila({ cfg: f.cfg, ids: f.ids, s3: f.s3, recibos: f.metadados });
    assert.deepEqual(await ciclo(), { ok: true });
    const k = `${prefixo}/recibos/${f.ids[0]}.json`;
    f.metadados.set(k, { ...f.metadados.get(k), versionId: 'versao-2' });
    await assert.rejects(ciclo(), e => e.codigo === 'RECIBO_DIVERGENTE');
  });
  test(`${nome}: versão recebida diferente da listada interrompe a fila`, async t => {
    const f = fixture(t, prefixo);
    const k = `${prefixo}/recibos/${f.ids[0]}.json`;
    f.s3.getReciboAtual = async key => ({ bytes: f.objetos.get(key), versionId: key === k ? 'versao-2' : 'versao-1' });
    await assert.rejects(agente.processarFila({ cfg: f.cfg, ids: f.ids, s3: f.s3, recibos: f.metadados }), e => e.codigo === 'RECIBO_DIVERGENTE');
  });
  test(`${nome}: 12 recibos históricos reduzem chamadas CLI de 26 para 3 por ciclo`, t => medirChamadas(t, agente, prefixo));
}

test('recibo crítico só usa cache se resolução remota e estado local seguem iguais', async t => {
  const f = fixture(t, 'hml-backend');
  const id = f.ids[0], key = `hml-backend/recibos/${id}.json`;
  const resolucao = `hml-backend/recibos/${id}.resolucao.json`;
  f.objetos.set(resolucao, Buffer.from('{}'));
  f.metadados.set(resolucao, { versionId: 'versao-1', etag: '"resolucao"', tamanho: 10, modificado: '2026-12-08T12:00:00Z' });
  let local = crypto.createHash('sha256').update('local-a').digest('hex'), conferencias = 0;
  const validar = async () => { conferencias += 1; return { estado: 'CRITICO', sha256Resolucao: 'a'.repeat(64) }; };
  const ciclo = async () => {
    const A = ancora.criarAncora({ exigirDurabilidade: true });
    try {
      const base = A.abrirBase(f.cfg.estadoDir);
      const cache = abrirCache({ A, base, recibos: f.metadados, prefixo: 'hml-backend', s3: f.s3 });
      assert.equal(await cache.verificar(id, validar, () => local), true);
      cache.salvar();
    } finally { A.fecharTudo(); }
  };
  await ciclo();
  await ciclo();
  assert.equal(conferencias, 1);
  local = crypto.createHash('sha256').update('local-b').digest('hex');
  await ciclo();
  assert.equal(conferencias, 2);
  f.metadados.set(resolucao, { versionId: 'versao-2', etag: '"outra"', tamanho: 10, modificado: '2026-12-08T12:01:00Z' });
  await assert.rejects(ciclo(), e => e.codigo === 'RECIBO_DIVERGENTE');
  assert.equal(conferencias, 3);
  f.metadados.delete(key);
  const A = ancora.criarAncora({ exigirDurabilidade: true });
  try {
    const base = A.abrirBase(f.cfg.estadoDir);
    const cache = abrirCache({ A, base, recibos: f.metadados, prefixo: 'hml-backend', s3: f.s3 });
    assert.equal(await cache.verificar(id, validar, () => local), false);
  } finally { A.fecharTudo(); }
});

test('cache com dono divergente é ignorado e o recibo volta a ser lido', async t => {
  const f = fixture(t, 'hml');
  const id = f.ids[0];
  const ciclo = async donoDivergente => {
    const A = ancora.criarAncora({ exigirDurabilidade: true });
    try {
      if (donoDivergente) {
        const originalComArquivo = A.comArquivo;
        A.comArquivo = (base, nome, fn) => originalComArquivo(base, nome, arquivo => fn(arquivo && { ...arquivo, info: { ...arquivo.info, uid: arquivo.info.uid + 1 } }));
      }
      const base = A.abrirBase(f.cfg.estadoDir);
      const cache = abrirCache({ A, base, recibos: f.metadados, prefixo: 'hml', s3: f.s3 });
      assert.equal(await cache.verificar(id, () => 'SUCESSO'), true);
      cache.salvar();
    } finally { A.fecharTudo(); }
  };
  await ciclo(false);
  f.chamadas.length = 0;
  await ciclo(true);
  assert.deepEqual(f.chamadas, [`hml/recibos/${id}.json`]);
});

for (const [nome, agente, prefixo] of [['frontend', frontend, 'hml'], ['backend', backend, 'hml-backend']]) {
  test(`${nome}: valida recibos uma vez, pula leituras históricas e revalida quando mudam`, async t => {
    const f = fixture(t, prefixo);
    const ciclo = () => agente.processarFila({ cfg: f.cfg, ids: f.ids, s3: f.s3, recibos: f.metadados });
    assert.deepEqual(await ciclo(), { ok: true });
    assert.equal(f.chamadas.length, 2);
    assert.equal(fs.statSync(f.cache).mode & 0o777, 0o600);
    f.chamadas.length = 0;
    assert.deepEqual(await ciclo(), { ok: true });
    assert.equal(f.chamadas.length, 0);
    const k = `${prefixo}/recibos/${f.ids[0]}.json`;
    f.objetos.set(k, Buffer.from(JSON.stringify({ id: f.ids[0], ...(prefixo === 'hml-backend' ? { escopo: 'backend' } : {}), estado: 'CRITICO' })));
    f.metadados.set(k, { versionId: 'versao-2', etag: '"alterado"', tamanho: f.objetos.get(k).length, modificado: '2026-12-08T12:01:00Z' });
    await assert.rejects(ciclo(), e => e.codigo === 'RECIBO_INVALIDO_OU_CRITICO');
  });
  test(`${nome}: cache corrompido ou exposto força nova leitura`, async t => {
    const f = fixture(t, prefixo);
    const ciclo = () => agente.processarFila({ cfg: f.cfg, ids: f.ids, s3: f.s3, recibos: f.metadados });
    await ciclo();
    fs.writeFileSync(f.cache, '{inválido');
    f.chamadas.length = 0;
    await ciclo();
    assert.equal(f.chamadas.length, 2);
    fs.chmodSync(f.cache, 0o644);
    f.chamadas.length = 0;
    await ciclo();
    assert.equal(f.chamadas.length, 2);
    const sentinela = path.join(f.dir, 'sentinela');
    fs.writeFileSync(sentinela, 'preservar');
    fs.unlinkSync(f.cache);
    fs.symlinkSync(sentinela, f.cache);
    f.chamadas.length = 0;
    await ciclo();
    assert.equal(f.chamadas.length, 2);
    assert.equal(fs.readFileSync(sentinela, 'utf8'), 'preservar');
  });
  test(`${nome}: substituição por recibo ainda válido não é aceita silenciosamente`, async t => {
    const f = fixture(t, prefixo);
    const ciclo = () => agente.processarFila({ cfg: f.cfg, ids: f.ids, s3: f.s3, recibos: f.metadados });
    await ciclo();
    const k = `${prefixo}/recibos/${f.ids[0]}.json`;
    const anterior = JSON.parse(f.objetos.get(k).toString());
    f.objetos.set(k, Buffer.from(JSON.stringify({ ...anterior, alterado: true })));
    f.metadados.set(k, { versionId: 'versao-2', etag: '"outro"', tamanho: f.objetos.get(k).length, modificado: '2026-12-08T12:01:00Z' });
    await assert.rejects(ciclo(), e => e.codigo === 'RECIBO_DIVERGENTE');
  });
}
