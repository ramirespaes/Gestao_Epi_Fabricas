'use strict';
// PR A da cobertura (L1): o CI gera 4 relatórios LCOV (unitário, integração, frontend e HML) e os publica como artefatos
// com SHA256SUMS, sem segredo, sem exclusão nova de cobertura e sem mudar nomes de jobs ou o preflight do banco.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RAIZ = path.resolve(__dirname, '../../../..');
const ler = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');
const yaml = ler('.github/workflows/ci.yml');
const backend = JSON.parse(ler('backend/package.json')).scripts;
const frontend = JSON.parse(ler('frontend/package.json')).scripts;
const APOIO = path.join(RAIZ, '.github/scripts/hml/test/apoio-cobertura.js');
const PREPARAR = path.join(RAIZ, '.github/scripts/cobertura/preparar-artefato.js');
const { ambienteParaCli } = require('./apoio-cobertura');
const UPLOAD = 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02';

function blocoDoJob(nome) {
  const ini = yaml.indexOf(`\n  ${nome}:\n`);
  if (ini < 0) return '';
  const resto = yaml.slice(ini + 1);
  const primeira = resto.indexOf('\n') + 1;
  const prox = resto.slice(primeira).search(/\n  [A-Za-z0-9_-]+:\n/);
  return prox < 0 ? resto : resto.slice(0, primeira + prox);
}
function passo(bloco, nome) {
  const ini = bloco.indexOf(`      - name: ${nome}\n`);
  if (ini < 0) return '';
  const fim = bloco.indexOf('\n      - name: ', ini + 1);
  return fim < 0 ? bloco.slice(ini) : bloco.slice(ini, fim);
}
const exclusoes = (cmd) => [...cmd.matchAll(/--test-coverage-exclude="([^"]+)"/g)].map((m) => m[1]);
const inclusoes = (cmd) => [...cmd.matchAll(/--test-coverage-include="([^"]+)"/g)].map((m) => m[1]);

