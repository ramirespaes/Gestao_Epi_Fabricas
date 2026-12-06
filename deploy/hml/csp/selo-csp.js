'use strict';

/**
 * CSP-01 — selo das políticas CSP da release do frontend.
 *
 * Gera, a partir dos diretórios já empacotados e conferidos de uma release (portal/ e painel/), as quatro políticas
 * (Portal, Painel, Atendimento Token e Prévia do Totem) e as sela num artefato SEPARADO, vinculado à identidade da release
 * (commit, rótulo, releaseSha256 e SHA-256 dos dois manifestos). A release, o protocolo, o pedido, o recibo e o agente não
 * mudam: o selo garante a integridade no CI; a aplicação efetiva na AWS fica para uma etapa própria (CSP-03).
 *
 * A verificação é independente da geração: confere identidade, SHA-256 de cada política, a estrutura permitida de diretivas
 * e origens, a derivação das variantes do Totem e a igualdade EXATA entre os hashes da política e o inline extraído do pacote
 * (nem hash faltando, nem hash sobrando); por fim regenera o selo e compara os bytes.
 *
 * Uso: node selo-csp.js gerar --release <dir> --commit <sha40> --rotulo <rótulo> --saida <arquivo fora da release>
 *      node selo-csp.js verificar --release <dir> --selo <arquivo> --commit <sha40> --rotulo <rótulo> --release-sha256 <hex64>
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gerarCsp, derivarCspTotem } = require('./gerar-csp');
const { conferirRelease } = require('../cd/protocolo');

const VERSAO = 1;
const PAGINA_ATENDIMENTO = 'pages/atendimento-token.html';
const PAGINA_PREVIA = 'totem/previa.html';
const HASH_CSP = /^'sha256-[A-Za-z0-9+/]{43}='$/;
const HEX64 = /^[0-9a-f]{64}$/;

class RecusaSelo extends Error {
  constructor(codigo, mensagem) { super(mensagem || codigo); this.name = 'RecusaSelo'; this.codigo = codigo; }
}
const recusar = (codigo, mensagem) => { throw new RecusaSelo(codigo, mensagem); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hashCsp = (t) => `'sha256-${crypto.createHash('sha256').update(t).digest('base64')}'`;
const compararComoTexto = (a, b) => { const x = String(a); const y = String(b); if (x < y) return -1; return x > y ? 1 : 0; };
const ordenado = (c) => [...c].sort(compararComoTexto);

// Estrutura permitida de cada perfil: diretivas na ordem do gerador e, em cada uma, os itens fixos exatos e se aceita hashes.
// Alternativas mais restritivas aceitas: script-src-attr 'none' (sem manipuladores) e style-src-attr 'none' (sem atributos).
const ESTRITAS = { 'script-src-attr': [["'unsafe-hashes'"], true], 'style-src-attr': [["'unsafe-inline'"], false] };
const base = (externos) => [
  ['default-src', ["'none'"]], ['base-uri', ["'none'"]], ['object-src', ["'none'"]], ['frame-ancestors', ["'none'"]], ['form-action', ["'self'"]],
  ['script-src', ["'self'", ...externos.script], true], ['script-src-attr'], ['style-src', ["'self'", ...externos.style], true], ['style-src-attr'],
  ['img-src', ["'self'", 'data:']], ['font-src', ["'self'", ...externos.font]], ['connect-src', ["'self'", ...externos.connect]],
  ['frame-src', externos.frame.length ? externos.frame : ["'none'"]], ['upgrade-insecure-requests', []],
];
const TURNSTILE = 'https://challenges.cloudflare.com';
const PORTAL = base({ script: [TURNSTILE], style: ['https://fonts.googleapis.com'], font: ['https://fonts.gstatic.com'], connect: [TURNSTILE], frame: [TURNSTILE] });
const ESTRUTURA = {
  portal: PORTAL,
  painel: base({ script: [], style: [], font: [], connect: [], frame: [] }),
  atendimento: PORTAL.map((d) => (d[0] === 'frame-src' ? ['frame-src', ["'self'", TURNSTILE]] : d)),
  previa: PORTAL.map((d) => (d[0] === 'frame-ancestors' ? ['frame-ancestors', ["'self'"]] : d)),
};

/** A política tem exatamente as diretivas do perfil, na ordem, com os itens fixos exatos e só hashes onde é permitido. */
function estruturaPermitida(perfil, politica) {
  const esperado = ESTRUTURA[perfil];
  if (!esperado || typeof politica !== 'string') return false;
  const partes = politica.split('; ');
  if (partes.length !== esperado.length) return false;
  return partes.every((parte, i) => {
    const [nome, ...itens] = parte.split(' ');
    const [nomeEsperado, fixos, aceitaHash] = esperado[i];
    if (nome !== nomeEsperado || itens.some((t) => t === '')) return false;
    const hashes = itens.filter((t) => HASH_CSP.test(t));
    const outros = itens.filter((t) => !HASH_CSP.test(t));
    // Ordem e conteúdo dos hashes são conferidos contra o pacote (conferirCobertura); aqui só a forma.
    if (hashes.length !== new Set(hashes).size) return false;
    if (ESTRITAS[nome]) {
      const [amplos, comHashes] = ESTRITAS[nome];
      if (outros.length === 1 && outros[0] === "'none'") return hashes.length === 0;
      return outros.join(' ') === amplos.join(' ') && (comHashes ? hashes.length > 0 : hashes.length === 0);
    }
    if (outros.join(' ') !== fixos.join(' ')) return false;
    return aceitaHash ? true : hashes.length === 0;
  });
}

