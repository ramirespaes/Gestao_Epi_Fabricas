'use strict';
// P4 — bloqueadores B1 (ciclo de execução do executor: orçamento, descendentes, concorrência, efeitos tardios, trava) e
// B2 (integridade da leitura de /proc) no executor privilegiado real, com /proc, relógio e comandos simulados.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const EX = require(path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado'));
const CL = require(path.join(RAIZ, 'deploy/hml/nginx/cliente-executor'));
const apoio = require('./apoio-executor-p4');

const recusa = async (p, codigo) => assert.rejects(p, (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
let base;
before(() => { base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p4bl-')); });
after(() => { fs.rmSync(base, { recursive: true, force: true }); });
const preparado = (nginx = {}, extra = {}) => apoio.preparado(base, nginx, extra);
// systemctl reload que sinaliza o master e depois fica sem resposta até o timeout recebido.
const reloadSemResposta = (quais = () => true) => {
  let n = 0;
  return (bin, args, op, a) => {
    if (args[0] !== 'reload' || !quais(n++)) return null;
    a.nginx.aoRecarregar(); a.nginx.avancar(op.timeout);
    return apoio.SEM_RESPOSTA;
  };
};
const pendente = async (a) => {
  await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO_PENDENTE');
  await recusa(a.restaurar(), 'NGINX_ESTADO_INCERTO_PENDENTE');
};

describe('B1 — orçamento coerente entre cliente, executor e comandos', () => {
  test('o executor termina antes do cliente desistir; cada comando recebe só o que resta do orçamento', async () => {
    assert.ok(EX.ORCAMENTO_OPERACAO_MS + 20000 <= CL.TEMPO_CLIENTE_MS, 'margem para sudo, lançador e conferência do pacote');
    assert.ok(EX.LIMITE_COMANDO_MS < EX.ORCAMENTO_OPERACAO_MS);
    const a = await preparado();
    await a.ativar();
    assert.deepEqual(a.timeouts, [EX.LIMITE_COMANDO_MS, EX.LIMITE_COMANDO_MS]);
  });

  test('orçamento quase esgotado por um nginx -t lento: reload e barreira encolhem ao restante e a operação acaba dentro do orçamento', async () => {
    let n = 0;
    const a = await preparado({ modos: ['recusada'] }, { comando: (bin, args, op, amb) => { if (bin === amb.cfg.nginx && n++ === 0) { amb.nginx.avancar(EX.ORCAMENTO_OPERACAO_MS - 10000); } return null; } });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.timeouts[1], 10000, 'o reload recebe só os 10 s restantes');
    assert.ok(a.timeouts.every((t) => t > 0 && t <= EX.LIMITE_COMANDO_MS));
    assert.ok(a.nginx.tempo() <= EX.ORCAMENTO_OPERACAO_MS + 50, `durou ${a.nginx.tempo()} ms`);
    assert.ok(fs.existsSync(a.marcador));
  });

  test('timeout durante a ativação (reload sinalizado, systemctl sem resposta): sem segundo reload, anterior apontado, estado incerto persistente', async () => {
    const a = await preparado({}, { comando: reloadSemResposta() });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.recargas(), 1);
    assert.equal(a.ativa(), a.legado);
    assert.equal(JSON.parse(fs.readFileSync(a.marcador, 'utf8')).op, 'ativar');
    assert.equal(fs.existsSync(a.trava), false, 'a trava é liberada; o marcador é quem bloqueia');
    await pendente(a);
  });

  test('timeout durante o rollback (reload de retorno sinalizado e sem resposta): estado incerto persistente', async () => {
    let n = 0;
    const a = await preparado({}, { comando: (bin, args, op, amb) => {
      if (args[0] !== 'reload') return null;
      if (n++ === 0) return apoio.NAO_EXECUTADO;
      amb.nginx.aoRecarregar(); amb.nginx.avancar(op.timeout); return apoio.SEM_RESPOSTA;
    } });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.recargas(), 2);
    assert.ok(fs.existsSync(a.marcador));
    await pendente(a);
  });

  test('timeout no reload de restaurar (recuperação CSP-04): não confirmado e estado incerto persistente', async () => {
    const a = await preparado({}, { comando: reloadSemResposta((n) => n === 1) });
    await a.ativar();
    await recusa(a.restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA');
    assert.equal(JSON.parse(fs.readFileSync(a.marcador, 'utf8')).op, 'restaurar');
    await pendente(a);
  });

  test('efeito tardio de reload: a transição acontece depois do prazo; nada a desfaz nem a aceita sem intervenção', async () => {
    const a = await preparado({ modos: ['tardia'] });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.recargas(), 1);
    a.nginx.aplicarTardias();
    await pendente(a);
    assert.equal(a.recargas(), 1, 'nenhuma recarga depois do efeito tardio');
  });

  test('processo descendente ainda ativo depois do timeout do comando: o estado fica incerto e o efeito tardio não é disputado', async () => {
    const marca = path.join(base, `tardio-${process.pid}-${Date.now()}`);
    const roteiros = fs.mkdtempSync(path.join(base, 'bin-'));
    const systemctl = path.join(roteiros, 'systemctl'); const nginxT = path.join(roteiros, 'nginx');
    fs.writeFileSync(systemctl, `#!/bin/sh\n( sleep 1; echo tardio > '${marca}' ) &\nexec sleep 30\n`, { mode: 0o755 });
    fs.writeFileSync(nginxT, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const a = await preparado({}, { cfgExtra: { systemctl, nginx: nginxT }, limites: { comandoMs: 300 } });
    const inicio = Date.now();
    await recusa(EX.executar(a.cfg, 'ativar', { id: '900-1' }, { recarga: { ...a.nginx.recarga, limites: { comandoMs: 300 } } }), 'NGINX_ESTADO_INCERTO');
    assert.ok(Date.now() - inicio < 5000, 'o comando foi encerrado no limite, não após 30 s');
    assert.equal(fs.existsSync(marca), false, 'o descendente ainda não produziu o efeito');
    await new Promise((r) => { setTimeout(r, 1500); });
    assert.equal(fs.readFileSync(marca, 'utf8').trim(), 'tardio', 'o descendente sobreviveu ao encerramento do comando');
    await recusa(EX.executar(a.cfg, 'restaurar', { id: '900-1' }, { recarga: a.nginx.recarga }), 'NGINX_ESTADO_INCERTO_PENDENTE');
    assert.equal(a.ativa(), a.legado);
  });

  test('recuperação concorrente com a operação em curso: recusada pela trava, sem tocar na geração', async () => {
    const a = await preparado({ modos: ['atrasada'], atraso: 4 });
    let soltar; const segurar = new Promise((r) => { soltar = r; });
    let primeiro = true;
    const esperar = async (ms) => { if (primeiro) { primeiro = false; await segurar; } return a.nginx.recarga.esperar(ms); };
    const emCurso = EX.executar(a.cfg, 'ativar', { id: '900-1' }, { exec: a.exec, recarga: { ...a.nginx.recarga, esperar } });
    for (let i = 0; i < 50 && primeiro; i++) await new Promise((r) => { setImmediate(r); });
    assert.equal(a.ativa(), a.nova, 'a ativação já apontou e aguarda a barreira');
    const trava = JSON.parse(fs.readFileSync(a.trava, 'utf8'));
    assert.deepEqual([trava.op, trava.id, trava.pid], ['ativar', '900-1', process.pid]);
    await recusa(a.restaurar(), 'EXECUTOR_OCUPADO');
    await recusa(a.ativar(), 'EXECUTOR_OCUPADO');
    assert.equal(a.ativa(), a.nova);
    soltar();
    assert.equal((await emCurso).ativa, a.nova);
  });

  test('trava persistente após interrupção (executor morto): continua bloqueando, sem liberação por tempo', async () => {
    const a = await preparado();
    fs.writeFileSync(a.trava, JSON.stringify({ op: 'ativar', id: '900-1', pid: 999999, em: '2026-12-07T00:00:00Z' }), { mode: 0o600 });
    a.nginx.avancar(3600000);
    await recusa(a.ativar(), 'EXECUTOR_OCUPADO');
    assert.ok(fs.existsSync(a.trava));
    assert.equal(a.recargas(), 0);
  });
});

describe('B2 — integridade da leitura de /proc', () => {
  test('tabela tcp ou tcp6 ilegível ou ausente: nenhuma recarga com evidência incompleta', async () => {
    for (const caso of ['tcp', 'tcp6', 'tcp6-ausente']) {
      const a = await preparado();
      if (caso === 'tcp6-ausente') fs.rmSync(path.join(a.nginx.raiz, 'net/tcp6')); else a.nginx.negar(`net/${caso}`);
      try {
        await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
        assert.equal(a.recargas(), 0, caso);
      } finally { a.nginx.liberar(); }
    }
  });

  test('retrato parcial: descritores de worker antigo ilegíveis durante a recarga nunca viram aprovação', async () => {
    const a = await preparado({ longa: true }, { comando: (bin, args, op, amb) => {
      if (args[0] !== 'reload') return null;
      amb.nginx.aoRecarregar(); amb.nginx.aoLerDescritores(101, () => amb.nginx.negar('101/fd')); return { status: 0 };
    } });
    try { await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO'); } finally { a.nginx.liberar(); }
    assert.equal(a.recargas(), 1);
  });

  test('descritores do master ilegíveis: falha fechada sem recarregar', async () => {
    const a = await preparado();
    a.nginx.negar(`${a.nginx.MASTER}/fd`);
    try { await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO'); } finally { a.nginx.liberar(); }
    assert.equal(a.recargas(), 0);
  });

  test('desaparecimento legítimo de worker antigo durante a leitura: ignorado, transição confirmada', async () => {
    const a = await preparado({ longa: true }, { comando: (bin, args, op, amb) => {
      if (args[0] !== 'reload') return null;
      amb.nginx.aoRecarregar();
      let n = 0; const gancho = () => { if (++n < 2) { amb.nginx.aoLerDescritores(101, gancho); return; } amb.nginx.sair(101); };
      amb.nginx.aoLerDescritores(101, gancho); return { status: 0 };
    } });
    assert.equal((await a.ativar()).ativa, a.nova);
  });

  test('reutilização de PID durante a leitura (identidade muda entre antes e depois): retrato descartado e nova sondagem', async () => {
    const a = await preparado({ longa: true }, { comando: (bin, args, op, amb) => {
      if (args[0] !== 'reload') return null;
      amb.nginx.aoRecarregar();
      let n = 0; const gancho = () => { if (++n < 2) { amb.nginx.aoLerDescritores(102, gancho); return; } amb.nginx.processo(102, amb.nginx.MASTER, '7777', amb.nginx.ESCUTA); };
      amb.nginx.aoLerDescritores(102, gancho); return { status: 0 };
    } });
    await a.ativar();
    assert.equal(a.nginx.tempo(), 100, 'o retrato com identidade trocada não conta; a confirmação vem da sondagem seguinte');
  });

  test('alteração inesperada dos sockets de escuta do master: não confirmada', async () => {
    const a = await preparado({ modos: ['sockets-alterados'] });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.recargas(), 1);
    assert.ok(a.nginx.tempo() < 30000, 'recusa imediata, sem esperar o prazo');
  });
});