describe('cobertura no CI: comandos dos pacotes', () => {
  test('backend test:ci mede src e scripts, mantém o mínimo de 75% de linhas e só exclui src/server.js', () => {
    const c = backend['test:ci'];
    assert.deepEqual(inclusoes(c), ['src/**', 'scripts/**']);
    assert.deepEqual(exclusoes(c), ['src/server.js']);
    assert.match(c, /--test-coverage-lines=75 /);
    assert.match(c, /--test-reporter=lcov --test-reporter-destination=coverage\/lcov\.info /);
    assert.match(c, /--test-reporter=tap --test-reporter-destination=coverage\/unitario\.tap /);
    assert.match(c, /^node --require \.\/test\/setup\.js --test /);
  });
  test('backend test:integracao:ci tem as mesmas travas do comando oficial e o mesmo preflight no pretest', () => {
    const c = backend['test:integracao:ci'];
    assert.match(c, /^node --require dotenv\/config --require \.\/test\/setup\.js --require \.\/test\/integracao\/exigir-banco-de-teste\.js --test --test-concurrency=1 /);
    assert.match(c, / "test\/integracao\/\*\*\/\*\.integration\.js"$/);
    assert.deepEqual(inclusoes(c), ['src/**', 'scripts/**']);
    assert.deepEqual(exclusoes(c), ['src/server.js']);
    assert.match(c, /--test-reporter=lcov --test-reporter-destination=coverage\/integracao-lcov\.info /);
    assert.match(backend['pretest:integracao:ci'], /&& node --require dotenv\/config test\/integracao\/preflight-banco\.js$/);
    assert.equal(backend['test:integracao'], 'node --require dotenv/config --require ./test/setup.js --require ./test/integracao/exigir-banco-de-teste.js --test --test-concurrency=1 "test/integracao/**/*.integration.js"');
  });
  test('frontend test:ci mede só as pastas de produto (vendor incluído), exclui só os testes e grava fora da árvore', () => {
    const c = frontend['test:ci'];
    assert.deepEqual(inclusoes(c), ['js/**', 'portal/**', 'painel-privado/**', 'totem/**', 'publicacao/**', 'vendor/**']);
    assert.deepEqual(exclusoes(c), ['test/**']);
    assert.match(c, /--test-reporter-destination="\$\{COBERTURA_DIR:\?COBERTURA_DIR ausente\}\/frontend\/frontend-lcov\.info"/);
    assert.match(c, / "test\/\*\*\/\*\.test\.js"$/);
    assert.equal(frontend.test, 'node --test "test/**/*.test.js"');
    const r = spawnSync('npm', ['run', 'pretest:ci', '--silent'], { cwd: path.join(RAIZ, 'frontend'), env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'sem COBERTURA_DIR o pretest falha cedo');
  });
});

describe('cobertura no CI: ci.yml', () => {
  const sem = blocoDoJob('verificacoes-sem-banco');
  const com = blocoDoJob('integracao-postgresql');
  test('os nomes dos dois jobs (checks obrigatórios) não mudam e continuam só dois', () => {
    assert.match(sem, /^    name: Backend unitário, checksums e frontend$/m);
    assert.match(com, /^    name: Integração com PostgreSQL 16 efêmero$/m);
    assert.equal((yaml.match(/^  [a-z-]+:\n    name: /gm) || []).length, 2);
  });
  test('o passo HML original fica idêntico ao da base e a cobertura da HML roda em passo próprio, depois dele', () => {
    const efetivas = passo(sem, 'Homologação - testes dos scripts e do workflow de preparação').split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
    assert.deepEqual(efetivas, ['      - name: Homologação - testes dos scripts e do workflow de preparação', '        run: node --test ".github/scripts/hml/test/*.test.js"']);
    const iOriginal = sem.indexOf('- name: Homologação - testes dos scripts');
    const iCobertura = sem.indexOf('- name: Cobertura - suíte HML com cobertura');
    assert.ok(iOriginal > 0 && iCobertura > iOriginal);
    assert.doesNotMatch(passo(sem, 'Cobertura - suíte HML com cobertura'), /continue-on-error|\n\s+if:/, 'falha na HML com cobertura reprova o job');
  });
  test('frontend e HML rodam com cobertura gravada no diretório temporário do runner', () => {
    assert.match(passo(sem, 'Frontend - testes'), /COBERTURA_DIR: \$\{\{ runner\.temp \}\}\/cobertura\n[\s\S]*run: npm run test:ci\n/);
    const hml = passo(sem, 'Cobertura - suíte HML com cobertura');
    assert.match(hml, /COBERTURA_DIR: \$\{\{ runner\.temp \}\}\/cobertura\n/);
    assert.match(hml, /node --require \.\/\.github\/scripts\/hml\/test\/apoio-cobertura\.js --test --experimental-test-coverage /);
    assert.deepEqual(inclusoes(hml), ['deploy/**', '.github/scripts/**']);
    // O glob do Node não desce em diretórios iniciados por ponto com "**": sem a exclusão explícita, os testes de
    // .github/scripts/hml/test entravam no LCOV como se fossem código de produto (CI 46431304704).
    assert.deepEqual(exclusoes(hml), ['**/test/**', '.github/scripts/hml/test/**']);
    assert.match(hml, /"\.github\/scripts\/hml\/test\/\*\.test\.js"/);
  });
  test('quatro artefatos de nome fixo, com a ação fixada por SHA, 14 dias de retenção e só depois de preparados com sucesso', () => {
    const envios = [...yaml.matchAll(/if: \$\{\{ !cancelled\(\) && steps\.preparar-([a-z]+)\.outcome == 'success' \}\}\n\s+uses: (actions\/upload-artifact@\S+)(?: #[^\n]*)?\n\s+with:\n\s+name: cobertura-([a-z]+)\n/g)];
    assert.deepEqual(envios.map((m) => m[3]).sort(), ['frontend', 'hml', 'integracao', 'unitario']);
    for (const m of envios) {
      assert.equal(m[2], UPLOAD);
      assert.equal(m[1], m[3], 'o envio depende do preparo do mesmo relatório');
    }
    const preparos = [...yaml.matchAll(/id: preparar-([a-z]+)\n\s+if: \$\{\{ !cancelled\(\) \}\}\n\s+run: node \.github\/scripts\/cobertura\/preparar-artefato\.js ([^\n]+)\n/g)];
    assert.deepEqual(preparos.map((m) => m[1]).sort(), ['frontend', 'hml', 'integracao', 'unitario']);
    const argumentos = Object.fromEntries(preparos.map((m) => [m[1], m[2]]));
    assert.equal(argumentos.hml, '"$RUNNER_TEMP/cobertura/hml" . --recusar-testes', 'o relatório HML recusa SF de teste');
    assert.equal((yaml.match(/retention-days: 14\n/g) || []).length, 4);
    assert.equal((yaml.match(/if-no-files-found: error\n/g) || []).length, 4);
    // NODE_OPTIONS só aparece na lista de variáveis proibidas da marcação do banco; nenhum passo de cobertura o usa.
    for (const nome of ['Frontend - testes', 'Homologação - testes dos scripts e do workflow de preparação']) assert.doesNotMatch(passo(sem, nome), /NODE_OPTIONS/);
    for (const m of yaml.matchAll(/- name: Cobertura - [^\n]+\n(?:(?! {6}- name: )[^\n]*\n)*/g)) assert.doesNotMatch(m[0], /NODE_OPTIONS/);
    assert.doesNotMatch(yaml, /secrets\./);
  });
});

describe('apoio-cobertura.js', () => {
  // O V8 do filho grava cobertura no diretório da variável ao sair: diretório exclusivo, removido em seguida.
  const rodar = (args) => {
    const destino = fs.mkdtempSync(path.join(os.tmpdir(), 'cob-v8-'));
    try {
      return spawnSync(process.execPath, [...args, '-e', 'process.stdout.write(String("NODE_V8_COVERAGE" in process.env))'], { env: { PATH: process.env.PATH, NODE_V8_COVERAGE: destino }, encoding: 'utf8' });
    } finally {
      fs.rmSync(destino, { recursive: true, force: true });
    }
  };
  test('controle: sem o apoio, a variável chega ao processo', () => {
    assert.equal(rodar([]).stdout, 'true');
  });
  test('com o apoio, NODE_V8_COVERAGE é removida antes do teste (os filhos não a herdam)', () => {
    const r = rodar(['--require', APOIO]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'false');
  });
  test('só o CLI autorizado recebe cobertura; um filho sensível permanece sem a variável', () => {
    const destino = fs.mkdtempSync(path.join(os.tmpdir(), 'cob-v8-cli-'));
    try {
      const programa = `
        const { spawnSync } = require('node:child_process');
        const { ambienteParaCli } = require(${JSON.stringify(APOIO)});
        const filho = (env) => spawnSync(process.execPath, ['-e', 'process.stdout.write(String("NODE_V8_COVERAGE" in process.env))'], { env, encoding: 'utf8' }).stdout;
        const minimo = { PATH: process.env.PATH };
        const autorizado = filho(ambienteParaCli(${JSON.stringify(PREPARAR)}, minimo));
        const sensivel = filho(minimo);
        let recusou = false;
        try { ambienteParaCli('/fora/nao-autorizado.js', minimo); } catch { recusou = true; }
        process.stdout.write(JSON.stringify({ global: 'NODE_V8_COVERAGE' in process.env, autorizado, sensivel, recusou }));
      `;
      const r = spawnSync(process.execPath, ['--require', APOIO, '-e', programa], { env: { PATH: process.env.PATH, NODE_V8_COVERAGE: destino }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), { global: false, autorizado: 'true', sensivel: 'false', recusou: true });
    } finally {
      fs.rmSync(destino, { recursive: true, force: true });
    }
  });
});

describe('preparar-artefato.js', () => {
  const novo = () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cob-base-'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cob-dir-'));
    fs.mkdirSync(path.join(base, 'src'));
    fs.writeFileSync(path.join(base, 'src', 'a.js'), 'x\n');
    return { base, dir };
  };
  const lcov = (sf) => `TN:\nSF:${sf}\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`;
  const preparar = (dir, base) => spawnSync(process.execPath, [PREPARAR, dir, base], { encoding: 'utf8', env: ambienteParaCli(PREPARAR, { PATH: process.env.PATH }) });
  const limpar = (...ds) => { for (const d of ds) fs.rmSync(d, { recursive: true, force: true }); };

  test('caso válido: grava SHA256SUMS ordenado com os relatórios', () => {
    const { base, dir } = novo();
    fs.writeFileSync(path.join(dir, 'x-lcov.info'), lcov('src/a.js'));
    fs.writeFileSync(path.join(dir, 'x.tap'), 'TAP version 13\nok 1 - a\n');
    const r = preparar(dir, base);
    assert.equal(r.status, 0, r.stderr);
    const somas = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.deepEqual(somas.map((l) => l.split('  ')[1]), ['x-lcov.info', 'x.tap']);
    assert.match(somas[0], /^[0-9a-f]{64}  /);
    limpar(base, dir);
  });
  const recusado = (r, codigo) => {
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, new RegExp(`^RECUSADO: ${codigo}\\b`, 'm'));
  };
  for (const [nome, sf, codigo] of [['caminho absoluto', '/etc/passwd', 'SF_INVALIDO'], ['caminho com ..', '../fora.js', 'SF_INVALIDO'], ['arquivo inexistente', 'src/b.js', 'SF_INEXISTENTE']]) {
    test(`recusa SF com ${nome}`, () => {
      const { base, dir } = novo();
      fs.writeFileSync(path.join(dir, 'x-lcov.info'), lcov(sf));
      fs.writeFileSync(path.join(dir, 'x.tap'), 'ok 1\n');
      recusado(preparar(dir, base), codigo);
      assert.equal(fs.existsSync(path.join(dir, 'SHA256SUMS')), false);
      limpar(base, dir);
    });
  }
  test('recusa relatório vazio, ausência de LCOV ou de TAP', () => {
    for (const [arquivos, codigo] of [[{ 'x-lcov.info': '', 'x.tap': 'ok 1\n' }, 'RELATORIO_VAZIO'], [{ 'x.tap': 'ok 1\n' }, 'LCOV_AUSENTE'], [{ 'x-lcov.info': lcov('src/a.js') }, 'TAP_AUSENTE']]) {
      const { base, dir } = novo();
      for (const [n, c] of Object.entries(arquivos)) fs.writeFileSync(path.join(dir, n), c);
      recusado(preparar(dir, base), codigo);
      limpar(base, dir);
    }
  });
  test('recusa LCOV sem nenhum SF e não grava SHA256SUMS', () => {
    const { base, dir } = novo();
    fs.writeFileSync(path.join(dir, 'x-lcov.info'), 'TN:\nDA:1,1\nLF:1\nLH:1\nend_of_record\n');
    fs.writeFileSync(path.join(dir, 'x.tap'), 'ok 1\n');
    recusado(preparar(dir, base), 'LCOV_SEM_ARQUIVOS');
    assert.equal(fs.existsSync(path.join(dir, 'SHA256SUMS')), false);
    limpar(base, dir);
  });
  test('com --recusar-testes, recusa LCOV que contabilize arquivo de teste; sem a opção, o mesmo LCOV é aceito', () => {
    for (const sf of ['test/a.test.js', '.github/scripts/hml/test/apoio.js', 'src/a.test.js']) {
      const { base, dir } = novo();
      fs.mkdirSync(path.dirname(path.join(base, sf)), { recursive: true });
      fs.writeFileSync(path.join(base, sf), 'x\n');
      fs.writeFileSync(path.join(dir, 'x-lcov.info'), lcov('src/a.js') + lcov(sf));
      fs.writeFileSync(path.join(dir, 'x.tap'), 'ok 1\n');
      recusado(spawnSync(process.execPath, [PREPARAR, dir, base, '--recusar-testes'], { encoding: 'utf8', env: ambienteParaCli(PREPARAR, { PATH: process.env.PATH }) }), 'SF_DE_TESTE');
      assert.equal(fs.existsSync(path.join(dir, 'SHA256SUMS')), false);
      assert.equal(preparar(dir, base).status, 0, `controle sem a opção: ${sf}`);
      limpar(base, dir);
    }
  });
  test('recusa opção desconhecida', () => {
    const { base, dir } = novo();
    recusado(spawnSync(process.execPath, [PREPARAR, dir, base, '--outra'], { encoding: 'utf8', env: ambienteParaCli(PREPARAR, { PATH: process.env.PATH }) }), 'USO');
    limpar(base, dir);
  });
  test('recusa conteúdo com padrão de credencial e não ecoa o valor', () => {
    const { base, dir } = novo();
    const chave = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    fs.writeFileSync(path.join(dir, 'x-lcov.info'), lcov('src/a.js'));
    fs.writeFileSync(path.join(dir, 'x.tap'), `ok 1 - ${chave}\n`);
    const r = preparar(dir, base);
    recusado(r, 'CREDENCIAL');
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(chave));
    limpar(base, dir);
  });
});