const TIPOS_JS = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript', 'application/ecmascript']);
function paginasDe(raiz, rel = '') {
  return fs.readdirSync(path.join(raiz, rel), { withFileTypes: true }).flatMap((e) => {
    const filho = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) return [];
    if (e.isDirectory()) return paginasDe(raiz, filho);
    return e.name.endsWith('.html') ? [filho] : [];
  });
}

// Leitor de tags por estados, separado do extrator por expressões regulares do gerador oficial.
// Sintaxe não reconhecida é recusada: ela não pode ser considerada coberta por omissão.
const espacoHtml = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f';
const letraHtml = (c) => c && /[A-Za-z]/.test(c);
function entidadeHtml(valor) {
  const nomes = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0' };
  return valor.replace(/&([^;\s&]*)(;?)/g, (original, nome, pontoEVirgula) => {
    if (!nome || !pontoEVirgula) recusar('HTML_NAO_ANALISAVEL', 'entidade HTML sem ponto e vírgula em atributo inline');
    if (Object.hasOwn(nomes, nome)) return nomes[nome];
    if (/^#[0-9]+$/.test(nome) || /^#x[0-9a-f]+$/i.test(nome)) {
      const numero = nome[1].toLowerCase() === 'x' ? Number.parseInt(nome.slice(2), 16) : Number.parseInt(nome.slice(1), 10);
      if (numero > 0 && numero <= 0x10ffff && !(numero >= 0xd800 && numero <= 0xdfff)) return String.fromCodePoint(numero);
    }
    recusar('HTML_NAO_ANALISAVEL', `entidade HTML não analisável: &${nome};`);
  });
}
function lerAbertura(html, inicio) {
  let i = inicio + 1;
  if (!letraHtml(html[i])) return null;
  const comeco = i;
  while (i < html.length && /[A-Za-z0-9:-]/.test(html[i])) i++;
  const nome = html.slice(comeco, i).toLowerCase();
  const atributos = new Map();
  while (i < html.length) {
    while (espacoHtml(html[i])) i++;
    if (html[i] === '>') return { nome, atributos, fim: i + 1 };
    if (html[i] === '/' && html[i + 1] === '>') return { nome, atributos, fim: i + 2 };
    const inicioNome = i;
    while (i < html.length && !espacoHtml(html[i]) && !['=', '>', '/'].includes(html[i])) i++;
    if (i === inicioNome) recusar('HTML_NAO_ANALISAVEL', `${nome}: atributo inválido`);
    const atributo = html.slice(inicioNome, i).toLowerCase();
    if (atributos.has(atributo)) recusar('HTML_NAO_ANALISAVEL', `${nome}: atributo duplicado`);
    while (espacoHtml(html[i])) i++;
    let valor = null;
    if (html[i] === '=') {
      i++;
      while (espacoHtml(html[i])) i++;
      if (html[i] === '"' || html[i] === "'") {
        const aspas = html[i++];
        const inicioValor = i;
        while (i < html.length && html[i] !== aspas) i++;
        if (i === html.length) recusar('HTML_NAO_ANALISAVEL', `${nome}: aspas não fechadas`);
        valor = html.slice(inicioValor, i++);
      } else {
        const inicioValor = i;
        while (i < html.length && !espacoHtml(html[i]) && html[i] !== '>') {
          if (html[i] === '"' || html[i] === "'" || html[i] === '<' || html[i] === '`') recusar('HTML_NAO_ANALISAVEL', `${nome}: atributo sem aspas inválido`);
          i++;
        }
        if (i === inicioValor) recusar('HTML_NAO_ANALISAVEL', `${nome}: valor vazio sem aspas`);
        valor = html.slice(inicioValor, i);
      }
    }
    atributos.set(atributo, valor);
  }
  recusar('HTML_NAO_ANALISAVEL', `${nome}: tag não fechada`);
}
function fecharRaw(html, inicio, nome) {
  const minusculo = html.toLowerCase();
  let busca = inicio;
  while (true) {
    const pos = minusculo.indexOf(`</${nome}`, busca);
    if (pos < 0) recusar('HTML_NAO_ANALISAVEL', `${nome}: fechamento ausente`);
    let fim = pos + nome.length + 2;
    if (minusculo[fim] !== '>' && !espacoHtml(minusculo[fim])) { busca = fim; continue; }
    while (espacoHtml(minusculo[fim])) fim++;
    if (minusculo[fim] !== '>') recusar('HTML_NAO_ANALISAVEL', `${nome}: fechamento não analisável`);
    return { corpo: html.slice(inicio, pos), fim: fim + 1 };
  }
}
function inspecionarPacote(raiz) {
  const script = new Set(); const style = new Set(); const manipuladores = new Set();
  let estilosAtributo = 0;
  for (const rel of paginasDe(raiz)) {
    const html = fs.readFileSync(path.join(raiz, ...rel.split('/')), 'utf8');
    let i = 0;
    while (i < html.length) {
      if (html[i] !== '<') { i++; continue; }
      if (html.startsWith('<!--', i)) {
        const fim = html.indexOf('-->', i + 4);
        if (fim < 0) recusar('HTML_NAO_ANALISAVEL', `${rel}: comentário não fechado`);
        i = fim + 3; continue;
      }
      if (html[i + 1] === '!') {
        const fim = html.indexOf('>', i + 2);
        if (fim < 0) recusar('HTML_NAO_ANALISAVEL', `${rel}: declaração não fechada`);
        i = fim + 1; continue;
      }
      const tag = lerAbertura(html, i);
      if (!tag) { i++; continue; }
      i = tag.fim;
      for (const [nome, valor] of tag.atributos) {
        if (nome === 'style') estilosAtributo++;
        if (/^on[a-z]+$/.test(nome)) {
          if (valor === null) recusar('HTML_NAO_ANALISAVEL', `${rel}: manipulador sem valor`);
          manipuladores.add(hashCsp(entidadeHtml(valor)));
        }
        if (['href', 'action', 'formaction', 'src'].includes(nome) && valor !== null && /^\s*javascript:/i.test(entidadeHtml(valor))) {
          recusar('HTML_NAO_ANALISAVEL', `${rel}: URL javascript: não coberta`);
        }
      }
      if (tag.nome === 'script' || tag.nome === 'style') {
        const raw = fecharRaw(html, i, tag.nome);
        if (raw.corpo.trim() !== '') {
          if (tag.nome === 'style') style.add(hashCsp(raw.corpo));
          else if (!tag.atributos.has('src') && TIPOS_JS.has(entidadeHtml(tag.atributos.get('type') || '').toLowerCase().split(';')[0].trim())) script.add(hashCsp(raw.corpo));
        }
        i = raw.fim;
      }
    }
  }
  return { inline: { script: ordenado(script), style: ordenado(style), manipuladores: ordenado(manipuladores) }, estilosAtributo };
}
function inlineDoPacote(raiz) { return inspecionarPacote(raiz).inline; }

