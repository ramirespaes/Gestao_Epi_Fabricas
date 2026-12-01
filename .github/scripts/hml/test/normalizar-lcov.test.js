'use strict';
// PR B (L2): normalizador dos 4 LCOVs do CI para o SonarCloud. Testado no mesmo processo (require), para que a própria
// cobertura do normalizador seja medida, e uma vez pela linha de comando.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MODULO = path.resolve(__dirname, '../../cobertura/normalizar-lcov.js');
const { normalizar, Recusa } = require(MODULO);
const { ambienteParaCli } = require('./apoio-cobertura');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const lcov = (sf, linhas, extra = '') => `TN:\nSF:${sf}\nFN:1,f\nFNDA:1,f\nFNF:1\nFNH:1\n${linhas.map(([n, h]) => `DA:${n},${h}`).join('\n')}\nBRDA:1,0,0,1\nBRF:1\nBRH:1\nLF:${linhas.length}\nLH:${linhas.filter(([, h]) => h > 0).length}\n${extra}end_of_record\n`;

function cenario(t, ajuste = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'normalizar-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const fonte = path.join(raiz, 'fonte');
  for (const rel of ['backend/src/a.js', 'backend/scripts/s.js', 'frontend/js/f.js', 'deploy/hml/d.js', '.github/scripts/hml/h.js', 'backend/test/x.test.js']) {
    fs.mkdirSync(path.dirname(path.join(fonte, rel)), { recursive: true });
    fs.writeFileSync(path.join(fonte, rel), 'x\n');
  }
  const relatorios = {
    'cobertura-unitario': { 'lcov.info': lcov('src/a.js', [[1, 1], [2, 0], [3, 1]]) + lcov('scripts/s.js', [[1, 1]]), 'unitario.tap': 'ok 1\n' },
    'cobertura-integracao': { 'integracao-lcov.info': lcov('src/a.js', [[1, 0], [2, 1], [3, 0]]), 'integracao.tap': 'ok 1\n' },
    'cobertura-frontend': { 'frontend-lcov.info': lcov('js/f.js', [[1, 1], [2, 0]]), 'frontend.tap': 'ok 1\n' },
    'cobertura-hml': { 'hml-lcov.info': lcov('deploy/hml/d.js', [[1, 1]]) + lcov('.github/scripts/hml/h.js', [[1, 0]]), 'hml.tap': 'ok 1\n' },
    ...ajuste.relatorios,
  };
  const artefatos = path.join(raiz, 'artefatos');
  for (const [dir, arquivos] of Object.entries(relatorios)) {
    if (arquivos === null) continue;
    fs.mkdirSync(path.join(artefatos, dir), { recursive: true });
    const somas = [];
    for (const [nome, conteudo] of Object.entries(arquivos).sort()) {
      fs.writeFileSync(path.join(artefatos, dir, nome), conteudo);
      somas.push(`${sha(conteudo)}  ${nome}`);
    }
    fs.writeFileSync(path.join(artefatos, dir, 'SHA256SUMS'), `${somas.join('\n')}\n`);
  }
  if (ajuste.depois) ajuste.depois({ artefatos, fonte });
  return { artefatos, fonte, saida: path.join(raiz, 'saida') };
}
const recusa = (fn, codigo) => assert.throws(fn, (e) => e instanceof Recusa && e.codigo === codigo, codigo);

