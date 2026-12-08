'use strict';
// P4 — bloqueadores B3 (systemctl com resultado incerto), B4 (durabilidade do marcador e da trava) e B5 (limites de
// execução) no executor privilegiado real. Falhas de disco são injetadas trocando temporariamente funções de `fs` no
// próprio teste; interrupção e concorrência usam um processo filho real com o executor.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const MODULO = path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado');
const EX = require(MODULO);
const apoio = require('./apoio-executor-p4');

const recusa = async (p, codigo) => assert.rejects(p, (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
let base;
before(() => { base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p4b35-')); });
after(() => { fs.rmSync(base, { recursive: true, force: true }); });
const preparado = (nginx = {}, extra = {}) => apoio.preparado(base, nginx, extra);
const reloadSemResposta = () => (bin, args, op, a) => {
  if (args[0] !== 'reload') return null;
  a.nginx.aoRecarregar(); a.nginx.avancar(op.timeout); return apoio.SEM_RESPOSTA;
};

// Falha de disco injetada: 'abrir-marcador' | 'fsync-marcador' | 'fsync-dir-marcador' | 'fsync-trava'.
function comFalhaDeDisco(tipo, fn) {
  const orig = { openSync: fs.openSync, fsyncSync: fs.fsyncSync };
  const fdsMarcador = new Set(); const fdsTrava = new Set(); let marcadorAberto = false;
  const eio = () => Object.assign(new Error(`EIO simulado (${tipo})`), { code: 'EIO' });
  fs.openSync = (p, ...resto) => {
    const nome = path.basename(String(p));
    if (nome.startsWith('.estado-incerto')) { marcadorAberto = true; if (tipo === 'abrir-marcador') throw eio(); }
    const fd = orig.openSync(p, ...resto);
    if (nome.startsWith('.estado-incerto')) fdsMarcador.add(fd);
    if (nome === '.trava-executor') fdsTrava.add(fd);
    return fd;
  };
  fs.fsyncSync = (fd) => {
    if (tipo === 'fsync-marcador' && fdsMarcador.has(fd)) throw eio();
    if (tipo === 'fsync-trava' && fdsTrava.has(fd)) throw eio();
    if (tipo === 'fsync-dir-marcador' && marcadorAberto && fs.fstatSync(fd).isDirectory()) throw eio();
    return orig.fsyncSync(fd);
  };
  return Promise.resolve().then(fn).finally(() => { Object.assign(fs, orig); });
}

// Processo filho que roda `ativar` com o executor real (comandos reais de teste, /proc simulado em disco).
function filhoAtivar(a, comandoMs) {
  const roteiro = path.join(base, 'filho-ativar.js');
  fs.writeFileSync(roteiro, `'use strict';
const [modulo, arquivo, procRaiz, comandoMs] = process.argv.slice(2);
const EX = require(modulo);
EX.executar(EX.lerConfig(arquivo, { uid: process.getuid() }), 'ativar', { id: '900-1' }, { recarga: { procRaiz, mainPid: () => 100, limites: { comandoMs: Number(comandoMs) } } })
  .then((r) => console.log(JSON.stringify({ ok: true, r })), (e) => console.log(JSON.stringify({ ok: false, codigo: e.codigo })));
`);
  const p = cp.spawn(process.execPath, [roteiro, MODULO, a.arquivo, a.nginx.raiz, String(comandoMs)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let saida = '';
  p.stdout.on('data', (d) => { saida += d; });
  return { p, fim: new Promise((ok) => { p.on('exit', () => ok(saida.trim() ? JSON.parse(saida.trim()) : null)); }) };
}
const roteirosReais = (sistemctl) => {
  const dir = fs.mkdtempSync(path.join(base, 'bin-'));
  const systemctl = path.join(dir, 'systemctl'); const nginx = path.join(dir, 'nginx');
  fs.writeFileSync(systemctl, `#!/bin/sh\n${sistemctl}\n`, { mode: 0o755 });
  fs.writeFileSync(nginx, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return { systemctl, nginx };
};
const aguardarArquivo = async (arq, ms = 10000) => { const fim = Date.now() + ms; while (!fs.existsSync(arq) && Date.now() < fim) await new Promise((r) => { setTimeout(r, 20); }); assert.ok(fs.existsSync(arq), arq); };
const matar = (arq) => { try { process.kill(Number(fs.readFileSync(arq, 'utf8').trim()), 'SIGKILL'); } catch { /* já terminou */ } };

describe('B3 — resultado incerto do systemctl', () => {
  test('systemctl sai com código diferente de zero depois de sinalizar: sem segundo reload, estado incerto e marcador', async () => {
    const a = await preparado({}, { comando: (bin, args, op, amb) => { if (args[0] !== 'reload') return null; amb.nginx.aoRecarregar(); return { status: 1 }; } });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.recargas(), 1);
    assert.equal(a.ativa(), a.legado);
    assert.ok(fs.existsSync(a.marcador));
    await recusa(a.restaurar(), 'NGINX_ESTADO_INCERTO_PENDENTE');
  });

  test('falha comprovadamente anterior ao reload (o systemctl nem foi executado): retorno pela barreira, RECARGA_FALHOU sem marcador', async () => {
    let n = 0;
    const a = await preparado({}, { comando: (bin, args) => (args[0] === 'reload' && n++ === 0 ? apoio.NAO_EXECUTADO : null) });
    await recusa(a.ativar(), 'NGINX_RECARGA_FALHOU');
    assert.equal(a.ativa(), a.legado);
    assert.equal(fs.existsSync(a.marcador), false);
    assert.equal(fs.existsSync(a.trava), false);
  });
});

describe('B4 — durabilidade do marcador e da trava', () => {
  for (const [tipo, titulo] of [['abrir-marcador', 'falha de gravação do marcador'], ['fsync-marcador', 'falha de fsync do arquivo do marcador'], ['fsync-dir-marcador', 'falha de fsync do diretório do marcador']]) {
    test(`${titulo}: a trava é preservada (nunca sem marcador e sem trava)`, async () => {
      const a = await preparado({}, { comando: reloadSemResposta() });
      await comFalhaDeDisco(tipo, () => recusa(a.ativar(), 'NGINX_ESTADO_INCERTO'));
      assert.ok(fs.existsSync(a.trava), 'trava mantida');
      assert.equal(JSON.parse(fs.readFileSync(a.trava, 'utf8')).op, 'ativar');
      assert.ok(!fs.readdirSync(a.cfg.registros).some((n) => n.startsWith('.estado-incerto.tmp')), 'sem temporário do marcador');
      await recusa(a.restaurar(), 'EXECUTOR_OCUPADO');
      await recusa(a.ativar(), 'EXECUTOR_OCUPADO');
    });
  }

  test('marcador gravado de forma durável (arquivo e diretório sincronizados) antes de a trava sair', async () => {
    const a = await preparado({}, { comando: reloadSemResposta() });
    const vistos = [];
    const orig = fs.fsyncSync;
    fs.fsyncSync = (fd) => { vistos.push(fs.fstatSync(fd).isDirectory() ? 'dir' : 'arq'); return orig(fd); };
    try { await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO'); } finally { fs.fsyncSync = orig; }
    assert.deepEqual(vistos, ['arq', 'dir', 'arq', 'dir'], 'trava (arquivo e diretório) e marcador (arquivo e diretório)');
    assert.equal(fs.existsSync(a.trava), false);
    assert.equal(JSON.parse(fs.readFileSync(a.marcador, 'utf8')).codigo, 'NGINX_ESTADO_INCERTO');
  });

  test('trava não durável: recusa antes de qualquer mutação privilegiada', async () => {
    const a = await preparado();
    await comFalhaDeDisco('fsync-trava', () => recusa(a.ativar(), 'TRAVA_NAO_DURAVEL'));
    assert.equal(a.ativa(), a.legado);
    assert.deepEqual(a.chamadas, []);
  });

  test('interrupção durante a operação privilegiada (executor morto com SIGKILL): a trava persiste e bloqueia a recuperação', async () => {
    const inicio = path.join(base, `inicio-int-${Date.now()}`);
    const bin = roteirosReais(`echo $$ > '${inicio}'\nexec sleep 30`);
    const a = await preparado({}, { cfgExtra: bin });
    const f = filhoAtivar(a, 20000);
    try {
      await aguardarArquivo(inicio);
      assert.equal(a.ativa(), a.nova, 'a mutação já aconteceu');
      f.p.kill('SIGKILL');
      assert.equal(await f.fim, null);
    } finally { matar(inicio); }
    assert.equal(JSON.parse(fs.readFileSync(a.trava, 'utf8')).pid, f.p.pid);
    await recusa(a.restaurar(), 'EXECUTOR_OCUPADO');
    assert.ok(fs.existsSync(a.trava), 'nenhuma liberação automática');
  });
});

describe('B5 — limites de execução', () => {
  test('orçamento esgotado no momento do aceite da barreira: não confirma', async () => {
    const a = await preparado({ modos: ['atrasada'], atraso: 6 }, { limites: { orcamentoMs: 300, comandoMs: 300 } });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.nginx.tempo(), 300);
    assert.ok(fs.existsSync(a.marcador));
  });

  test('descendente ainda ativo e recuperação concorrente (outro processo): recusada durante e depois da operação', async () => {
    const inicio = path.join(base, `inicio-conc-${Date.now()}`); const marca = path.join(base, `tardio-conc-${Date.now()}`);
    const bin = roteirosReais(`( sleep 3; echo tardio > '${marca}' ) &\necho $$ > '${inicio}'\nexec sleep 30`);
    const a = await preparado({}, { cfgExtra: bin });
    const f = filhoAtivar(a, 1500);
    let resultado;
    try {
      await aguardarArquivo(inicio);
      await recusa(a.restaurar(), 'EXECUTOR_OCUPADO');
      await recusa(a.ativar(), 'EXECUTOR_OCUPADO');
      resultado = await f.fim;
    } finally { matar(inicio); }
    assert.deepEqual(resultado, { ok: false, codigo: 'NGINX_ESTADO_INCERTO' });
    assert.equal(fs.existsSync(marca), false, 'o descendente ainda não agiu quando a operação terminou');
    await recusa(a.restaurar(), 'NGINX_ESTADO_INCERTO_PENDENTE');
    await aguardarArquivo(marca);
    await recusa(a.restaurar(), 'NGINX_ESTADO_INCERTO_PENDENTE');
    assert.equal(a.ativa(), a.legado);
  });

  test('cenários válidos preservados: ativação e restauração confirmadas, sem marcador', async () => {
    const a = await preparado();
    assert.equal((await a.ativar()).ativa, a.nova);
    assert.deepEqual(await a.restaurar(), { ativa: a.legado });
    assert.equal(fs.existsSync(a.marcador), false);
    assert.equal(fs.existsSync(a.trava), false);
  });
});
