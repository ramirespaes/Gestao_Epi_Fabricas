'use strict';
// P1.1 publicador v3 e P1.2 recibo v2 com escopo. O executor privilegiado (P1.3) passou a ser coberto por
// p1-correcoes.test.js depois das correções bloqueantes do Codex (autorização pelo S3, custódia root, lançador).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const P = require(path.join(RAIZ, 'deploy/hml/cd/protocolo'));
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));
const PUB = () => require(path.join(RAIZ, 'deploy/hml/cd/publicar'));

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const COMMIT = '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84';
const ROTULO = 'hml-20261206T120000-972bce7';
let base; let release; let selo; let releaseSha256; let outraRelease; let seloOutra;
const recusa = async (p, codigo) => assert.rejects(Promise.resolve().then(p), (e) => { assert.equal(e.codigo, codigo, e.message); return true; });

before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'p1-'));
  release = path.join(base, 'release');
  gerarRelease({ saida: release, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-06T12:00:00Z') });
  selo = S.gerarSelo({ dir: release, commit: COMMIT, rotulo: ROTULO });
  releaseSha256 = sha(fs.readFileSync(path.join(release, 'release.json')));
  outraRelease = path.join(base, 'outra');
  gerarRelease({ saida: outraRelease, commit: 'a'.repeat(40), rotulo: 'hml-20261201T120000-aaaaaaa', atual: true, agora: Date.parse('2026-12-01T12:00:00Z') });
  seloOutra = S.gerarSelo({ dir: outraRelease, commit: 'a'.repeat(40), rotulo: 'hml-20261201T120000-aaaaaaa' });
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('P1.1 — publicador v3', () => {
  function s3() {
    const objetos = new Map();
    return { objetos, put: async (k, b) => { objetos.set(k, b); },
      get: async (k) => {
        if (!k.includes('/recibos/')) return objetos.get(k) || null;
        const pedido = JSON.parse(objetos.get(k.replace('/recibos/', '/pedidos/')));
        return Buffer.from(JSON.stringify(P.reciboDe(pedido, { estado: 'SUCESSO', verificado: true })));
      } };
  }
  const base1 = (extra) => ({ dir: release, commit: COMMIT, rotulo: ROTULO, releaseSha256, id: '900-1', esperar: async () => {}, ...extra });

  test('frontend com selo conferido: pedido v3 vinculado ao selo e à release, selo dentro do blob', async () => {
    const armazem = s3();
    const recibo = await PUB().publicar(base1({ s3: armazem, selo, seloSha256: sha(selo) }));
    const pedido = JSON.parse(armazem.objetos.get('hml/pedidos/900-1.json'));
    assert.equal(pedido.versao, 3); assert.equal(pedido.escopo, 'frontend'); assert.equal(pedido.seloCspSha256, sha(selo));
    assert.equal(pedido.releaseSha256, releaseSha256);
    const blob = armazem.objetos.get('hml/blobs/900-1.json');
    assert.equal(pedido.blobSha256, sha(blob));
    assert.ok(JSON.parse(blob).some(([nome, b64]) => nome === P.SELO_ARQUIVO && Buffer.from(b64, 'base64').equals(selo)));
    assert.equal(recibo.seloCspSha256, sha(selo));
  });

  test('frontend sem selo, com hash divergente, adulterado ou de outra release: recusa antes de qualquer envio', async () => {
    for (const [extra, codigo] of [
      [{}, 'SELO_AUSENTE'],
      [{ selo }, 'SELO_AUSENTE'],
      [{ selo, seloSha256: 'e'.repeat(64) }, 'SELO_DIVERGENTE'],
      [{ selo: Buffer.concat([selo, Buffer.from(' ')]), seloSha256: sha(Buffer.concat([selo, Buffer.from(' ')])) }, 'SELO_DIVERGENTE'],
      [{ selo: seloOutra, seloSha256: sha(seloOutra) }, 'IDENTIDADE_INVALIDA'],
    ]) {
      const armazem = s3();
      await recusa(() => PUB().publicar(base1({ s3: armazem, ...extra })), codigo);
      assert.equal(armazem.objetos.size, 0, `nenhum envio (${codigo})`);
    }
  });

  test('backend continua v2, sem selo', async () => {
    const pub = PUB();
    assert.equal(typeof pub.publicar, 'function');
    const fonte = fs.readFileSync(path.join(RAIZ, 'deploy/hml/cd/publicar.js'), 'utf8');
    assert.match(fonte, /versao: 2, escopo/);
  });
});

describe('P1.2 — recibos compatíveis com cada protocolo', () => {
  const corpo = { repositorio: P.REPO, id: '1-1', commit: COMMIT, rotulo: ROTULO, releaseSha256: 'b'.repeat(64), blobSha256: 'c'.repeat(64), permitirAnterior: false };
  test('v1 sem escopo, v2 com escopo e v3 com escopo e selo; todos aceitos pelo validarRecibo', () => {
    const r1 = P.reciboDe({ versao: 1, ...corpo }, { estado: 'SUCESSO', verificado: true });
    assert.equal(r1.escopo, undefined);
    P.validarRecibo(r1, { versao: 1, ...corpo });
    const p2 = { versao: 2, escopo: 'frontend', ...corpo };
    const r2 = P.reciboDe(p2, { estado: 'SUCESSO', verificado: true });
    assert.equal(r2.escopo, 'frontend');
    P.validarRecibo(r2, p2);
    const p3 = { versao: 3, escopo: 'frontend', seloCspSha256: 'd'.repeat(64), ...corpo };
    P.validarRecibo(P.reciboDe(p3, { estado: 'SUCESSO', verificado: true }), p3);
  });
});
