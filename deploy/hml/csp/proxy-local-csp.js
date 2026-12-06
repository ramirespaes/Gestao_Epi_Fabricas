'use strict';

/**
 * CSP-05 — políticas CSP do proxy local (5800) a partir do selo CSP-01 da release servida.
 *
 * carregarPoliticasLocais: confere o selo contra a release com o verificarSelo da CSP-01 (que regenera o selo a partir do
 * pacote, então política desatualizada, trocada ou de outra release é recusada) e exige que a árvore servida pelo proxy
 * seja byte a byte o Portal da release (manifesto-portal.sha256). Devolve a política de cada caminho, pelos perfis do selo,
 * e a conferência de cada arquivo entregue durante o serviço. Qualquer divergência lança: o proxy não inicia.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { verificarSelo } = require('./selo-csp');

class RecusaProxyLocal extends Error {
  constructor(codigo, mensagem) { super(mensagem || codigo); this.name = 'RecusaProxyLocal'; this.codigo = codigo; }
}
const recusar = (codigo, mensagem) => { throw new RecusaProxyLocal(codigo, mensagem); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const ordemBinaria = (a, b) => (a < b ? -1 : Number(a > b));

function lerManifesto(texto) {
  const mapa = new Map();
  for (const linha of texto.split('\n').filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(linha);
    if (!m) recusar('RELEASE_INVALIDA', 'manifesto do Portal ilegível');
    mapa.set(m[2], m[1]);
  }
  return mapa;
}

function arquivosDe(raiz, rel = '') {
  return fs.readdirSync(path.join(raiz, rel), { withFileTypes: true }).flatMap((e) => {
    const filho = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return arquivosDe(raiz, filho);
    if (!e.isFile()) recusar('PACOTE_DIVERGENTE', `${filho}: não é arquivo regular`);
    return [filho];
  });
}

function carregarPoliticasLocais({ release, selo, raiz }) {
  let bytesSelo;
  try { bytesSelo = fs.readFileSync(selo); } catch { recusar('SELO_AUSENTE', 'selo CSP não informado ou ilegível'); }
  let bytesRelease; let manifestoTexto;
  try {
    bytesRelease = fs.readFileSync(path.join(release, 'release.json'));
    manifestoTexto = fs.readFileSync(path.join(release, 'manifesto-portal.sha256'), 'utf8');
  } catch { recusar('RELEASE_INVALIDA', 'release sem release.json ou manifesto do Portal'); }
  let identidade;
  try { identidade = JSON.parse(bytesRelease); } catch { recusar('RELEASE_INVALIDA', 'release.json ilegível'); }
  const { commit, rotulo } = identidade;
  const s = verificarSelo({ dir: release, selo: bytesSelo, commit, rotulo, releaseSha256: sha256(bytesRelease) });
  const politicas = JSON.parse(bytesSelo).politicas;

  const manifesto = lerManifesto(manifestoTexto);
  const servidos = arquivosDe(raiz).sort(ordemBinaria);
  if (servidos.join('\n') !== [...manifesto.keys()].sort(ordemBinaria).join('\n')) recusar('PACOTE_DIVERGENTE', 'a árvore servida não tem os mesmos arquivos do Portal selado');
  for (const rel of servidos) {
    if (sha256(fs.readFileSync(path.join(raiz, rel))) !== manifesto.get(rel)) recusar('PACOTE_DIVERGENTE', `${rel}: conteúdo diferente do Portal selado`);
  }

  const cspPara = (caminho) => {
    let rel = caminho.replace(/^\/+/, '');
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    if (!rel.endsWith('.html')) return null;
    for (const variante of ['atendimento', 'previa']) if (politicas[variante].paginas.includes(rel)) return politicas[variante].politica;
    return politicas.portal.politica;
  };
  const conferirArquivo = (rel, bytes) => manifesto.has(rel) && sha256(bytes) === manifesto.get(rel);
  return { identidade: { commit, rotulo, seloSha256: s.seloSha256 }, cspPara, conferirArquivo };
}

module.exports = { carregarPoliticasLocais, RecusaProxyLocal };
