'use strict';

/**
 * CSP-03 — geração imutável da configuração Nginx de uma release e sua ativação coordenada.
 *
 * prepararGeracao: renderiza, pelos modelos e validadores existentes (renderizar-modelo.js), os dois servidores (Portal e
 * Painel), os quatro arquivos de segurança com as políticas SELADAS (Portal, Atendimento Token, Prévia do Totem e Painel)
 * e o versao.json de cada componente, num diretório próprio do rótulo. Raízes, versão e políticas apontam para a MESMA
 * identidade imutável (.releases/<componente>/<rótulo>). Não toca na configuração ativa.
 *
 * ativarGeracao: com um executor injetado (as operações privilegiadas ficam fora deste código), aponta a geração, exige
 * `nginx -t` aprovado ANTES de recarregar e devolve a geração anterior para a recuperação (CSP-04). Teste reprovado: volta
 * a apontar a anterior e não recarrega. Recarga reprovada: volta, testa e recarrega a anterior; sem prova, é crítico.
 *
 * O executor real ainda não existe nesta etapa: criarExecutorNginx recusa até ser homologado com autorização própria.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { renderizarModelo, MODELOS } = require('./renderizar-modelo');

class ErroAtivacao extends Error {
  constructor(codigo, mensagem) { super(mensagem || codigo); this.name = 'ErroAtivacao'; this.codigo = codigo; }
}
const recusar = (codigo, mensagem) => { throw new ErroAtivacao(codigo, mensagem); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const ordemBinaria = (a, b) => (a < b ? -1 : Number(a > b));
const ROTULO = /^hml-\d{8}T\d{6}-[0-9a-f]{7}(-retroativo)?$/;
const modelo = (nome) => fs.readFileSync(MODELOS.find((m) => m.endsWith(`/${nome}`)), 'utf8');

// O que a geração define por conta própria a partir do selo e da release: a operação não pode sobrescrever.
const RESERVADOS = ['RAIZ_PORTAL', 'RAIZ_PAINEL', 'ARQUIVO_VERSAO_PORTAL', 'ARQUIVO_VERSAO_PAINEL', 'ARQUIVO_SEGURANCA_PORTAL',
  'ARQUIVO_SEGURANCA_PAINEL', 'ARQUIVO_SEGURANCA_PORTAL_ATENDIMENTO', 'ARQUIVO_SEGURANCA_PORTAL_PREVIA', 'CSP_PORTAL', 'CSP_PAINEL',
  'CSP_PORTAL_ATENDIMENTO', 'CSP_PORTAL_PREVIA'];
const SEGURANCA = [
  ['seguranca-portal.conf', 'seguranca-portal.conf.modelo', 'portal'],
  ['seguranca-portal-atendimento.conf', 'seguranca-portal-atendimento.conf.modelo', 'atendimento'],
  ['seguranca-portal-previa.conf', 'seguranca-portal-previa.conf.modelo', 'previa'],
  ['seguranca-painel.conf', 'seguranca-painel.conf.modelo', 'painel'],
];

/**
 * Conteúdo (em memória) da geração do rótulo. `selo` já conferido pela CSP-01; `bases` são as bases do instalador por
 * componente; `geracoes` é o diretório das gerações; `valores` são só os parâmetros operacionais (domínios, certificados etc.).
 */
function conteudoDaGeracao({ selo, bases, geracoes, valores = {} }) {
  const r = selo && selo.release;
  if (!r || !ROTULO.test(r.rotulo || '') || !/^[0-9a-f]{40}$/.test(r.commit || '')) recusar('SELO_INVALIDO', 'selo sem identidade de release');
  for (const nome of Object.keys(valores)) if (RESERVADOS.includes(nome)) recusar('VALOR_RESERVADO', `${nome} é definido pela geração, não pela operação`);
  if (!path.isAbsolute(geracoes) || !['portal', 'painel'].every((c) => bases && path.isAbsolute(bases[c] || ''))) recusar('CAMINHO_INVALIDO', 'caminhos precisam ser absolutos');
  const dir = path.join(geracoes, r.rotulo);
  const raiz = (c) => path.join(bases[c], '.releases', c, r.rotulo);
  const v = {
    ...valores,
    RAIZ_PORTAL: raiz('portal'), RAIZ_PAINEL: raiz('painel'),
    ARQUIVO_VERSAO_PORTAL: path.join(dir, 'portal', 'versao.json'), ARQUIVO_VERSAO_PAINEL: path.join(dir, 'painel', 'versao.json'),
    ARQUIVO_SEGURANCA_PORTAL: path.join(dir, 'seguranca-portal.conf'), ARQUIVO_SEGURANCA_PAINEL: path.join(dir, 'seguranca-painel.conf'),
    ARQUIVO_SEGURANCA_PORTAL_ATENDIMENTO: path.join(dir, 'seguranca-portal-atendimento.conf'),
    ARQUIVO_SEGURANCA_PORTAL_PREVIA: path.join(dir, 'seguranca-portal-previa.conf'),
    CSP_PORTAL: selo.politicas.portal.politica, CSP_PAINEL: selo.politicas.painel.politica,
    CSP_PORTAL_ATENDIMENTO: selo.politicas.atendimento.politica, CSP_PORTAL_PREVIA: selo.politicas.previa.politica,
  };
  // Cada modelo recebe só os placeholders que usa; o renderizador recusa valor inválido ou inexistente.
  const render = (texto) => renderizarModelo(texto, Object.fromEntries(Object.entries(v).filter(([k]) => texto.includes(`{{${k}}}`))));
  const arquivos = {};
  for (const [nome, mod] of SEGURANCA) arquivos[nome] = render(modelo(mod));
  arquivos['portal.conf'] = render(modelo('portal.conf.modelo'));
  arquivos['painel.conf'] = render(modelo('painel.conf.modelo'));
  for (const c of ['portal', 'painel']) {
    arquivos[`${c}/versao.json`] = `${JSON.stringify({ componente: c, rotulo: r.rotulo, commit: r.commit, manifestoSha256: r[c].manifestoSha256 }, null, 2)}\n`;
  }
  // A política gravada em cada arquivo de segurança é exatamente a selada do seu perfil.
  for (const [nome, , perfil] of SEGURANCA) {
    const m = /add_header Content-Security-Policy "([^"]*)" always;/.exec(arquivos[nome]);
    if (!m || m[1] !== selo.politicas[perfil].politica) recusar('POLITICA_DIVERGENTE', `${nome}: política diferente da selada (${perfil})`);
  }
  return { dir, arquivos };
}

