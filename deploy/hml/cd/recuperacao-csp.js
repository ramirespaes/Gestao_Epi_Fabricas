'use strict';

/**
 * CSP-04 — ponto de retorno e recuperação coordenada (Nginx + Portal + Painel) do pedido v3.
 *
 * pontoDeRetorno: antes de qualquer mutação, vincula a versão anterior à identidade e ao manifesto de cada componente,
 * à geração Nginx ativa (com o hash do conteúdo) e ao selo anterior, quando existir. Release legada: selo null.
 *
 * recuperar: registra RECUPERANDO, restaura e comprova a geração anterior (conteúdo intacto, nginx -t antes da recarga,
 * geração ativa), reverte os componentes conferindo o manifesto do ponto e comprova por HTTP o anterior, com a política
 * anterior exata quando houver selo. Executa todas as etapas; qualquer uma sem prova resulta em CRITICO.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('./protocolo');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
// Códigos com que a ativação (CSP-03) já comprovou a geração anterior; qualquer outra falha exige restaurar.
const ANTERIOR_COMPROVADA = new Set(['NGINX_CONFIG_INVALIDA', 'NGINX_RECARGA_FALHOU', 'NGINX_ATIVACAO_FALHOU']);

/** Hash do conteúdo de um diretório de configuração (nomes e bytes); links são recusados. */
function hashDiretorio(dir) {
  const linhas = [];
  const visitar = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const filho = rel ? `${rel}/${e.name}` : e.name;
      P.exigir(!e.isSymbolicLink() && (e.isDirectory() || e.isFile()), 'CSP_ANTERIOR_DIVERGENTE');
      if (e.isDirectory()) visitar(filho);
      else linhas.push(`${sha256(fs.readFileSync(path.join(dir, filho)))}  ${filho}`);
    }
  };
  visitar('');
  return sha256(`${linhas.join('\n')}\n`);
}

const identidadeDoSelo = (bytes) => { try { return JSON.parse(bytes).release; } catch { return null; } };

async function pontoDeRetorno({ deps, antes }) {
  const componentes = {};
  for (const c of P.COMPONENTES) {
    const m = await deps.metaDe(c, antes[c].rotulo);
    P.exigir(m && m.commit === antes[c].commit && m.rotulo === antes[c].rotulo && /^[0-9a-f]{64}$/.test(m.manifestoSha256 || ''), 'PONTO_DE_RETORNO_INVALIDO');
    componentes[c] = { commit: m.commit, rotulo: m.rotulo, manifestoSha256: m.manifestoSha256 };
  }
  const csp = await deps.capturarCsp();
  P.exigir(csp && typeof csp.geracao === 'string' && /^[0-9a-f]{64}$/.test(csp.manifestoSha256 || ''), 'PONTO_DE_RETORNO_INVALIDO');
  const protocoloAnterior = await deps.versaoAnterior(antes);
  P.exigir(protocoloAnterior && (protocoloAnterior.versao === 1 || (protocoloAnterior.versao === 3
    && /^[0-9a-f]{64}$/.test(protocoloAnterior.seloCspSha256 || ''))), 'PONTO_DE_RETORNO_INVALIDO');
  const selo = await deps.seloAnterior(antes);
  P.exigir(protocoloAnterior.versao !== 3 || selo, 'SELO_ANTERIOR_AUSENTE');
  P.exigir(protocoloAnterior.versao === 3 || !selo, 'SELO_ANTERIOR_DIVERGENTE');
  let seloCspSha256 = null;
  if (selo) {
    P.exigir(sha256(selo) === protocoloAnterior.seloCspSha256, 'SELO_ANTERIOR_DIVERGENTE');
    const r = identidadeDoSelo(selo);
    P.exigir(r && P.COMPONENTES.every((c) => r.commit === antes[c].commit && r.rotulo === antes[c].rotulo
      && r[c] && r[c].manifestoSha256 === componentes[c].manifestoSha256), 'SELO_ANTERIOR_DIVERGENTE');
    seloCspSha256 = sha256(selo);
  }
  const politicasCsp = {};
  for (const c of P.COMPONENTES) {
    const recebidas = await deps.capturarPoliticasHttp(c, antes[c]);
    P.exigir(recebidas && typeof recebidas === 'object' && !Array.isArray(recebidas)
      && Object.keys(recebidas).length > 0 && Object.entries(recebidas).every(([rel, politica]) => rel.endsWith('.html') && typeof politica === 'string' && politica.length > 0), 'CSP_ANTERIOR_NAO_COMPROVADA');
    politicasCsp[c] = recebidas;
  }
  return { componentes, csp: { geracao: csp.geracao, manifestoSha256: csp.manifestoSha256, seloCspSha256 }, politicasCsp };
}

