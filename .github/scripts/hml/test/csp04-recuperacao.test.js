'use strict';
// CSP-04: ponto de retorno vinculado à versão anterior, recuperação coordenada (Nginx + Portal + Painel) com prova por
// hash e HTTP, CRITICO sem prova e bloqueio durável de novas publicações. Tudo local, com Nginx e instalador simulados.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const R = () => require(path.join(RAIZ, 'deploy/hml/cd/recuperacao-csp'));
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const P = require(path.join(RAIZ, 'deploy/hml/cd/protocolo'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const COMMIT = '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84';
const ROTULO = 'hml-20261205T120000-972bce7';
const ANTERIOR = { commit: 'a'.repeat(40), rotulo: 'hml-20261201T120000-aaaaaaa' };
const G_ANT = '/g/anterior';
const POLITICAS_ANTERIORES = { portal: { 'index.html': 'CSP-PORTAL-ANTERIOR' }, painel: { 'index.html': 'CSP-PAINEL-ANTERIOR' } };
let base; let release; let seloBytes; let selo; let releaseSha256; let seloAntBytes;

before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'csp04-'));
  release = path.join(base, 'release');
  gerarRelease({ saida: release, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-05T12:00:00Z') });
  seloBytes = S.gerarSelo({ dir: release, commit: COMMIT, rotulo: ROTULO });
  selo = JSON.parse(seloBytes);
  releaseSha256 = sha(fs.readFileSync(path.join(release, 'release.json')));
  const ant = path.join(base, 'release-anterior');
  gerarRelease({ saida: ant, commit: ANTERIOR.commit, rotulo: ANTERIOR.rotulo, atual: true, agora: Date.parse('2026-12-01T12:00:00Z') });
  seloAntBytes = S.gerarSelo({ dir: ant, commit: ANTERIOR.commit, rotulo: ANTERIOR.rotulo });
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

const pedidoV3 = () => ({ versao: 3, escopo: 'frontend', repositorio: P.REPO, id: '123-1', commit: COMMIT, rotulo: ROTULO, releaseSha256,
  blobSha256: 'c'.repeat(64), seloCspSha256: sha(seloBytes), permitirAnterior: false, criadoEm: new Date().toISOString(), expiraEm: new Date(Date.now() + 600000).toISOString() });
// A versão anterior tem os manifestos reais da release anterior selada; as demais, um valor derivado.
const manifesto = (c, rotulo) => (rotulo === ANTERIOR.rotulo ? JSON.parse(seloAntBytes).release[c].manifestoSha256 : sha(`${c}:${rotulo}`));

// Estado simulado: componentes, geração ativa do Nginx e o que o HTTP serviria (rótulo de cada componente + política).
function cenario(op = {}) {
  const log = []; const registros = [];
  const atual = { portal: { ...ANTERIOR }, painel: { ...ANTERIOR } };
  const nginx = { ativa: G_ANT };
  const deps = {
    cspHabilitado: true,
    identificar: async (c) => ({ instalado: true, integro: true, consistente: true, garantiaContraCorrida: true, ...atual[c] }),
    metaDe: async (c, rotulo) => ({ commit: atual[c].commit, rotulo, manifestoSha256: op.manifestoTrocado === c && rotulo === ANTERIOR.rotulo && log.includes(`reverter:${c}`) ? 'e'.repeat(64) : manifesto(c, rotulo) }),
    verificar: async (c, s, o = {}) => {
      const tipo = o.selo ? (o.selo.release.rotulo === ANTERIOR.rotulo ? 'seloAnterior' : 'selo') : 'sem';
      log.push(`verificar:${c}:${tipo}`);
      if (op.httpFalha && op.httpFalha(c, s, tipo, nginx)) return false;
      if (o.politicasEsperadas && JSON.stringify(o.politicasEsperadas) !== JSON.stringify((op.politicaAposRecuperacao || POLITICAS_ANTERIORES)[c])) return false;
      return true;
    },
    verificarApi: async () => true,
    registrar: async (d) => { registros.push(d); log.push(`registrar:${d.fase}`); if (op.falharRegistro === d.fase) throw new Error('disco'); },
    instalar: async (c) => { log.push(`instalar:${c}`); if (op.falharInstalacao === c) throw new Error('instalação'); atual[c] = { commit: COMMIT, rotulo: ROTULO, anterior: ANTERIOR.rotulo }; },
    reverter: async (c) => { log.push(`reverter:${c}`); if (op.falharReverter === c) throw new Error('rollback'); atual[c] = { ...ANTERIOR }; },
    prepararCsp: async (s) => ({ dir: `/g/${s.release.rotulo}` }),
    ativarCsp: async (g) => {
      log.push('ativar');
      if (op.ativar) return op.ativar(nginx, g);
      nginx.ativa = g.dir; return { anterior: G_ANT, ativa: g.dir };
    },
    restaurarCsp: async ({ anterior }) => { log.push(`restaurar:${anterior}`); if (op.falharRestaurar) throw new Error('restaurar'); nginx.ativa = anterior; },
    geracaoAtiva: async () => nginx.ativa,
    capturarCsp: async () => { if (op.falharCaptura) throw Object.assign(new Error('x'), { codigo: 'EXECUTOR_NGINX_NAO_HOMOLOGADO' }); return { geracao: nginx.ativa, manifestoSha256: 'f'.repeat(64) }; },
    conferirCspAnterior: async (csp) => { log.push('conferirAnterior'); if (op.anteriorAdulterada) throw Object.assign(new Error('x'), { codigo: 'CSP_ANTERIOR_DIVERGENTE' }); assert.equal(csp.manifestoSha256, 'f'.repeat(64)); },
    seloAnterior: async () => (op.seloAnterior === undefined ? null : op.seloAnterior),
    versaoAnterior: async () => (op.versaoAnterior === 3 || (op.versaoAnterior === undefined && op.seloAnterior))
      ? { versao: 3, seloCspSha256: sha(op.seloAnterior || 'selo-ausente') } : { versao: 1 },
    capturarPoliticasHttp: async (c) => ({ ...POLITICAS_ANTERIORES[c] }),
  };
  return { log, registros, deps, nginx, atual };
}
const AG = () => require(path.join(RAIZ, 'deploy/hml/cd/agente'));
const aplicar = (c) => AG().aplicar({ pedido: pedidoV3(), releaseDir: release, deps: c.deps, selo });
const FALHOU = { estado: 'FALHOU', verificado: false, recuperacaoComprovada: true };
const CRITICO = { estado: 'CRITICO', verificado: false, recuperacaoComprovada: false };
const erro = (codigo) => () => { throw Object.assign(new Error(codigo), { codigo }); };

describe('CSP-04 — ponto de retorno vinculado à versão anterior', () => {
  test('registrado antes de qualquer mutação, com identidade, manifestos, geração Nginx e selo anterior', async () => {
    const c = cenario({ seloAnterior: seloAntBytes });
    await aplicar(c);
    const prep = c.registros.find((r) => r.fase === 'PREPARADO');
    assert.ok(c.log.indexOf('registrar:PREPARADO') < c.log.indexOf('instalar:portal'));
    assert.deepEqual(prep.pontoDeRetorno.componentes.portal, { commit: ANTERIOR.commit, rotulo: ANTERIOR.rotulo, manifestoSha256: manifesto('portal', ANTERIOR.rotulo) });
    assert.deepEqual(prep.pontoDeRetorno.csp, { geracao: G_ANT, manifestoSha256: 'f'.repeat(64), seloCspSha256: sha(seloAntBytes) });
  });

  test('release anterior legada: sem selo, o ponto registra seloCspSha256 null (sem presumir selo)', async () => {
    const c = cenario();
    await aplicar(c);
    assert.equal(c.registros.find((r) => r.fase === 'PREPARADO').pontoDeRetorno.csp.seloCspSha256, null);
  });

  test('ponto de retorno registra os cabeçalhos CSP efetivamente recebidos para os dois componentes', async () => {
    const c = cenario();
    await aplicar(c);
    assert.deepEqual(c.registros.find((r) => r.fase === 'PREPARADO').pontoDeRetorno.politicasCsp, POLITICAS_ANTERIORES);
  });

  test('release v3 sem o selo anterior não é confundida com uma release legada', async () => {
    const c = cenario({ versaoAnterior: 3 });
    await assert.rejects(aplicar(c), e => e.codigo === 'SELO_ANTERIOR_AUSENTE');
    assert.equal(c.log.some((x) => /instalar|ativar/.test(x)), false);
  });

  test('selo anterior de outra identidade é recusado antes de qualquer mutação', async () => {
    const c = cenario({ seloAnterior: seloBytes });
    await assert.rejects(aplicar(c), (e) => e.codigo === 'SELO_ANTERIOR_DIVERGENTE');
    assert.equal(c.log.some((x) => /instalar|ativar/.test(x)), false);
  });

  test('sem capturar a configuração anterior não há publicação (recusa antes de mutação)', async () => {
    const c = cenario({ falharCaptura: true });
    await assert.rejects(aplicar(c), (e) => e.codigo === 'EXECUTOR_NGINX_NAO_HOMOLOGADO');
    assert.equal(c.log.some((x) => /instalar|ativar/.test(x)), false);
  });
});

describe('CSP-04 — cenários obrigatórios de falha', () => {
  test('falha na instalação de um componente: reverte, comprova Nginx inalterado e HTTP anterior → FALHOU', async () => {
    const c = cenario({ falharInstalacao: 'painel' });
    assert.deepEqual(await aplicar(c), FALHOU);
    assert.equal(c.log.includes('ativar'), false);
    assert.ok(c.log.includes('reverter:portal'));
    assert.ok(c.log.includes('verificar:portal:sem') && c.log.includes('verificar:painel:sem'));
    assert.equal(c.nginx.ativa, G_ANT);
  });

  test('falha no apontamento sem prova da anterior: a recuperação restaura e comprova a geração anterior', async () => {
    const c = cenario({ ativar: (n, g) => { n.ativa = g.dir; throw new Error('apontamento interrompido'); } });
    assert.deepEqual(await aplicar(c), FALHOU);
    assert.ok(c.log.includes('conferirAnterior') && c.log.includes(`restaurar:${G_ANT}`));
    assert.equal(c.nginx.ativa, G_ANT);
  });

  test('falha no nginx -t (anterior já comprovada pela ativação): sem nova recarga, mas a geração ativa é conferida', async () => {
    const c = cenario({ ativar: erro('NGINX_CONFIG_INVALIDA') });
    assert.deepEqual(await aplicar(c), FALHOU);
    assert.equal(c.log.some((x) => x.startsWith('restaurar:')), false);
  });

  test('nginx -t reprovado mas a geração ativa não é a anterior: CRITICO', async () => {
    const c = cenario({ ativar: (n) => { n.ativa = '/g/outra'; throw Object.assign(new Error('x'), { codigo: 'NGINX_CONFIG_INVALIDA' }); } });
    assert.deepEqual(await aplicar(c), CRITICO);
  });

  test('falha na recarga: restaurada pela ativação → FALHOU; estado incerto → CRITICO', async () => {
    assert.deepEqual(await aplicar(cenario({ ativar: erro('NGINX_RECARGA_FALHOU') })), FALHOU);
    const c = cenario({ ativar: erro('NGINX_ESTADO_INCERTO') });
    assert.deepEqual(await aplicar(c), CRITICO);
    assert.ok(c.log.includes('reverter:portal') && c.log.includes('reverter:painel'), 'ainda tenta reverter os componentes');
  });

  test('falha na verificação HTTP com o selo: restaura o Nginx antes de reverter e comprova o anterior por HTTP', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo' });
    assert.deepEqual(await aplicar(c), FALHOU);
    const i = (x) => c.log.indexOf(x);
    assert.ok(i(`restaurar:${G_ANT}`) > i('ativar') && i(`restaurar:${G_ANT}`) < i('reverter:painel'));
    assert.ok(c.log.lastIndexOf('verificar:portal:sem') > i('reverter:portal'));
  });

  test('anterior com selo: a prova HTTP usa a política anterior exata; política anterior não servida → CRITICO', async () => {
    const ok = cenario({ seloAnterior: seloAntBytes, httpFalha: (comp, s, tipo) => tipo === 'selo' });
    assert.deepEqual(await aplicar(ok), FALHOU);
    assert.ok(ok.log.includes('verificar:portal:seloAnterior') && ok.log.includes('verificar:painel:seloAnterior'));
    const ruim = cenario({ seloAnterior: seloAntBytes, httpFalha: (comp, s, tipo) => tipo !== 'sem' });
    assert.deepEqual(await aplicar(ruim), CRITICO);
  });

  test('release legada com CSP diferente da servida antes da publicação é CRITICO', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo', politicaAposRecuperacao: {
      portal: { 'index.html': 'CSP-PORTAL-ALTERADA' }, painel: POLITICAS_ANTERIORES.painel,
    } });
    assert.deepEqual(await aplicar(c), CRITICO);
  });

  test('selo anterior alterado entre o ponto e a recuperação: CRITICO', async () => {
    let n = 0;
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo' });
    c.deps.versaoAnterior = async () => ({ versao: 3, seloCspSha256: sha(seloAntBytes) });
    c.deps.seloAnterior = async () => (++n === 1 ? seloAntBytes : Buffer.concat([seloAntBytes, Buffer.from(' ')]));
    assert.deepEqual(await aplicar(c), CRITICO);
  });

  test('configuração anterior adulterada: não é recarregada e a recuperação é CRITICO', async () => {
    const c = cenario({ anteriorAdulterada: true, httpFalha: (comp, s, tipo) => tipo === 'selo' });
    assert.deepEqual(await aplicar(c), CRITICO);
    assert.equal(c.log.some((x) => x.startsWith('restaurar:')), false);
  });

  test('falha parcial no rollback: tenta todos os passos e classifica CRITICO', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo', falharReverter: 'painel' });
    assert.deepEqual(await aplicar(c), CRITICO);
    assert.ok(c.log.includes(`restaurar:${G_ANT}`) && c.log.includes('reverter:portal'));
  });

  test('restauração do Nginx falha: ainda reverte os componentes e classifica CRITICO', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo', falharRestaurar: true });
    assert.deepEqual(await aplicar(c), CRITICO);
    assert.ok(c.log.includes('reverter:portal') && c.log.includes('reverter:painel'));
  });

  test('componente revertido com manifesto diferente do ponto de retorno: CRITICO', async () => {
    const c = cenario({ falharInstalacao: 'painel', manifestoTrocado: 'portal' });
    assert.deepEqual(await aplicar(c), CRITICO);
  });

  test('HTTP do anterior não comprovado após o rollback: CRITICO', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo' || (tipo === 'sem' && s.rotulo === ANTERIOR.rotulo && c.log.includes('reverter:painel')) });
    assert.deepEqual(await aplicar(c), CRITICO);
  });

  test('interrupção: a fase CSP_ATIVANDO (com o ponto) é durável antes de ativar e RECUPERANDO antes de restaurar', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo' });
    await aplicar(c);
    const i = (x) => c.log.indexOf(x);
    assert.ok(i('registrar:CSP_ATIVANDO') < i('ativar'));
    assert.ok(i('registrar:RECUPERANDO') < i(`restaurar:${G_ANT}`));
    assert.ok(c.registros.find((r) => r.fase === 'CSP_ATIVANDO').pontoDeRetorno);
    assert.deepEqual(c.registros.find((r) => r.fase === 'RECUPERACAO_CONCLUIDA').etapas, { nginx: 'COMPROVADA', 'componente:painel': 'COMPROVADA', 'componente:portal': 'COMPROVADA', http: 'COMPROVADA' });
  });

  test('registro RECUPERANDO não durável: recuperação sem rastro é CRITICO', async () => {
    const c = cenario({ httpFalha: (comp, s, tipo) => tipo === 'selo', falharRegistro: 'RECUPERANDO' });
    assert.deepEqual(await aplicar(c), CRITICO);
  });
});

describe('CSP-04 — hash de diretório da configuração', () => {
  test('muda com qualquer byte e recusa links', () => {
    const d = fs.mkdtempSync(path.join(base, 'cfg-'));
    fs.mkdirSync(path.join(d, 'sub')); fs.writeFileSync(path.join(d, 'sub', 'a.conf'), 'x');
    const h = R().hashDiretorio(d);
    assert.match(h, /^[0-9a-f]{64}$/);
    fs.writeFileSync(path.join(d, 'sub', 'a.conf'), 'y');
    assert.notEqual(R().hashDiretorio(d), h);
    fs.symlinkSync('/etc', path.join(d, 'link'));
    assert.throws(() => R().hashDiretorio(d), (e) => e.codigo === 'CSP_ANTERIOR_DIVERGENTE');
  });
});
