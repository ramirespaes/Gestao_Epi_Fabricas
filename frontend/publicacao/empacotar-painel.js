'use strict';

/**
 * Pacote do PAINEL PRIVADO por allowlist explícita e independente.
 *
 * O Painel é servido em origem própria, com allowlist de CORS disjunta da do
 * cliente, por isso tem empacotador próprio: este módulo não importa o do
 * cliente. O que era idêntico nos dois fica em empacotamento-comum.js; as regras
 * do Painel e a ErroPublicacao ficam aqui.
 *
 * Só entra no pacote o que está em publicacao/allowlist-painel.json, e a
 * allowlist só pode conter arquivos de painel-privado/ ou um dos
 * COMPARTILHADOS_PERMITIDOS fixados aqui. Acrescentar outro compartilhado é
 * mudança de código, revisada como qualquer alteração de segurança.
 *
 * Fail-closed, nesta ordem, ANTES de escrever qualquer arquivo:
 *   1. cada entrada é um caminho relativo canônico, sem duplicata, de um
 *      arquivo regular dentro de frontend/ (link simbólico é recusado);
 *   2. NUNCA_PUBLICAR: tudo fora de painel-privado/ e do conjunto
 *      compartilhado é recusado mesmo listado;
 *   3. nenhuma página carrega script externo (sem exceção), nem folha,
 *      imagem, fonte, @import ou url() externos; <base>, <iframe>, <object>,
 *      <embed> e a forma anômala <script/ são recusados;
 *   4. todo recurso local carregado por página ou folha, e todo link de
 *      navegação para .html, está na allowlist;
 *   5. arquivos com hash fixado (HASHES_FIXOS) têm o SHA-256 esperado;
 *   6. a saída não existe ou está vazia, e fica fora do código-fonte.
 * Depois da cópia, o pacote é verificado contra a allowlist e o manifesto
 * SHA-256; qualquer divergência apaga só o que este módulo escreveu.
 *
 * Uso: node publicacao/empacotar-painel.js --saida <diretório vazio fora de frontend/>
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { urlsDeCss } = require('./css-referencias');
const {
  COM_ESQUEMA, lerListaDeArquivos, absoluto, validarEntradas, valoresDoAtributo, normalizarLocal, validarSaida,
  exigirMesmosArquivos, copiarArquivos, executarLinhaDeComando,
} = require('./empacotamento-comum');

// Mesma ordem do sort() padrão (S2871); localeCompare mudaria o manifesto.
const compararComoTexto = (a, b) => { const x = String(a); const y = String(b); if (x < y) return -1; return x > y ? 1 : 0; };

const RAIZ = path.resolve(__dirname, '..');
const ARQUIVO_ALLOWLIST = path.join(__dirname, 'allowlist-painel.json');
const PREFIXO_PROPRIO = 'painel-privado/';
const COMPARTILHADOS_PERMITIDOS = Object.freeze([
  'favicon.svg',
  'js/api-http.js',
  'js/senha-ciclo.js',
  'vendor/LICENSE-qrcode-generator.txt',
  'vendor/qrcode-generator-2.0.4.js',
]);
// Mesmo valor registrado em vendor/README.md.
const HASHES_FIXOS = Object.freeze({
  'vendor/qrcode-generator-2.0.4.js': '79ec86f82856005b1c887905cfccfcfbec3821ca61c7fd5a952faa5f778f791c',
});
const TAGS_PERIGOSAS = /<(?:base|iframe|object|embed)\b|<script\//i;

class ErroPublicacao extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroPublicacao';
    this.codigo = codigo;
  }
}

function lerAllowlist(arquivo = ARQUIVO_ALLOWLIST) {
  return lerListaDeArquivos(ErroPublicacao, arquivo, 'allowlist do Painel sem a lista "arquivos"');
}

function sha256(abs) {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

function permitidoNoPainel(entrada) {
  return entrada.startsWith(PREFIXO_PROPRIO) || COMPARTILHADOS_PERMITIDOS.includes(entrada);
}

// Depois de confirmar o arquivo regular: fora do Painel e do conjunto compartilhado é recusado.
function exigirDoPainel(entrada) {
  if (!permitidoNoPainel(entrada)) {
    throw new ErroPublicacao('NUNCA_PUBLICAR', `${entrada} nunca entra no pacote do Painel Privado`);
  }
}

function referenciasDeCss(css) {
  const urls = urlsDeCss(css);
  const imports = [...css.matchAll(/@import\s+(?!url\()["']([^"']+)["']/gi)].map((m) => m[1]);
  return [...urls, ...imports];
}

function linksDeNavegacao(html) {
  return [...html.matchAll(/<a\b[^>]*?\shref\s*=\s*["']([^"'#?]+\.html)(?:[?#][^"']*)?["']/gi)].map((m) => m[1]);
}

// Referência local -> caminho relativo à raiz do pacote (null se vazia; lança se externa).
function resolverLocal(origem, referencia, codigoExterno) {
  const semSufixo = referencia.trim().split(/[?#]/)[0];
  if (!semSufixo) return null;
  if (COM_ESQUEMA.test(semSufixo)) {
    throw new ErroPublicacao(codigoExterno, `${origem} carrega recurso de fora do pacote: ${referencia.trim()}`);
  }
  return normalizarLocal(origem, semSufixo);
}

function validarConteudo(arquivos, raiz) {
  const permitidos = new Set(arquivos);
  for (const entrada of arquivos) {
    const extensao = path.extname(entrada).toLowerCase();
    if (extensao !== '.html' && extensao !== '.css') continue;
    const texto = fs.readFileSync(absoluto(raiz, entrada), 'utf8');
    const carregados = [];
    const links = [];
    if (extensao === '.html') {
      const html = texto.replace(/<!--[\s\S]*?-->/g, '');
      const perigosa = html.match(TAGS_PERIGOSAS);
      if (perigosa) throw new ErroPublicacao('HTML_PERIGOSO', `${entrada} usa ${perigosa[0]}, recusado no pacote do Painel`);
      for (const src of valoresDoAtributo(html, 'script', 'src')) {
        if (COM_ESQUEMA.test(src.trim())) throw new ErroPublicacao('SCRIPT_EXTERNO', `${entrada} carrega script de fora do pacote: ${src}`);
        carregados.push(src);
      }
      carregados.push(...valoresDoAtributo(html, 'link', 'href'), ...valoresDoAtributo(html, 'img', 'src'));
      for (const estilo of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) carregados.push(...referenciasDeCss(estilo[1]));
      links.push(...linksDeNavegacao(html));
    } else {
      carregados.push(...referenciasDeCss(texto));
    }
    for (const referencia of carregados) {
      const alvo = resolverLocal(entrada, referencia, 'RECURSO_EXTERNO');
      if (alvo !== null && !permitidos.has(alvo)) {
        throw new ErroPublicacao('RECURSO_FORA_DA_ALLOWLIST', `${entrada} carrega ${referencia}, que não está na allowlist`);
      }
    }
    for (const link of links) {
      if (COM_ESQUEMA.test(link.trim())) continue;
      const alvo = resolverLocal(entrada, link, 'LINK_FORA_DO_PACOTE');
      if (alvo !== null && !permitidos.has(alvo)) {
        throw new ErroPublicacao('LINK_FORA_DO_PACOTE', `${entrada} leva a ${link}, que não está no pacote`);
      }
    }
  }
}

function gerarManifesto(arquivos, raiz) {
  const manifesto = {};
  for (const entrada of [...arquivos].sort(compararComoTexto)) {
    const hash = sha256(absoluto(raiz, entrada));
    if (HASHES_FIXOS[entrada] && HASHES_FIXOS[entrada] !== hash) {
      throw new ErroPublicacao('INTEGRIDADE_DIVERGENTE', `${entrada} tem SHA-256 diferente do fixado`);
    }
    manifesto[entrada] = hash;
  }
  return manifesto;
}

/** Confirma que o diretório contém exatamente os arquivos da allowlist e, se dado, os hashes do manifesto. */
function verificarPacote(dir, { arquivos = lerAllowlist(), manifesto = null } = {}) {
  const esperados = exigirMesmosArquivos(ErroPublicacao, dir, arquivos, compararComoTexto);
  if (manifesto) {
    for (const entrada of esperados) {
      if (manifesto[entrada] !== sha256(absoluto(dir, entrada))) {
        throw new ErroPublicacao('PACOTE_DIVERGENTE', `conteúdo diferente do manifesto: ${entrada}`);
      }
    }
  }
}