describe('normalizar-lcov: caso válido', () => {
  test('gera 4 LCOVs só com linhas, caminhos a partir da raiz e SHA256SUMS', (t) => {
    const c = cenario(t);
    const r = normalizar(c);
    assert.deepEqual(r.relatorios.map((p) => path.basename(p)), ['unitario.lcov', 'integracao.lcov', 'frontend.lcov', 'hml.lcov']);
    const unit = fs.readFileSync(path.join(c.saida, 'unitario.lcov'), 'utf8');
    assert.match(unit, /^SF:backend\/src\/a\.js$/m);
    assert.match(unit, /^SF:backend\/scripts\/s\.js$/m);
    assert.doesNotMatch(unit, /^(FN|FNDA|FNF|FNH|BRDA|BRF|BRH):/m);
    assert.match(fs.readFileSync(path.join(c.saida, 'frontend.lcov'), 'utf8'), /^SF:frontend\/js\/f\.js$/m);
    assert.match(fs.readFileSync(path.join(c.saida, 'hml.lcov'), 'utf8'), /^SF:\.github\/scripts\/hml\/h\.js$/m);
    const somas = fs.readFileSync(path.join(c.saida, 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.equal(somas.length, 4);
    for (const l of somas) {
      const [h, n] = l.split('  ');
      assert.equal(sha(fs.readFileSync(path.join(c.saida, n))), h);
    }
    assert.deepEqual(r.resumo.unitario, { arquivos: 2, LF: 4, LH: 3 });
  });
  test('união de linhas do backend (unitário ∪ integração) sem dupla contagem', (t) => {
    const r = normalizar(cenario(t));
    assert.deepEqual(r.uniaoBackend, { arquivos: 2, LF: 4, LH: 4 });
  });
  test('inclui na união um arquivo presente somente na integração', (t) => {
    const c = cenario(t, { relatorios: {
      'cobertura-unitario': { 'lcov.info': lcov('src/a.js', [[1, 1]]), 'unitario.tap': 'ok 1\n' },
      'cobertura-integracao': { 'integracao-lcov.info': lcov('src/a.js', [[1, 0]]) + lcov('scripts/s.js', [[1, 1]]), 'integracao.tap': 'ok 1\n' },
    } });
    const r = normalizar(c);
    assert.deepEqual(r.uniaoBackend, { arquivos: 2, LF: 2, LH: 2 });
    assert.match(fs.readFileSync(path.join(c.saida, 'integracao.lcov'), 'utf8'), /^SF:backend\/scripts\/s\.js$/m);
  });
});

describe('normalizar-lcov: recusas (falha fechada)', () => {
  test('artefato ausente', (t) => recusa(() => normalizar(cenario(t, { relatorios: { 'cobertura-hml': null } })), 'ARTEFATO_AUSENTE'));
  test('SHA256SUMS ausente', (t) => recusa(() => normalizar(cenario(t, { depois: ({ artefatos }) => fs.rmSync(path.join(artefatos, 'cobertura-hml', 'SHA256SUMS')) })), 'SOMAS_AUSENTES'));
  test('soma divergente', (t) => recusa(() => normalizar(cenario(t, { depois: ({ artefatos }) => fs.appendFileSync(path.join(artefatos, 'cobertura-frontend', 'frontend.tap'), 'x') })), 'SOMA_DIVERGENTE'));
  test('arquivo não listado no SHA256SUMS', (t) => recusa(() => normalizar(cenario(t, { depois: ({ artefatos }) => fs.writeFileSync(path.join(artefatos, 'cobertura-unitario', 'extra.txt'), 'x') })), 'ARQUIVO_NAO_LISTADO'));
  for (const [sf, codigo] of [['/etc/passwd', 'SF_INVALIDO'], ['../fora.js', 'SF_INVALIDO'], ['src\\a.js', 'SF_INVALIDO'], ['test/x.test.js', 'SF_DE_TESTE'], ['src/nao-existe.js', 'SF_INEXISTENTE'], ['migrations/x.js', 'SF_FORA_DO_ESCOPO']]) {
    test(`SF ${sf} → ${codigo}`, (t) => {
      const c = cenario(t, { relatorios: { 'cobertura-unitario': { 'lcov.info': lcov(sf, [[1, 1]]), 'unitario.tap': 'ok\n' } }, depois: ({ fonte }) => { fs.mkdirSync(path.join(fonte, 'backend/migrations'), { recursive: true }); fs.writeFileSync(path.join(fonte, 'backend/migrations/x.js'), 'x'); } });
      recusa(() => normalizar(c), codigo);
    });
  }
  test('HML fora de deploy/ e .github/scripts/', (t) => recusa(() => normalizar(cenario(t, { relatorios: { 'cobertura-hml': { 'hml-lcov.info': lcov('backend/src/a.js', [[1, 1]]), 'hml.tap': 'ok\n' } } })), 'SF_FORA_DO_ESCOPO'));
  test('SF duplicado no mesmo relatório', (t) => recusa(() => normalizar(cenario(t, { relatorios: { 'cobertura-frontend': { 'frontend-lcov.info': lcov('js/f.js', [[1, 1]]) + lcov('js/f.js', [[1, 1]]), 'frontend.tap': 'ok\n' } } })), 'SF_DUPLICADO'));
  test('LF por arquivo divergente entre unitário e integração', (t) => recusa(() => normalizar(cenario(t, { relatorios: { 'cobertura-integracao': { 'integracao-lcov.info': lcov('src/a.js', [[1, 0], [2, 1]]), 'integracao.tap': 'ok\n' } } })), 'LF_DIVERGENTE'));
  test('LCOV com LF/LH inconsistentes com as linhas DA', (t) => recusa(() => normalizar(cenario(t, { relatorios: { 'cobertura-frontend': { 'frontend-lcov.info': lcov('js/f.js', [[1, 1]]).replace('LF:1', 'LF:9'), 'frontend.tap': 'ok\n' } } })), 'LCOV_INCONSISTENTE'));
  test('LCOV malformado (DA antes de SF)', (t) => recusa(() => normalizar(cenario(t, { relatorios: { 'cobertura-frontend': { 'frontend-lcov.info': 'DA:1,1\nend_of_record\n', 'frontend.tap': 'ok\n' } } })), 'LCOV_INVALIDO'));
  test('saída já existente', (t) => {
    const c = cenario(t);
    fs.mkdirSync(c.saida);
    recusa(() => normalizar(c), 'SAIDA_EXISTENTE');
  });
});

describe('normalizar-lcov: linha de comando', () => {
  test('sucesso grava relatorios= no arquivo do GitHub; recusa sai com 1 sem ecoar conteúdo', (t) => {
    const c = cenario(t);
    const gh = path.join(path.dirname(c.saida), 'github-output');
    const ok = spawnSync(process.execPath, [MODULO, '--artefatos', c.artefatos, '--fonte', c.fonte, '--saida', c.saida, '--saida-github', gh], { encoding: 'utf8', env: ambienteParaCli(MODULO, { PATH: process.env.PATH }) });
    assert.equal(ok.status, 0, ok.stderr);
    const linha = fs.readFileSync(gh, 'utf8').trim();
    assert.match(linha, /^relatorios=[^\n]+unitario\.lcov,[^\n]+integracao\.lcov,[^\n]+frontend\.lcov,[^\n]+hml\.lcov$/);
    const ruim = spawnSync(process.execPath, [MODULO, '--artefatos', c.artefatos, '--fonte', c.fonte, '--saida', c.saida], { encoding: 'utf8', env: ambienteParaCli(MODULO, { PATH: process.env.PATH }) });
    assert.equal(ruim.status, 1);
    assert.match(ruim.stderr, /^RECUSADO: SAIDA_EXISTENTE\b/m);
    const uso = spawnSync(process.execPath, [MODULO, '--outra'], { encoding: 'utf8', env: ambienteParaCli(MODULO, { PATH: process.env.PATH }) });
    assert.equal(uso.status, 1);
    assert.match(uso.stderr, /^RECUSADO: USO\b/m);
  });
});

describe('normalizar-lcov: links simbólicos não são seguidos (A1)', () => {
  const unitario = (sf) => ({ 'cobertura-unitario': { 'lcov.info': lcov(sf, [[1, 1]]), 'unitario.tap': 'ok\n' } });
  test('SF que é link simbólico para arquivo do projeto → SF_LINK_SIMBOLICO', (t) => recusa(() => normalizar(cenario(t, {
    relatorios: unitario('src/ligacao.js'),
    depois: ({ fonte }) => fs.symlinkSync(path.join(fonte, 'backend/src/a.js'), path.join(fonte, 'backend/src/ligacao.js')),
  })), 'SF_LINK_SIMBOLICO'));
  test('SF que aponta para fora do projeto → SF_LINK_SIMBOLICO, sem ler o alvo', (t) => recusa(() => normalizar(cenario(t, {
    relatorios: unitario('src/fora.js'),
    depois: ({ fonte }) => fs.symlinkSync('/etc/hosts', path.join(fonte, 'backend/src/fora.js')),
  })), 'SF_LINK_SIMBOLICO'));
  test('SF que atravessa um diretório que é link simbólico → SF_LINK_SIMBOLICO', (t) => recusa(() => normalizar(cenario(t, {
    relatorios: unitario('src/pasta/a.js'),
    depois: ({ fonte }) => fs.symlinkSync(path.join(fonte, 'backend/src'), path.join(fonte, 'backend/src/pasta')),
  })), 'SF_LINK_SIMBOLICO'));
  test('arquivo de artefato que é link simbólico → ARQUIVO_NAO_REGULAR, mesmo com a soma do alvo correta', (t) => recusa(() => normalizar(cenario(t, {
    depois: ({ artefatos }) => {
      const tap = path.join(artefatos, 'cobertura-frontend', 'frontend.tap');
      const real = path.join(path.dirname(artefatos), 'tap-real');
      fs.renameSync(tap, real);
      fs.symlinkSync(real, tap);
    },
  })), 'ARQUIVO_NAO_REGULAR'));
  test('diretório de artefato que é link simbólico → ARQUIVO_NAO_REGULAR', (t) => recusa(() => normalizar(cenario(t, {
    depois: ({ artefatos }) => {
      const dir = path.join(artefatos, 'cobertura-hml');
      const real = path.join(path.dirname(artefatos), 'hml-real');
      fs.renameSync(dir, real);
      fs.symlinkSync(real, dir);
    },
  })), 'ARQUIVO_NAO_REGULAR'));
});
