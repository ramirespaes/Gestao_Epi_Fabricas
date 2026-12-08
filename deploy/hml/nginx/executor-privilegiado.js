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
// HML AWS: homologação P4 GREEN do commit 9a24a232 (03-evidencias/P4-V9-ENCERRAMENTO-20261207/RELATORIO-FINAL-P4.md, sha256 9cc63997).
const HOMOLOGACAO_APROVADA = 'HML-AWS-P4-9a24a23-20261207';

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

// P4: o worker do Nginx (sem root) atravessa geracoes e todos os ancestrais até a raiz para ler o versao.json servido
// por alias. Sem depender de qual usuário é o worker, cada diretório precisa de x para dono, grupo e outros (a travessia
// não exige leitura). Nada é corrigido aqui; links já são recusados por exigirPrivilegiado.
function exigirTravessiaDoNginx(geracoes) {
  for (let d = geracoes; ; d = path.dirname(d)) {
    let st;
    try { st = fs.lstatSync(d); } catch { recusar('GERACAO_INACESSIVEL_AO_NGINX', `${d}: inacessível`); }
    exigir(st.isDirectory() && (st.mode & 0o111) === 0o111, 'GERACAO_INACESSIVEL_AO_NGINX', `${d}: o worker do Nginx precisa atravessar (x para dono, grupo e outros)`);
    if (path.dirname(d) === d) return;
  }
}

function lerConfig(arquivo = CONFIG_PADRAO, { uid = 0 } = {}) {
  exigirPrivilegiado(arquivo, uid);
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { recusar('CONFIG_INVALIDA', 'configuração ilegível'); }
  exigir(cfg && typeof cfg === 'object' && Object.keys(cfg).sort(ordemBinaria).join(',') === CHAVES_CONFIG, 'CONFIG_INVALIDA', 'chaves da configuração');
  for (const d of [cfg.geracoes, cfg.manifestos, cfg.custodia, cfg.registros, path.dirname(cfg.link || '')]) exigirPrivilegiado(d, uid);
  exigirTravessiaDoNginx(cfg.geracoes);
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

// P4 — barreira da recarga. `systemctl reload` volta assim que `nginx -s reload` sinaliza o master, antes de a geração
// nova estar em serviço (e mesmo que o master recuse a configuração). A recarga só é confirmada quando o mesmo master
// (PID + início) tem um worker novo com todos os seus sockets de escuta e nenhum worker anterior mantém algum deles; os
// anteriores terminam as conexões abertas sem interferência. Limitação: o descritor do socket de escuta é o indício de
// que o worker pode aceitar conexões, não a prova de que aceita; a validação contra o Nginx real é etapa própria.
// Falta ou incoerência de evidência em /proc = recarga não confirmada (falha fechada).
const PRAZO_RECARGA_MS = 30000;
const INTERVALO_RECARGA_MS = 50;
const relogioMonotonico = () => Number(process.hrtime.bigint() / 1000000n);
const esperarMs = (ms) => new Promise((r) => { setTimeout(r, ms); });

// P4 B1 — ciclo de execução. Cada operação de apontamento termina dentro de ORCAMENTO_OPERACAO_MS (relógio monotônico),
// antes de o cliente desistir (TEMPO_CLIENTE_MS); cada comando recebe só o que resta (no máximo LIMITE_COMANDO_MS) e é
// morto com SIGKILL no limite. Comando morto ou reload sinalizado sem confirmação ainda pode produzir efeito tardio (o
// pedido já está com o systemd): nenhuma outra recarga na mesma operação, e o marcador root .estado-incerto bloqueia
// ativar e restaurar até intervenção. A trava nunca é liberada por tempo: um executor interrompido a deixa no lugar.
const ORCAMENTO_OPERACAO_MS = 90000;
const LIMITE_COMANDO_MS = 20000;
const MARCADOR_INCERTO = '.estado-incerto';
// Códigos com que a ativação já comprovou a geração anterior pelo nginx -t: não deixam estado incerto.
const ANTERIOR_COMPROVADA = new Set(['NGINX_CONFIG_INVALIDA', 'NGINX_RECARGA_FALHOU', 'NGINX_ATIVACAO_FALHOU']);
const executarComando = (bin, a, { timeout }) => spawnSync(bin, a, { stdio: 'ignore', timeout, killSignal: 'SIGKILL' });
const terminouNormalmente = (r) => Boolean(r) && !r.error && !r.signal && Number.isInteger(r.status);
// Falha do spawn antes de executar o binário (não encontrado, sem permissão): nada chegou a rodar.
const naoExecutado = (r) => Boolean(r) && Boolean(r.error) && ['ENOENT', 'EACCES'].includes(r.error.code) && r.status === null && !r.signal;

function criarOrcamento(relogio, { orcamentoMs = ORCAMENTO_OPERACAO_MS, comandoMs = LIMITE_COMANDO_MS } = {}) {
  const inicio = relogio();
  const restante = () => orcamentoMs - (relogio() - inicio);
  const paraComando = () => { const r = Math.min(comandoMs, restante()); exigir(r > 0, 'ORCAMENTO_ESGOTADO'); return r; };
  return { restante, paraComando };
}

function mainPidDoServico(cfg, timeout) {
  const r = spawnSync(cfg.systemctl, ['show', '--property=MainPID', '--value', cfg.servico], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(5000, timeout), killSignal: 'SIGKILL' });
  return terminouNormalmente(r) && r.status === 0 ? Number(String(r.stdout || '').trim()) : null;
}

