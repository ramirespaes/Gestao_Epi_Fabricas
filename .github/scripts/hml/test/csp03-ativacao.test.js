'use strict';
// CSP-03: protocolo v3 (selo transportado e vinculado à release), geração imutável do Nginx, ativação coordenada com
// `nginx -t` antes da recarga e o agente exigindo o selo e a verificação HTTP com o selo antes do recibo de sucesso.
// Tudo local: o executor do Nginx é simulado; nenhum serviço, porta ou configuração real é tocado.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const P = require(path.join(RAIZ, 'deploy/hml/cd/protocolo'));
const AG = require(path.join(RAIZ, 'deploy/hml/cd/agente'));
const AT = require(path.join(RAIZ, 'deploy/hml/nginx/ativacao-csp'));
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));

const COMMIT = '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84';
const ROTULO = 'hml-20261205T120000-972bce7';
const ANTERIOR = { commit: 'a'.repeat(40), rotulo: 'hml-20261201T120000-aaaaaaa' };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const VALORES = {
  DOMINIO_PORTAL: 'app.hml.exemplo.test', DOMINIO_PAINEL: 'admin.hml.exemplo.test', PORTA_BACKEND: '3000', LIMITE_CORPO: '10m', HSTS_MAX_AGE: '300',
  CERTIFICADO_PORTAL: '/etc/ssl/exemplo/portal.pem', CHAVE_PORTAL: '/etc/ssl/exemplo/portal.key', CERTIFICADO_PAINEL: '/etc/ssl/exemplo/painel.pem',
  CHAVE_PAINEL: '/etc/ssl/exemplo/painel.key', DESTINO_RAIZ_PORTAL: '/portal/index.html', DESTINO_RAIZ_PAINEL: '/painel-privado/index.html',
  RAIZ_ACME: '/var/www/acme', REDE_VERIFICACAO: '203.0.113.0/24', ARQUIVO_LOG_ACESSO_PORTAL: '/var/log/nginx/safework-portal-acesso.log',
};
const BASES = { portal: '/var/www/safework/hml/portal-base', painel: '/var/www/safework/hml/painel-base' };
let base; let release; let seloBytes; let selo; let releaseSha256;
const codigo = (fn, c) => assert.throws(fn, (e) => { assert.equal(e.codigo, c, e.message); return true; });
const rejeita = (p, c) => assert.rejects(p, (e) => { assert.equal(e.codigo, c, e.message); return true; });
// P4: como na instalação, o diretório das gerações é atravessável pelo Nginx (0755); o mkdtemp cria 0700.
const diretorioDeGeracoes = (prefixo) => { const g = fs.mkdtempSync(path.join(base, prefixo)); fs.chmodSync(g, 0o755); return g; };
const pedidoV3 = (extra = {}) => ({ versao: 3, escopo: 'frontend', repositorio: P.REPO, id: '123-1', commit: COMMIT, rotulo: ROTULO, releaseSha256,
  blobSha256: 'c'.repeat(64), seloCspSha256: sha(seloBytes), permitirAnterior: false, criadoEm: new Date().toISOString(), expiraEm: new Date(Date.now() + 600000).toISOString(), ...extra });

