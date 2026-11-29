'use strict';
// Lote Sonar C01 (backend): S2699 ×2, S6671, S7773 ×2, S8786 ×2, S9383 ×3. Provas sem banco; as duas suítes de
// integração (S2699) rodam no job de PostgreSQL do CI.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAIZ = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');
const corpoDoTeste = (texto, titulo) => {
  const i = texto.indexOf(`test('${titulo}`);
  assert.notEqual(i, -1, `teste ausente: ${titulo}`);
  const resto = texto.slice(i + 6);
  const fim = resto.search(/\n {4}test\(|\n {2}\}\);\n/);
  return fim === -1 ? resto : resto.slice(0, fim);
};

describe('S2699 — os dois testes de integração afirmam diretamente o que provam', () => {
  test('SEG-04 afirma os status de cada resposta e tem controle positivo do detector de vazamento', () => {
    const corpo = corpoDoTeste(ler('test/integracao/imagem-material-http-biblioteca.integration.js'), 'SEG-04');
    assert.match(corpo, /assert\.deepEqual\(respostas\.map\(\(r\) => r\.status\), \[200, 200, 200, 200, 404, 200\]\)/);
    assert.match(corpo, /assert\.throws\(\(\) => a\.semCamposInternos\(/, 'o detector precisa reprovar um corpo com campo interno');
    assert.match(corpo, /a\.semCamposInternos\(r\.body/);
  });
  test('a baixa não segura o lote: afirma a linha travada pela outra sessão e a baixa só depois do par', () => {
    const corpo = corpoDoTeste(ler('test/integracao/estoque-baixa-reserva.integration.js'), 'a baixa não segura o lote');
    assert.match(corpo, /assert\.equal\(travado\.rowCount, 1/);
    assert.match(corpo, /assert\.equal\(await operacoesDeBaixa\(loteId\), 0/);
    assert.match(corpo, /assert\.equal\(await operacoesDeBaixa\(loteId\), 1/);
  });
});

describe('S6671 — o prazo vencido do KMS rejeita com Error, mantendo a categoria PRAZO', () => {
  test('o sentinela é um Error congelado, comparado por identidade', () => {
    const texto = ler('src/services/backup-aws-portas.service.js');
    assert.match(texto, /^const PRAZO_VENCIDO = Object\.freeze\(new Error\('[^']+'\)\);$/m);
    assert.match(texto, /rejeitar\(PRAZO_VENCIDO\)/);
    assert.match(texto, /if \(motivo === PRAZO_VENCIDO\) categoria = 'PRAZO';/);
  });
  // Contraprova de comportamento (categoria PRAZO e KMS_FALHOU): test/services/backup-aws-portas.test.js.
});

describe('S7773 — Number.parseInt e Number.NaN', () => {
  test('backup-operar lê a umask com Number.parseInt', () => {
    assert.match(ler('scripts/backup-operar.js'), /return m === null \? null : Number\.parseInt\(m\[1\], 8\) & 0o777;/);
  });
  test('backup-fontes-dr devolve Number.NaN para instante inválido', () => {
    assert.match(ler('src/services/backup-fontes-dr.service.js'), /\? Date\.parse\(v\) : Number\.NaN\);$/m);
  });
});

describe('S8786 — expressões lineares, com o mesmo resultado das originais', () => {
  const SQL_ORIGINAL = /^\s*(?:BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|ROLLBACK|SELECT\b[^;]*;?)\s*$/i;
  const ESPACOS = [' ', '\t', '\n', '\r', '\v', '\f', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', '﻿'];

  test('sqlPermitido aceita e recusa exatamente o que a expressão original aceitava', () => {
    const { sqlPermitido } = require('../src/services/imagem-backup-consistencia-banco.service');
    const casos = ['SELECT 1', 'select 1;', ' SELECT 1 ; ', 'SELECT', 'SELECTX', 'SELECT 1;;', 'SELECT 1; DROP TABLE x', 'ROLLBACK', ' rollback ', 'ROLLBACK;', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
      'begin isolation level repeatable read read only ', 'BEGIN', '', ' ', ';', 'SELECT\n1\n;', 'SELECT 1 ;　', '﻿SELECT 1', 'SELECT 1;\n', 'xSELECT 1', 'SELECT 1 -- ;'];
    let semente = 9383;
    const sorteio = (n) => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente % n; };
    const pecas = ['SELECT', 'select', 'ROLLBACK', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', ';', 'a', '1', '*', ...ESPACOS];
    for (let i = 0; i < 3000; i += 1) casos.push(Array.from({ length: 1 + sorteio(6) }, () => pecas[sorteio(pecas.length)]).join(''));
    for (const sql of casos) assert.equal(sqlPermitido(sql), SQL_ORIGINAL.test(sql), JSON.stringify(sql));
    for (const naoTexto of [null, undefined, 1, {}]) assert.equal(sqlPermitido(naoTexto), false);
  });

  test('sqlPermitido responde em tempo linear a uma entrada que fazia a original retroceder', () => {
    const { sqlPermitido } = require('../src/services/imagem-backup-consistencia-banco.service');
    const ataque = `SELECT${' '.repeat(50000)};;`;
    const inicio = process.hrtime.bigint();
    assert.equal(sqlPermitido(ataque), false);
    assert.ok(Number(process.hrtime.bigint() - inicio) / 1e6 < 200, 'a verificação precisa ser linear');
  });

  test('normalizarCaminho devolve o mesmo que a versão com /\\/+$/, sem a expressão', () => {
    const texto = ler('src/services/backup-fontes-regras.service.js');
    const fonte = texto.slice(texto.indexOf('function normalizarCaminho('), texto.indexOf('function compararRaizesLexico('));
    assert.doesNotMatch(fonte, /\/\\\/\+\$\//);
    const erro = () => Object.assign(new Error('caminho inválido'), { codigo: 'CAMINHO_INVALIDO' });
    const nova = vm.runInNewContext(`${fonte}; normalizarCaminho`, { path, caminhoInvalido: erro });
    const original = (c) => { if (typeof c !== 'string' || c.length === 0 || c.includes('\0') || !c.startsWith('/')) throw erro(); const n = path.posix.normalize(c); return n.length > 1 ? n.replace(/\/+$/, '') : n; };
    const casos = ['/', '//', '///', '/a', '/a/', '/a//', '/a///b//', '/a/./b/../c/', '/..', '/../', '/a/b/.', '//a', '/ a /', '/á/ç/'];
    let semente = 8786;
    const sorteio = (n) => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente % n; };
    for (let i = 0; i < 3000; i += 1) casos.push(`/${Array.from({ length: sorteio(8) }, () => ['/', 'a', '.', '..', 'b', ' '][sorteio(6)]).join('')}`);
    for (const c of casos) assert.equal(nova(c), original(c), JSON.stringify(c));
    for (const invalido of ['', 'a/b', '/a\0', null]) assert.throws(() => nova(invalido), (e) => e.codigo === 'CAMINHO_INVALIDO');
  });
});

describe('S9383 — promessas sem tratamento explícito', () => {
  test('agendamento: o primeiro void só faz atribuições (a chamada nunca rejeita); o registro após o timeout termina em tratamento que bloqueia', () => {
    const texto = ler('src/services/imagem-backup-agendamento.service.js');
    assert.match(texto, /const chamada = Promise\.resolve\(\)\.then\(\(\) => executar\(\{ execucaoId \}\)\)\.then\(\(valor\) => \(\{ valor \}\), \(\) => \(\{ excecao: true \}\)\);/);
    assert.match(texto, /^ {4}void chamada\.then\(\(\) => \{ emAndamento = false; execucaoAtual = null; \}\);$/m);
    assert.match(texto, /^ {6}chamada\.then\(\(\) => registrar\('ENCERRADA_APOS_TIMEOUT', \{ execucaoId \}\)\)\.catch\(\(\) => bloquearPorRegistroFalho\(execucaoId\)\);$/m);
    assert.match(texto, /async function bloquearPorRegistroFalho\(execucaoId\) \{\n {4}bloqueado = true;/);
  });
  test('lançador do pg_dump: a captura é tratada já na criação e o fechamento usa esse desfecho (comportamento em services/sonar-c01-comportamento.test.js)', () => {
    const texto = ler('src/services/imagem-backup-pgdump-lancador.service.js');
    assert.match(texto, /desfechoDaCaptura = capturaPromessa\.then\(\(evidencia\) => evidencia, \(\) => null\);/);
    assert.match(texto, /void desfechoDaCaptura\.then\(\(evidencia\) => \{/);
    assert.match(texto, /if \(evidencia !== null && evidencia\.ok === true\) \{ if \(resolverFluxos !== null\) resolverFluxos\(\); \} else if \(rejeitarFluxos !== null\) rejeitarFluxos\(erro\('CAPTURA_FALHOU'\)\);/);
    assert.doesNotMatch(texto, /capturaPromessa\.then\(\(evidencia\) => \{/, 'o fechamento não liga tratador tardio à promessa original');
  });
});
