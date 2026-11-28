'use strict';

/**
 * Lote Medium 01 (SonarCloud, base 908603e) — backend.
 * S7773 em utils/ip.js; S8786 em utils/normalizacao.js e relatorio-auditoria.service.js (expressão antiga como oráculo);
 * S9383 em email/servico-email.js: a fila nunca deixa rejeição sem tratamento nem vaga presa.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { normalizarEmail } = require('../src/utils/normalizacao');
const { normalizarIp } = require('../src/utils/ip');
const { origemDoDispositivo } = require('../src/services/relatorio-auditoria.service');
const { criarServicoEmail } = require('../src/email/servico-email');

const ler = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function emMenosDe(ms, fn) {
  const t0 = process.hrtime.bigint();
  fn();
  const gasto = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(gasto < ms, `levou ${gasto.toFixed(1)} ms (limite ${ms} ms)`);
}

function corpus(alfabeto, quantidade, tamanhoMax, semente = 11) {
  let s = semente;
  const prox = () => { s = (s * 1103515245 + 12345) % 2147483648; return s; };
  return Array.from({ length: quantidade }, () => {
    let t = '';
    const n = prox() % (tamanhoMax + 1);
    for (let j = 0; j < n; j += 1) t += alfabeto[prox() % alfabeto.length];
    return t;
  });
}

describe('S7773 — utils/ip.js', () => {
  test('Number.parseInt no lugar de parseInt, com o mesmo IPv4 mapeado', () => {
    assert.doesNotMatch(ler('src/utils/ip.js'), /(?<![.\w])parseInt\s*\(/);
    assert.equal(normalizarIp('::ffff:c0a8:0101'), '192.168.1.1');
    assert.equal(normalizarIp('::ffff:7f00:1'), '127.0.0.1');
  });
});

describe('S8786 — utils/normalizacao.js: formato de e-mail', () => {
  const ANTIGO = /^[^@]+@[^@]+\.[^@]+$/;
  const ASCII = /^[\x21-\x7e]+$/;
  test('normalizarEmail aceita e recusa exatamente o que a regra antiga aceitava', () => {
    const casos = ['a@b.c', 'nome@dominio.com.br', '@b.c', 'a@.c', 'a@b.', 'a@b', 'a@@b.c', 'a@b@c.d', 'a@.b.c', 'a@b..c', 'a@b.c.',
      '.@a.b', 'A@B.C', ...corpus('ab.@', 5000, 9)];
    for (const c of casos) {
      const e = c.trim().toLowerCase();
      const esperado = e.length > 0 && ASCII.test(e) && ANTIGO.test(e) ? e : null;
      assert.equal(normalizarEmail(c), esperado, JSON.stringify(c));
    }
  });
  test('a expressão super-linear saiu do módulo', () => {
    const codigo = ler('src/utils/normalizacao.js').split('\n').filter((l) => !/^\s*(?:\/\/|\/\*|\*)/.test(l)).join('\n');
    assert.doesNotMatch(codigo, /\[\^@\]\+\\\.\[\^@\]\+/);
  });
});

describe('S8786 — relatorio-auditoria: navegador Safari pelo User-Agent', () => {
  const ANTIGO = /\bVersion\/[\d.]+.*\bSafari\/\d/;
  test('mesma classificação da expressão antiga', () => {
    const uas = [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Safari/1 Version/2', 'Version/1Safari/2', 'Version/1 xSafari/2', 'Version/. Safari/9', 'Version/ Safari/9', 'aVersion/1 Safari/1',
      'Version/1 Version/2 Safari/3', 'Version/1.2.3Safari/4', 'Version/1.Safari/2', 'Version/1\nSafari/2', 'Version/1\r\nVersion/2 Safari/3',
      `Version/1${String.fromCharCode(0x2028)} Safari/2`, 'x\nVersion/1 Safari/2', 'Version/1 Safari/x', 'Version/1 Safari/', ...corpus(['Version/', 'Safari/', '1', '.', ' ', 'x', '_', '\n'], 5000, 8),
    ];
    for (const ua of uas) {
      const r = origemDoDispositivo(ua);
      assert.equal(r !== null && r.navegador === 'Safari', ANTIGO.test(ua) && !/\bEdg(?:e|A|iOS)?\/\d|\bOPR\/\d|\bFirefox\/\d|\b(?:Chrome|CriOS)\/\d/.test(ua), JSON.stringify(ua));
    }
  });
  test('linear com User-Agent adversário', () => {
    // A expressão antiga é quadrática: "Version/" seguido de 40 mil dígitos leva cerca de 1,3 s (medido no Node 22).
    emMenosDe(100, () => origemDoDispositivo(`Version/${'1'.repeat(40000)}`));
    emMenosDe(100, () => origemDoDispositivo('Version/1 '.repeat(4000)));
  });
});

describe('S9383 — email/servico-email.js: a fila trata a rejeição de fundo', () => {
  test('registro que lança: sem rejeição sem tratamento, vaga liberada e a fila segue', async () => {
    const rejeicoes = [];
    const ouvir = (r) => rejeicoes.push(r);
    process.on('unhandledRejection', ouvir);
    try {
      const enviados = [];
      const servico = criarServicoEmail({
        transporte: { enviar: async (m) => { enviados.push(m.para); return { estado: 'ENVIADO' }; }, fechar() {} },
        registrar: () => { throw new Error('registro indisponível'); },
        concorrencia: 1,
      });
      servico.enfileirar({ tipo: 'X', escopo: 'Y', para: 'invalido', conteudo: { assunto: 'a', texto: 't', html: 'h' } });
      servico.enfileirar({ tipo: 'X', escopo: 'Y', para: 'a@b.c', conteudo: { assunto: 'a', texto: 't', html: 'h' } });
      const r = await servico.aguardarOciosidade(2000);
      await new Promise((ok) => { setImmediate(ok); });
      assert.deepEqual(r, { pendentes: 0 });
      assert.equal(servico.estado().executando, 0);
      assert.deepEqual(enviados, ['a@b.c']);
      assert.deepEqual(rejeicoes, []);
    } finally {
      process.off('unhandledRejection', ouvir);
    }
  });
});
