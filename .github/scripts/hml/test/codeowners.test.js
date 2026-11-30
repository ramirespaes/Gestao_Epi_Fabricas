'use strict';
// R0: caminhos sensíveis (workflows, scripts do CI/CD, configuração do Sonar, deploy, package.json e lockfiles) só mudam
// com a revisão de @ramirespaes, exigida pelo ruleset "Revisao da main". O próprio CODEOWNERS é protegido. Não há regra
// global: o restante do código segue a revisão comum. Mudar este contrato exige mudar o CODEOWNERS, que também é protegido.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const DONO = '@ramirespaes';
const ESPERADO = [
  '/.github/',
  '/.github/CODEOWNERS',
  '/.sonarcloud.properties',
  '/sonar-project.properties',
  '/deploy/',
  '/backend/package.json',
  '/backend/package-lock.json',
  '/frontend/package.json',
  '/frontend/package-lock.json',
];
// Ainda não existe na main; fica protegido desde já para nascer sob revisão (eventual lockfile do frontend).
// /sonar-project.properties deixou de ser futuro com a PR B.
const FUTUROS = new Set(['/frontend/package-lock.json']);

const regras = () => fs.readFileSync(path.join(RAIZ, '.github/CODEOWNERS'), 'utf8')
  .split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'))
  .map((l) => { const [padrao, ...donos] = l.split(/\s+/); return { padrao, donos }; });

// Só os formatos usados aqui: diretório ancorado ("/x/") ou arquivo ancorado ("/x/y"). A última regra que casa vence.
const casa = (padrao, rel) => (padrao.endsWith('/') ? `/${rel}`.startsWith(padrao) : `/${rel}` === padrao);
const donoDe = (rel) => regras().filter((r) => casa(r.padrao, rel)).at(-1)?.donos ?? null;

describe('CODEOWNERS (R0)', () => {
  test('existe só em .github/CODEOWNERS (a raiz e docs/ teriam outra precedência)', () => {
    assert.ok(fs.existsSync(path.join(RAIZ, '.github/CODEOWNERS')));
    assert.equal(fs.existsSync(path.join(RAIZ, 'CODEOWNERS')), false);
    assert.equal(fs.existsSync(path.join(RAIZ, 'docs/CODEOWNERS')), false);
  });
  test('as regras são exatamente as dos caminhos sensíveis, todas com o único dono', () => {
    const r = regras();
    assert.deepEqual(r.map((x) => x.padrao), ESPERADO);
    for (const x of r) assert.deepEqual(x.donos, [DONO], x.padrao);
  });
  test('sem regra global (o código de produto não exige o dono)', () => {
    for (const { padrao } of regras()) assert.doesNotMatch(padrao, /^(\*|\/|\*\*|\/\*.*)$/);
    for (const rel of ['backend/src/app.js', 'frontend/js/api-http.js', 'README.md', 'docs/README.md']) {
      assert.equal(donoDe(rel), null, rel);
    }
  });
  test('cada caminho sensível existente cai numa regra do dono (inclusive o próprio CODEOWNERS)', () => {
    for (const rel of ['.github/CODEOWNERS', '.github/workflows/ci.yml', '.github/workflows/deploy-hml.yml', '.github/workflows/deploy-hml-backend.yml',
      '.github/scripts/cobertura/preparar-artefato.js', '.github/scripts/hml/test/apoio-cobertura.js', '.sonarcloud.properties',
      'deploy/hml/cd/agente.js', 'backend/package.json', 'backend/package-lock.json', 'frontend/package.json']) {
      assert.ok(fs.existsSync(path.join(RAIZ, rel)), `${rel} deveria existir`);
      assert.deepEqual(donoDe(rel), [DONO], rel);
    }
  });
  test('os caminhos protegidos existem, salvo os futuros declarados', () => {
    for (const p of ESPERADO) {
      if (FUTUROS.has(p)) continue;
      assert.ok(fs.existsSync(path.join(RAIZ, p.replace(/^\//, ''))), p);
    }
    for (const p of FUTUROS) assert.equal(fs.existsSync(path.join(RAIZ, p.replace(/^\//, ''))), false, `${p} já existe: tirar de FUTUROS`);
  });
});
