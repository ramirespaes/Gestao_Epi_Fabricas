'use strict';
const fs = require('node:fs');
const path = require('node:path');
const N = require('../instalador/nucleo');
const I = require('../instalador/instalar-release');
const { criarAncora } = require('../instalador/ancora');
const { verificarPublicacao } = require('../verificacao/verificar-publicacao');
const { criarS3 } = require('./s3');
const { abrirCache } = require('./cache-recibos');
const P = require('./protocolo');
const CE = require('../nginx/cliente-executor');
const R = require('./recuperacao-csp');
const { verificarSelo } = require('../csp/selo-csp');
const igual = (a, b) => a.rotulo === b.rotulo && a.commit === b.commit;
const compararUtf16 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function saudavel(s) {
  P.exigir(s && s.instalado === true && s.integro === true && s.consistente === true && s.garantiaContraCorrida === true && N.SHA_COMPLETO.test(s.commit) && N.ROTULO.test(s.rotulo), 'BASELINE_NAO_COMPROVADA');
  return s;
}
// A API é uma só e não é alterada pelo agente: conferida uma vez por fase, na origem configurada (Portal ou apiSaude),
// nunca na origem do Painel, cujo modelo Nginx devolve 404 em /api/ fora de /api/plataforma/.
// v3 (CSP-03): a configuração do Nginx é parte da release. Instala os dois componentes, ativa a geração selada (nginx -t
// antes da recarga) e só então verifica, com a política selada exata. Falha após a ativação: restaura a geração anterior
// (ponto da CSP-04) e reverte os componentes. Sem ativação habilitada (CSP-04 validada), recusa antes de qualquer mutação.
// CSP-04: o ponto de retorno é registrado antes da mutação e a recuperação só é FALHOU com prova de cada etapa.
async function aplicarV3({ pedido, releaseDir, deps, agora, selo }) {
  P.exigir(['prepararCsp', 'ativarCsp', 'restaurarCsp', 'geracaoAtiva', 'capturarCsp', 'conferirCspAnterior', 'metaDe', 'seloAnterior', 'versaoAnterior', 'capturarPoliticasHttp'].every(f => typeof deps[f] === 'function'), 'DEPENDENCIAS_INCOMPLETAS');
  P.exigir(deps.cspHabilitado === true, 'ATIVACAO_CSP_INDISPONIVEL');
  P.validarPedido(pedido, agora());
  P.exigir(selo && typeof selo === 'object' && selo.release, 'SELO_AUSENTE');
  P.exigir(selo.release.commit === pedido.commit && selo.release.rotulo === pedido.rotulo && selo.release.releaseSha256 === pedido.releaseSha256, 'SELO_DIVERGENTE');
  const rel = P.conferirRelease({ dir: releaseDir, ...pedido });
  const antes = {};
  for (const c of P.COMPONENTES) {
    antes[c] = saudavel(await deps.identificar(c));
    P.exigir(await deps.verificar(c, antes[c]), 'PRE_DEPLOY_HTTP');
  }
  P.exigir(await deps.verificarApi(), 'PRE_DEPLOY_HTTP');
  const ponto = await R.pontoDeRetorno({ deps, antes });
  P.validarPedido(pedido, agora());
  await deps.registrar({ fase: 'PREPARADO', antes, pontoDeRetorno: ponto });
  let ativacao = null, tentouAtivar = false;
  try {
    const geracao = await deps.prepararCsp(selo);
    for (const c of P.COMPONENTES) {
      P.validarPedido(pedido, agora());
      P.exigir(igual(saudavel(await deps.identificar(c)), antes[c]), 'BASELINE_MUDOU');
      await deps.instalar(c, { releaseSha256Esperado: pedido.releaseSha256, exigirDurabilidade: true, permitirAnterior: pedido.permitirAnterior, permitirRetroativo: pedido.permitirAnterior });
      P.exigir(igual(saudavel(await deps.identificar(c)), rel.release), 'POS_INSTALACAO');
    }
    await deps.registrar({ fase: 'CSP_ATIVANDO', antes, pontoDeRetorno: ponto });
    tentouAtivar = true;
    ativacao = await deps.ativarCsp(geracao);
    await deps.registrar({ fase: 'CSP_ATIVADA', antes, csp: ativacao });
    for (const c of P.COMPONENTES) {
      const atual = saudavel(await deps.identificar(c));
      P.exigir(igual(atual, rel.release) && await deps.verificar(c, atual, { selo }), 'POS_DEPLOY_FINAL');
    }
    P.exigir(await deps.verificarApi(), 'POS_DEPLOY_FINAL');
    return { estado: 'SUCESSO', verificado: true };
  } catch (falha) {
    return R.recuperar({ deps, ponto, antes, rel, tentouAtivar, ativacao, falha, saudavel, igual });
  }
}
async function reverterComponentes({ deps, antes, rel }) {
  let recuperado = true;
  for (const c of [...P.COMPONENTES].reverse()) {
    try {
      const atual = saudavel(await deps.identificar(c));
      if (!igual(atual, antes[c])) {
        P.exigir(igual(atual, rel.release) && atual.anterior === antes[c].rotulo, 'ROLLBACK_ALVO_DIVERGENTE');
        await deps.reverter(c);
      }
      const voltou = saudavel(await deps.identificar(c));
      P.exigir(igual(voltou, antes[c]) && await deps.verificar(c, voltou), 'ROLLBACK_NAO_COMPROVADO');
    } catch { recuperado = false; }
  }
  return { estado: recuperado ? 'FALHOU' : 'CRITICO', verificado: false, recuperacaoComprovada: recuperado };
}
async function aplicar({ pedido, releaseDir, deps, agora = Date.now, selo }) {
  P.exigir(deps && typeof deps.verificarApi === 'function', 'DEPENDENCIAS_INCOMPLETAS');
  if (pedido && pedido.versao === 3) return aplicarV3({ pedido, releaseDir, deps, agora, selo });
  P.validarPedido(pedido, agora());
  const rel = P.conferirRelease({ dir: releaseDir, ...pedido });
  const antes = {};
  for (const c of P.COMPONENTES) {
    antes[c] = saudavel(await deps.identificar(c));
    P.exigir(await deps.verificar(c, antes[c]), 'PRE_DEPLOY_HTTP');
  }
  P.exigir(await deps.verificarApi(), 'PRE_DEPLOY_HTTP');
  P.validarPedido(pedido, agora());
  await deps.registrar({ fase: 'PREPARADO', antes });
  try {
    for (const c of P.COMPONENTES) {
      P.validarPedido(pedido, agora());
      P.exigir(igual(saudavel(await deps.identificar(c)), antes[c]), 'BASELINE_MUDOU');
      await deps.instalar(c, { releaseSha256Esperado: pedido.releaseSha256, exigirDurabilidade: true, permitirAnterior: pedido.permitirAnterior, permitirRetroativo: pedido.permitirAnterior });
      const atual = saudavel(await deps.identificar(c));
      P.exigir(igual(atual, rel.release) && await deps.verificar(c, atual) && await deps.verificarApi(), 'POS_DEPLOY_HTTP');
      await deps.registrar({ fase: 'COMPONENTE_VERIFICADO', componente: c, antes });
    }
    for (const c of P.COMPONENTES) {
      const atual = saudavel(await deps.identificar(c));
      P.exigir(igual(atual, rel.release) && await deps.verificar(c, atual), 'POS_DEPLOY_FINAL');
    }
    P.exigir(await deps.verificarApi(), 'POS_DEPLOY_FINAL');
    return { estado: 'SUCESSO', verificado: true };
  } catch {
    return reverterComponentes({ deps, antes, rel });
  }
}
const reciboDe = P.reciboDe;
function validarConfiguracao(cfg) {
  P.exigir(cfg && cfg.habilitado === true && cfg.isolamentoRevisado === 'RAIZES_EXCLUSIVAS_HOMOLOGACAO_SEM_INSTITUCIONAL', 'AGENTE_DESABILITADO');
  const instalador = N.validarConfig(cfg.instalador);
  P.exigir(Object.keys(instalador.componentes).sort(compararUtf16).join(',') === 'painel,portal' && P.COMPONENTES.every(c => instalador.componentes[c].tipo === 'estatico'), 'ESCOPO_INVALIDO');
  P.exigir(Array.isArray(cfg.raizesProtegidas) && cfg.raizesProtegidas.length > 0 && cfg.raizesProtegidas.every(p => path.isAbsolute(p)), 'RAIZES_PROTEGIDAS_OBRIGATORIAS');
  const protegidas = cfg.raizesProtegidas.map(p => fs.realpathSync(p));
  const estado = fs.realpathSync(cfg.estadoDir);
  const bases = P.COMPONENTES.map(c => fs.realpathSync(instalador.componentes[c].base));
  for (const base of bases) P.exigir(!protegidas.some(p => N.sobrepoe(p, base)) && !N.sobrepoe(estado, base), 'RAIZ_PROTEGIDA');
  P.exigir(!N.sobrepoe(bases[0], bases[1]) && !protegidas.some(p => N.sobrepoe(p, estado)), 'RAIZ_PROTEGIDA');
  P.exigir(cfg.urls && new Set(Object.values(cfg.urls)).size === 2, 'ORIGENS_INVALIDAS');
  for (const c of P.COMPONENTES) {
    const u = new URL(cfg.urls[c]);
    P.exigir(u.protocol === 'https:' && u.origin === cfg.urls[c] && !u.username && !u.password, 'ORIGENS_INVALIDAS');
  }
  if (cfg.apiSaude !== undefined) {
    P.exigir(typeof cfg.apiSaude === 'string', 'API_SAUDE_INVALIDA');
    let u;
    try { u = new URL(cfg.apiSaude); } catch { P.exigir(false, 'API_SAUDE_INVALIDA'); }
    const local = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    P.exigir(u.origin === cfg.apiSaude && !u.username && !u.password && (u.protocol === 'https:' || local), 'API_SAUDE_INVALIDA');
  }
  return cfg;
}
const origemDaApi = cfg => cfg.apiSaude || cfg.urls.portal;
function dependencias(cfg, releaseDir, registrar, id) {
  const config = cfg.instalador;
  async function verificar(c, s, { selo, politicasEsperadas, capturarPoliticas = false } = {}) {
    const A = criarAncora();
    let meta;
    try {
      const ctx = N.abrirContexto(A, N.validarConfig(config).componentes[c]);
      meta = N.lerMeta(ctx, s.rotulo);
    } finally { A.fecharTudo(); }
    P.exigir(meta && igual(meta, s), 'META_DIVERGENTE');
    const outro = c === 'portal' ? 'painel' : 'portal';
    const outraIdentidade = saudavel(await I.identificar({ config, componente: outro }));
    const B = criarAncora();
    let outraMeta;
    try { outraMeta = N.lerMeta(N.abrirContexto(B, N.validarConfig(config).componentes[outro]), outraIdentidade.rotulo); }
    finally { B.fecharTudo(); }
    const ausentes = Object.keys(outraMeta.manifesto).filter(p => !Object.hasOwn(meta.manifesto, p));
    const estatico = await verificarPublicacao({ baseUrl: cfg.urls[c], tipo: 'estatico', versaoEsperada: { componente: c, commit: meta.commit, rotulo: meta.rotulo, manifestoSha256: meta.manifestoSha256 }, manifesto: meta.manifesto, ausentes, selo });
    if (capturarPoliticas) {
      P.exigir(estatico.ok, 'CSP_ANTERIOR_NAO_COMPROVADA');
      return estatico.politicasCsp;
    }
    if (politicasEsperadas) {
      const recebidas = estatico.politicasCsp || {};
      const nomes = Object.keys(politicasEsperadas);
      return estatico.ok && nomes.length === Object.keys(recebidas).length
        && nomes.every(nome => Object.hasOwn(recebidas, nome) && recebidas[nome] === politicasEsperadas[nome]);
    }
    return estatico.ok;
  }
  const verificarApi = async () => (await verificarPublicacao({ baseUrl: origemDaApi(cfg), tipo: 'api' })).ok;
  // Ativação CSP (v3): só com habilitação explícita E a recuperação da CSP-04 validada. Tudo no Nginx passa pelo auxiliar
  // privilegiado (P1.3), que revalida e é o único a escrever; sem homologação, o cliente recusa antes de chamá-lo.
  const csp = cfg.csp || {};
  const executor = () => CE.criarClienteExecutor(csp);
  function metaDe(c, rotulo) {
    const A = criarAncora();
    try {
      const m = N.lerMeta(N.abrirContexto(A, N.validarConfig(config).componentes[c]), rotulo);
      return { commit: m.commit, rotulo: m.rotulo, manifestoSha256: m.manifestoSha256 };
    } finally { A.fecharTudo(); }
  }
  // Selo da versão anterior: só existe se ela foi ativada por v3 (gravado por rótulo); legada devolve null.
  function seloAnterior(antes) {
    if (antes.portal.rotulo !== antes.painel.rotulo) return null;
    try { return fs.readFileSync(path.join(cfg.estadoDir, `selo-ativo-${antes.portal.rotulo}.json`)); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  function versaoAnterior(antes) {
    const A = criarAncora();
    try {
      const base = A.abrirBase(cfg.estadoDir);
      const marcadores = [];
      for (const rotulo of new Set(P.COMPONENTES.map(c => antes[c].rotulo))) {
        const texto = A.lerTexto(base, `protocolo-v3-${rotulo}.json`);
        if (texto === null) continue;
        const marca = P.json(Buffer.from(texto));
        P.exigir(marca.versao === 3 && marca.rotulo === rotulo && /^[0-9a-f]{64}$/.test(marca.seloCspSha256 || '')
          && P.COMPONENTES.some(c => antes[c].rotulo === rotulo && antes[c].commit === marca.commit), 'SELO_ANTERIOR_DIVERGENTE');
        marcadores.push(marca);
      }
      if (marcadores.length === 0) return { versao: 1 };
      P.exigir(antes.portal.rotulo === antes.painel.rotulo && marcadores.length === 1, 'SELO_ANTERIOR_DIVERGENTE');
      return { versao: 3, seloCspSha256: marcadores[0].seloCspSha256 };
    } finally { A.fecharTudo(); }
  }
  return {
    cspHabilitado: csp.ativacao === 'HABILITADA' && csp.rollbackCsp04 === 'VALIDADO',
    // O auxiliar autoriza pela própria leitura do S3 (só o ID segue daqui) e só restaura o anterior que ele registrou.
    prepararCsp: async selo => {
      const r = executor().preparar({ id });
      P.exigir(r.rotulo === selo.release.rotulo, 'GERACAO_DIVERGENTE');
      return { dir: r.geracao };
    },
    ativarCsp: async () => executor().ativar({ id }),
    restaurarCsp: async ({ anterior }) => P.exigir(executor().restaurar({ id }).ativa === anterior, 'CSP_ANTERIOR_DIVERGENTE'),
    geracaoAtiva: async () => executor().estado().geracao,
    capturarCsp: async () => executor().estado(),
    conferirCspAnterior: async ({ geracao, manifestoSha256 }) => executor().conferir({ geracao, manifestoSha256 }),
    metaDe: async (c, rotulo) => metaDe(c, rotulo),
    seloAnterior: async antes => seloAnterior(antes),
    versaoAnterior: async antes => versaoAnterior(antes),
    capturarPoliticasHttp: async (c, s) => verificar(c, s, { capturarPoliticas: true }),
    identificar: c => I.identificar({ config, componente: c }),
    instalar: (c, opcoes) => I.instalar({ config, componente: c, release: releaseDir, opcoes }),
    reverter: c => I.reverter({ config, componente: c, opcoes: { exigirDurabilidade: true } }),
    verificar, verificarApi, registrar,
  };
}
async function processar({ cfg, id, s3 }) {
  P.exigir(P.ID.test(id), 'ID_INVALIDO');
  const A = criarAncora({ exigirDurabilidade: true });
  let base, trava, liberar = false;
  const seguro = r => r && ((r.estado === 'RECUSADO' && r.mutacao === 'NENHUMA') || (r.estado === 'SUCESSO' && r.verificado === true) || (r.estado === 'FALHOU' && r.recuperacaoComprovada === true));
  try {
    base = A.abrirBase(cfg.estadoDir);
    trava = A.criarExclusivo(base, '.trava-cd');
    // Estado crítico não resolvido bloqueia qualquer publicação, mesmo sem a trava; sai só por resolução explícita.
    if (A.lerTexto(base, '.bloqueio-critico') !== null) { liberar = true; P.exigir(false, 'ESTADO_CRITICO_PENDENTE'); }
    const anterior = A.lerTexto(base, `${id}.json`);
    let pedido = null, mutacaoIniciada = false, origemIncerta = false, resultado, rastro = {};
    const registrar = async detalhe => {
      const proximo = { ...rastro, ...detalhe, versao: 2, id, pedido };
      A.escreverAtomico(base, `${id}.json`, JSON.stringify(proximo));
      rastro = proximo;
    };
    const bloquearCritico = motivo => A.escreverAtomico(base, '.bloqueio-critico', JSON.stringify({
      fase: 'BLOQUEIO_CRITICO', id, estado: 'CRITICO', motivo, em: new Date().toISOString(),
    }), 0o600);
    const publicarRecibo = async recibo => {
      if (!recibo) return { reciboPendente: true };
      let existente;
      try { existente = await s3.get(`hml/recibos/${id}.json`); }
      catch { return { reciboPendente: true }; }
      if (existente !== null) {
        if (existente.toString() !== JSON.stringify(recibo)) {
          liberar = false;
          bloquearCritico('RECIBO_DIVERGENTE');
          await registrar({ fase: 'TERMINAL', resultado: { estado: 'CRITICO', verificado: false, motivo: 'RECIBO_DIVERGENTE' } });
          P.exigir(false, 'RECIBO_DIVERGENTE');
        }
      } else {
        try { await s3.put(`hml/recibos/${id}.json`, Buffer.from(JSON.stringify(recibo))); }
        catch { return { reciboPendente: true }; }
      }
      return {};
    };
    if (anterior !== null) {
      const registro = JSON.parse(anterior);
      P.exigir(registro.versao === 2 && registro.id === id && registro.fase === 'TERMINAL' && seguro(registro.resultado), 'OPERACAO_PENDENTE_OU_CRITICA');
      pedido = registro.pedido; rastro = registro;
      liberar = true;
      return { id, ...registro.resultado, ...await publicarRecibo(registro.recibo) };
    }
    await registrar({ fase: 'INICIO', mutacao: 'NENHUMA' });
    try {
      const b = await s3.get(`hml/pedidos/${id}.json`);
      P.exigir(b !== null, 'PEDIDO_AUSENTE');
      const candidato = P.validarEstruturaPedido(P.json(b));
      P.exigir(candidato.id === id, 'ID_DIVERGENTE');
      pedido = candidato;
      P.validarPedido(pedido);
      // Corte v3 permanente: este agente recusa sempre novos pedidos v1/v2, antes de extrair ou instalar. Releases legadas
      // continuam valendo só como ponto de retorno da recuperação (CSP-04), que não passa por aqui.
      P.exigir(pedido.versao === 3, 'PROTOCOLO_LEGADO_APOS_CORTE');
      const blob = await s3.get(`hml/blobs/${id}.json`);
      P.exigir(blob !== null && N.sha256(blob) === pedido.blobSha256, 'BLOB_DIVERGENTE');
      const dir = path.join(cfg.estadoDir, `entrada-${id}`);
      try { origemIncerta = Boolean(fs.lstatSync(dir)); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      P.exigir(!origemIncerta, 'ENTRADA_PREEXISTENTE');
      P.extrair(blob, dir);
      let selo;
      if (pedido.versao === 3) {
        const bytes = P.separarSelo({ dir, destino: path.join(cfg.estadoDir, `selo-${id}.json`), seloCspSha256: pedido.seloCspSha256 });
        try { verificarSelo({ dir, selo: bytes, commit: pedido.commit, rotulo: pedido.rotulo, releaseSha256: pedido.releaseSha256 }); }
        catch { P.exigir(false, 'SELO_DIVERGENTE'); }
        selo = JSON.parse(bytes);
        // Guardado por rótulo antes da mutação: é o selo anterior de uma futura recuperação (CSP-04).
        const ativo = A.lerTexto(base, `selo-ativo-${pedido.rotulo}.json`);
        if (ativo === null) A.escreverAtomico(base, `selo-ativo-${pedido.rotulo}.json`, bytes.toString('utf8'), 0o600);
        else P.exigir(ativo === bytes.toString('utf8'), 'SELO_DIVERGENTE');
      }
      P.conferirRelease({ dir, ...pedido });
      if (pedido.versao === 3) {
        const nome = `protocolo-v3-${pedido.rotulo}.json`;
        const marca = JSON.stringify({ versao: 3, commit: pedido.commit, rotulo: pedido.rotulo, seloCspSha256: pedido.seloCspSha256 });
        const anteriorMarca = A.lerTexto(base, nome);
        if (anteriorMarca === null) A.escreverAtomico(base, nome, marca, 0o600);
        else P.exigir(anteriorMarca === marca, 'SELO_DIVERGENTE');
      }
      const deps = dependencias(cfg, dir, registrar, id);
      const instalar = deps.instalar;
      deps.instalar = async (c, opcoes) => {
        await registrar({ fase: 'INSTALACAO_INICIADA', componente: c });
        mutacaoIniciada = true;
        return instalar(c, opcoes);
      };
      resultado = await aplicar({ pedido, releaseDir: dir, deps, selo });
      if (!seguro(resultado) && resultado.estado !== 'CRITICO') resultado = { estado: 'CRITICO', verificado: false, motivo: 'RESULTADO_SEM_COMPROVACAO' };
    } catch (e) {
      const codigos = new Set(['PEDIDO_EXPIRADO', 'PEDIDO_INVALIDO', 'PEDIDO_AUSENTE', 'ID_DIVERGENTE', 'BLOB_DIVERGENTE', 'S3_OPERACAO_FALHOU', 'PRE_DEPLOY_HTTP', 'BASELINE_NAO_COMPROVADA', 'ATIVACAO_CSP_INDISPONIVEL', 'SELO_AUSENTE', 'SELO_DIVERGENTE', 'PROTOCOLO_LEGADO_APOS_CORTE']);
      resultado = mutacaoIniciada || origemIncerta ? { estado: 'CRITICO', verificado: false, motivo: 'RESULTADO_INCERTO' } : { estado: 'RECUSADO', verificado: false, mutacao: 'NENHUMA', motivo: codigos.has(e.codigo) ? e.codigo : 'RECUSA_ANTES_DA_INSTALACAO' };
    }
    const recibo = pedido ? reciboDe(pedido, resultado) : null;
    if (resultado.estado === 'CRITICO') bloquearCritico(resultado.motivo || null);
    await registrar({ fase: 'TERMINAL', resultado, recibo });
    liberar = seguro(resultado);
    return { id, ...resultado, ...await publicarRecibo(recibo) };
  } finally {
    try { if (trava && liberar) { const identidade = A.identidade(trava); A.fechar(trava); A.removerArvore(base, '.trava-cd', { identidade }); } }
    finally { A.fecharTudo(); }
  }
}
async function processarFila({ cfg, ids, s3, recibos = null }) {
  const A = criarAncora({ exigirDurabilidade: true });
  let base;
  try {
    base = A.abrirBase(cfg.estadoDir);
    const cache = recibos === null ? null : abrirCache({ A, base, recibos, prefixo: 'hml', s3 });
    let ok = true;
    for (const id of ids) {
      P.exigir(P.ID.test(id), 'ID_INVALIDO');
      P.exigir(A.lerTexto(base, '.bloqueio-critico') === null, 'ESTADO_CRITICO_PENDENTE');
      const local = A.lerTexto(base, `${id}.json`);
      if (local !== null) {
        const registro = P.json(Buffer.from(local));
        P.exigir(registro.resultado?.estado !== 'CRITICO', 'ESTADO_CRITICO_PENDENTE');
        P.exigir(registro.fase === 'TERMINAL', 'OPERACAO_PENDENTE_OU_CRITICA');
      }
      const validar = existente => {
        const r = P.json(existente);
        P.exigir(r.id === id && ['SUCESSO', 'RECUSADO', 'FALHOU'].includes(r.estado), 'RECIBO_INVALIDO_OU_CRITICO');
        return r.estado;
      };
      const existente = cache ? null : await s3.get(`hml/recibos/${id}.json`);
      if (cache ? await cache.verificar(id, validar) : existente !== null) {
        if (!cache) validar(existente);
        continue;
      }
      const r = await processar({ cfg, id, s3 });
      P.exigir(r.estado !== 'CRITICO', 'OPERACAO_CRITICA');
      if (r.estado !== 'SUCESSO' || r.reciboPendente) ok = false;
      if (r.reciboPendente && r.estado !== 'RECUSADO') break;
    }
    if (cache) cache.salvar();
    return { ok };
  } finally { A.fecharTudo(); }
}
async function principal(argv) {
  P.exigir(argv[0] === '--config' && ((argv.length === 4 && argv[2] === '--pedido') || (argv.length === 3 && argv[2] === '--pendentes')), 'USO');
  N.verificarContextoDeExecucao();
  P.exigir(process.platform === 'linux', 'LINUX_OBRIGATORIO');
  const cfg = validarConfiguracao(N.lerConfigSegura(argv[1]));
  const s3 = criarS3(cfg.s3);
  if (argv[2] === '--pendentes') P.exigir((await processarFila({ cfg, ids: await s3.listarPedidos(), recibos: s3.listarRecibos(), s3 })).ok, 'FILA_COM_FALHAS');
  else {
    const r = await processar({ cfg, id: argv[3], s3 });
    P.exigir(r.estado === 'SUCESSO' && !r.reciboPendente, 'PUBLICACAO_FALHOU');
  }
}
if (require.main === module) principal(process.argv.slice(2)).catch(e => { console.error(`Agente recusou: ${e.codigo || 'ERRO'}`); process.exitCode = 1; });
module.exports = { aplicar, reciboDe, validarConfiguracao, origemDaApi, processar, processarFila };
