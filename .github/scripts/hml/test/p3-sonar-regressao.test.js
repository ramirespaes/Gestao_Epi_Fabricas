'use strict';
// P3 — regressão das correções do SonarCloud (S2871, S8786, S9383) sem mudança de comportamento.
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const IN = require(path.join(RAIZ, 'deploy/hml/nginx/instalacao-executor'));
const EXECUTOR = path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado.js');

const COMPARADOR = 'const ordemBinaria = (a, b) => (a < b ? -1 : Number(a > b));';
const COM_ORDENACAO = ['deploy/hml/csp/proxy-local-csp.js', 'deploy/hml/nginx/ativacao-csp.js', 'deploy/hml/nginx/executor-privilegiado.js', 'deploy/hml/nginx/instalacao-executor.js'];
const fonte = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');

describe('S2871 — comparador explícito equivalente à ordem padrão por unidades UTF-16', () => {
  test('os quatro módulos declaram o comparador uma vez e não ordenam sem ele nem com localeCompare', () => {
    for (const rel of COM_ORDENACAO) {
      const t = fonte(rel);
      assert.equal(t.split(COMPARADOR).length, 2, `${rel}: comparador`);
      assert.doesNotMatch(t, /\.sort\(\)/, `${rel}: sort sem comparador`);
      assert.doesNotMatch(t, /localeCompare/, `${rel}: localeCompare`);
    }
  });
  test('o comparador produz a mesma ordem do sort padrão, inclusive fora do ASCII', () => {
    const ordemBinaria = new Function(`${COMPARADOR} return ordemBinaria;`)();
    const casos = ['b.js', 'A.js', '_x.js', '-y.js', 'Z/a.js', 'a/b.js', 'a.js', 'a-b.js', 'a_b.js', 'é.js', 'e.js', 'E.js', '', ' ', '~', ' ',
      '￿', '😀', '\ud800', 'ß', 'ss', 'a.JS', 'a.js', '0', '10', '9'];
    for (let i = 0; i < 200; i++) {
      const embaralhado = [...casos].sort(() => (crypto.randomInt(3) - 1));
      assert.deepEqual([...embaralhado].sort(ordemBinaria), [...embaralhado].sort());
    }
    assert.equal(ordemBinaria('a', 'a'), 0);
    assert.equal(ordemBinaria('a', 'b'), -1);
    assert.equal(ordemBinaria('b', 'a'), 1);
  });
});