// P4 B2 — leitura íntegra de /proc. Só o desaparecimento do processo (ENOENT/ESRCH) é tolerado; qualquer outro erro de
// leitura propaga. Cada processo é lido como identidade → descritores → identidade: se mudou no meio (PID reutilizado),
// o retrato é incoerente e não serve de prova. As duas tabelas (tcp e tcp6) são obrigatórias.
const desapareceu = (e) => Boolean(e) && (e.code === 'ENOENT' || e.code === 'ESRCH');

function sondaDoProc(raiz, leitor = fs) {
  const caminho = (...partes) => path.join(raiz, ...partes.map(String));
  // Identidade = PID + início (campo 22 do stat) + pai.
  const identidade = (pid) => {
    const st = leitor.readFileSync(caminho(pid, 'stat'), 'utf8');
    const campos = st.slice(st.lastIndexOf(')') + 2).trim().split(/\s+/);
    exigir(campos.length >= 20 && /^\d+$/.test(campos[1]) && /^\d+$/.test(campos[19]), 'PROC_INCOERENTE', `${pid}/stat`);
    return { pid, ppid: Number(campos[1]), inicio: campos[19] };
  };
  const emEscuta = () => {
    const inodes = new Set();
    for (const t of ['tcp', 'tcp6']) {
      const [cabecalho, ...linhas] = leitor.readFileSync(caminho('net', t), 'utf8').split('\n');
      exigir(/\binode\b/.test(cabecalho || ''), 'PROC_INCOERENTE', `net/${t}`);
      for (const linha of linhas) {
        const c = linha.trim().split(/\s+/);
        if (c[3] === '0A' && /^[1-9]\d*$/.test(c[9] || '')) inodes.add(c[9]);
      }
    }
    return inodes;
  };
  const descritores = (pid) => {
    const sockets = new Set();
    for (const fd of leitor.readdirSync(caminho(pid, 'fd'))) {
      let alvo;
      try { alvo = leitor.readlinkSync(caminho(pid, 'fd', fd)); } catch (e) { if (desapareceu(e)) continue; throw e; }
      const m = /^socket:\[(\d+)\]$/.exec(alvo);
      if (m) sockets.add(m[1]);
    }
    return sockets;
  };
  // null = o processo terminou; { incoerente: true } = a identidade mudou durante a leitura.
  const retrato = (pid) => {
    let antes; let sockets = null; let depois;
    try { antes = identidade(pid); } catch (e) { if (desapareceu(e)) return null; throw e; }
    try { sockets = descritores(pid); } catch (e) { if (!desapareceu(e)) throw e; }
    try { depois = identidade(pid); } catch (e) { if (desapareceu(e)) return null; throw e; }
    if (depois.inicio !== antes.inicio || depois.ppid !== antes.ppid) return { incoerente: true };
    exigir(sockets !== null, 'PROC_INCOERENTE', `${pid}: descritores ausentes com o processo vivo`);
    return { ...antes, sockets };
  };
  const filhos = (ppid) => {
    const lista = []; let incoerente = false;
    for (const n of leitor.readdirSync(raiz)) {
      if (!/^\d+$/.test(n)) continue;
      let id;
      try { id = identidade(Number(n)); } catch (e) { if (desapareceu(e)) continue; throw e; }
      if (id.ppid !== ppid) continue;
      const r = retrato(id.pid);
      if (r === null) continue;
      if (r.incoerente || r.inicio !== id.inicio) incoerente = true;
      else lista.push(r);
    }
    return { lista, incoerente };
  };
  return { identidade, emEscuta, retrato, filhos };
}

