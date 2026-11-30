'use strict';

/**
 * O que era idêntico nos dois empacotadores (cliente e Painel Privado). Módulo neutro, como css-referencias.js: depende
 * só de node:fs e node:path, não guarda estado e não é publicado. Cada empacotador mantém a própria ErroPublicacao,
 * recebida aqui como parâmetro (Erro), e as próprias regras de publicação.
 */

const fs = require('node:fs');
const path = require('node:path');

const COM_ESQUEMA = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function lerListaDeArquivos(Erro, arquivo, mensagemSemLista) {
  const dados = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  if (!dados || !Array.isArray(dados.arquivos)) {
    throw new Erro('ENTRADA_INVALIDA', mensagemSemLista);
  }
  return dados.arquivos.slice();
}

function absoluto(raiz, relativo) {
  return path.join(raiz, ...relativo.split('/'));
}

function dentroDe(pai, caminho) {
  return caminho === pai || caminho.startsWith(pai + path.sep);
}

// Caminho real mesmo que o destino ainda não exista (resolve o ancestral existente).
function caminhoReal(abs) {
  const pendentes = [];
  let atual = abs;
  while (!fs.existsSync(atual)) {
    pendentes.unshift(path.basename(atual));
    atual = path.dirname(atual);
  }
  return path.join(fs.realpathSync(atual), ...pendentes);
}

// Ordem fixa: forma canônica, duplicata, regra antes do arquivo, arquivo regular dentro do frontend, regra depois dele.
function validarEntradas(Erro, arquivos, raiz, { antesDoArquivo = null, depoisDoArquivo = null } = {}) {
  if (!Array.isArray(arquivos) || arquivos.length === 0) {
    throw new Erro('ENTRADA_INVALIDA', 'allowlist vazia');
  }
  const raizReal = fs.realpathSync(raiz);
  const vistos = new Set();
  for (const entrada of arquivos) {
    if (typeof entrada !== 'string' || entrada === '' || entrada.startsWith('/') || entrada.includes('\\')
      || path.posix.normalize(entrada) !== entrada || entrada.split('/').includes('..')) {
      throw new Erro('ENTRADA_INVALIDA', `entrada não canônica: ${JSON.stringify(entrada)}`);
    }
    if (vistos.has(entrada)) throw new Erro('ENTRADA_INVALIDA', `entrada duplicada: ${entrada}`);
    vistos.add(entrada);
    if (antesDoArquivo) antesDoArquivo(entrada);
    const abs = absoluto(raiz, entrada);
    let info;
    try {
      info = fs.lstatSync(abs);
    } catch {
      throw new Erro('ARQUIVO_AUSENTE', `arquivo inexistente: ${entrada}`);
    }
    if (!info.isFile() || !dentroDe(raizReal, fs.realpathSync(abs))) {
      throw new Erro('ENTRADA_INVALIDA', `não é arquivo regular dentro do frontend: ${entrada}`);
    }
    if (depoisDoArquivo) depoisDoArquivo(entrada);
  }
}

function valoresDoAtributo(html, tag, atributo) {
  const re = new RegExp(`<${tag}\\b[^>]*?\\s${atributo}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'gi');
  return [...html.matchAll(re)].map((m) => m[1] ?? m[2] ?? m[3]);
}

// Referência local já sem ?/# e sem esquema -> caminho relativo à raiz do pacote.
function normalizarLocal(origem, semSufixo) {
  let decodificada = semSufixo;
  try { decodificada = decodeURI(semSufixo); } catch { /* mantém como veio */ }
  return decodificada.startsWith('/')
    ? path.posix.normalize(decodificada.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(origem), decodificada));
}

function validarSaida(Erro, saida, raiz) {
  if (typeof saida !== 'string' || saida.trim() === '') {
    throw new Erro('SAIDA_INVALIDA', 'informe o diretório de saída (--saida)');
  }
  const abs = path.resolve(saida);
  if (dentroDe(fs.realpathSync(raiz), caminhoReal(abs))) {
    throw new Erro('SAIDA_INVALIDA', 'a saída não pode ficar dentro do código-fonte do frontend');
  }
  if (fs.existsSync(abs)) {
    const info = fs.lstatSync(abs);
    if (!info.isDirectory() || fs.readdirSync(abs).length > 0) {
      throw new Erro('SAIDA_INVALIDA', `a saída precisa ser um diretório novo ou vazio: ${abs}`);
    }
  }
  return abs;
}

function listarPacote(Erro, dir, base = dir) {
  return fs.readdirSync(dir).flatMap((nome) => {
    const abs = path.join(dir, nome);
    const info = fs.lstatSync(abs);
    if (info.isDirectory()) return listarPacote(Erro, abs, base);
    if (!info.isFile()) {
      throw new Erro('PACOTE_DIVERGENTE', `item que não é arquivo regular no pacote: ${path.relative(base, abs)}`);
    }
    return [path.relative(base, abs).split(path.sep).join('/')];
  });
}

/** Recusa se o diretório não contém exatamente os arquivos esperados; devolve o conjunto esperado. */
function exigirMesmosArquivos(Erro, dir, arquivos, comparar) {
  const presentes = new Set(listarPacote(Erro, dir));
  const esperados = new Set(arquivos);
  const aMais = [...presentes].filter((f) => !esperados.has(f)).sort(comparar);
  const aMenos = [...esperados].filter((f) => !presentes.has(f)).sort(comparar);
  if (aMais.length || aMenos.length) {
    throw new Erro('PACOTE_DIVERGENTE',
      `pacote diferente da allowlist — a mais: [${aMais.join(', ')}]; a menos: [${aMenos.join(', ')}]`);
  }
  return esperados;
}

function copiarArquivos(raiz, destino, arquivos) {
  fs.mkdirSync(destino, { recursive: true });
  for (const entrada of arquivos) {
    const alvo = absoluto(destino, entrada);
    fs.mkdirSync(path.dirname(alvo), { recursive: true });
    fs.copyFileSync(absoluto(raiz, entrada), alvo, fs.constants.COPYFILE_EXCL);
  }
}

function executarLinhaDeComando(empacotar, descricao) {
  const argumentos = process.argv.slice(2);
  const saida = argumentos.length === 2 && argumentos[0] === '--saida' ? argumentos[1] : null;
  try {
    const resultado = empacotar({ saida });
    console.log(`Pacote ${descricao} gerado em ${resultado.saida}: ${resultado.arquivos.length} arquivos da allowlist.`);
  } catch (erro) {
    console.error(`Publicação recusada (${erro.codigo || 'ERRO'}): ${erro.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  COM_ESQUEMA,
  lerListaDeArquivos,
  absoluto,
  validarEntradas,
  valoresDoAtributo,
  normalizarLocal,
  validarSaida,
  exigirMesmosArquivos,
  copiarArquivos,
  executarLinhaDeComando,
};