// Apaga só o que este módulo escreveu: o destino era novo ou vazio ao começar.
function desfazer(destino, criouDestino) {
  try {
    if (criouDestino) fs.rmSync(destino, { recursive: true, force: true });
    else for (const nome of fs.readdirSync(destino)) fs.rmSync(path.join(destino, nome), { recursive: true, force: true });
  } catch { /* a recusa original prevalece */ }
}

function empacotar({ saida, arquivos = lerAllowlist(), raiz = RAIZ } = {}) {
  validarEntradas(ErroPublicacao, arquivos, raiz, { depoisDoArquivo: exigirDoPainel });
  validarConteudo(arquivos, raiz);
  const manifesto = gerarManifesto(arquivos, raiz);
  const destino = validarSaida(ErroPublicacao, saida, raiz);

  const criouDestino = !fs.existsSync(destino);
  try {
    copiarArquivos(raiz, destino, arquivos);
    verificarPacote(destino, { arquivos, manifesto });
  } catch (erro) {
    desfazer(destino, criouDestino);
    throw erro;
  }
  return { saida: destino, arquivos: [...arquivos].sort(compararComoTexto), manifesto };
}

if (require.main === module) executarLinhaDeComando(empacotar, 'do Painel Privado');

module.exports = { empacotar, verificarPacote, lerAllowlist, ErroPublicacao, COMPARTILHADOS_PERMITIDOS, HASHES_FIXOS };
