'use strict';

/**
 * P1, correção bloqueante 1 — apoio à instalação do pacote fechado do executor (fora do caminho privilegiado):
 * arquivosDoPacote deriva, pelos require() relativos transitivos do auxiliar, a lista exata de módulos, mais os modelos
 * do Nginx e o lançador; gerarManifesto produz o manifesto SHA-256 conferido pelo lançador.
 * P6 — sem sudoers: renderizarUnidadesExecutor produz as unidades systemd do executor (socket local AF_UNIX, 0660, só
 * root e o grupo do agente, uma conexão por vez; instância root com ExecStart fixo e prazo) e recusa qualquer desvio
 * dos modelos versionados.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUXILIAR = 'deploy/hml/nginx/executor-privilegiado.js';
const LANCADOR = 'deploy/hml/nginx/lancador-executor.sh';
const LANCADOR_INSTALADO = `/opt/safework/executor-nginx/${LANCADOR}`;
const UNIDADE_SOCKET_MODELO = 'deploy/hml/nginx/systemd/safework-executor-nginx.socket.modelo';
const UNIDADE_SERVICO_MODELO = 'deploy/hml/nginx/systemd/safework-executor-nginx@.service.modelo';
const SOCKET_EXECUTOR = '/run/safework-executor-nginx/executor.sock';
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
  const modelos = fs.readdirSync(path.join(raiz, 'deploy/hml/nginx'), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.modelo')).map((e) => `deploy/hml/nginx/${e.name}`);
  return [...vistos, ...modelos, LANCADOR].sort(ordemBinaria);
}

const gerarManifesto = (raiz) => arquivosDoPacote(raiz)
  .map((rel) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(raiz, rel))).digest('hex')}  ${rel}`).join('\n') + '\n';

// Diretivas exatas, na ordem, de cada unidade (fora comentários e linhas vazias). Qualquer acréscimo, como Environment,
// ExecStartPre ou ListenStream de rede, é recusado.
const diretivasEsperadas = (usuario) => ({
  socket: ['[Unit]', 'Description=SafeWork CD HML - socket local do executor do Nginx (AF_UNIX, sem rede)',
    '[Socket]', `ListenStream=${SOCKET_EXECUTOR}`, 'SocketUser=root', `SocketGroup=${usuario}`, 'SocketMode=0660', 'DirectoryMode=0755',
    'Accept=yes', 'MaxConnections=1', 'RemoveOnStop=yes', '[Install]', 'WantedBy=sockets.target'],
  servico: ['[Unit]', 'Description=SafeWork CD HML - executor privilegiado do Nginx (uma operação por conexão)', 'CollectMode=inactive-or-failed',
    '[Service]', 'Type=simple', 'User=root', 'Group=root', `ExecStart=${LANCADOR_INSTALADO} --via-unidade`,
    'StandardInput=socket', 'StandardOutput=socket', 'StandardError=journal', 'RuntimeMaxSec=110', 'TimeoutStopSec=5', 'KillMode=control-group',
    'UMask=0077', 'NoNewPrivileges=yes', 'ProtectSystem=full', 'ProtectHome=yes', 'PrivateTmp=yes'],
});
const diretivas = (texto) => texto.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

function renderizarUnidadesExecutor({ socket, servico }, usuario) {
  if (typeof usuario !== 'string' || !/^[a-z_][a-z0-9_-]{0,31}$/.test(usuario) || usuario === 'root') recusar('UNIDADES_INVALIDAS', 'usuário do agente inválido');
  const r = { socket: String(socket).split('USUARIO_DO_AGENTE').join(usuario), servico: String(servico) };
  const esperadas = diretivasEsperadas(usuario);
  for (const nome of ['socket', 'servico']) {
    const linhas = diretivas(r[nome]);
    if (linhas.length !== esperadas[nome].length || linhas.some((l, i) => l !== esperadas[nome][i])) recusar('UNIDADES_INVALIDAS', `${nome}: diferente do modelo versionado`);
  }
  return r;
}

module.exports = { arquivosDoPacote, gerarManifesto, renderizarUnidadesExecutor, UNIDADE_SOCKET_MODELO, UNIDADE_SERVICO_MODELO, SOCKET_EXECUTOR, LANCADOR_INSTALADO };