async function recuperar({ deps, ponto, antes, rel, tentouAtivar, ativacao, falha, saudavel, igual }) {
  const etapas = {};
  let ok = true;
  const etapa = async (nome, fn) => {
    try { await fn(); etapas[nome] = 'COMPROVADA'; } catch (e) { ok = false; etapas[nome] = (e && e.codigo) || 'NAO_COMPROVADA'; }
  };
  try { await deps.registrar({ fase: 'RECUPERANDO', pontoDeRetorno: ponto, motivo: (falha && falha.codigo) || 'FALHA' }); } catch { ok = false; }
  const codigo = falha && falha.codigo;
  await etapa('nginx', async () => {
    if (tentouAtivar) {
      P.exigir(codigo !== 'NGINX_ESTADO_INCERTO', 'NGINX_ESTADO_INCERTO');
      P.exigir(!ativacao || ativacao.anterior === ponto.csp.geracao, 'CSP_ANTERIOR_DIVERGENTE');
      if (ativacao || !ANTERIOR_COMPROVADA.has(codigo)) {
        await deps.conferirCspAnterior(ponto.csp);
        await deps.restaurarCsp({ anterior: ponto.csp.geracao });
      }
    }
    P.exigir((await deps.geracaoAtiva()) === ponto.csp.geracao, 'CSP_NAO_RESTAURADA');
  });
  for (const c of [...P.COMPONENTES].reverse()) {
    await etapa(`componente:${c}`, async () => {
      const atual = saudavel(await deps.identificar(c));
      if (!igual(atual, antes[c])) {
        P.exigir(igual(atual, rel.release) && atual.anterior === antes[c].rotulo, 'ROLLBACK_ALVO_DIVERGENTE');
        await deps.reverter(c);
      }
      const voltou = saudavel(await deps.identificar(c));
      const m = await deps.metaDe(c, voltou.rotulo);
      P.exigir(igual(voltou, antes[c]) && m && m.commit === ponto.componentes[c].commit && m.manifestoSha256 === ponto.componentes[c].manifestoSha256, 'ROLLBACK_HASH_DIVERGENTE');
    });
  }
  await etapa('http', async () => {
    let selo;
    if (ponto.csp.seloCspSha256) {
      const b = await deps.seloAnterior(antes);
      P.exigir(b && sha256(b) === ponto.csp.seloCspSha256, 'SELO_ANTERIOR_DIVERGENTE');
      selo = JSON.parse(b);
    }
    for (const c of P.COMPONENTES) {
      const s = saudavel(await deps.identificar(c));
      P.exigir(igual(s, antes[c]) && await deps.verificar(c, s, { ...(selo ? { selo } : {}), politicasEsperadas: ponto.politicasCsp[c] }), 'ROLLBACK_NAO_COMPROVADO');
    }
    P.exigir(await deps.verificarApi(), 'ROLLBACK_NAO_COMPROVADO');
  });
  try { await deps.registrar({ fase: 'RECUPERACAO_CONCLUIDA', etapas }); } catch { ok = false; }
  return ok ? { estado: 'FALHOU', verificado: false, recuperacaoComprovada: true } : { estado: 'CRITICO', verificado: false, recuperacaoComprovada: false };
}

module.exports = { pontoDeRetorno, recuperar, hashDiretorio, ANTERIOR_COMPROVADA };
