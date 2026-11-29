'use strict';
// Lote Sonar C01, provas COMPORTAMENTAIS (em memória): spawn, processo filho, captura, relógio, prazo e SDK falsos; nenhum
// processo, banco, rede ou backup real. O node:test reprova qualquer rejeição não tratada; cada teste também a conta.
const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const CAMINHO_CAPTURA = require.resolve('../../src/services/imagem-backup-captura-dump.service');
const CAMINHO_LANCADOR = require.resolve('../../src/services/imagem-backup-pgdump-lancador.service');
const desfecho = (p, ms = 500) => Promise.race([p.then(() => 'RESOLVEU', (e) => `REJEITOU:${e && e.code}`), new Promise((r) => setTimeout(() => r('PENDENTE'), ms))]);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

let naoTratadas;
const contar = (motivo) => naoTratadas.push(motivo);
beforeEach(() => { naoTratadas = []; process.on('unhandledRejection', contar); });
afterEach(() => { process.off('unhandledRejection', contar); });

describe('S9383 — lançador do pg_dump: captura que rejeita (simulada)', () => {
  // Carrega o lançador com a captura trocada por uma que rejeita; o cache volta ao original em seguida.
  const lancadorComCaptura = (consumir) => {
    const original = require.cache[CAMINHO_CAPTURA];
    delete require.cache[CAMINHO_LANCADOR];
    require.cache[CAMINHO_CAPTURA] = { id: CAMINHO_CAPTURA, filename: CAMINHO_CAPTURA, loaded: true, exports: { criarCapturaDoDump: () => ({ consumir }) } };
    try { return require(CAMINHO_LANCADOR); } finally {
      if (original) require.cache[CAMINHO_CAPTURA] = original; else delete require.cache[CAMINHO_CAPTURA];
      delete require.cache[CAMINHO_LANCADOR];
    }
  };
  const falhaSimulada = () => Object.assign(new Error('falha simulada da captura'), { code: 'CAPTURA_SIMULADA' });
  const spawnFalso = () => () => {
    const filho = new EventEmitter();
    filho.pid = 8801; filho.stdout = new PassThrough(); filho.stderr = new PassThrough();
    setImmediate(() => { filho.emit('spawn'); filho.stdout.end(); filho.stderr.end(); filho.emit('exit', 0, null); filho.emit('close', 0, null); });
    return filho;
  };
  const SPEC = Object.freeze({ executavel: '/usr/bin/pg_dump', argumentos: ['--format=custom', '--no-password', '--snapshot=00000003-0000001B-1', '--dbname=gepi_cap'],
    ambiente: { PGPASSFILE: '/tmp/senha-ficticia', PGHOST: '127.0.0.1', PGPORT: '5432', PGUSER: 'gepi_cap' },
    opcoes: { shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }, saida: { descritor: 99 } });

  for (const [momento, consumir] of [
    ['antes do close (imediata)', () => Promise.reject(falhaSimulada())],
    ['depois do close (tardia)', () => new Promise((_, rejeitar) => setTimeout(() => rejeitar(falhaSimulada()), 30))],
  ]) {
    test(`rejeição ${momento}: fluxos rejeitam com CAPTURA_FALHOU, nada fica pendente nem sem tratamento e o erro original chega a quem consulta a captura`, async () => {
      const { criarLancadorComSpawn } = lancadorComCaptura(consumir);
      const l = criarLancadorComSpawn({ spawn: spawnFalso() });
      const proc = await l.lancar({ ...SPEC });
      assert.deepEqual({ ...(await proc.saida) }, { codigo: 0, sinal: null });
      assert.equal(await desfecho(proc.fluxosFechados), 'REJEITOU:CAPTURA_FALHOU');
      assert.equal(l.situacao()[0].fluxosFechados, true, 'os fluxos contam como fechados');
      assert.equal(await desfecho(l.capturaDaSaida()), 'REJEITOU:CAPTURA_SIMULADA', 'a falha da captura não é descartada');
      await esperar(20);
      assert.equal(naoTratadas.length, 0);
    });
  }
});

