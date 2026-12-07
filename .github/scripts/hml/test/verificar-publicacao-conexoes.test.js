'use strict';

const { describe, test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');

/**
 * P4 — conexões do verificador depois do reload do Nginx. No reload, os workers antigos fecham as conexões keep-alive
 * ociosas; um cliente que reaproveita o socket fechado recebe "other side closed" (UND_ERR_SOCKET) e a verificação
 * reprova uma publicação correta. Servidor HTTP local em 127.0.0.1 (porta efêmera); nada sai da máquina.
 */

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const { verificarPublicacao } = require(path.join(REPO, 'deploy', 'hml', 'verificacao', 'verificar-publicacao.js'));
const R = require(path.join(REPO, 'deploy', 'hml', 'cd', 'recuperacao-csp.js'));

const sha256 = (c) => crypto.createHash('sha256').update(c).digest('hex');
const CSP_BOA = "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'sha256-AAAA'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";
const CSP_OUTRA = CSP_BOA.replace("img-src 'self' data:", "img-src 'self'");
const ARQUIVOS = { 'index.html': '<p>oi</p>', 'js/app.js': 'x=1', 'css/a.css': 'a{}' };
for (let i = 0; i < 20; i++) ARQUIVOS[`js/m${i}.js`] = `m=${i}`;
const VERSAO = { componente: 'portal', rotulo: 'hml-20261206T110000-aaaaaaa', commit: 'a'.repeat(40), manifestoSha256: 'e'.repeat(64) };
const MANIFESTO = Object.fromEntries(Object.entries(ARQUIVOS).map(([rel, c]) => [rel, sha256(c)]));
const servidores = [];

// comportamento[caminho]: 'destruir-uma-vez' | 'destruir-sempre' | 'pendurar' | { corpo }. csp: política servida nos .html.
async function subir({ comportamento = {}, csp = CSP_BOA, saude = true } = {}) {
  const sockets = new Set();
  const e = { conexoes: 0, pedidos: 0, acessos: {}, cabecalhoConnection: new Set() };
  const servidor = http.createServer((req, res) => {
    const caminho = decodeURIComponent(req.url);
    e.pedidos += 1; e.acessos[caminho] = (e.acessos[caminho] || 0) + 1;
    e.cabecalhoConnection.add(String(req.headers.connection));
    const c = comportamento[caminho];
    if (c === 'pendurar') return undefined;
    if (c === 'queda-tardia-e-pendurar') {
      if (e.acessos[caminho] === 1) { setTimeout(() => req.socket.destroy(), 400); }
      return undefined;
    }
    if (c === 'destruir-sempre' || (c === 'destruir-uma-vez' && e.acessos[caminho] === 1)) return req.socket.destroy();
    const h = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' };
    if (caminho === '/api/health' && saude) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"status":"ok","service":"gestao-epi-api"}'); }
    if (caminho === '/versao.json') { res.writeHead(200, h); return res.end(JSON.stringify(VERSAO)); }
    const rel = caminho.slice(1);
    if (rel in ARQUIVOS) {
      if (rel.endsWith('.html')) h['Content-Security-Policy'] = csp;
      res.writeHead(200, h);
      return res.end(c && c.corpo !== undefined ? c.corpo : ARQUIVOS[rel]);
    }
    res.writeHead(404, h); return res.end('nao');
  });
  servidor.keepAliveTimeout = 60000;
  servidor.on('connection', (s) => { e.conexoes += 1; sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => { servidor.listen(0, '127.0.0.1', r); });
  servidores.push(servidor);
  // Reload do Nginx: os workers antigos encerram as conexões ociosas (FIN) enquanto o cliente está ocupado (CPU).
  const recarregar = () => { for (const s of sockets) s.end(); const fim = Date.now() + 250; while (Date.now() < fim) { /* cliente ocupado */ } };
  return { url: `http://127.0.0.1:${servidor.address().port}`, e, recarregar, abertas: () => sockets.size };
}
const verificar = (url, extra = {}) => verificarPublicacao({ baseUrl: url, tipo: 'estatico', versaoEsperada: VERSAO, manifesto: MANIFESTO, ...extra });
const reprovadas = (r) => r.verificacoes.filter((v) => !v.ok);

afterEach(async () => {
  while (servidores.length) { const s = servidores.pop(); s.closeAllConnections(); await new Promise((r) => { s.close(r); }); }
});

describe('verificador — conexões depois do reload', () => {
  test('RED original: verificação no mesmo processo depois do reload continua aprovando a publicação correta', async () => {
    const s = await subir();
    assert.equal((await verificar(s.url)).ok, true);
    s.recarregar();
    const r = await verificar(s.url);
    assert.deepEqual(reprovadas(r), [], 'o reload não pode reprovar uma publicação íntegra');
    assert.equal(r.ok, true);
  });

  test('cada pedido usa conexão nova (Connection: close), sem socket ocioso para reaproveitar', async () => {
    const s = await subir();
    assert.equal((await verificar(s.url)).ok, true);
    assert.equal(s.e.conexoes, s.e.pedidos, 'uma conexão por pedido');
    assert.deepEqual([...s.e.cabecalhoConnection], ['close']);
    await new Promise((r) => { setTimeout(r, 50); });
    assert.equal(s.abertas(), 0, 'nenhuma conexão fica aberta depois da verificação');
  });

  test('verificações consecutivas com reloads entre elas (estático e API) aprovam todas', async () => {
    const s = await subir();
    for (let i = 0; i < 3; i++) {
      assert.equal((await verificar(s.url)).ok, true, `rodada ${i + 1}`);
      assert.equal((await verificarPublicacao({ baseUrl: s.url, tipo: 'api' })).ok, true, `api ${i + 1}`);
      s.recarregar();
    }
  });
});

describe('verificador — falhas de transporte', () => {
  test('encerramento inesperado da conexão: uma nova tentativa, limitada, em conexão nova', async () => {
    const s = await subir({ comportamento: { '/js/app.js': 'destruir-uma-vez' } });
    const r = await verificar(s.url);
    assert.equal(r.ok, true);
    assert.equal(s.e.acessos['/js/app.js'], 2);
  });

  test('indisponibilidade persistente reprova, com o código de transporte e no máximo duas tentativas', async () => {
    const s = await subir({ comportamento: { '/js/app.js': 'destruir-sempre', '/versao.json': 'destruir-sempre' } });
    const r = await verificar(s.url);
    assert.equal(r.ok, false);
    assert.deepEqual(reprovadas(r).map((v) => v.nome).sort(), ['ARQUIVOS', 'IDENTIFICACAO']);
    assert.match(reprovadas(r).find((v) => v.nome === 'ARQUIVOS').detalhe, /js\/app\.js: .*UND_ERR_SOCKET/);
    assert.equal(s.e.acessos['/js/app.js'], 2);
    assert.equal(s.e.acessos['/versao.json'], 2);
  });

  test('servidor fora do ar (conexão recusada) reprova a API sem mascarar a falha', async () => {
    const s = await subir();
    const url = s.url;
    const srv = servidores.pop(); srv.closeAllConnections(); await new Promise((r) => { srv.close(r); });
    const r = await verificarPublicacao({ baseUrl: url, tipo: 'api' });
    assert.equal(r.ok, false);
    assert.match(r.verificacoes[0].detalhe, /ECONNREFUSED/);
  });

  test('tempo limite preservado: pedido pendurado reprova sem nova tentativa', async () => {
    const s = await subir({ comportamento: { '/js/app.js': 'pendurar' } });
    const inicio = Date.now();
    const r = await verificar(s.url, { timeoutMs: 300 });
    assert.equal(r.ok, false);
    assert.match(reprovadas(r)[0].detalhe, /js\/app\.js: TimeoutError/);
    assert.equal(s.e.acessos['/js/app.js'], 1);
    assert.ok(Date.now() - inicio < 2000);
  });

  test('orçamento único por URL: queda tardia seguida de pedido pendente não reinicia o prazo', async () => {
    const s = await subir({ comportamento: { '/js/app.js': 'queda-tardia-e-pendurar' } });
    const inicio = Date.now();
    const r = await verificarPublicacao({ baseUrl: s.url, tipo: 'estatico', versaoEsperada: VERSAO, manifesto: { 'js/app.js': MANIFESTO['js/app.js'] }, timeoutMs: 600 });
    const duracao = Date.now() - inicio;
    assert.equal(r.ok, false);
    assert.equal(s.e.acessos['/js/app.js'], 2, 'a queda de transporte ganhou a única nova tentativa');
    assert.match(reprovadas(r).find((v) => v.nome === 'ARQUIVOS').detalhe, /js\/app\.js: TimeoutError/);
    assert.ok(duracao < 850, `o retry não pode reiniciar o prazo de 600 ms (durou ${duracao} ms; com prazo reiniciado seriam ~1000 ms)`);
  });
});

describe('verificador — divergências reais nunca são repetidas nem mascaradas', () => {
  test('conteúdo diferente do manifesto reprova ARQUIVOS com um único pedido', async () => {
    const s = await subir({ comportamento: { '/js/app.js': { corpo: 'x=2' } } });
    const r = await verificar(s.url);
    assert.deepEqual(reprovadas(r).map((v) => v.nome), ['ARQUIVOS']);
    assert.match(reprovadas(r)[0].detalhe, /conteúdo diferente do manifesto/);
    assert.equal(s.e.acessos['/js/app.js'], 1);
  });

  test('CSP fora da política mínima reprova CABECALHOS com um único pedido', async () => {
    const s = await subir({ csp: CSP_BOA.replace("frame-ancestors 'none'; ", '') });
    const r = await verificar(s.url);
    assert.deepEqual(reprovadas(r).map((v) => v.nome), ['CABECALHOS']);
    assert.equal(s.e.acessos['/index.html'], 1);
  });
});

describe('recuperação (CSP-04) com o verificador real', () => {
  const antes = { portal: { commit: VERSAO.commit, rotulo: VERSAO.rotulo }, painel: { commit: VERSAO.commit, rotulo: VERSAO.rotulo } };
  const ponto = {
    componentes: { portal: { ...antes.portal, manifestoSha256: 'e'.repeat(64) }, painel: { ...antes.painel, manifestoSha256: 'e'.repeat(64) } },
    csp: { geracao: '/g/legado-20261206T100000', manifestoSha256: 'f'.repeat(64), seloCspSha256: null },
    politicasCsp: { portal: { 'index.html': CSP_BOA }, painel: { 'index.html': CSP_BOA } },
  };
  // Mesma comparação do verificar() do agente com politicasEsperadas.
  const depsCom = (url) => ({
    registrar: async () => {}, conferirCspAnterior: async () => {}, restaurarCsp: async () => {}, reverter: async () => {}, seloAnterior: async () => null,
    geracaoAtiva: async () => ponto.csp.geracao, identificar: async (c) => antes[c], metaDe: async (c) => ponto.componentes[c],
    verificar: async (c, s, { politicasEsperadas }) => {
      const r = await verificar(url);
      const recebidas = r.politicasCsp || {};
      const nomes = Object.keys(politicasEsperadas);
      return r.ok && nomes.length === Object.keys(recebidas).length && nomes.every((n) => recebidas[n] === politicasEsperadas[n]);
    },
    verificarApi: async () => (await verificarPublicacao({ baseUrl: url, tipo: 'api' })).ok,
  });
  const recuperar = (deps) => R.recuperar({ deps, ponto, antes, rel: { release: antes.portal }, tentouAtivar: true, ativacao: { anterior: ponto.csp.geracao, ativa: '/g/nova' },
    falha: { codigo: 'POS_DEPLOY_FINAL' }, saudavel: (s) => s, igual: (a, b) => a.rotulo === b.rotulo && a.commit === b.commit });

  test('logo depois do reload, o anterior íntegro é comprovado (FALHOU com recuperação comprovada)', async () => {
    const s = await subir();
    assert.equal((await verificar(s.url)).ok, true);
    s.recarregar();
    assert.deepEqual(await recuperar(depsCom(s.url)), { estado: 'FALHOU', verificado: false, recuperacaoComprovada: true });
  });

  test('política servida diferente da do ponto de retorno continua resultando em CRITICO', async () => {
    const s = await subir({ csp: CSP_OUTRA });
    assert.deepEqual(await recuperar(depsCom(s.url)), { estado: 'CRITICO', verificado: false, recuperacaoComprovada: false });
    assert.equal(s.e.acessos['/index.html'], 1, 'a divergência do primeiro componente encerra a etapa, sem repetição');
  });

  test('anterior indisponível continua resultando em CRITICO', async () => {
    const s = await subir({ comportamento: { '/versao.json': 'destruir-sempre' } });
    assert.deepEqual(await recuperar(depsCom(s.url)), { estado: 'CRITICO', verificado: false, recuperacaoComprovada: false });
  });
});