// Hashes de uma diretiva da política, na ordem em que aparecem.
function hashesDa(politica, diretiva) {
  const parte = politica.split('; ').find((p) => p === diretiva || p.startsWith(`${diretiva} `)) || '';
  return parte.split(' ').filter((t) => HASH_CSP.test(t));
}
function conferirCobertura(perfil, politica, inline, estilosAtributo) {
  const iguais = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const styleAttr = politica.split('; ').find((parte) => parte.startsWith('style-src-attr '));
  if (!iguais(hashesDa(politica, 'script-src'), inline.script) || !iguais(hashesDa(politica, 'style-src'), inline.style)
    || !iguais(hashesDa(politica, 'script-src-attr'), inline.manipuladores)
    || styleAttr !== `style-src-attr ${estilosAtributo ? "'unsafe-inline'" : "'none'"}`) {
    recusar('INLINE_DIVERGENTE', `${perfil}: a política não cobre exatamente o inline do pacote`);
  }
}

function lerReleaseConferida({ dir, commit, rotulo, releaseSha256 }) {
  let bruto;
  try { bruto = fs.readFileSync(path.join(dir, 'release.json')); } catch { recusar('RELEASE_ILEGIVEL', 'release.json ausente'); }
  const hash = releaseSha256 === undefined ? sha256(bruto) : releaseSha256;
  // Mesma conferência do agente e do job protegido: identidade, layout, manifestos e bytes de cada arquivo.
  try { conferirRelease({ dir, commit, rotulo, releaseSha256: hash }); } catch (falha) { recusar(falha.codigo || 'RELEASE_DIVERGENTE', falha.message); }
  const release = JSON.parse(bruto.toString('utf8'));
  return { hash, release };
}