// Retrato completo: master íntegro, sockets de escuta relevantes (iguais aos de antes da recarga, quando dados) e workers.
function retratoDaRecarga(sonda, master, esperados) {
  const m = sonda.retrato(master.pid);
  exigir(m && !m.incoerente && m.inicio === master.inicio, 'MASTER_ALTERADO');
  const escuta = sonda.emEscuta();
  const relevantes = [...m.sockets].filter((i) => escuta.has(i)).sort(ordemBinaria);
  exigir(relevantes.length > 0, 'PROC_INCOERENTE', 'master sem socket de escuta');
  if (esperados) exigir(relevantes.join(',') === esperados.join(','), 'SOCKETS_ALTERADOS');
  const { lista, incoerente } = sonda.filhos(master.pid);
  return { relevantes, incoerente, workers: lista.map((w) => ({ chave: `${w.pid}:${w.inicio}`, escuta: relevantes.filter((i) => w.sockets.has(i)) })) };
}

async function recarregarComBarreira(cfg, comando, orcamento, { procRaiz = '/proc', mainPid = () => mainPidDoServico(cfg, orcamento.paraComando()), relogio = relogioMonotonico, esperar = esperarMs, leitor } = {}) {
  const naoConfirmada = (m) => recusar('NGINX_RECARGA_NAO_CONFIRMADA', m);
  // Depois de sinalizar o reload, toda falha deixa a possibilidade de efeito tardio.
  const sinalizadaSemProva = (m) => { throw Object.assign(new ErroExecutor('NGINX_RECARGA_NAO_CONFIRMADA', m), { sinalizada: true }); };
  const sonda = sondaDoProc(procRaiz, leitor);
  let master; let antes; let anteriores;
  try {
    const pid = mainPid();
    exigir(Number.isInteger(pid) && pid > 1, 'PROC_INCOERENTE', 'master não identificado');
    master = sonda.identidade(pid);
    antes = retratoDaRecarga(sonda, master);
    exigir(!antes.incoerente, 'PROC_INCOERENTE', 'retrato incoerente antes da recarga');
    anteriores = new Set(antes.workers.filter((w) => w.escuta.length > 0).map((w) => w.chave));
    exigir(anteriores.size > 0, 'PROC_INCOERENTE', 'nenhum worker em escuta antes da recarga');
  } catch (e) { naoConfirmada(`evidência insuficiente antes da recarga (${e.codigo || e.code || 'PROC_ILEGIVEL'})`); }
  const r = comando(cfg.systemctl, ['reload', cfg.servico]);
  // B3: só a falha do próprio spawn prova que nada foi executado. Qualquer outro resultado sem sucesso (código ≠ 0,
  // sinal, timeout) pode ter sido precedido do sinal ao master: o efeito tardio fica possível.
  if (naoExecutado(r)) recusar('NGINX_RECARGA_FALHOU', 'systemctl não executado; nada foi sinalizado');
  if (!terminouNormalmente(r) || r.status !== 0) sinalizadaSemProva(`systemctl reload sem sucesso comprovado (${r && (r.signal || (r.error && r.error.code) || `saída ${r.status}`)}); a recarga pode ter sido sinalizada`);
  const limite = relogio() + Math.min(PRAZO_RECARGA_MS, orcamento.restante());
  for (;;) {
    let atual;
    try { atual = retratoDaRecarga(sonda, master, antes.relevantes); } catch (e) { sinalizadaSemProva(`evidência perdida durante a recarga (${e.codigo || e.code || 'PROC_ILEGIVEL'})`); }
    if (!atual.incoerente) {
      const novoCompleto = atual.workers.some((w) => !anteriores.has(w.chave) && w.escuta.length === atual.relevantes.length);
      const anteriorEmEscuta = atual.workers.some((w) => anteriores.has(w.chave) && w.escuta.length > 0);
      // B5: a prova só vale dentro do prazo e do orçamento; colhida depois deles, não é aceita.
      if (novoCompleto && !anteriorEmEscuta && relogio() < limite && orcamento.restante() > 0) return;
    }
    if (relogio() >= limite) sinalizadaSemProva('a transição para a geração nova não foi comprovada no prazo');
    await esperar(INTERVALO_RECARGA_MS);
  }
}

