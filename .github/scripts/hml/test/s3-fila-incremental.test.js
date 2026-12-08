'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarS3 } = require('../../../../deploy/hml/cd/s3');

const CRED = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'];
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hml-s3-fila-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'aws-falso');
  fs.writeFileSync(exe, `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2), base = process.argv[1];
const dados = JSON.parse(fs.readFileSync(base + '.json'));
fs.appendFileSync(base + '.log', JSON.stringify(a) + '\\n');
if (a[0] === 'sts') console.log(JSON.stringify({ Account: '111111111111' }));
else if (a[1] === 'list-object-versions') console.log(JSON.stringify(dados.pages ? dados.pages[a.includes('--key-marker') ? 1 : 0] : dados));
else if (a[1] === 'list-objects-v2') console.log(JSON.stringify(dados));
else if (a[1] === 'get-object') { fs.writeFileSync(a[a.indexOf('--expected-bucket-owner') + 2], dados.bytes || '{}'); console.log(JSON.stringify({VersionId: dados.getVersionId || 'versao-1'})); }
else console.log('{}');
`, { mode: 0o700 });
  const antes = Object.fromEntries(CRED.map(n => [n, process.env[n]]));
  t.after(() => { for (const n of CRED) if (antes[n] === undefined) delete process.env[n]; else process.env[n] = antes[n]; });
  for (const n of CRED) process.env[n] = 'sintetico';
  const dados = d => fs.writeFileSync(`${exe}.json`, JSON.stringify(d));
  const chamadas = () => fs.readFileSync(`${exe}.log`, 'utf8').trim().split('\n').map(JSON.parse);
  return { exe, dados, chamadas };
}
const objeto = (key, extra = {}) => ({ Key: key, VersionId: 'versao-1', IsLatest: true, ETag: '"abc"', Size: 20, LastModified: '2026-12-08T12:00:00Z', ...extra });

test('lista recibos de cada escopo em uma chamada, com metadados completos', t => {
  const f = fixture(t);
  f.dados({ IsTruncated: false, Versions: [objeto('hml-backend/recibos/123-1.json'), objeto('hml-backend/recibos/123-1.resolucao.json')] });
  const s3 = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', prefixo: 'hml-backend', executavel: f.exe });
  assert.equal(s3.listarRecibos().size, 2);
  const listas = f.chamadas().filter(a => a[1] === 'list-object-versions');
  assert.equal(listas.length, 1);
  assert.equal(listas[0][listas[0].indexOf('--prefix') + 1], 'hml-backend/recibos/');
  assert.ok(listas[0].includes('--no-paginate'));
});

test('listagem de recibos recusa truncamento, inconsistência e chaves fora do escopo', t => {
  const f = fixture(t);
  f.dados({ IsTruncated: false, Versions: [] });
  const s3 = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', executavel: f.exe });
  for (const d of [
    { IsTruncated: true, Versions: [objeto('hml/recibos/123-1.json')] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/../123-1.json')] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.json', { ETag: null })] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.json'), objeto('hml/recibos/123-1.json')] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.resolucao.json')] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.json', { LastModified: 'inválido' })] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.json', { IsLatest: false })] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.json')], DeleteMarkers: [{ Key: 'hml/recibos/123-1.json', VersionId: 'marcador-1', IsLatest: true }] },
  ]) {
    f.dados(d);
    assert.throws(() => s3.listarRecibos());
  }
});

test('pagina versões até o fim e distingue delete marker da versão antiga', t => {
  const f = fixture(t);
  f.dados({ pages: [
    { IsTruncated: true, NextKeyMarker: 'hml/recibos/123-1.json', NextVersionIdMarker: 'versao-antiga', Versions: [objeto('hml/recibos/123-1.json', { IsLatest: false, VersionId: 'versao-antiga' })] },
    { IsTruncated: false, Versions: [objeto('hml/recibos/123-1.json', { VersionId: 'versao-2' })], DeleteMarkers: [{ Key: 'hml/recibos/124-1.json', VersionId: 'marcador-1', IsLatest: true }] },
  ] });
  const s3 = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', executavel: f.exe });
  const recibos = s3.listarRecibos();
  assert.equal(recibos.get('hml/recibos/123-1.json').versionId, 'versao-2');
  assert.equal(recibos.get('hml/recibos/124-1.json').excluido, true);
  assert.equal(f.chamadas().filter(a => a[1] === 'list-object-versions').length, 2);
  const segunda = f.chamadas().find(a => a.includes('--key-marker'));
  assert.equal(segunda[segunda.indexOf('--version-id-marker') + 1], 'versao-antiga');
});

test('paginação incompleta ou repetida é recusada sem aceitar visão parcial', t => {
  const f = fixture(t);
  f.dados({ pages: [
    { IsTruncated: true, NextKeyMarker: 'hml/recibos/123-1.json', Versions: [objeto('hml/recibos/123-1.json')] },
    { IsTruncated: true, NextKeyMarker: 'hml/recibos/123-1.json', Versions: [objeto('hml/recibos/124-1.json')] },
  ] });
  const s3 = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', executavel: f.exe });
  assert.throws(() => s3.listarRecibos());
});

test('leitura do recibo retorna VersionId da versão atual sem listagem individual', t => {
  const f = fixture(t);
  f.dados({ IsTruncated: false, Versions: [], bytes: '{}', getVersionId: 'versao-2' });
  const s3 = criarS3({ bucket: 'hml-exemplo-teste', conta: '111111111111', regiao: 'us-east-1', executavel: f.exe });
  assert.equal(s3.getReciboAtual('hml/recibos/123-1.json').versionId, 'versao-2');
  assert.equal(f.chamadas().filter(a => a[1] === 'list-objects-v2').length, 0);
});