before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'csp03-'));
  release = path.join(base, 'release');
  gerarRelease({ saida: release, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z') });
  seloBytes = S.gerarSelo({ dir: release, commit: COMMIT, rotulo: ROTULO });
  selo = JSON.parse(seloBytes);
  releaseSha256 = sha(fs.readFileSync(path.join(release, 'release.json')));
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('CSP-03 — protocolo v3: o selo é transportado e vinculado à release', () => {
  test('pedido v3 exige escopo frontend e seloCspSha256; v1 e v2 continuam como estão', () => {
    assert.equal(P.validarPedido(pedidoV3()).versao, 3);
    const { seloCspSha256: _s, ...semSelo } = pedidoV3();
    codigo(() => P.validarEstruturaPedido(semSelo), 'PEDIDO_INVALIDO');
    codigo(() => P.validarEstruturaPedido(pedidoV3({ seloCspSha256: 'x' })), 'PEDIDO_INVALIDO');
    codigo(() => P.validarEstruturaPedido(pedidoV3({ escopo: 'backend' })), 'PEDIDO_INVALIDO');
    const { versao: _v, escopo: _e, seloCspSha256: _x, ...v1 } = pedidoV3();
    assert.equal(P.validarPedido({ versao: 1, ...v1 }).versao, 1);
    codigo(() => P.validarEstruturaPedido({ versao: 1, ...v1, seloCspSha256: sha(seloBytes) }), 'PEDIDO_INVALIDO');
  });

  test('blob com selo: extrair e separar o selo devolve a release legada intacta, aceita pelo conferirRelease atual', () => {
    const blob = P.empacotarComSelo(release, { commit: COMMIT, rotulo: ROTULO, releaseSha256 }, seloBytes);
    const dir = path.join(base, 'entrada-ok');
    P.extrair(blob, dir);
    codigo(() => P.conferirRelease({ dir, commit: COMMIT, rotulo: ROTULO, releaseSha256 }), 'ESCOPO_INVALIDO');
    const destino = path.join(base, 'selo-ok.json');
    const bytes = P.separarSelo({ dir, destino, seloCspSha256: sha(seloBytes) });
    assert.deepEqual(bytes, seloBytes);
    assert.deepEqual(fs.readFileSync(destino), seloBytes);
    P.conferirRelease({ dir, commit: COMMIT, rotulo: ROTULO, releaseSha256 });
  });

  test('selo ausente, adulterado ou de outro pedido é recusado na separação', () => {
    const legado = path.join(base, 'entrada-legada');
    P.extrair(P.empacotar(release, { commit: COMMIT, rotulo: ROTULO, releaseSha256 }), legado);
    codigo(() => P.separarSelo({ dir: legado, destino: path.join(base, 'x1.json'), seloCspSha256: sha(seloBytes) }), 'SELO_AUSENTE');
    // Adulteração em trânsito: o blob é montado à mão, porque empacotarComSelo já recusaria o selo alterado.
    const pares = JSON.parse(P.empacotar(release, { commit: COMMIT, rotulo: ROTULO, releaseSha256 }));
    pares.push([P.SELO_ARQUIVO, Buffer.concat([seloBytes, Buffer.from(' ')]).toString('base64')]);
    const d2 = path.join(base, 'entrada-adulterada');
    P.extrair(Buffer.from(JSON.stringify(pares)), d2);
    codigo(() => P.separarSelo({ dir: d2, destino: path.join(base, 'x2.json'), seloCspSha256: sha(seloBytes) }), 'SELO_DIVERGENTE');
    assert.equal(fs.existsSync(path.join(base, 'x2.json')), false);
  });

  test('empacotarComSelo recusa selo que não é da release (CSP-01 verificarSelo)', () => {
    const s = JSON.parse(seloBytes); s.release.releaseSha256 = 'd'.repeat(64);
    assert.throws(() => P.empacotarComSelo(release, { commit: COMMIT, rotulo: ROTULO, releaseSha256 }, Buffer.from(`${JSON.stringify(s, null, 2)}\n`)), (e) => e.codigo === 'IDENTIDADE_INVALIDA');
  });

  test('recibo de pedido v3 precisa repetir escopo e seloCspSha256', () => {
    const p = pedidoV3();
    const ok = AG.reciboDe(p, { estado: 'SUCESSO', verificado: true });
    assert.equal(P.validarRecibo(ok, p), ok);
    codigo(() => P.validarRecibo({ ...ok, seloCspSha256: 'e'.repeat(64) }, p), 'RECIBO_INVALIDO');
    codigo(() => P.validarRecibo({ id: p.id, commit: p.commit, releaseSha256: p.releaseSha256, estado: 'SUCESSO', verificado: true, escopo: 'frontend' }, p), 'RECIBO_INVALIDO');
  });
});

describe('CSP-03 — geração imutável do Nginx a partir do selo', () => {
  const geracoes = () => diretorioDeGeracoes('geracoes-');

  test('raízes, versão e as quatro políticas seladas apontam para a mesma identidade', () => {
    const { dir, arquivos } = AT.conteudoDaGeracao({ selo, bases: BASES, geracoes: '/etc/nginx/safework/geracoes', valores: VALORES });
    assert.equal(dir, `/etc/nginx/safework/geracoes/${ROTULO}`);
    assert.deepEqual(Object.keys(arquivos).sort(), ['painel.conf', 'painel/versao.json', 'portal.conf', 'portal/versao.json', 'seguranca-painel.conf', 'seguranca-portal-atendimento.conf', 'seguranca-portal-previa.conf', 'seguranca-portal.conf']);
    assert.match(arquivos['portal.conf'], new RegExp(`root ${BASES.portal}/\\.releases/portal/${ROTULO};`));
    assert.match(arquivos['painel.conf'], new RegExp(`root ${BASES.painel}/\\.releases/painel/${ROTULO};`));
    assert.match(arquivos['portal.conf'], new RegExp(`alias ${dir}/portal/versao\\.json;`));
    assert.match(arquivos['portal.conf'], new RegExp(`include ${dir}/seguranca-portal-atendimento\\.conf;`));
    for (const [nome, perfil] of [['seguranca-portal.conf', 'portal'], ['seguranca-portal-atendimento.conf', 'atendimento'], ['seguranca-portal-previa.conf', 'previa'], ['seguranca-painel.conf', 'painel']]) {
      assert.ok(arquivos[nome].includes(`add_header Content-Security-Policy "${selo.politicas[perfil].politica}" always;`), nome);
    }
    assert.deepEqual(JSON.parse(arquivos['painel/versao.json']), { componente: 'painel', rotulo: ROTULO, commit: COMMIT, manifestoSha256: selo.release.painel.manifestoSha256 });
  });

  test('a operação não sobrescreve raiz, versão, arquivo de segurança nem CSP', () => {
    for (const nome of AT.RESERVADOS) codigo(() => AT.conteudoDaGeracao({ selo, bases: BASES, geracoes: '/g', valores: { ...VALORES, [nome]: '/x.conf' } }), 'VALOR_RESERVADO');
  });

  test('política fraca no selo é recusada pelo renderizador (sem enfraquecer a CSP)', () => {
    const fraco = JSON.parse(seloBytes); fraco.politicas.portal.politica = fraco.politicas.portal.politica.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
    assert.throws(() => AT.conteudoDaGeracao({ selo: fraco, bases: BASES, geracoes: '/g', valores: VALORES }), (e) => e.codigo === 'NGINX_VALOR_INVALIDO');
  });

  test('imutável: gravada uma vez, reutilizada se idêntica e recusada se divergente', () => {
    const g = geracoes();
    const a = AT.prepararGeracao({ selo, bases: BASES, geracoes: g, valores: VALORES });
    assert.equal(a.reutilizada, false);
    assert.equal(AT.prepararGeracao({ selo, bases: BASES, geracoes: g, valores: VALORES }).reutilizada, true);
    codigo(() => AT.prepararGeracao({ selo, bases: BASES, geracoes: g, valores: { ...VALORES, HSTS_MAX_AGE: '600' } }), 'GERACAO_DIVERGENTE');
    AT.conferirGeracao(a);
    fs.appendFileSync(path.join(a.dir, 'seguranca-portal.conf'), '# x\n');
    codigo(() => AT.conferirGeracao(a), 'GERACAO_DIVERGENTE');
  });
});

describe('CSP-03 — ativação coordenada: nginx -t antes da recarga e recuperação', () => {
  function executor({ testes = [], recarga = [] } = {}) {
    const log = []; let ativa = '/g/anterior';
    return { log, e: {
      geracaoAtiva: async () => ativa,
      apontar: async (d) => { log.push(`apontar:${path.basename(d)}`); ativa = d; },
      testar: async () => { const r = testes.length ? testes.shift() : true; log.push(`testar:${r}`); return r; },
      recarregar: async () => { const r = recarga.length ? recarga.shift() : true; log.push(`recarregar:${r}`); if (!r) throw new Error('reload'); },
    } };
  }
  const preparada = () => AT.prepararGeracao({ selo, bases: BASES, geracoes: diretorioDeGeracoes('gx-'), valores: VALORES });

  test('sucesso: aponta, testa e só então recarrega; devolve a anterior', async () => {
    const g = preparada(); const { log, e } = executor();
    assert.deepEqual(await AT.ativarGeracao({ geracao: g, executor: e }), { anterior: '/g/anterior', ativa: g.dir });
    assert.deepEqual(log, [`apontar:${ROTULO}`, 'testar:true', 'recarregar:true']);
  });

  test('nginx -t reprovado: volta à anterior e não recarrega', async () => {
    const { log, e } = executor({ testes: [false, true] });
    await rejeita(AT.ativarGeracao({ geracao: preparada(), executor: e }), 'NGINX_CONFIG_INVALIDA');
    assert.deepEqual(log, [`apontar:${ROTULO}`, 'testar:false', 'apontar:anterior', 'testar:true']);
  });

  test('exceção no teste após apontar só declara falha recuperada após confirmar a geração anterior', async () => {
    const g = preparada(); const anterior = '/g/anterior';
    let ativa = anterior; let testes = 0; let recargas = 0;
    const e = {
      geracaoAtiva: async () => ativa,
      apontar: async (dir) => { ativa = dir; },
      testar: async () => { if (++testes === 1) throw new Error('nginx -t indisponível'); return true; },
      recarregar: async () => { recargas++; },
    };
    await rejeita(AT.ativarGeracao({ geracao: g, executor: e }), 'NGINX_ATIVACAO_FALHOU');
    assert.equal(ativa, anterior);
    assert.equal(testes, 2);
    assert.equal(recargas, 0);
  });

  test('apontamento que falha após mudar o destino exige restauração comprovada', async () => {
    const g = preparada(); const anterior = '/g/anterior';
    let ativa = anterior; let apontamentos = 0; let testes = 0;
    const e = {
      geracaoAtiva: async () => ativa,
      apontar: async (dir) => { ativa = dir; if (++apontamentos === 1) throw new Error('apontamento interrompido'); },
      testar: async () => { testes++; return true; },
      recarregar: async () => { assert.fail('não pode recarregar após falha no apontamento'); },
    };
    await rejeita(AT.ativarGeracao({ geracao: g, executor: e }), 'NGINX_ATIVACAO_FALHOU');
    assert.equal(ativa, anterior);
    assert.equal(apontamentos, 2);
    assert.equal(testes, 1);
  });

  test('teste interrompido e restauração sem troca efetiva deixam o estado incerto', async () => {
    const g = preparada(); const anterior = '/g/anterior';
    let ativa = anterior; let testes = 0;
    const e = {
      geracaoAtiva: async () => ativa,
      apontar: async (dir) => { if (dir === g.dir) ativa = dir; },
      testar: async () => { if (++testes === 1) throw new Error('nginx -t indisponível'); return true; },
      recarregar: async () => { assert.fail('estado incerto não pode recarregar'); },
    };
    await rejeita(AT.ativarGeracao({ geracao: g, executor: e }), 'NGINX_ESTADO_INCERTO');
    assert.equal(ativa, g.dir);
    assert.equal(testes, 2);
  });

  test('recarga reprovada: restaura e recarrega a anterior; anterior também inválida é estado incerto', async () => {
    const a = executor({ recarga: [false, true] });
    await rejeita(AT.ativarGeracao({ geracao: preparada(), executor: a.e }), 'NGINX_RECARGA_FALHOU');
    assert.deepEqual(a.log.slice(-3), ['apontar:anterior', 'testar:true', 'recarregar:true']);
    const b = executor({ testes: [false, false] });
    await rejeita(AT.ativarGeracao({ geracao: preparada(), executor: b.e }), 'NGINX_ESTADO_INCERTO');
  });

  test('geração alterada depois do preparo não é apontada', async () => {
    const g = preparada(); fs.writeFileSync(path.join(g.dir, 'portal.conf'), 'x');
    const { log, e } = executor();
    await rejeita(AT.ativarGeracao({ geracao: g, executor: e }), 'GERACAO_DIVERGENTE');
    assert.deepEqual(log, []);
  });

  test('executor real ainda não homologado: a ativação real não está disponível', () => {
    codigo(() => AT.criarExecutorNginx({}), 'EXECUTOR_NGINX_NAO_HOMOLOGADO');
  });
});

describe('CSP-03 — agente: selo obrigatório, ativação coordenada e recibo só com prova', () => {
  // Estado simulado do instalador e do Nginx; registra a ordem das operações.
  function cenario({ cspHabilitado = true, verificarComSelo = () => true, ativar, restaurar } = {}) {
    const log = [];
    const atual = { portal: { ...ANTERIOR }, painel: { ...ANTERIOR } };
    const estado = (c) => ({ instalado: true, integro: true, consistente: true, garantiaContraCorrida: true, ...atual[c] });
    const deps = {
      cspHabilitado,
      identificar: async (c) => estado(c),
      verificar: async (c, s, opcoes = {}) => { log.push(`verificar:${c}:${opcoes.selo ? 'selo' : 'sem'}`); return opcoes.selo ? verificarComSelo(c) : true; },
      verificarApi: async () => true,
      registrar: async (d) => { log.push(`registrar:${d.fase}`); },
      instalar: async (c) => { log.push(`instalar:${c}`); atual[c] = { commit: COMMIT, rotulo: ROTULO, anterior: ANTERIOR.rotulo }; },
      reverter: async (c) => { log.push(`reverter:${c}`); atual[c] = { ...ANTERIOR }; },
      prepararCsp: async (s) => { log.push(`preparar:${s.release.rotulo}`); return { dir: `/g/${s.release.rotulo}` }; },
      ativarCsp: async (g) => { log.push('ativar'); if (ativar) return ativar(); return { anterior: '/g/anterior', ativa: g.dir }; },
      restaurarCsp: async () => { log.push('restaurar'); if (restaurar) restaurar(); },
      // CSP-04 (neutro): anterior legada, configuração anterior intacta e ativa; a recuperação é exercida em csp04-recuperacao.
      geracaoAtiva: async () => '/g/anterior',
      capturarCsp: async () => ({ geracao: '/g/anterior', manifestoSha256: 'f'.repeat(64) }),
      conferirCspAnterior: async () => {},
      metaDe: async (c, rotulo) => ({ commit: atual[c].commit, rotulo, manifestoSha256: 'd'.repeat(64) }),
      seloAnterior: async () => null,
      versaoAnterior: async () => ({ versao: 1 }),
      capturarPoliticasHttp: async () => ({ 'index.html': 'CSP-ANTERIOR' }),
    };
    return { log, deps };
  }
  const aplicar = (c, extra = {}) => AG.aplicar({ pedido: pedidoV3(), releaseDir: release, deps: c.deps, selo, ...extra });

  test('sucesso: prepara, instala os dois, ativa e verifica com o selo antes do recibo', async () => {
    const c = cenario();
    assert.deepEqual(await aplicar(c), { estado: 'SUCESSO', verificado: true });
    const i = (x) => c.log.indexOf(x);
    assert.ok(i(`preparar:${ROTULO}`) < i('instalar:portal') && i('instalar:painel') < i('ativar') && i('ativar') < i('verificar:portal:selo'));
    assert.ok(c.log.includes('verificar:painel:selo'));
  });

  test('ativação não habilitada (CSP-04 pendente): recusa antes de qualquer mutação', async () => {
    const c = cenario({ cspHabilitado: false });
    await rejeita(aplicar(c), 'ATIVACAO_CSP_INDISPONIVEL');
    assert.equal(c.log.some((x) => /instalar|preparar|ativar/.test(x)), false);
  });

  test('selo ausente ou de outra release: recusa antes de qualquer mutação', async () => {
    const c = cenario();
    await rejeita(aplicar(c, { selo: undefined }), 'SELO_AUSENTE');
    const outro = JSON.parse(seloBytes); outro.release.releaseSha256 = 'f'.repeat(64);
    await rejeita(aplicar(c, { selo: outro }), 'SELO_DIVERGENTE');
    assert.equal(c.log.some((x) => /instalar|preparar|ativar/.test(x)), false);
  });

  test('verificação com o selo reprovada após a ativação: restaura o Nginx, reverte e não há sucesso', async () => {
    const c = cenario({ verificarComSelo: () => false });
    const r = await aplicar(c);
    assert.equal(r.estado, 'FALHOU');
    assert.equal(r.verificado, false);
    const i = (x) => c.log.indexOf(x);
    assert.ok(i('restaurar') > i('ativar') && i('restaurar') < i('reverter:painel') && i('reverter:painel') < i('reverter:portal'));
  });

  test('nginx -t reprovado na ativação: componentes revertidos, sem restaurar o que não foi ativado, sem sucesso', async () => {
    const c = cenario({ ativar: () => { throw Object.assign(new Error('x'), { codigo: 'NGINX_CONFIG_INVALIDA' }); } });
    const r = await aplicar(c);
    assert.equal(r.estado, 'FALHOU');
    assert.equal(c.log.includes('restaurar'), false);
    assert.ok(c.log.includes('reverter:portal') && c.log.includes('reverter:painel'));
  });

  test('falha do teste sem restauração comprovada é CRITICO no agente', async () => {
    const c = cenario();
    const g = AT.prepararGeracao({ selo, bases: BASES, geracoes: diretorioDeGeracoes('ag-'), valores: VALORES });
    let ativa = '/g/anterior'; let testes = 0;
    c.deps.prepararCsp = async () => g;
    c.deps.ativarCsp = async () => AT.ativarGeracao({ geracao: g, executor: {
      geracaoAtiva: async () => ativa,
      apontar: async (dir) => { if (dir === g.dir) ativa = dir; },
      testar: async () => { if (++testes === 1) throw new Error('nginx -t indisponível'); return true; },
      recarregar: async () => { assert.fail('estado incerto não pode recarregar'); },
    } });
    const r = await aplicar(c);
    assert.deepEqual(r, { estado: 'CRITICO', verificado: false, recuperacaoComprovada: false });
    assert.equal(ativa, g.dir);
    assert.ok(c.log.includes('reverter:portal') && c.log.includes('reverter:painel'));
  });

  test('recuperação do Nginx sem prova: CRITICO', async () => {
    const c = cenario({ verificarComSelo: () => false, restaurar: () => { throw new Error('incerto'); } });
    assert.equal((await aplicar(c)).estado, 'CRITICO');
  });

  test('pedidos v1 continuam pelo fluxo atual, sem selo nem Nginx', async () => {
    const c = cenario();
    const { versao: _v, escopo: _e, seloCspSha256: _s, ...v1 } = pedidoV3();
    assert.deepEqual(await AG.aplicar({ pedido: { versao: 1, ...v1 }, releaseDir: release, deps: c.deps }), { estado: 'SUCESSO', verificado: true });
    assert.equal(c.log.some((x) => /preparar|ativar|:selo/.test(x)), false);
  });
});
