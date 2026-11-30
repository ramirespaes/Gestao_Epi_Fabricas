'use strict';

/**
 * Pacote público do frontend do CLIENTE por allowlist explícita (segurança
 * S1 da auditoria do Bloco 9).
 *
 * Só entra no pacote o que está em publicacao/allowlist.json. As páginas
 * legadas do protótipo (SheetJS por CDN, login e sessão simulados)
 * continuam no repositório, mas nunca são publicadas: qualquer script que
 * rode na origem do frontend age na API com a sessão real, porque essa
 * origem está na allowlist de CORS com credenciais.
 *
 * Fail-closed, nesta ordem, ANTES de escrever qualquer arquivo:
 *   1. cada entrada é um caminho relativo canônico, sem duplicata, de um
 *      arquivo regular dentro de frontend/ (link simbólico é recusado);
 *   2. NUNCA_PUBLICAR: os scripts do protótipo e o Painel Privado (outra
 *      origem, com allowlist de CORS disjunta) são recusados mesmo listados;
 *   3. nenhuma página publicada carrega script de fora do pacote, salvo a
 *      exceção exata de SCRIPTS_EXTERNOS_PERMITIDOS (página e URL literais:
 *      o Turnstile oficial no login e na recuperação de senha do Portal);
 *   4. todo recurso carregado por página ou folha de estilo publicada
 *      (script, link, img, url()) também está na allowlist;
 *   5. a saída não existe ou está vazia, e fica fora do código-fonte.
 * Depois da cópia, o pacote é verificado: exatamente os arquivos da
 * allowlist, nem um a mais, nem um a menos.
 *
 * Uso: node publicacao/empacotar.js --saida <diretório vazio fora de frontend/>
 */

const fs = require('node:fs');
const path = require('node:path');
const { urlsDeCss } = require('./css-referencias');
const {
  COM_ESQUEMA, lerListaDeArquivos, absoluto, validarEntradas, valoresDoAtributo, normalizarLocal, validarSaida,
  exigirMesmosArquivos, copiarArquivos, executarLinhaDeComando,
} = require('./empacotamento-comum');

// Mesma ordem do sort() padrão (S2871); localeCompare mudaria a lista publicada.
const compararComoTexto = (a, b) => { const x = String(a); const y = String(b); if (x < y) return -1; return x > y ? 1 : 0; };

const RAIZ = path.resolve(__dirname, '..');
const ARQUIVO_ALLOWLIST = path.join(__dirname, 'allowlist.json');
const NUNCA_PUBLICAR = ['js/main.js', 'js/db-api.js', 'js/inspecao-visual.js', 'painel-privado/'];
// Única exceção: o script oficial do Turnstile, só no login e na recuperação de
// senha do Portal. Comparação literal da página e da URL; nada de prefixo,
// domínio ou padrão.
const TURNSTILE_OFICIAL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const SCRIPTS_EXTERNOS_PERMITIDOS = new Map([
  ['portal/index.html', [TURNSTILE_OFICIAL]],
  ['portal/recuperar-senha.html', [TURNSTILE_OFICIAL]],
]);

class ErroPublicacao extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroPublicacao';
    this.codigo = codigo;
  }
}

function lerAllowlist(arquivo = ARQUIVO_ALLOWLIST) {
  return lerListaDeArquivos(ErroPublicacao, arquivo, 'allowlist sem a lista "arquivos"');
}

// Antes de olhar o arquivo: entrada proibida é recusada mesmo inexistente.
function exigirPublicavel(entrada) {
  if (NUNCA_PUBLICAR.some((p) => (p.endsWith('/') ? entrada.startsWith(p) : entrada === p))) {
    throw new ErroPublicacao('NUNCA_PUBLICAR', `${entrada} nunca entra no pacote do cliente`);
  }
}

// Referência local -> caminho relativo à raiz do pacote (null se externa ou vazia).
function resolverLocal(origem, referencia) {
  const semSufixo = referencia.trim().split(/[?#]/)[0];
  if (!semSufixo || COM_ESQUEMA.test(semSufixo)) return null;
  return normalizarLocal(origem, semSufixo);
}

function validarConteudo(arquivos, raiz) {
  const permitidos = new Set(arquivos);
  for (const entrada of arquivos) {
    const extensao = path.extname(entrada).toLowerCase();
    if (extensao !== '.html' && extensao !== '.css') continue;
    const texto = fs.readFileSync(absoluto(raiz, entrada), 'utf8');
    let carregados;
    if (extensao === '.html') {
      const html = texto.replace(/<!--[\s\S]*?-->/g, '');
      const scripts = valoresDoAtributo(html, 'script', 'src');
      const permitidos = SCRIPTS_EXTERNOS_PERMITIDOS.get(entrada) || [];
      const externo = scripts.find((s) => COM_ESQUEMA.test(s.trim()) && !permitidos.includes(s));
      if (externo) {
        throw new ErroPublicacao('SCRIPT_EXTERNO', `${entrada} carrega script de fora do pacote: ${externo}`);
      }
      const estilos = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].flatMap((m) => urlsDeCss(m[1]));
      carregados = [...scripts, ...valoresDoAtributo(html, 'link', 'href'), ...valoresDoAtributo(html, 'img', 'src'), ...estilos];
    } else {
      carregados = urlsDeCss(texto);
    }
    for (const referencia of carregados) {
      const alvo = resolverLocal(entrada, referencia);
      if (alvo !== null && !permitidos.has(alvo)) {
        throw new ErroPublicacao('RECURSO_FORA_DA_ALLOWLIST', `${entrada} carrega ${referencia}, que não está na allowlist`);
      }
    }
  }
}

/** Confirma que o diretório contém exatamente os arquivos da allowlist. */
function verificarPacote(dir, arquivos = lerAllowlist()) {
  exigirMesmosArquivos(ErroPublicacao, dir, arquivos, compararComoTexto);
}

function empacotar({ saida, arquivos = lerAllowlist(), raiz = RAIZ } = {}) {
  validarEntradas(ErroPublicacao, arquivos, raiz, { antesDoArquivo: exigirPublicavel });
  validarConteudo(arquivos, raiz);
  const destino = validarSaida(ErroPublicacao, saida, raiz);

  copiarArquivos(raiz, destino, arquivos);
  verificarPacote(destino, arquivos);
  return { saida: destino, arquivos: [...arquivos].sort(compararComoTexto) };
}

if (require.main === module) executarLinhaDeComando(empacotar, 'do cliente');

module.exports = { empacotar, verificarPacote, lerAllowlist, ErroPublicacao, NUNCA_PUBLICAR };
