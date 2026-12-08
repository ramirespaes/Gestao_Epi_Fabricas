'use strict';

/**
 * P1/P6 — lado do agente: sem privilégio e sem sudo. Chama só a ponte fixa (ponte-executor.js) com o Node em execução,
 * sem shell, com argumentos em lista fechada e ambiente vazio; a ponte fala com a unidade root do executor pelo socket
 * local da configuração. A credencial temporária segue apenas pelo stdin do `preparar`. Uma operação só é confirmada
 * com exit code 0, sem sinal nem erro, e uma única linha JSON `ok:true` com resultado objeto; qualquer outra saída é
 * falha. De `ok:false` só se aproveita um código sanitizado. Sem homologação, recusa.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PONTE = path.join(__dirname, 'ponte-executor.js');
const PONTE_SEM_RESPOSTA = 3;
// P4 B1: o executor encerra cada operação no próprio orçamento (ORCAMENTO_OPERACAO_MS). P6: a instância da unidade
// termina por RuntimeMaxSec antes deste prazo; sem resposta válida, a trava do executor fica e a resposta é
// EXECUTOR_SEM_RESPOSTA (estado incerto para o agente).
const TEMPO_CLIENTE_MS = 120000;
const CODIGO = /^[A-Z][A-Z0-9_]{0,63}$/;
const recusar = (codigo) => { throw Object.assign(new Error(codigo), { codigo }); };
const credenciaisDoAmbiente = () => ({ AccessKeyId: process.env.AWS_ACCESS_KEY_ID, SecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY, SessionToken: process.env.AWS_SESSION_TOKEN });

function criarClienteExecutor(csp, { spawn = (bin, argv, op) => spawnSync(bin, argv, op), credenciais = credenciaisDoAmbiente } = {}) {
  if (!csp || typeof csp.executorHomologado !== 'string' || csp.executorHomologado.length === 0) recusar('EXECUTOR_NGINX_NAO_HOMOLOGADO');
  const socket = csp.executor && csp.executor.socket;
  if (typeof socket !== 'string' || !path.isAbsolute(socket) || path.normalize(socket) !== socket) recusar('EXECUTOR_INVALIDO');
  function chamar(op, args = {}, entrada = '') {
    const argv = [PONTE, socket, '--op', op, ...Object.entries(args).flatMap(([k, v]) => [`--${k}`, String(v)])];
    const r = spawn(process.execPath, argv, { input: entrada, encoding: 'utf8', env: {}, timeout: TEMPO_CLIENTE_MS, maxBuffer: 64 * 1024 });
    const linhas = String((r && r.stdout) || '').split('\n').filter((l) => l.length > 0);
    let resposta = null;
    if (linhas.length === 1) { try { resposta = JSON.parse(linhas[0]); } catch { resposta = null; } }
    const terminou = r && !r.error && !r.signal && r.status === 0;
    if (terminou && resposta && resposta.ok === true && resposta.resultado && typeof resposta.resultado === 'object' && !Array.isArray(resposta.resultado)) return resposta.resultado;
    if (r && !r.error && !r.signal && r.status !== 0 && resposta && resposta.ok === false && CODIGO.test(resposta.codigo || '')) recusar(resposta.codigo);
    const falhaConhecida = terminou || (r && r.status !== 0 && r.status !== PONTE_SEM_RESPOSTA && !r.signal && !r.error);
    return recusar(falhaConhecida ? 'EXECUTOR_FALHOU' : 'EXECUTOR_SEM_RESPOSTA');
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

module.exports = { criarClienteExecutor, PONTE, TEMPO_CLIENTE_MS };
