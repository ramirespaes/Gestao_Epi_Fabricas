'use strict';

// Normaliza os 4 relatórios de cobertura do CI (artefatos cobertura-*) para o SonarCloud. Roda a partir da cópia confiável
// da main; trata os artefatos como dados não confiáveis. Confere SHA256SUMS de cada artefato, aceita só caminhos de produto
// existentes no commit analisado, prefixa os caminhos a partir da raiz do repositório e mantém só a cobertura de linhas
// (DA/LF/LH): branches e funções do Node têm denominador dependente da execução e não são enviados. Links simbólicos
// (nos artefatos ou nos caminhos do commit analisado) são recusados sem ser seguidos.
// Uso: node normalizar-lcov.js --artefatos <dir> --fonte <dir> --saida <dir> [--saida-github <arquivo>]
// Falha fechada: RECUSADO: <codigo> <detalhe> e código 1; nunca ecoa o conteúdo dos relatórios.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RELATORIOS = [
  { nome: 'unitario', dir: 'cobertura-unitario', lcov: 'lcov.info', prefixo: 'backend/', escopo: /^backend\/(src|scripts)\// },
  { nome: 'integracao', dir: 'cobertura-integracao', lcov: 'integracao-lcov.info', prefixo: 'backend/', escopo: /^backend\/(src|scripts)\// },
  { nome: 'frontend', dir: 'cobertura-frontend', lcov: 'frontend-lcov.info', prefixo: 'frontend/', escopo: /^frontend\// },
  { nome: 'hml', dir: 'cobertura-hml', lcov: 'hml-lcov.info', prefixo: '', escopo: /^(deploy|\.github\/scripts)\// },
];
const ARQUIVO_DE_TESTE = /(?:(^|\/)test\/)|(?:\.(test|integration)\.js$)/;
const NOME_SEGURO = /^[A-Za-z0-9._-]+$/;

class Recusa extends Error {
  constructor(codigo, detalhe) {
    super(`${codigo} ${detalhe}`);
    this.codigo = codigo;
  }
}

const sha256 = (dados) => crypto.createHash('sha256').update(dados).digest('hex');
// lstat nunca segue links simbólicos: um link nos artefatos ou no commit analisado é recusado, não lido.
const tipo = (alvo) => fs.lstatSync(alvo, { throwIfNoEntry: false });

function conferirSomas(dir) {
  const arquivoSomas = path.join(dir, 'SHA256SUMS');
  const somasInfo = tipo(arquivoSomas);
  if (!somasInfo) throw new Recusa('SOMAS_AUSENTES', path.basename(dir));
  if (!somasInfo.isFile()) throw new Recusa('ARQUIVO_NAO_REGULAR', `${path.basename(dir)}/SHA256SUMS`);
  const listados = new Map();
  for (const linha of fs.readFileSync(arquivoSomas, 'utf8').split('\n').filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(linha);
    if (!m || !NOME_SEGURO.test(m[2])) throw new Recusa('SOMAS_INVALIDAS', path.basename(dir));
    listados.set(m[2], m[1]);
  }
  for (const nome of fs.readdirSync(dir)) {
    if (nome !== 'SHA256SUMS' && !listados.has(nome)) throw new Recusa('ARQUIVO_NAO_LISTADO', `${path.basename(dir)}/${nome}`);
    if (!tipo(path.join(dir, nome)).isFile()) throw new Recusa('ARQUIVO_NAO_REGULAR', `${path.basename(dir)}/${nome}`);
  }
  for (const [nome, esperado] of listados) {
    const alvo = path.join(dir, nome);
    if (!tipo(alvo)?.isFile() || sha256(fs.readFileSync(alvo)) !== esperado) {
      throw new Recusa('SOMA_DIVERGENTE', `${path.basename(dir)}/${nome}`);
    }
  }
}

// Percorre o caminho componente a componente dentro de <fonte> sem seguir links.
function arquivoRegularSemLinks(fonte, relativo) {
  let atual = fonte;
  const partes = relativo.split('/');
  for (let i = 0; i < partes.length; i += 1) {
    atual = path.join(atual, partes[i]);
    const info = tipo(atual);
    if (!info) return 'inexistente';
    if (info.isSymbolicLink()) return 'link';
    if (i < partes.length - 1 ? !info.isDirectory() : !info.isFile()) return 'inexistente';
  }
  return 'ok';
}

function lerLcov(texto, rotulo) {
  const registros = [];
  let atual = null;
  for (const linha of texto.split('\n')) {
    if (linha.startsWith('SF:')) {
      if (atual) throw new Recusa('LCOV_INVALIDO', rotulo);
      atual = { sf: linha.slice(3), da: new Map(), lf: null, lh: null };
    } else if (linha.startsWith('DA:')) {
      const m = /^DA:(\d+),(\d+)(?:,.*)?$/.exec(linha);
      if (!atual || !m) throw new Recusa('LCOV_INVALIDO', rotulo);
      atual.da.set(Number(m[1]), Number(m[2]));
    } else if (/^L[FH]:/.test(linha)) {
      if (!atual || !/^L[FH]:\d+$/.test(linha)) throw new Recusa('LCOV_INVALIDO', rotulo);
      atual[linha[1] === 'F' ? 'lf' : 'lh'] = Number(linha.slice(3));
    } else if (linha === 'end_of_record') {
      if (!atual) throw new Recusa('LCOV_INVALIDO', rotulo);
      const lh = [...atual.da.values()].filter((h) => h > 0).length;
      if (atual.lf !== atual.da.size || atual.lh !== lh) throw new Recusa('LCOV_INCONSISTENTE', rotulo);
      registros.push(atual);
      atual = null;
    }
  }
  if (atual || registros.length === 0) throw new Recusa('LCOV_INVALIDO', rotulo);
  return registros;
}

function caminhoDoRepositorio(rel, sf, fonte) {
  if (path.isAbsolute(sf) || sf.includes('\\') || sf.split('/').includes('..') || sf === '') throw new Recusa('SF_INVALIDO', rel.nome);
  const alvo = `${rel.prefixo}${sf}`;
  if (ARQUIVO_DE_TESTE.test(alvo)) throw new Recusa('SF_DE_TESTE', rel.nome);
  if (!rel.escopo.test(alvo)) throw new Recusa('SF_FORA_DO_ESCOPO', rel.nome);
  const situacao = arquivoRegularSemLinks(fonte, alvo);
  if (situacao === 'link') throw new Recusa('SF_LINK_SIMBOLICO', rel.nome);
  if (situacao !== 'ok') throw new Recusa('SF_INEXISTENTE', rel.nome);
  return alvo;
}

function normalizar({ artefatos, fonte, saida }) {
  if (fs.existsSync(saida)) throw new Recusa('SAIDA_EXISTENTE', 'a saída precisa ser nova');
  const porRelatorio = new Map();
  for (const rel of RELATORIOS) {
    const dir = path.join(artefatos, rel.dir);
    const dirInfo = tipo(dir);
    if (!dirInfo) throw new Recusa('ARTEFATO_AUSENTE', rel.dir);
    if (!dirInfo.isDirectory()) throw new Recusa('ARQUIVO_NAO_REGULAR', rel.dir);
    conferirSomas(dir);
    const arquivo = path.join(dir, rel.lcov);
    if (!tipo(arquivo)) throw new Recusa('LCOV_AUSENTE', rel.dir);
    const vistos = new Map();
    for (const r of lerLcov(fs.readFileSync(arquivo, 'utf8'), rel.nome)) {
      const alvo = caminhoDoRepositorio(rel, r.sf, fonte);
      if (vistos.has(alvo)) throw new Recusa('SF_DUPLICADO', rel.nome);
      vistos.set(alvo, r.da);
    }
    porRelatorio.set(rel.nome, vistos);
  }
  const unitario = porRelatorio.get('unitario');
  const uniao = new Map(unitario);
  for (const [alvo, da] of porRelatorio.get('integracao')) {
    const outro = unitario.get(alvo);
    if (outro) {
      if (outro.size !== da.size || [...da.keys()].some((n) => !outro.has(n))) throw new Recusa('LF_DIVERGENTE', 'unitario×integracao');
      uniao.set(alvo, new Map([...outro].map(([n, h]) => [n, h + da.get(n)])));
    } else {
      uniao.set(alvo, da);
    }
  }

  fs.mkdirSync(saida, { recursive: true });
  const relatorios = [];
  const somas = [];
  const resumo = {};
  for (const rel of RELATORIOS) {
    const blocos = [];
    let LF = 0;
    let LH = 0;
    for (const [alvo, da] of porRelatorio.get(rel.nome)) {
      const linhas = [...da].sort((a, b) => a[0] - b[0]);
      const lh = linhas.filter(([, h]) => h > 0).length;
      LF += linhas.length;
      LH += lh;
      blocos.push(['TN:', `SF:${alvo}`, ...linhas.map(([n, h]) => `DA:${n},${h}`), `LF:${linhas.length}`, `LH:${lh}`, 'end_of_record'].join('\n'));
    }
    const conteudo = `${blocos.join('\n')}\n`;
    const destino = path.join(saida, `${rel.nome}.lcov`);
    fs.writeFileSync(destino, conteudo);
    relatorios.push(destino);
    somas.push(`${sha256(conteudo)}  ${rel.nome}.lcov`);
    resumo[rel.nome] = { arquivos: porRelatorio.get(rel.nome).size, LF, LH };
  }
  fs.writeFileSync(path.join(saida, 'SHA256SUMS'), `${somas.join('\n')}\n`);
  const linhasUniao = [...uniao.values()];
  const uniaoBackend = {
    arquivos: uniao.size,
    LF: linhasUniao.reduce((s, da) => s + da.size, 0),
    LH: linhasUniao.reduce((s, da) => s + [...da.values()].filter((h) => h > 0).length, 0),
  };
  return { relatorios, resumo, uniaoBackend };
}

function principal(argv) {
  const opcoes = {};
  for (let i = 0; i < argv.length; i += 2) {
    const chave = { '--artefatos': 'artefatos', '--fonte': 'fonte', '--saida': 'saida', '--saida-github': 'saidaGithub' }[argv[i]];
    if (!chave || argv[i + 1] === undefined) throw new Recusa('USO', '--artefatos <dir> --fonte <dir> --saida <dir> [--saida-github <arquivo>]');
    opcoes[chave] = argv[i + 1];
  }
  if (!opcoes.artefatos || !opcoes.fonte || !opcoes.saida) throw new Recusa('USO', '--artefatos, --fonte e --saida são obrigatórios');
  const r = normalizar(opcoes);
  if (opcoes.saidaGithub) fs.appendFileSync(opcoes.saidaGithub, `relatorios=${r.relatorios.join(',')}\n`);
  process.stdout.write(`${JSON.stringify({ resumo: r.resumo, uniaoBackend: r.uniaoBackend })}\n`);
}

if (require.main === module) {
  try {
    principal(process.argv.slice(2));
  } catch (erro) {
    process.stderr.write(erro instanceof Recusa ? `RECUSADO: ${erro.message}\n` : 'RECUSADO: ERRO_INESPERADO\n');
    process.exitCode = 1;
  }
}

module.exports = { normalizar, Recusa, RELATORIOS };
