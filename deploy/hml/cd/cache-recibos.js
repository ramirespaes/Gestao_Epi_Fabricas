'use strict';
const crypto = require('node:crypto');
const { exigir } = require('./protocolo');

const ARQUIVO = 'recibos-validados.json';
const SHA = /^[a-f0-9]{64}$/;
const estados = new Set(['SUCESSO', 'RECUSADO', 'FALHOU', 'CRITICO']);
const mesmaMeta = (a, b) => a && b && a.versionId === b.versionId && a.etag === b.etag && a.tamanho === b.tamanho && a.modificado === b.modificado;
const metaValida = m => m && typeof m.versionId === 'string' && m.versionId.length > 0
  && typeof m.etag === 'string' && /^"[^"\r\n]{1,128}"$/.test(m.etag)
  && Number.isSafeInteger(m.tamanho) && m.tamanho >= 0
  && typeof m.modificado === 'string' && Number.isFinite(Date.parse(m.modificado));

function abrirCache({ A, base, recibos, prefixo, s3 }) {
  exigir(recibos instanceof Map && ['hml', 'hml-backend'].includes(prefixo), 'FILA_INVALIDA');
  let entradas = {};
  try {
    const texto = A.comArquivo(base, ARQUIVO, arquivo => {
      if (!arquivo) return null;
      const i = arquivo.info;
      exigir(i.uid === process.getuid() && (i.mode & 0o777) === 0o600 && i.size <= 512 * 1024, 'CACHE_INVALIDO');
      return arquivo.ler().toString('utf8');
    });
    if (texto !== null) {
      const v = JSON.parse(texto);
      exigir(v && v.versao === 2 && v.prefixo === prefixo && v.entradas && typeof v.entradas === 'object' && !Array.isArray(v.entradas), 'CACHE_INVALIDO');
      for (const [id, e] of Object.entries(v.entradas)) {
        exigir(/^[1-9][0-9]{0,19}-[1-9][0-9]{0,5}$/.test(id) && e && metaValida(e.meta) && SHA.test(e.sha256)
          && estados.has(e.estado) && (prefixo === 'hml-backend' || e.estado !== 'CRITICO')
          && (prefixo === 'hml' || e.estado !== 'FALHOU')
          && (e.estado !== 'CRITICO' || (metaValida(e.resolucao) && SHA.test(e.sha256Resolucao) && SHA.test(e.estadoLocal))), 'CACHE_INVALIDO');
      }
      entradas = v.entradas;
    }
  } catch { entradas = {}; }
  let mudou = false;
  async function verificar(id, validar, localCritico) {
    const key = `${prefixo}/recibos/${id}.json`;
    const meta = recibos.get(key);
    if (!meta || meta.excluido) {
      if (entradas[id]) { delete entradas[id]; mudou = true; }
      return false;
    }
    exigir(metaValida(meta), 'FILA_INVALIDA');
    const resolucao = recibos.get(`${prefixo}/recibos/${id}.resolucao.json`);
    const anterior = entradas[id];
    const estadoLocal = anterior?.estado === 'CRITICO' && localCritico ? localCritico() : null;
    if (anterior && meta.versionId !== 'null' && mesmaMeta(anterior.meta, meta)
      && (anterior.estado !== 'CRITICO' || (resolucao && !resolucao.excluido && resolucao.versionId !== 'null' && mesmaMeta(anterior.resolucao, resolucao)
        && estadoLocal === anterior.estadoLocal))) return true;
    const recebido = await s3.getReciboAtual(key);
    exigir(recebido && Buffer.isBuffer(recebido.bytes) && recebido.versionId === meta.versionId, 'RECIBO_DIVERGENTE');
    const bytes = recebido.bytes;
    let resolucaoBytes = null;
    if (resolucao && !resolucao.excluido) {
      exigir(metaValida(resolucao), 'FILA_INVALIDA');
      const recebida = await s3.getReciboAtual(`${prefixo}/recibos/${id}.resolucao.json`);
      exigir(recebida && Buffer.isBuffer(recebida.bytes) && recebida.versionId === resolucao.versionId, 'RECIBO_DIVERGENTE');
      resolucaoBytes = recebida.bytes;
    }
    const resultado = await validar(bytes, resolucaoBytes);
    const estado = typeof resultado === 'string' ? resultado : resultado?.estado;
    exigir(estados.has(estado), 'RECIBO_INVALIDO_OU_CRITICO');
    const sha256Resolucao = estado === 'CRITICO' ? resultado.sha256Resolucao : null;
    exigir(estado !== 'CRITICO' || (resolucao && !resolucao.excluido && SHA.test(sha256Resolucao) && typeof localCritico === 'function'), 'RECIBO_INVALIDO_OU_CRITICO');
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    exigir(!anterior || (mesmaMeta(anterior.meta, meta) && anterior.sha256 === sha256
      && (anterior.estado !== 'CRITICO' || (mesmaMeta(anterior.resolucao, resolucao)
        && anterior.sha256Resolucao === sha256Resolucao))), 'RECIBO_DIVERGENTE');
    if (meta.versionId === 'null' || (estado === 'CRITICO' && resolucao.versionId === 'null')) {
      if (entradas[id]) delete entradas[id];
    } else entradas[id] = { meta, sha256, estado,
      ...(estado === 'CRITICO' ? { resolucao, sha256Resolucao, estadoLocal: localCritico() } : {}) };
    mudou = true;
    return true;
  }
  function salvar() {
    if (mudou) A.escreverAtomico(base, ARQUIVO, JSON.stringify({ versao: 2, prefixo, entradas }), 0o600, 0o600);
  }
  return { verificar, salvar };
}

module.exports = { abrirCache };
