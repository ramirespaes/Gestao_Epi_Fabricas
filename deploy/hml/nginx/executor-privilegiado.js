'use strict';

/**
 * P1 — auxiliar privilegiado do Nginx (lado root), iniciado apenas pelo lançador conferido (lancador-executor.sh).
 * O agente não escreve nada do Nginx e não é fonte de autorização: `preparar` recebe só o ID do pedido e lê pedido e
 * blob DIRETAMENTE do S3 (credencial temporária recebida pelo stdin, identidade STS e conta conferidas), extrai o blob
 * uma vez em custódia root, revalida release e selo nessa cópia, gera a configuração e grava um registro de aprovação
 * root. `ativar` só aceita a geração desse registro (pedido ainda válido, manifesto conferido), registra o ponto
 * anterior antes de apontar e exige `nginx -t` antes da recarga. `restaurar` só volta ao anterior registrado aqui.
 *
 * A execução real continua bloqueada: só roda com HOMOLOGACAO_APROVADA definida no código (depois do ensaio e de
 * autorização própria) e igual à da configuração.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const AT = require('./ativacao-csp');
const P = require('../cd/protocolo');
const { verificarSelo } = require('../csp/selo-csp');
const { hashDiretorio } = require('../cd/recuperacao-csp');

const CONFIG_PADRAO = '/etc/safework/executor-nginx.json';
const HOMOLOGACAO_APROVADA = null;

class ErroExecutor extends Error {
  constructor(codigo, mensagem) { super(mensagem || codigo); this.name = 'ErroExecutor'; this.codigo = codigo; }
}
const recusar = (codigo, mensagem) => { throw new ErroExecutor(codigo, mensagem); };
const exigir = (ok, codigo, mensagem) => { if (!ok) recusar(codigo, mensagem); };
const ordemBinaria = (a, b) => (a < b ? -1 : Number(a > b));
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;
const ROTULO = /^hml-\d{8}T\d{6}-[0-9a-f]{7}(-retroativo)?$/;
const GERACAO = /^(hml-\d{8}T\d{6}-[0-9a-f]{7}(-retroativo)?|legado-\d{8}T\d{6})$/;
const MAX_OBJETO = 64 * 1024 * 1024;

const CHAVES_CONFIG = 'aws,bases,custodia,geracoes,homologacao,link,manifestos,nginx,registros,servico,systemctl,valores';
const CHAVES_AWS = 'binario,bucket,conta,papel,regiao';
const OPERACOES = { estado: [], conferir: ['geracao', 'manifestoSha256'], preparar: ['id'], ativar: ['id'], restaurar: ['id'] };

const absolutoReal = (p) => typeof p === 'string' && path.isAbsolute(p) && path.normalize(p) === p && fs.realpathSync(p) === p;

// Caminho privilegiado: absoluto, sem links em nenhum componente, do dono esperado e sem escrita de grupo/outros.
function exigirPrivilegiado(p, uid) {
  let st;
  try { exigir(absolutoReal(p), 'CONFIG_NAO_PRIVILEGIADA', `${p}: precisa ser absoluto e sem links`); st = fs.lstatSync(p); }
  catch (e) { if (e instanceof ErroExecutor) throw e; recusar('CONFIG_NAO_PRIVILEGIADA', `${p}: inacessível`); }
  exigir(st.uid === uid && (st.mode & 0o022) === 0, 'CONFIG_NAO_PRIVILEGIADA', `${p}: dono ou permissões não privilegiadas`);
}

function lerConfig(arquivo = CONFIG_PADRAO, { uid = 0 } = {}) {
  exigirPrivilegiado(arquivo, uid);
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { recusar('CONFIG_INVALIDA', 'configuração ilegível'); }
  exigir(cfg && typeof cfg === 'object' && Object.keys(cfg).sort(ordemBinaria).join(',') === CHAVES_CONFIG, 'CONFIG_INVALIDA', 'chaves da configuração');
  for (const d of [cfg.geracoes, cfg.manifestos, cfg.custodia, cfg.registros, path.dirname(cfg.link || '')]) exigirPrivilegiado(d, uid);
  exigir(typeof cfg.link === 'string' && path.isAbsolute(cfg.link), 'CONFIG_INVALIDA', 'link');
  exigir(cfg.bases && Object.keys(cfg.bases).sort(ordemBinaria).join(',') === 'painel,portal' && Object.values(cfg.bases).every((b) => typeof b === 'string' && path.isAbsolute(b)), 'CONFIG_INVALIDA', 'bases');
  exigir([cfg.nginx, cfg.systemctl].every((b) => typeof b === 'string' && path.isAbsolute(b)) && /^[a-z][a-z0-9.@-]*$/.test(cfg.servico || ''), 'CONFIG_INVALIDA', 'binários');
  exigir(cfg.valores && typeof cfg.valores === 'object' && !Array.isArray(cfg.valores), 'CONFIG_INVALIDA', 'valores');
  exigir(typeof cfg.homologacao === 'string' && cfg.homologacao.length > 0, 'CONFIG_INVALIDA', 'homologacao');
  const a = cfg.aws;
  exigir(a && Object.keys(a).sort(ordemBinaria).join(',') === CHAVES_AWS && path.isAbsolute(a.binario || '') && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(a.bucket || '')
    && /^[0-9]{12}$/.test(a.conta || '') && /^[a-z]{2}-[a-z]+-[1-9]$/.test(a.regiao || '') && /^[A-Za-z0-9+=,.@_-]{1,64}$/.test(a.papel || ''), 'CONFIG_INVALIDA', 'aws');
  return cfg;
}

function autorizarExecucao(cfg) {
  exigir(HOMOLOGACAO_APROVADA !== null && cfg.homologacao === HOMOLOGACAO_APROVADA, 'EXECUTOR_NGINX_NAO_HOMOLOGADO', 'execução privilegiada real ainda não homologada');
}

function lerArgumentos(argv) {
  exigir(Array.isArray(argv) && argv.length % 2 === 0 && argv[0] === '--op' && Object.hasOwn(OPERACOES, argv[1]), 'ARGUMENTOS_INVALIDOS');
  const op = argv[1]; const args = {};
  for (let i = 2; i < argv.length; i += 2) {
    const chave = /^--([A-Za-z0-9]+)$/.exec(argv[i]);
    exigir(chave && OPERACOES[op].includes(chave[1]) && !Object.hasOwn(args, chave[1]) && typeof argv[i + 1] === 'string', 'ARGUMENTOS_INVALIDOS');
    args[chave[1]] = argv[i + 1];
  }
  exigir(Object.keys(args).sort(ordemBinaria).join(',') === OPERACOES[op].join(','), 'ARGUMENTOS_INVALIDOS');
  if (args.id !== undefined) exigir(P.ID.test(args.id), 'ARGUMENTOS_INVALIDOS');
  return { op, args };
}

// Leitor S3 somente leitura, com a credencial temporária do agente recebida pelo stdin (nunca em argv ou log).
function criarLeitorS3(aws, credenciais, { exec = (bin, argv, op) => spawnSync(bin, argv, op) } = {}) {
  exigir(credenciais && ['AccessKeyId', 'SecretAccessKey', 'SessionToken'].every((k) => typeof credenciais[k] === 'string' && credenciais[k].length > 0), 'CREDENCIAL_TEMPORARIA_OBRIGATORIA');
  const privado = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'executor-s3-'));
  const env = { PATH: '/usr/bin:/bin', HOME: privado, AWS_REGION: aws.regiao, AWS_DEFAULT_REGION: aws.regiao, AWS_EC2_METADATA_DISABLED: 'true',
    AWS_ACCESS_KEY_ID: credenciais.AccessKeyId, AWS_SECRET_ACCESS_KEY: credenciais.SecretAccessKey, AWS_SESSION_TOKEN: credenciais.SessionToken };
  const rodar = (argv) => {
    const r = exec(aws.binario, [...argv, '--region', aws.regiao, '--output', 'json', '--no-cli-pager'], { env, timeout: 30000, maxBuffer: 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0 && /\(NoSuchKey\)/.test(String(r.stderr || ''))) return null;
    exigir(r && r.status === 0 && !r.signal && !r.error, 'S3_OPERACAO_FALHOU');
    return String(r.stdout || '');
  };
  return {
    identidade: () => JSON.parse(rodar(['sts', 'get-caller-identity'])),
    obter: (chave) => {
      exigir(/^hml\/(pedidos|blobs)\/[1-9][0-9]{0,19}-[1-9][0-9]{0,5}\.json$/.test(chave), 'CHAVE_INVALIDA');
      const arquivo = path.join(privado, `obj-${crypto.randomUUID()}`);
      try {
        if (rodar(['s3api', 'get-object', '--bucket', aws.bucket, '--key', chave, '--expected-bucket-owner', aws.conta, arquivo]) === null) return null;
        exigir(fs.statSync(arquivo).size <= MAX_OBJETO, 'TAMANHO');
        return fs.readFileSync(arquivo);
      } finally { fs.rmSync(arquivo, { force: true }); }
    },
  };
}

function executorLocal(cfg, exec) {
  const filho = (p) => {
    try {
      exigir(typeof p === 'string' && path.isAbsolute(p) && path.dirname(p) === cfg.geracoes && GERACAO.test(path.basename(p)) && fs.realpathSync(p) === p && fs.lstatSync(p).isDirectory(), 'CAMINHO_NAO_PERMITIDO', p);
    } catch (e) { if (e instanceof ErroExecutor) throw e; recusar('CAMINHO_NAO_PERMITIDO', String(p)); }
    return p;
  };
  return {
    filho,
    geracaoAtiva: async () => filho(path.resolve(path.dirname(cfg.link), fs.readlinkSync(cfg.link))),
    apontar: async (dir) => {
      filho(dir);
      const tmp = `${cfg.link}.novo-${process.pid}`;
      fs.rmSync(tmp, { force: true });
      fs.symlinkSync(dir, tmp);
      fs.renameSync(tmp, cfg.link);
    },
    testar: async () => exec(cfg.nginx, ['-t']).status === 0,
    recarregar: async () => { exigir(exec(cfg.systemctl, ['reload', cfg.servico]).status === 0, 'NGINX_RECARGA_FALHOU'); },
  };
}

const lerJson = (arq, codigo) => { try { return JSON.parse(fs.readFileSync(arq, 'utf8')); } catch { return recusar(codigo); } };
const gravarUnico = (arq, texto, codigo) => {
  if (fs.existsSync(arq)) { exigir(fs.readFileSync(arq, 'utf8') === texto, codigo, `${path.basename(arq)} já registrado com outro conteúdo`); return; }
  fs.writeFileSync(arq, texto, { flag: 'wx', mode: 0o600 });
};

async function preparar(cfg, { id }, { s3, agora }) {
  exigir(s3 && typeof s3.obter === 'function', 'CREDENCIAL_TEMPORARIA_OBRIGATORIA');
  const ident = s3.identidade();
  exigir(ident && ident.Account === cfg.aws.conta && typeof ident.Arn === 'string' && ident.Arn.startsWith(`arn:aws:sts::${cfg.aws.conta}:assumed-role/${cfg.aws.papel}/`), 'IDENTIDADE_AWS_DIVERGENTE');
  const bPedido = s3.obter(`hml/pedidos/${id}.json`);
  exigir(bPedido !== null, 'PEDIDO_AUSENTE');
  const pedido = P.json(bPedido);
  exigir(pedido && pedido.versao === 3 && pedido.escopo === 'frontend', 'PEDIDO_NAO_V3');
  P.validarEstruturaPedido(pedido);
  exigir(pedido.id === id, 'ID_DIVERGENTE');
  P.validarPedido(pedido, agora());
  const blob = s3.obter(`hml/blobs/${id}.json`);
  exigir(blob !== null, 'BLOB_AUSENTE');
  exigir(sha256(blob) === pedido.blobSha256, 'BLOB_DIVERGENTE');

  const registro = path.join(cfg.registros, `${id}.json`);
  const resumo = { id, pedidoSha256: sha256(bPedido), blobSha256: pedido.blobSha256, seloCspSha256: pedido.seloCspSha256, commit: pedido.commit, rotulo: pedido.rotulo,
    releaseSha256: pedido.releaseSha256, permitirAnterior: pedido.permitirAnterior, expiraEm: pedido.expiraEm };
  if (fs.existsSync(registro)) {
    const r = lerJson(registro, 'REGISTRO_INVALIDO');
    exigir(Object.keys(resumo).every((k) => r[k] === resumo[k]), 'GERACAO_DIVERGENTE', 'o mesmo ID já foi aprovado com outro conteúdo');
    return { id, rotulo: r.rotulo, geracao: r.geracao, reutilizada: true };
  }
  // Custódia: o blob é extraído uma única vez sob root; nada do lado do agente é lido daqui em diante.
  const custodia = path.join(cfg.custodia, id);
  exigir(!fs.existsSync(custodia), 'CUSTODIA_PREEXISTENTE');
  fs.mkdirSync(custodia, { mode: 0o700 });
  fs.chmodSync(custodia, 0o700);
  const entrada = path.join(custodia, 'release');
  P.extrair(blob, entrada);
  const selo = P.separarSelo({ dir: entrada, destino: path.join(custodia, 'selo-csp.json'), seloCspSha256: pedido.seloCspSha256 });
  const identidade = { commit: pedido.commit, rotulo: pedido.rotulo, releaseSha256: pedido.releaseSha256 };
  P.conferirRelease({ dir: entrada, ...identidade });
  verificarSelo({ dir: entrada, selo, ...identidade });
  const g = AT.prepararGeracao({ selo: JSON.parse(selo), bases: cfg.bases, geracoes: cfg.geracoes, valores: cfg.valores });
  gravarUnico(path.join(cfg.manifestos, `${pedido.rotulo}.json`), JSON.stringify(g.manifesto), 'GERACAO_DIVERGENTE');
  fs.writeFileSync(registro, JSON.stringify({ ...resumo, geracao: g.dir, manifesto: g.manifesto }), { flag: 'wx', mode: 0o600 });
  return { id, rotulo: pedido.rotulo, geracao: g.dir, reutilizada: false };
}

// Uma operação de apontamento por vez.
async function comTrava(cfg, fn) {
  const trava = path.join(cfg.registros, '.trava-executor');
  let fd;
  try { fd = fs.openSync(trava, 'wx', 0o600); } catch { recusar('EXECUTOR_OCUPADO'); }
  try { return await fn(); } finally { fs.closeSync(fd); fs.rmSync(trava, { force: true }); }
}

async function ativar(cfg, { id }, { local, agora }) {
  const r = lerJson(path.join(cfg.registros, `${id}.json`), 'REGISTRO_AUSENTE');
  exigir(ROTULO.test(r.rotulo || '') && r.id === id, 'REGISTRO_INVALIDO');
  exigir(Date.parse(r.expiraEm) > agora(), 'PEDIDO_EXPIRADO');
  const dir = local.filho(path.join(cfg.geracoes, r.rotulo));
  exigir(dir === r.geracao, 'REGISTRO_INVALIDO');
  return comTrava(cfg, async () => {
    AT.conferirGeracao({ dir, manifesto: r.manifesto });
    const anterior = await local.geracaoAtiva();
    gravarUnico(path.join(cfg.registros, `${id}.anterior.json`), JSON.stringify({ geracao: anterior, manifestoSha256: hashDiretorio(anterior) }), 'ANTERIOR_DIVERGENTE');
    return AT.ativarGeracao({ geracao: { dir, manifesto: r.manifesto }, executor: local });
  });
}

async function restaurar(cfg, { id }, { local }) {
  const a = lerJson(path.join(cfg.registros, `${id}.anterior.json`), 'ANTERIOR_AUSENTE');
  local.filho(a.geracao);
  return comTrava(cfg, async () => {
    exigir(HEX64.test(a.manifestoSha256 || '') && hashDiretorio(a.geracao) === a.manifestoSha256, 'CSP_ANTERIOR_DIVERGENTE', 'conteúdo do anterior diferente do registrado');
    await AT.restaurarGeracao({ anterior: a.geracao, executor: local });
    return { ativa: a.geracao };
  });
}

async function executar(cfg, op, args, { exec = (bin, a) => spawnSync(bin, a, { stdio: 'ignore', timeout: 60000 }), s3, agora = Date.now } = {}) {
  const local = executorLocal(cfg, exec);
  try {
    if (op === 'estado') {
      const geracao = await local.geracaoAtiva();
      return { geracao, manifestoSha256: hashDiretorio(geracao) };
    }
    if (op === 'conferir') {
      local.filho(args.geracao);
      exigir(HEX64.test(args.manifestoSha256 || '') && hashDiretorio(args.geracao) === args.manifestoSha256, 'CSP_ANTERIOR_DIVERGENTE', 'conteúdo da geração diferente do registrado');
      return { geracao: args.geracao, manifestoSha256: args.manifestoSha256 };
    }
    if (op === 'preparar') return await preparar(cfg, args, { s3, agora });
    if (op === 'ativar') return await ativar(cfg, args, { local, agora });
    if (op === 'restaurar') return await restaurar(cfg, args, { local });
    return recusar('ARGUMENTOS_INVALIDOS');
  } catch (e) {
    if (e && typeof e.codigo === 'string') throw e;
    throw new ErroExecutor('EXECUTOR_FALHOU', e && e.message);
  }
}

const lerStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };

async function principal(argv) {
  try {
    exigir(typeof process.getuid === 'function' && process.getuid() === 0, 'EXECUTOR_SEM_PRIVILEGIO');
    const cfg = lerConfig(CONFIG_PADRAO);
    autorizarExecucao(cfg);
    const { op, args } = lerArgumentos(argv);
    let s3;
    if (op === 'preparar') {
      let cred; try { cred = JSON.parse(lerStdin()); } catch { recusar('CREDENCIAL_TEMPORARIA_OBRIGATORIA'); }
      s3 = criarLeitorS3(cfg.aws, cred);
    }
    process.stdout.write(`${JSON.stringify({ ok: true, resultado: await executar(cfg, op, args, { s3 }) })}\n`);
  } catch (e) {
    const codigo = e && typeof e.codigo === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(e.codigo) ? e.codigo : 'EXECUTOR_FALHOU';
    process.stdout.write(`${JSON.stringify({ ok: false, codigo })}\n`);
    process.exitCode = 1;
  }
}

// Rejeição só se a própria resposta de erro falhar: sai com erro, sem resposta (o cliente recusa).
if (require.main === module) principal(process.argv.slice(2)).catch(() => { process.exitCode = 1; });

module.exports = { lerConfig, lerArgumentos, executar, criarLeitorS3, autorizarExecucao, principal, HOMOLOGACAO_APROVADA, CONFIG_PADRAO, OPERACOES, ErroExecutor };