function executorLocal(cfg, exec, fontesDaRecarga, orcamento) {
  let mutou = false; let recargaIncerta = false;
  const comando = (bin, a) => exec(bin, a, { timeout: orcamento.paraComando() });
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
      mutou = true;
      const tmp = `${cfg.link}.novo-${process.pid}`;
      fs.rmSync(tmp, { force: true });
      fs.symlinkSync(dir, tmp);
      fs.renameSync(tmp, cfg.link);
    },
    testar: async () => {
      const r = comando(cfg.nginx, ['-t']);
      exigir(terminouNormalmente(r), 'NGINX_TESTE_SEM_RESPOSTA');
      return r.status === 0;
    },
    recarregar: async () => {
      exigir(!recargaIncerta, 'NGINX_RECARGA_NAO_CONFIRMADA', 'há recarga desta operação sem confirmação; outra recarga disputaria o efeito tardio');
      try { await recarregarComBarreira(cfg, comando, orcamento, fontesDaRecarga); } catch (e) { if (e.sinalizada) recargaIncerta = true; throw e; }
    },
    situacao: () => ({ mutou, recargaIncerta }),
  };
}

// B4 — durabilidade (como o escreverAtomico de ancora.js, com durabilidade exigida): arquivo sincronizado, nome final
// criado por link (nunca sobrescreve) e diretório sincronizado. Qualquer falha, inclusive fsync não suportado, propaga.
const ABRIR_DIRETORIO = fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0);
function sincronizarDiretorio(dir) {
  const fd = fs.openSync(dir, ABRIR_DIRETORIO);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function gravarEstadoIncerto(cfg, { op, id, codigo }) {
  const final = path.join(cfg.registros, MARCADOR_INCERTO);
  const temporario = `${final}.tmp-${process.pid}`;
  fs.rmSync(temporario, { force: true });
  const fd = fs.openSync(temporario, 'wx', 0o600);
  try {
    try {
      fs.writeSync(fd, JSON.stringify({ op, id, codigo, pid: process.pid, em: new Date().toISOString() }));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.linkSync(temporario, final);
  } finally { fs.rmSync(temporario, { force: true }); }
  sincronizarDiretorio(cfg.registros);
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

// Uma operação de apontamento por vez. A trava identifica a operação, fica durável antes de qualquer mutação e só é
// removida pelo próprio processo ao terminar; com estado incerto pendente, nada aponta nem recarrega. Operação incerta:
// o marcador durável vem antes de a trava sair; se ele não puder ser comprovado, a trava fica (nunca os dois ausentes).
async function comTrava(cfg, { op, id }, local, fn) {
  const trava = path.join(cfg.registros, '.trava-executor');
  let fd;
  try { fd = fs.openSync(trava, 'wx', 0o600); } catch { recusar('EXECUTOR_OCUPADO'); }
  let manterTrava = false;
  try {
    try {
      fs.writeSync(fd, JSON.stringify({ op, id, pid: process.pid, em: new Date().toISOString() }));
      fs.fsyncSync(fd);
      sincronizarDiretorio(cfg.registros);
    } catch { recusar('TRAVA_NAO_DURAVEL', 'a trava não pôde ser sincronizada; nada foi alterado'); }
    exigir(!fs.existsSync(path.join(cfg.registros, MARCADOR_INCERTO)), 'NGINX_ESTADO_INCERTO_PENDENTE', 'estado incerto de operação anterior aguardando intervenção');
    try { return await fn(); } catch (e) {
      const { mutou, recargaIncerta } = local.situacao();
      if (recargaIncerta || (mutou && !ANTERIOR_COMPROVADA.has(e && e.codigo))) {
        try { gravarEstadoIncerto(cfg, { op, id, codigo: (e && e.codigo) || 'EXECUTOR_FALHOU' }); } catch { manterTrava = true; }
      }
      throw e;
    }
  } finally {
    try { fs.closeSync(fd); } finally { if (!manterTrava) fs.rmSync(trava, { force: true }); }
  }
}

async function ativar(cfg, { id }, { local, agora }) {
  const r = lerJson(path.join(cfg.registros, `${id}.json`), 'REGISTRO_AUSENTE');
  exigir(ROTULO.test(r.rotulo || '') && r.id === id, 'REGISTRO_INVALIDO');
  exigir(Date.parse(r.expiraEm) > agora(), 'PEDIDO_EXPIRADO');
  const dir = local.filho(path.join(cfg.geracoes, r.rotulo));
  exigir(dir === r.geracao, 'REGISTRO_INVALIDO');
  return comTrava(cfg, { op: 'ativar', id }, local, async () => {
    AT.conferirGeracao({ dir, manifesto: r.manifesto });
    const anterior = await local.geracaoAtiva();
    gravarUnico(path.join(cfg.registros, `${id}.anterior.json`), JSON.stringify({ geracao: anterior, manifestoSha256: hashDiretorio(anterior) }), 'ANTERIOR_DIVERGENTE');
    return AT.ativarGeracao({ geracao: { dir, manifesto: r.manifesto }, executor: local });
  });
}

async function restaurar(cfg, { id }, { local }) {
  const a = lerJson(path.join(cfg.registros, `${id}.anterior.json`), 'ANTERIOR_AUSENTE');
  local.filho(a.geracao);
  return comTrava(cfg, { op: 'restaurar', id }, local, async () => {
    exigir(HEX64.test(a.manifestoSha256 || '') && hashDiretorio(a.geracao) === a.manifestoSha256, 'CSP_ANTERIOR_DIVERGENTE', 'conteúdo do anterior diferente do registrado');
    await AT.restaurarGeracao({ anterior: a.geracao, executor: local });
    return { ativa: a.geracao };
  });
}

// `recarga` só troca as fontes de evidência e os limites (testes); a barreira, o orçamento e o marcador sempre valem, e
// `principal` não repassa nada disso.
async function executar(cfg, op, args, { exec = executarComando, s3, agora = Date.now, recarga = {} } = {}) {
  const { procRaiz, mainPid, relogio = relogioMonotonico, esperar, leitor, limites } = recarga;
  const local = executorLocal(cfg, exec, { procRaiz, mainPid, relogio, esperar, leitor }, criarOrcamento(relogio, limites));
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

// P6 — pedido pela conexão do socket local (unidade safework-executor-nginx, ExecStart fixo com --via-unidade): linha 1,
// a lista de argumentos (validada depois pelo mesmo lerArgumentos); linha 2, só no preparar, a credencial temporária.
// Tamanho, número de linhas e prazo limitados; o pedido nunca vira argv, ambiente, arquivo ou registro.
const VIA_UNIDADE = '--via-unidade';
const LIMITE_PEDIDO = 16 * 1024;
const PRAZO_PEDIDO_MS = 5000;
const MAX_ARGUMENTOS = 16;

function interpretarPedido(texto) {
  exigir(texto.endsWith('\n') && !/[\r\0]/.test(texto), 'PEDIDO_INVALIDO', 'formato do pedido');
  const linhas = texto.slice(0, -1).split('\n');
  exigir(linhas.length <= 2 && linhas.every((l) => l.length > 0), 'PEDIDO_INVALIDO', 'linhas do pedido');
  let argv;
  try { argv = JSON.parse(linhas[0]); } catch { recusar('PEDIDO_INVALIDO', 'lista de argumentos ilegível'); }
  exigir(Array.isArray(argv) && argv.length <= MAX_ARGUMENTOS && argv.every((a) => typeof a === 'string'), 'PEDIDO_INVALIDO', 'lista de argumentos');
  return { argv, credencial: linhas.length === 2 ? linhas[1] : null };
}

function lerPedido(entrada, { limite = LIMITE_PEDIDO, prazoMs = PRAZO_PEDIDO_MS } = {}) {
  return new Promise((resolve, reject) => {
    const partes = []; let total = 0; let fim = false;
    const terminar = (erro, texto) => {
      if (fim) return;
      fim = true; clearTimeout(prazo);
      if (erro) { entrada.destroy(); reject(erro); return; }
      try { resolve(interpretarPedido(texto)); } catch (e) { reject(e); }
    };
    const prazo = setTimeout(() => terminar(new ErroExecutor('PEDIDO_INVALIDO', 'prazo do pedido esgotado')), prazoMs);
    entrada.on('data', (b) => {
      total += b.length;
      if (total > limite) terminar(new ErroExecutor('PEDIDO_INVALIDO', 'pedido acima do limite'));
      else partes.push(b);
    });
    entrada.on('end', () => terminar(null, Buffer.concat(partes).toString('utf8')));
    entrada.on('error', () => terminar(new ErroExecutor('PEDIDO_INVALIDO', 'conexão interrompida')));
  });
}

function exigirCredencialDoPedido(op, credencial) {
  exigir((op === 'preparar') === (credencial !== null), 'PEDIDO_INVALIDO', 'credencial só no preparar, e obrigatória nele');
}

async function principal(argv, { entrada = process.stdin } = {}) {
  try {
    exigir(typeof process.getuid === 'function' && process.getuid() === 0, 'EXECUTOR_SEM_PRIVILEGIO');
    const viaUnidade = argv.length === 1 && argv[0] === VIA_UNIDADE;
    const pedido = viaUnidade ? await lerPedido(entrada) : { argv, credencial: null };
    const cfg = lerConfig(CONFIG_PADRAO);
    autorizarExecucao(cfg);
    const { op, args } = lerArgumentos(pedido.argv);
    if (viaUnidade) exigirCredencialDoPedido(op, pedido.credencial);
    let s3;
    if (op === 'preparar') {
      let cred; try { cred = JSON.parse(viaUnidade ? pedido.credencial : lerStdin()); } catch { recusar('CREDENCIAL_TEMPORARIA_OBRIGATORIA'); }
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

module.exports = { lerConfig, lerArgumentos, executar, criarLeitorS3, autorizarExecucao, principal, HOMOLOGACAO_APROVADA, CONFIG_PADRAO, OPERACOES, ErroExecutor,
  ORCAMENTO_OPERACAO_MS, LIMITE_COMANDO_MS, lerPedido, exigirCredencialDoPedido, LIMITE_PEDIDO, PRAZO_PEDIDO_MS };