describe('S2871 — compatibilidade do pacote fechado com o LC_ALL=C sort do lançador', () => {
  test('os nomes do pacote são ASCII restrito e a ordem do manifesto é a do LC_ALL=C sort', () => {
    const lista = IN.arquivosDoPacote(RAIZ);
    assert.ok(lista.length > 0);
    for (const rel of lista) assert.match(rel, /^[A-Za-z0-9._/-]+$/, rel);
    const r = cp.spawnSync('sort', [], { input: `${lista.join('\n')}\n`, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trimEnd().split('\n'), lista);
    assert.deepEqual(IN.gerarManifesto(RAIZ).trimEnd().split('\n').map((l) => l.slice(66)), lista);
  });
});

describe('S8786 — decodificação de entidades sem retrocesso, com os mesmos aceites e recusas', () => {
  // Oráculo: a expressão anterior (/&([^;\s]+);|&/g) e as mesmas regras de nome.
  const NOMES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  const oraculo = (v) => v.replace(/&([^;\s]+);|&/g, (o, nome) => {
    if (!nome) throw new Error('RECUSA');
    if (Object.hasOwn(NOMES, nome)) return NOMES[nome];
    if (/^#[0-9]+$/.test(nome) || /^#x[0-9a-f]+$/i.test(nome)) {
      const n = nome[1].toLowerCase() === 'x' ? Number.parseInt(nome.slice(2), 16) : Number.parseInt(nome.slice(1), 10);
      if (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) return String.fromCodePoint(n);
    }
    throw new Error('RECUSA');
  });
  const esperado = (v) => { try { return `'sha256-${crypto.createHash('sha256').update(oraculo(v)).digest('base64')}'`; } catch { return 'HTML_NAO_ANALISAVEL'; } };
  const base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p3s-'));
  after(() => fs.rmSync(base, { recursive: true, force: true }));
  let n = 0;
  const observado = (v) => {
    const dir = path.join(base, String(n++)); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'a.html'), `<!DOCTYPE html><button onclick="${v}">x</button>\n`);
    try { return JSON.stringify(S.inlineDoPacote(dir)); } catch (e) { return e.codigo; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const conferir = (v) => {
    const e = esperado(v); const o = observado(v);
    if (e === 'HTML_NAO_ANALISAVEL') assert.equal(o, e, JSON.stringify(v));
    else assert.ok(o.includes(e), `${JSON.stringify(v)}: ${o}`);
  };

  test('tabela de casos: válidas, malformadas, numéricas inválidas e surrogates', () => {
    for (const v of ['&amp;', '&#38;', '&#x26;', '&#X26;', '&lt;b&gt;', '&quot;x&apos;', '&nbsp;', 'a&amp;b&lt;', '&amp;&amp;',
      '&;', '&', '& ', '&a&b;', '&amp', '&#0;', '&#xd800;', '&#x110000;', '&#;', '&#x;', '&desconhecida;', '&am p;', 'sem entidade']) conferir(v);
  });
  test('equivalência com a expressão anterior em entradas aleatórias', () => {
    const alfabeto = ['&', ';', 'a', 'm', 'p', '#', 'x', '1', '0', ' ', 'q', 'u', 'o', 't', 'l', 'g'];
    for (let i = 0; i < 1500; i++) {
      let v = ''; const tamanho = 1 + crypto.randomInt(12);
      for (let j = 0; j < tamanho; j++) v += alfabeto[crypto.randomInt(alfabeto.length)];
      conferir(v);
    }
  });
  test('entradas adversariais de 100 mil caracteres ou mais terminam com o resultado esperado', () => {
    for (const v of ['&' + 'a'.repeat(100000), '&a'.repeat(50000) + ';', '&amp;'.repeat(20000), '&#' + '1'.repeat(100000) + ';', 'a'.repeat(100000) + '&']) {
      const inicio = process.hrtime.bigint();
      conferir(v);
      const ms = Number(process.hrtime.bigint() - inicio) / 1e6;
      assert.ok(ms < 10000, `${ms} ms`);
    }
    assert.match(fonte('deploy/hml/csp/selo-csp.js'), /valor\.replace\(\/&\(\[\^;\\s&\]\*\)\(;\?\)\/g,/);
  });
});

describe('S9383 — rejeição de principal() tratada com falha fechada', () => {
  test('quando a própria resposta de erro falha, o processo sai com código diferente de zero, sem ok:true nem rejeição solta', () => {
    const d = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p3r-'));
    const marcas = path.join(d, 'marcas');
    // Pré-carga: a escrita da resposta falha (exercita o catch de principal e a rejeição) e rejeição solta é registrada.
    const pre = path.join(d, 'pre.js');
    fs.writeFileSync(pre, `const fs = require('fs'); const m = ${JSON.stringify(marcas)};
process.stdout.write = (t) => { fs.appendFileSync(m, 'escrita ' + String(t).trim() + '\\n'); throw new Error('escrita indisponível'); };
process.on('unhandledRejection', () => fs.appendFileSync(m, 'rejeicao-solta\\n'));\n`);
    try {
      const r = cp.spawnSync(process.execPath, ['--require', pre, EXECUTOR, '--op', 'estado'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
      const registro = fs.existsSync(marcas) ? fs.readFileSync(marcas, 'utf8') : '';
      assert.match(registro, /^escrita \{"ok":false,"codigo":"[A-Z_]+"\}$/m, 'o catch de principal tentou responder a recusa');
      assert.doesNotMatch(registro, /rejeicao-solta/, 'rejeição de principal sem tratamento');
      assert.doesNotMatch(registro + r.stdout, /"ok":true/);
      assert.notEqual(r.status, 0, r.stderr);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});
