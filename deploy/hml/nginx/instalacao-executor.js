'use strict';

/**
 * P1, correção bloqueante 1 — apoio à instalação do pacote fechado do executor (fora do caminho privilegiado):
 * arquivosDoPacote deriva, pelos require() relativos transitivos do auxiliar, a lista exata de módulos, mais os modelos
 * do Nginx e o lançador; gerarManifesto produz o manifesto SHA-256 conferido pelo lançador; validarSudoers aceita só a
 * regra que concede o lançador, com env_reset, sem SETENV, curingas, Node, nginx ou systemctl diretos.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUXILIAR = 'deploy/hml/nginx/executor-privilegiado.js';
const LANCADOR = 'deploy/hml/nginx/lancador-executor.sh';
const SUDOERS_MODELO = 'deploy/hml/nginx/sudoers-executor.modelo';
const LANCADOR_INSTALADO = '/opt/safework/executor-nginx/lancador-executor.sh';
const USUARIO = 'safework-cd';
const recusar = (codigo, m) => { throw Object.assign(new Error(m || codigo), { codigo }); };
const ordemBinaria = (a, b) => (a < b ? -1 : Number(a > b));

function arquivosDoPacote(raiz) {
  const vistos = new Set();
  const visitar = (rel) => {
    if (vistos.has(rel)) return;
    vistos.add(rel);
    const fonte = fs.readFileSync(path.join(raiz, rel), 'utf8');
    for (const m of fonte.matchAll(/require\((['"])(\.{1,2}\/[^'"]+)\1\)/g)) {
      let alvo = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[2]));
      if (!alvo.endsWith('.js')) alvo += '.js';
      if (!alvo.startsWith('deploy/') || !fs.existsSync(path.join(raiz, alvo))) recusar('PACOTE_INCOMPLETO', `${rel} → ${m[2]}`);
      visitar(alvo);
    }
  };
  visitar(AUXILIAR);
  const modelos = fs.readdirSync(path.join(raiz, 'deploy/hml/nginx')).filter((n) => n.endsWith('.modelo') && n !== path.basename(SUDOERS_MODELO)).map((n) => `deploy/hml/nginx/${n}`);
  return [...vistos, ...modelos, LANCADOR].sort(ordemBinaria);
}

const gerarManifesto = (raiz) => arquivosDoPacote(raiz)
  .map((rel) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(raiz, rel))).digest('hex')}  ${rel}`).join('\n') + '\n';

function validarSudoers(texto) {
  const linhas = texto.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const esperadas = [`Defaults:${USUARIO} env_reset`, `${USUARIO} ALL=(root) NOPASSWD: ${LANCADOR_INSTALADO}`];
  if (linhas.length !== esperadas.length || linhas.some((l, i) => l !== esperadas[i])) recusar('SUDOERS_INVALIDO', 'o sudoers deve conceder somente o lançador, com env_reset');
  return true;
}

module.exports = { arquivosDoPacote, gerarManifesto, validarSudoers, SUDOERS_MODELO, LANCADOR_INSTALADO };
