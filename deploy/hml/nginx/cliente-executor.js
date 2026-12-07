'use strict';

/**
 * P1 — lado do agente: só chama o lançador fixo por `sudo -n`, sem shell e com argumentos em lista fechada (o lançador
 * confere o pacote e o auxiliar revalida tudo). A credencial temporária do agente segue apenas pelo stdin do `preparar`.
 * Uma operação só é confirmada com exit code 0, sem sinal nem erro, e uma única linha JSON `ok:true` com resultado
 * objeto; qualquer outra saída é falha. De `ok:false` só se aproveita um código sanitizado. Sem homologação, recusa.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SUDO = '/usr/bin/sudo';
// P4 B1: o executor encerra cada operação no próprio orçamento (ORCAMENTO_OPERACAO_MS), com folga para sudo e lançador;
// estourado este prazo, o SIGTERM vai ao sudo, que o repassa, mas isso não prova o fim da operação: a trava do executor
// fica e a resposta é EXECUTOR_SEM_RESPOSTA (estado incerto para o agente).
const TEMPO_CLIENTE_MS = 120000;
const CODIGO = /^[A-Z][A-Z0-9_]{0,63}$/;
const recusar = (codigo) => { throw Object.assign(new Error(codigo), { codigo }); };
const credenciaisDoAmbiente = () => ({ AccessKeyId: process.env.AWS_ACCESS_KEY_ID, SecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY, SessionToken: process.env.AWS_SESSION_TOKEN });

function criarClienteExecutor(csp, { spawn = (bin, argv, op) => spawnSync(bin, argv, op), credenciais = credenciaisDoAmbiente } = {}) {
  if (!csp || typeof csp.executorHomologado !== 'string' || csp.executorHomologado.length === 0) recusar('EXECUTOR_NGINX_NAO_HOMOLOGADO');
  const lancador = csp.executor && csp.executor.lancador;
  if (typeof lancador !== 'string' || !path.isAbsolute(lancador) || path.normalize(lancador) !== lancador) recusar('EXECUTOR_INVALIDO');
  function chamar(op, args = {}, entrada = '') {
    const argv = ['-n', lancador, '--op', op, ...Object.entries(args).flatMap(([k, v]) => [`--${k}`, String(v)])];
    const r = spawn(SUDO, argv, { input: entrada, encoding: 'utf8', timeout: TEMPO_CLIENTE_MS, maxBuffer: 64 * 1024 });
    const linhas = String((r && r.stdout) || '').split('\n').filter((l) => l.length > 0);
    let resposta = null;
    if (linhas.length === 1) { try { resposta = JSON.parse(linhas[0]); } catch { resposta = null; } }
    const terminou = r && !r.error && !r.signal && r.status === 0;
    if (terminou && resposta && resposta.ok === true && resposta.resultado && typeof resposta.resultado === 'object' && !Array.isArray(resposta.resultado)) return resposta.resultado;
    if (r && !r.error && !r.signal && r.status !== 0 && resposta && resposta.ok === false && CODIGO.test(resposta.codigo || '')) recusar(resposta.codigo);
    return recusar(terminou || (r && r.status !== 0 && !r.signal && !r.error) ? 'EXECUTOR_FALHOU' : 'EXECUTOR_SEM_RESPOSTA');
  }
  return {
    estado: () => chamar('estado'),
    conferir: (a) => chamar('conferir', a),
    preparar: ({ id }) => {
      const c = credenciais();
      if (!c || !['AccessKeyId', 'SecretAccessKey', 'SessionToken'].every((k) => typeof c[k] === 'string' && c[k].length > 0)) recusar('CREDENCIAL_TEMPORARIA_OBRIGATORIA');
      return chamar('preparar', { id }, JSON.stringify({ AccessKeyId: c.AccessKeyId, SecretAccessKey: c.SecretAccessKey, SessionToken: c.SessionToken }));
    },
    ativar: ({ id }) => chamar('ativar', { id }),
    restaurar: ({ id }) => chamar('restaurar', { id }),
  };
}

module.exports = { criarClienteExecutor, SUDO, TEMPO_CLIENTE_MS };