function politicaDoPacote(dir, perfil) {
  const r = gerarCsp({ raiz: path.join(dir, perfil), perfil });
  if (r.problemas.length) recusar('POLITICA_COM_PROBLEMAS', `${perfil}: ${r.problemas.map((p) => p.codigo).join(', ')}`);
  return r;
}

/** Selo determinístico (Buffer) da release conferida. */
function gerarSelo({ dir, commit, rotulo }) {
  const { hash, release } = lerReleaseConferida({ dir, commit, rotulo });
  const portal = politicaDoPacote(dir, 'portal');
  const painel = politicaDoPacote(dir, 'painel');
  const totem = derivarCspTotem(portal.politica);
  const perfil = (politica, extra) => ({ sha256: sha256(politica), politica, ...extra });
  const selo = {
    versao: VERSAO,
    tipo: 'selo-csp',
    release: {
      commit, rotulo, releaseSha256: hash,
      portal: { arquivos: release.portal.arquivos, manifestoSha256: release.portal.manifestoSha256 },
      painel: { arquivos: release.painel.arquivos, manifestoSha256: release.painel.manifestoSha256 },
    },
    politicas: {
      portal: perfil(portal.politica, { inline: portal.hashes }),
      painel: perfil(painel.politica, { inline: painel.hashes }),
      atendimento: perfil(totem.atendimento, { derivadaDe: 'portal', paginas: [PAGINA_ATENDIMENTO] }),
      previa: perfil(totem.previa, { derivadaDe: 'portal', paginas: [PAGINA_PREVIA] }),
    },
  };
  for (const [nome, p] of Object.entries(selo.politicas)) if (!estruturaPermitida(nome, p.politica)) recusar('DIRETIVA_NAO_PERMITIDA', `${nome}: política fora da estrutura permitida`);
  for (const nome of ['portal', 'painel']) {
    const analisado = inspecionarPacote(path.join(dir, nome));
    if (JSON.stringify(selo.politicas[nome].inline) !== JSON.stringify(analisado.inline)) recusar('INLINE_DIVERGENTE', `${nome}: o gerador não cobriu o inline do pacote`);
    conferirCobertura(nome, selo.politicas[nome].politica, analisado.inline, analisado.estilosAtributo);
  }
  return Buffer.from(`${JSON.stringify(selo, null, 2)}\n`);
}