const manifestoDe = (arquivos) => Object.fromEntries(Object.keys(arquivos).sort(ordemBinaria).map((n) => [n, sha256(arquivos[n])]));

// P4 — permissões. O lançador roda o executor com umask 077, então a geração fixa os próprios modos: o worker do Nginx
// (sem root) lê o versao.json servido por alias e precisa atravessar os diretórios; as configurações são lidas só pelo
// master (root). Modos exatos, conferidos também na reutilização e antes de apontar; divergência é recusada, sem reparo.
const MODO_DIRETORIO = 0o755;
const MODO_PUBLICO = 0o644;
const MODO_CONFIGURACAO = 0o600;
const PUBLICOS = new Set(['portal/versao.json', 'painel/versao.json']);
const modoDoArquivo = (nome) => (PUBLICOS.has(nome) ? MODO_PUBLICO : MODO_CONFIGURACAO);

// O diretório das gerações precisa ser atravessável pelo Nginx e não gravável por grupo ou outros.
function exigirGeracoesAcessivel(geracoes) {
  const st = fs.statSync(geracoes);
  if (!st.isDirectory() || (st.mode & 0o001) === 0 || (st.mode & 0o022) !== 0) {
    recusar('GERACAO_INACESSIVEL_AO_NGINX', `${geracoes}: precisa permitir travessia ao Nginx e não ter escrita de grupo ou outros`);
  }
}

// Modo exato e mesmo dono do diretório das gerações em toda a árvore (links já são recusados por listar).
function conferirPermissoes(dir) {
  const dono = fs.statSync(path.dirname(dir)).uid;
  const exigirModo = (rel, esperado) => {
    const st = fs.lstatSync(path.join(dir, rel));
    const atual = st.mode & 0o7777;
    if (atual !== esperado || st.uid !== dono) recusar('GERACAO_PERMISSOES_INVALIDAS', `${rel || '.'}: modo ${atual.toString(8)}, esperado ${esperado.toString(8)} com o dono de ${path.dirname(dir)}`);
  };
  const visitar = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const nome = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { exigirModo(nome, MODO_DIRETORIO); visitar(nome); } else exigirModo(nome, modoDoArquivo(nome));
    }
  };
  exigirModo('', MODO_DIRETORIO);
  visitar('');
}

/** Grava a geração (imutável). Já existente: só aceita se for idêntica e com os modos exigidos; diferente é recusada. */
function prepararGeracao(opcoes) {
  const { dir, arquivos } = conteudoDaGeracao(opcoes);
  const manifesto = manifestoDe(arquivos);
  exigirGeracoesAcessivel(path.dirname(dir));
  if (fs.existsSync(dir)) {
    if (fs.lstatSync(dir).isSymbolicLink()) recusar('GERACAO_DIVERGENTE', 'a geração existente é um link');
    const existentes = listar(dir);
    const iguais = existentes.join(',') === Object.keys(arquivos).sort(ordemBinaria).join(',') && existentes.every((n) => sha256(fs.readFileSync(path.join(dir, n))) === manifesto[n]);
    if (!iguais) recusar('GERACAO_DIVERGENTE', `a geração ${path.basename(dir)} já existe com outro conteúdo`);
    conferirPermissoes(dir);
    return { dir, manifesto, reutilizada: true };
  }
  const tmp = `${dir}.preparo-${process.pid}`;
  fs.mkdirSync(tmp, { recursive: false, mode: MODO_DIRETORIO });
  try {
    fs.chmodSync(tmp, MODO_DIRETORIO);
    for (const [nome, texto] of Object.entries(arquivos)) {
      let sub = tmp;
      for (const parte of path.posix.dirname(nome).split('/').filter((p) => p !== '.')) {
        sub = path.join(sub, parte);
        if (!fs.existsSync(sub)) { fs.mkdirSync(sub, { mode: MODO_DIRETORIO }); fs.chmodSync(sub, MODO_DIRETORIO); }
      }
      const fd = fs.openSync(path.join(tmp, nome), 'wx', modoDoArquivo(nome));
      try { fs.writeFileSync(fd, texto); fs.fchmodSync(fd, modoDoArquivo(nome)); } finally { fs.closeSync(fd); }
    }
    // Só é disponibilizada (rename) com todos os modos já conferidos.
    conferirPermissoes(tmp);
    fs.renameSync(tmp, dir);
  } catch (falha) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw falha;
  }
  return { dir, manifesto, reutilizada: false };
}

