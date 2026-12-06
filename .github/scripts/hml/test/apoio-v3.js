'use strict';
// Apoio aos contratos de ciclo depois do corte v3 permanente (P1, correção 6): uma release real com selo CSP-01 (gerada
// uma vez por processo), pedidos v3 e um cliente simulado do executor privilegiado, com o estado do Nginx em memória.
// Não é arquivo de teste (o padrão da suíte é *.test.js).
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const P = require(path.join(RAIZ, 'deploy/hml/cd/protocolo'));
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const COMMIT = 'a'.repeat(40);
const ROTULO = 'hml-20261107T120000-aaaaaaa';
const G_ANTERIOR = '/etc/nginx/safework/geracoes/legado-20261106T120000';
let cache = null;

function releaseV3() {
  if (cache) return cache;
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hml-apoio-v3-'));
  process.on('exit', () => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'release');
  gerarRelease({ saida: dir, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-11-07T12:00:00Z') });
  const selo = S.gerarSelo({ dir, commit: COMMIT, rotulo: ROTULO });
  const releaseSha256 = sha(fs.readFileSync(path.join(dir, 'release.json')));
  const r = JSON.parse(fs.readFileSync(path.join(dir, 'release.json')));
  cache = { dir, commit: COMMIT, rotulo: ROTULO, releaseSha256, selo, blob: P.empacotarComSelo(dir, { commit: COMMIT, rotulo: ROTULO, releaseSha256 }, selo),
    manifestos: { portal: r.portal.manifestoSha256, painel: r.painel.manifestoSha256 } };
  return cache;
}

function pedidoV3(id, agora = Date.now(), extra = {}) {
  const r = releaseV3();
  return { versao: 3, escopo: 'frontend', repositorio: P.REPO, id, commit: r.commit, rotulo: r.rotulo, releaseSha256: r.releaseSha256, blobSha256: sha(r.blob),
    seloCspSha256: sha(r.selo), permitirAnterior: false, criadoEm: new Date(agora).toISOString(), expiraEm: new Date(agora + 480000).toISOString(), ...extra };
}

// Cliente simulado: mesmo contrato do cliente real (estado, conferir, preparar, ativar e restaurar por ID).
function clienteSimulado(nginx) {
  return {
    estado: () => ({ geracao: nginx.ativa, manifestoSha256: 'f'.repeat(64) }),
    conferir: ({ geracao }) => ({ geracao, manifestoSha256: 'f'.repeat(64) }),
    preparar: () => ({ rotulo: ROTULO, geracao: `/etc/nginx/safework/geracoes/${ROTULO}` }),
    ativar: () => { const anterior = nginx.ativa; nginx.ativa = `/etc/nginx/safework/geracoes/${ROTULO}`; return { anterior, ativa: nginx.ativa }; },
    restaurar: () => { nginx.ativa = G_ANTERIOR; return { ativa: G_ANTERIOR }; },
  };
}
const nginxInicial = () => ({ ativa: G_ANTERIOR });
const CSP_HABILITADA = Object.freeze({ ativacao: 'HABILITADA', rollbackCsp04: 'VALIDADO', executorHomologado: 'ENSAIO', executor: { lancador: '/opt/safework/executor-nginx/deploy/hml/nginx/lancador-executor.sh' } });
const POLITICAS = Object.freeze({ 'portal/index.html': "default-src 'none'" });

module.exports = { releaseV3, pedidoV3, clienteSimulado, nginxInicial, CSP_HABILITADA, POLITICAS, COMMIT, ROTULO };