describe('S9383 — agendamento: as continuações com void não deixam rejeição sem tratamento', () => {
  const { criarControladorDeExecucao, POLITICA_PADRAO } = require('../../src/services/imagem-backup-agendamento.service');
  const politica = { ...POLITICA_PADRAO, ativa: true, timeoutMs: 1000, maxTentativas: 20, esperaEntreTentativasMs: 0, retencao: { ...POLITICA_PADRAO.retencao } };
  const SUCESSO = { executado: true, estados: { backupOperacionalValido: true, restauracaoComprovada: true } };
  const controlador = (executar, prazoVence = false) => criarControladorDeExecucao({ politica, relogio: () => 1000, executar, alertar: async () => {},
    prazo: () => ({ promessa: prazoVence ? Promise.resolve() : new Promise(() => {}), cancelar: () => {} }) });
  for (const [nome, executar, prazoVence, esperado] of [
    ['sucesso', async () => SUCESSO, false, ['EXECUTADA', null]],
    ['executar rejeita', async () => { throw new Error('x'); }, false, ['FALHOU', 'EXCECAO']],
    ['executar lança de forma síncrona', () => { throw new Error('x'); }, false, ['FALHOU', 'EXCECAO']],
    ['prazo vence e a chamada termina depois', () => new Promise((r) => setTimeout(() => r(SUCESSO), 20)), true, ['FALHOU', 'TIMEOUT']],
    ['prazo vence e a chamada rejeita depois', () => new Promise((_, j) => setTimeout(() => j(new Error('tarde')), 20)), true, ['FALHOU', 'TIMEOUT']],
  ]) {
    test(nome, async () => {
      const c = controlador(executar, prazoVence);
      const r = await c.tick();
      await esperar(60);
      assert.deepEqual([r.acao, r.motivo], esperado);
      assert.equal(naoTratadas.length, 0);
    });
  }
  // Achado do Codex: com o relógio quebrado depois do prazo, registrar('ENCERRADA_APOS_TIMEOUT') lança dentro da continuação.
  for (const [nome, alertar] of [['canal de alerta funciona', null], ['canal de alerta também falha', async () => { throw new Error('alerta fora'); }]]) {
    test(`registro após o timeout falha (${nome}): nada fica sem tratamento, o agendamento bloqueia e a exclusão é liberada`, async () => {
      let quebrar = false;
      const alertas = [];
      const c = criarControladorDeExecucao({ politica, relogio: () => { if (quebrar) throw new Error('relógio quebrado'); return 1000; },
        executar: () => new Promise((r) => setTimeout(() => r(SUCESSO), 20)), prazo: () => ({ promessa: Promise.resolve(), cancelar: () => {} }),
        alertar: alertar ?? (async (a) => { alertas.push(a); }) });
      const r = await c.tick();
      assert.deepEqual([r.acao, r.motivo], ['FALHOU', 'TIMEOUT']);
      const registrosAntes = c.historico().length;
      quebrar = true;
      await esperar(60);
      assert.equal(naoTratadas.length, 0);
      const estado = c.estado();
      assert.equal(estado.emAndamento, false, 'o primeiro void libera a exclusão mesmo com o relógio quebrado');
      assert.equal(estado.bloqueado, true, 'histórico incompleto: bloqueia até reconhecimento humano');
      assert.equal(c.historico().length, registrosAntes, 'nenhum registro parcial');
      assert.equal(c.verificarHistorico().integro, true);
      if (alertar === null) assert.deepEqual(alertas.map((a) => [a.tipo, a.motivo, a.execucaoId]).at(-1), ['AGENDAMENTO_BLOQUEADO', 'REGISTRO_FALHOU', r.execucaoId]);
      quebrar = false;
      assert.deepEqual({ ...(await c.tick()) }, { acao: 'NAO_EXECUTADA', motivo: 'BLOQUEADO_POR_FALHAS' });
    });
  }

  // Achado do Codex: reconhecerFalhas() limpava o bloqueio ANTES de registrar; com o registro falhando, desbloqueava sem reconhecimento registrado.
  for (const [origem, maxTentativas, executarQueBloqueia, falhasEsperadas] of [
    ['limite de tentativas', 1, async () => { throw new Error('x'); }, 1],
    ['registro após o timeout que falhou', 20, () => new Promise((r) => setTimeout(() => r(SUCESSO), 20)), 1],
  ]) {
    test(`reconhecimento com o registro falhando mantém o bloqueio (${origem}); com o relógio restabelecido, novo reconhecimento libera`, async () => {
      let quebrar = false;
      let execucoes = 0;
      let primeira = true;
      const c = criarControladorDeExecucao({ politica: { ...politica, maxTentativas }, relogio: () => { if (quebrar) throw new Error('relógio quebrado'); return 1000; },
        executar: () => { execucoes += 1; if (primeira) { primeira = false; return executarQueBloqueia(); } return SUCESSO; },
        // No cenário do timeout, o prazo vence só na primeira execução (prazo() é chamado antes de executar(), por isso execucoes === 0).
        prazo: () => ({ promessa: maxTentativas !== 1 && execucoes === 0 ? Promise.resolve() : new Promise(() => {}), cancelar: () => {} }), alertar: async () => {} });
      await c.tick();
      if (maxTentativas !== 1) { quebrar = true; await esperar(60); }
      const antes = c.estado();
      assert.equal(antes.bloqueado, true);
      assert.equal(antes.falhasSeguidas, falhasEsperadas);
      const historicoAntes = c.historico().length;

      quebrar = true;
      assert.throws(() => c.reconhecerFalhas(), /relógio quebrado/);
      assert.deepEqual({ ...c.estado() }, { ...antes }, 'falha no registro: nada muda, o agendamento segue bloqueado');
      assert.equal(c.historico().length, historicoAntes, 'nenhum reconhecimento registrado');
      quebrar = false;
      assert.deepEqual({ ...(await c.tick()) }, { acao: 'NAO_EXECUTADA', motivo: 'BLOQUEADO_POR_FALHAS' });
      assert.equal(execucoes, 1, 'nenhuma execução sem reconhecimento registrado');

      assert.equal(c.reconhecerFalhas(), true);
      assert.equal(c.historico().at(-1).evento, 'FALHAS_RECONHECIDAS');
      assert.equal(c.verificarHistorico().integro, true);
      assert.deepEqual([c.estado().bloqueado, c.estado().falhasSeguidas], [false, 0]);
      assert.equal((await c.tick()).acao, 'EXECUTADA');
      assert.equal(execucoes, 2);
      await esperar(20);
      assert.equal(naoTratadas.length, 0);
    });
  }
});