function listar(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const filho = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) recusar('GERACAO_DIVERGENTE', `link na geração: ${filho}`);
    return e.isDirectory() ? listar(dir, filho) : [filho];
  }).sort(ordemBinaria);
}

/** Confere uma geração gravada contra o manifesto esperado (antes de apontá-la). */
function conferirGeracao({ dir, manifesto }) {
  const nomes = listar(dir);
  if (nomes.join(',') !== Object.keys(manifesto).sort(ordemBinaria).join(',')) recusar('GERACAO_DIVERGENTE', 'arquivos da geração diferentes do manifesto');
  for (const n of nomes) if (sha256(fs.readFileSync(path.join(dir, n))) !== manifesto[n]) recusar('GERACAO_DIVERGENTE', `${n} difere do manifesto`);
  exigirGeracoesAcessivel(path.dirname(dir));
  conferirPermissoes(dir);
}

const EXECUTOR = ['geracaoAtiva', 'apontar', 'testar', 'recarregar'];
function validarExecutor(e) {
  if (!e || !EXECUTOR.every((m) => typeof e[m] === 'function')) recusar('EXECUTOR_INVALIDO', `o executor precisa de ${EXECUTOR.join(', ')}`);
  return e;
}

async function restaurarApontamento(executor, anterior) {
  try {
    await executor.apontar(anterior);
    if (!(await executor.testar()) || (await executor.geracaoAtiva()) !== anterior) throw new Error('geração anterior não comprovada');
  } catch { recusar('NGINX_ESTADO_INCERTO', 'a geração anterior não pôde ser comprovada'); }
}

/**
 * Ativa a geração conferida. Devolve { anterior, ativa } para a recuperação (CSP-04). Falha no apontamento/teste ou
 * configuração inválida: comprova a anterior sem recarga. Falha na recarga: recarrega a anterior. Sem prova: estado incerto.
 */
async function ativarGeracao({ geracao, executor }) {
  validarExecutor(executor);
  conferirGeracao(geracao);
  const anterior = await executor.geracaoAtiva();
  let teste;
  try {
    await executor.apontar(geracao.dir);
    teste = await executor.testar();
  } catch {
    await restaurarApontamento(executor, anterior);
    recusar('NGINX_ATIVACAO_FALHOU', 'o apontamento ou teste da nova geração falhou; a anterior foi comprovada');
  }
  if (!teste) {
    await restaurarApontamento(executor, anterior);
    recusar('NGINX_CONFIG_INVALIDA', 'nginx -t reprovou a geração; nada foi recarregado');
  }
  try {
    await executor.recarregar();
  } catch {
    try {
      await executor.apontar(anterior);
      if (!(await executor.testar())) throw new Error('teste');
      await executor.recarregar();
      if ((await executor.geracaoAtiva()) !== anterior) throw new Error('geração anterior não comprovada');
    } catch { recusar('NGINX_ESTADO_INCERTO', 'a recarga falhou e a anterior não pôde ser restaurada'); }
    recusar('NGINX_RECARGA_FALHOU', 'a recarga falhou; a geração anterior foi restaurada');
  }
  return { anterior, ativa: geracao.dir };
}

/** Recuperação da geração anterior (ponto de integração da CSP-04): aponta, testa e recarrega; sem prova, lança. */
async function restaurarGeracao({ anterior, executor }) {
  validarExecutor(executor);
  await executor.apontar(anterior);
  if (!(await executor.testar())) recusar('NGINX_ESTADO_INCERTO', 'a geração anterior não passou no teste');
  await executor.recarregar();
  if ((await executor.geracaoAtiva()) !== anterior) recusar('NGINX_ESTADO_INCERTO', 'a geração ativa não é a anterior');
}

/** Executor real (links e serviço do Nginx): fora desta etapa. Exige homologação e autorização operacional próprias. */
function criarExecutorNginx() {
  recusar('EXECUTOR_NGINX_NAO_HOMOLOGADO', 'o executor do Nginx ainda não foi homologado; a ativação real não está disponível');
}

module.exports = { conteudoDaGeracao, prepararGeracao, conferirGeracao, ativarGeracao, restaurarGeracao, criarExecutorNginx, RESERVADOS, ErroAtivacao };