const CHAVES = { selo: 'politicas,release,tipo,versao', release: 'commit,painel,portal,releaseSha256,rotulo', politicas: 'atendimento,painel,portal,previa',
  componente: 'arquivos,manifestoSha256', base: 'inline,politica,sha256', derivada: 'derivadaDe,paginas,politica,sha256', inline: 'manipuladores,script,style' };
const chaves = (o) => (o !== null && typeof o === 'object' && !Array.isArray(o) ? ordenado(Object.keys(o)).join(',') : null);

/** Verificação independente do selo contra a release; devolve o SHA-256 do selo e a identidade conferida. */
function verificarSelo({ dir, selo, commit, rotulo, releaseSha256 }) {
  if (!HEX64.test(releaseSha256 || '')) recusar('IDENTIDADE_INVALIDA', 'releaseSha256 inválido');
  let s;
  try { s = JSON.parse(Buffer.from(selo).toString('utf8')); } catch { recusar('SELO_INVALIDO', 'JSON inválido'); }
  const p = s && s.politicas;
  if (chaves(s) !== CHAVES.selo || s.versao !== VERSAO || s.tipo !== 'selo-csp' || chaves(s.release) !== CHAVES.release || chaves(p) !== CHAVES.politicas
    || chaves(s.release.portal) !== CHAVES.componente || chaves(s.release.painel) !== CHAVES.componente
    || chaves(p.portal) !== CHAVES.base || chaves(p.painel) !== CHAVES.base || chaves(p.atendimento) !== CHAVES.derivada || chaves(p.previa) !== CHAVES.derivada
    || chaves(p.portal.inline) !== CHAVES.inline || chaves(p.painel.inline) !== CHAVES.inline) recusar('SELO_INVALIDO', 'estrutura do selo');
  if (s.release.commit !== commit || s.release.rotulo !== rotulo || s.release.releaseSha256 !== releaseSha256) recusar('IDENTIDADE_INVALIDA', 'o selo é de outra release');
  const { release } = lerReleaseConferida({ dir, commit, rotulo, releaseSha256 });
  for (const c of ['portal', 'painel']) {
    if (s.release[c].manifestoSha256 !== release[c].manifestoSha256 || s.release[c].arquivos !== release[c].arquivos) recusar('IDENTIDADE_INVALIDA', `manifesto do ${c} diferente da release`);
  }
  for (const [nome, perfil] of Object.entries(p)) {
    if (typeof perfil.politica !== 'string' || perfil.sha256 !== sha256(perfil.politica)) recusar('POLITICA_HASH', `${nome}: SHA-256 da política não confere`);
  }
  // Ordem (cada adulteração recebe o código da sua causa): estrutura e cobertura das políticas de base contra o pacote;
  // depois a derivação do Totem a partir do Portal; por fim, a estrutura das variantes.
  for (const c of ['portal', 'painel']) {
    if (!estruturaPermitida(c, p[c].politica)) recusar('DIRETIVA_NAO_PERMITIDA', `${c}: diretiva ou origem fora do permitido`);
    const analisado = inspecionarPacote(path.join(dir, c));
    if (JSON.stringify(p[c].inline) !== JSON.stringify(analisado.inline)) recusar('INLINE_DIVERGENTE', `${c}: inline declarado diferente do pacote`);
    conferirCobertura(c, p[c].politica, analisado.inline, analisado.estilosAtributo);
  }
  conferirTotem(p);
  for (const nome of ['atendimento', 'previa']) {
    if (!estruturaPermitida(nome, p[nome].politica)) recusar('DIRETIVA_NAO_PERMITIDA', `${nome}: diretiva ou origem fora do permitido`);
  }
  if (!Buffer.from(selo).equals(gerarSelo({ dir, commit, rotulo }))) recusar('SELO_DIVERGENTE', 'o selo não é o gerado para este pacote');
  return { seloSha256: sha256(Buffer.from(selo)), release: s.release };
}