describe('S6671 — PRAZO_VENCIDO como Error: identidade e categoria preservadas', () => {
  test('prazo do Encrypt: o chamador recebe KMS_FALHOU genérico, o observador vê PRAZO e o texto do sentinela não vaza', async () => {
    const P = require('../../src/services/backup-aws-portas.service');
    const vistos = [];
    class KMSClient { send() { return new Promise(() => {}); } }
    class EncryptCommand { constructor(e) { this.input = e; } }
    const porta = P.criarPortaKmsEncrypt({ sdk: { KMSClient, EncryptCommand }, regiao: 'sa-east-1', credenciais: async () => ({}), prazoMs: 5, observador: (c) => vistos.push(c) });
    const pedido = { chaveArn: 'arn:aws:kms:sa-east-1:123456789012:key/11111111-2222-3333-4444-555555555555', contexto: { finalidade: 'teste' }, segredo: Buffer.alloc(32, 1) };
    await assert.rejects(porta.cifrar(pedido), (e) => {
      assert.equal(e.code, 'KMS_FALHOU');
      assert.equal(e.message, 'falha ao cifrar com o KMS');
      assert.doesNotMatch(`${e.stack}${JSON.stringify(e)}`, /prazo do KMS vencido/);
      return true;
    });
    assert.deepEqual(vistos, ['PRAZO']);
  });
});
