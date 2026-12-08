'use strict';
// Apoio dos testes da P4 no executor privilegiado real (executar): raiz root simulada, geração preparada pelo próprio
// `preparar`, /proc do Nginx simulado e comandos simulados (com o timeout recebido registrado). Não é arquivo de teste.
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const EX = require(path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado'));
const { releaseV3, pedidoV3 } = require('./apoio-v3');
const { criarNginxSimulado, raizAtravessavel } = require('./apoio-proc-nginx');
let raiz = null;

const CONTA = '123456789012';
const PAPEL = 'safework-hml-agente';
const VALORES = {
  DOMINIO_PORTAL: 'app.hml.exemplo.test', DOMINIO_PAINEL: 'admin.hml.exemplo.test', PORTA_BACKEND: '3000', LIMITE_CORPO: '10m', HSTS_MAX_AGE: '300',
  CERTIFICADO_PORTAL: '/etc/ssl/exemplo/portal.pem', CHAVE_PORTAL: '/etc/ssl/exemplo/portal.key', CERTIFICADO_PAINEL: '/etc/ssl/exemplo/painel.pem',
  CHAVE_PAINEL: '/etc/ssl/exemplo/painel.key', DESTINO_RAIZ_PORTAL: '/portal/index.html', DESTINO_RAIZ_PAINEL: '/painel-privado/index.html',
  RAIZ_ACME: '/var/www/acme', REDE_VERIFICACAO: '203.0.113.0/24', ARQUIVO_LOG_ACESSO_PORTAL: '/var/log/nginx/safework-portal-acesso.log',
};
// Resultado de um comando morto pelo timeout do spawnSync.
const SEM_RESPOSTA = Object.freeze({ status: null, signal: 'SIGKILL', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
// Comando que nem chegou a ser executado (falha do spawn): prova objetiva de que nada foi sinalizado.
const NAO_EXECUTADO = Object.freeze({ status: null, signal: null, error: Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' }) });

// comando(bin, args, op, ambiente): devolve um resultado para substituir o padrão (status 0 e reload simulado).
async function preparado(base, opcoesNginx = {}, { comando, cfgExtra = {}, limites } = {}) {
  // A raiz root simulada fica numa cadeia atravessável pelo Nginx (exigida pelo executor); `base` continua sendo dos testes.
  raiz = raiz || raizAtravessavel('p4amb-');
  const d = fs.mkdtempSync(path.join(raiz, 'amb-'));
  fs.chmodSync(d, 0o755);
  const etc = path.join(d, 'etc'); fs.mkdirSync(etc, { mode: 0o755 });
  const dirs = {}; for (const n of ['geracoes', 'manifestos', 'custodia', 'registros']) { dirs[n] = path.join(etc, n); fs.mkdirSync(dirs[n], { mode: 0o755 }); }
  fs.chmodSync(dirs.geracoes, 0o755); // como na instalação: o worker do Nginx atravessa geracoes, qualquer que seja o umask
  fs.chmodSync(etc, 0o755);
  const legado = path.join(dirs.geracoes, 'legado-20261206T120000'); fs.mkdirSync(legado, { mode: 0o755 });
  fs.writeFileSync(path.join(legado, 'site.conf'), 'server {}\n', { mode: 0o644 });
  const link = path.join(etc, 'ativa'); fs.symlinkSync(legado, link);
  const cfgBruta = { homologacao: 'ENSAIO', ...dirs, link, bases: { portal: '/var/www/hml/portal', painel: '/var/www/hml/painel' }, valores: VALORES,
    nginx: '/usr/sbin/nginx', systemctl: '/usr/bin/systemctl', servico: 'nginx',
    aws: { binario: '/usr/local/bin/aws', bucket: 'safework-hml-releases', conta: CONTA, regiao: 'sa-east-1', papel: PAPEL }, ...cfgExtra };
  const arquivo = path.join(etc, 'executor-nginx.json'); fs.writeFileSync(arquivo, JSON.stringify(cfgBruta), { mode: 0o644 });
  const cfg = EX.lerConfig(arquivo, { uid: process.getuid() });
  const nginx = criarNginxSimulado(base, opcoesNginx);
  const chamadas = []; const timeouts = [];
  const a = { d, cfg, arquivo, nginx, chamadas, timeouts, legado, link };
  a.exec = (bin, args, op = {}) => {
    chamadas.push([bin, ...args].join(' ')); timeouts.push(op.timeout);
    const r = comando && comando(bin, args, op, a);
    if (r) return r;
    if (args[0] === 'reload') nginx.aoRecarregar();
    return { status: 0 };
  };
  const r = releaseV3(); const pedido = pedidoV3('900-1');
  const objetos = new Map([['hml/pedidos/900-1.json', JSON.stringify(pedido)], ['hml/blobs/900-1.json', r.blob]]);
  const s3 = { identidade: () => ({ Account: CONTA, Arn: `arn:aws:sts::${CONTA}:assumed-role/${PAPEL}/i-p4` }), obter: (k) => (objetos.has(k) ? Buffer.from(objetos.get(k)) : null) };
  await EX.executar(cfg, 'preparar', { id: '900-1' }, { exec: a.exec, s3 });
  a.nova = path.join(cfg.geracoes, r.rotulo);
  a.opcoes = (extra = {}) => ({ exec: a.exec, recarga: { ...nginx.recarga, ...(limites ? { limites } : {}) }, ...extra });
  a.ativar = (extra) => EX.executar(cfg, 'ativar', { id: '900-1' }, a.opcoes(extra));
  a.restaurar = (extra) => EX.executar(cfg, 'restaurar', { id: '900-1' }, a.opcoes(extra));
  a.ativa = () => fs.realpathSync(link);
  a.marcador = path.join(cfg.registros, '.estado-incerto');
  a.trava = path.join(cfg.registros, '.trava-executor');
  a.recargas = () => chamadas.filter((c) => c.endsWith('reload nginx')).length;
  return a;
}

module.exports = { preparado, SEM_RESPOSTA, NAO_EXECUTADO, VALORES };