function conferirTotem(p) {
  const totem = derivarCspTotem(p.portal.politica);
  if (p.atendimento.politica !== totem.atendimento || p.previa.politica !== totem.previa || p.atendimento.derivadaDe !== 'portal' || p.previa.derivadaDe !== 'portal'
    || JSON.stringify(p.atendimento.paginas) !== JSON.stringify([PAGINA_ATENDIMENTO]) || JSON.stringify(p.previa.paginas) !== JSON.stringify([PAGINA_PREVIA])) {
    recusar('VARIANTE_TOTEM', 'as variantes do Totem não são as derivadas do Portal');
  }
}

// Resolve cada componente já existente e projeta os restantes sem criar nada.
function caminhoRealProjetado(caminho) {
  let atual = path.resolve(caminho);
  const restantes = [];
  while (true) {
    try {
      fs.lstatSync(atual);
      return path.resolve(fs.realpathSync(atual), ...restantes);
    } catch (falha) {
      if (falha.code !== 'ENOENT') throw falha;
      const pai = path.dirname(atual);
      if (pai === atual) throw falha;
      restantes.unshift(path.basename(atual));
      atual = pai;
    }
  }
}

/** Grava o selo fora da release (nunca nos diretórios publicados). */
function gravarSelo({ dir, saida, selo }) {
  const destino = path.resolve(saida);
  const raizReal = fs.realpathSync(dir);
  const dentro = (real) => real === raizReal || real.startsWith(raizReal + path.sep);
  if (dentro(caminhoRealProjetado(destino))) recusar('SAIDA_INVALIDA', 'o selo não pode ficar dentro da release');
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  if (dentro(fs.realpathSync(path.dirname(destino)))) recusar('SAIDA_INVALIDA', 'o pai real do selo fica dentro da release');
  fs.writeFileSync(destino, selo, { flag: 'wx' });
  return destino;
}

function argumentos(argv, permitidos) {
  const v = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!permitidos.includes(argv[i]) || argv[i + 1] === undefined) recusar('USO', `argumento inválido: ${argv[i]}`);
    v[argv[i].slice(2)] = argv[i + 1];
  }
  for (const p of permitidos) if (!v[p.slice(2)]) recusar('USO', `${p} é obrigatório`);
  return v;
}

if (require.main === module) {
  try {
    const [modo, ...resto] = process.argv.slice(2);
    if (modo === 'gerar') {
      const a = argumentos(resto, ['--release', '--commit', '--rotulo', '--saida']);
      const selo = gerarSelo({ dir: a.release, commit: a.commit, rotulo: a.rotulo });
      gravarSelo({ dir: a.release, saida: a.saida, selo });
      process.stdout.write(`selo_sha256=${sha256(selo)}\n`);
    } else if (modo === 'verificar') {
      const a = argumentos(resto, ['--release', '--selo', '--commit', '--rotulo', '--release-sha256']);
      const r = verificarSelo({ dir: a.release, selo: fs.readFileSync(a.selo), commit: a.commit, rotulo: a.rotulo, releaseSha256: a['release-sha256'] });
      process.stdout.write(`SELO_CSP_OK selo_sha256=${r.seloSha256}\n`);
    } else {
      recusar('USO', 'uso: selo-csp.js gerar|verificar ...');
    }
  } catch (falha) {
    console.error(`Selo CSP recusado (${falha.codigo || 'ERRO'}): ${falha.message}`);
    process.exitCode = 1;
  }
}

module.exports = { gerarSelo, verificarSelo, gravarSelo, inlineDoPacote, estruturaPermitida, ESTRUTURA, RecusaSelo, VERSAO };
