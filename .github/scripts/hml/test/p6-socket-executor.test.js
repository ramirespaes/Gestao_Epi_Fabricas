'use strict';
// P6 — transporte do executor por socket local (AF_UNIX) da unidade própria safework-executor-nginx: pedido com tamanho,
// formato, parâmetros e prazo validados; ponte do agente com uma única resposta; cliente sem sudo e sem credencial em argv
// ou ambiente; modelos systemd fixos. O socket dos testes é local e temporário (sem porta de rede).
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const RAIZ = path.resolve(__dirname, '../../../..');
const EX = require(path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado'));
const PO = require(path.join(RAIZ, 'deploy/hml/nginx/ponte-executor'));
const CL = require(path.join(RAIZ, 'deploy/hml/nginx/cliente-executor'));
const IN = require(path.join(RAIZ, 'deploy/hml/nginx/instalacao-executor'));
const { CSP_HABILITADA } = require('./apoio-v3');

const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'p6s-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const CRED = { AccessKeyId: 'ASIAEXEMPLO', SecretAccessKey: 'segredo-exemplo', SessionToken: 'token-exemplo' };
const invalido = (e) => e.codigo === 'PEDIDO_INVALIDO';
const entradaCom = (...partes) => { const s = new PassThrough(); for (const p of partes) s.write(p); s.end(); return s; };

describe('pedido pela unidade: formato, parâmetros, tamanho e prazo', () => {
  test('uma linha com a lista de argumentos; a credencial é uma segunda linha opcional', async () => {
    assert.deepEqual(await EX.lerPedido(entradaCom('["--op","estado"]\n')), { argv: ['--op', 'estado'], credencial: null });
    const r = await EX.lerPedido(entradaCom('["--op","preparar","--id","900-1"]\n', `${JSON.stringify(CRED)}\n`));
    assert.deepEqual(r.argv, ['--op', 'preparar', '--id', '900-1']);
    assert.deepEqual(JSON.parse(r.credencial), CRED);
  });
  test('recusa formato inválido: sem quebra final, linhas extras ou vazias, não lista, elemento não texto, lista longa', async () => {
    for (const texto of ['["--op","estado"]', '["--op","estado"]\n\n', '["--op","estado"]\n{}\n{}\n', '\n', '{"op":"estado"}\n', '"--op estado"\n',
      '["--op",1]\n', '["--op","estado"', `${JSON.stringify(Array(17).fill('x'))}\n`, '["--op","estado"]\r\n']) {
      await assert.rejects(EX.lerPedido(entradaCom(texto)), invalido, JSON.stringify(texto));
    }
  });
  test('recusa acima do limite de tamanho sem esperar o fim', async () => {
    const s = new PassThrough(); s.write('['); s.write('"x",'.repeat(5000));
    await assert.rejects(EX.lerPedido(s, { prazoMs: 60000 }), invalido);
  });
  test('recusa quando o prazo esgota antes do fim da escrita', async () => {
    const s = new PassThrough(); s.write('["--op","estado"]\n');
    const t0 = Date.now();
    await assert.rejects(EX.lerPedido(s, { prazoMs: 200 }), invalido);
    assert.ok(Date.now() - t0 < 5000);
  });
  test('recusa erro na conexão', async () => {
    const s = new PassThrough(); setImmediate(() => s.destroy(new Error('ECONNRESET')));
    await assert.rejects(EX.lerPedido(s), invalido);
  });
  test('a lista passa pelo mesmo lerArgumentos: operação, chaves e ID fechados, sem metacaracteres', () => {
    for (const argv of [['--op', 'rm'], ['--op', 'estado', '--id', '1-1'], ['--op', 'ativar', '--id', '1-1; reboot'], ['--op', 'ativar', '--id', '$(id)'],
      ['--op', 'ativar'], ['--op', 'ativar', '--id', '1-1', '--id', '1-1'], ['--via-unidade'], ['--op', 'conferir', '--geracao', '/x']]) {
      assert.throws(() => EX.lerArgumentos(argv), (e) => e.codigo === 'ARGUMENTOS_INVALIDOS', JSON.stringify(argv));
    }
  });
  test('credencial só no preparar e obrigatória nele', () => {
    assert.throws(() => EX.exigirCredencialDoPedido('ativar', JSON.stringify(CRED)), invalido);
    assert.throws(() => EX.exigirCredencialDoPedido('preparar', null), invalido);
    assert.doesNotThrow(() => EX.exigirCredencialDoPedido('preparar', JSON.stringify(CRED)));
    assert.doesNotThrow(() => EX.exigirCredencialDoPedido('estado', null));
  });
  test('sem root, a entrada pela unidade recusa sem ler o pedido', async () => {
    if (process.getuid() === 0) return;
    const s = new PassThrough();
    const saidas = []; const original = process.stdout.write;
    process.stdout.write = (t) => { saidas.push(String(t)); return true; };
    try { await EX.principal(['--via-unidade'], { entrada: s }); } finally { process.stdout.write = original; process.exitCode = undefined; }
    assert.deepEqual(saidas, [`${JSON.stringify({ ok: false, codigo: 'EXECUTOR_SEM_PRIVILEGIO' })}\n`]);
    assert.equal(s.readableFlowing, null, 'pedido não lido');
  });
});

// Servidor de teste: guarda o pedido recebido e responde com o texto escolhido.
function servidor(responder) {
  const sock = path.join(fs.mkdtempSync(path.join(base, 's-')), 'e.sock');
  const recebidos = [];
  const srv = net.createServer((c) => {
    const partes = [];
    c.on('data', (b) => partes.push(b));
    c.on('end', () => { const pedido = Buffer.concat(partes).toString('utf8'); recebidos.push(pedido); responder(c, pedido); });
    c.on('error', () => {});
  });
  return new Promise((resolve) => srv.listen(sock, () => resolve({ sock, recebidos, fechar: () => new Promise((r) => srv.close(r)) })));
}
const linha = (o) => `${JSON.stringify(o)}\n`;

describe('ponte do agente: uma resposta, código de saída e falha fechada', () => {
  test('ok:true → 0 com a linha repassada; pedido com a lista de argumentos e sem credencial', async () => {
    const s = await servidor((c) => c.end(linha({ ok: true, resultado: { geracao: '/g' } })));
    const r = await PO.ponte(s.sock, ['--op', 'estado'], '');
    await s.fechar();
    assert.deepEqual(r, { codigo: 0, texto: linha({ ok: true, resultado: { geracao: '/g' } }) });
    assert.deepEqual(s.recebidos, ['["--op","estado"]\n']);
  });
  test('preparar: a credencial vai só na segunda linha', async () => {
    const s = await servidor((c) => c.end(linha({ ok: true, resultado: {} })));
    await PO.ponte(s.sock, ['--op', 'preparar', '--id', '900-1'], JSON.stringify(CRED));
    await s.fechar();
    assert.equal(s.recebidos[0], `["--op","preparar","--id","900-1"]\n${JSON.stringify(CRED)}\n`);
  });
  test('ok:false com código sanitizado → 1', async () => {
    const s = await servidor((c) => c.end(linha({ ok: false, codigo: 'EXECUTOR_OCUPADO' })));
    assert.equal((await PO.ponte(s.sock, ['--op', 'estado'], '')).codigo, 1);
    await s.fechar();
  });
  test('sem resposta válida → 3 (sem resposta): vazio, parcial, duas linhas, código sujo, contrato inválido, excesso', async () => {
    for (const resposta of ['', '{"ok":tr', `${linha({ ok: true, resultado: {} })}${linha({ ok: true, resultado: {} })}`, linha({ ok: false, codigo: 'x; rm' }),
      linha({ ok: true }), linha({ ok: true, resultado: [] }), JSON.stringify({ ok: true, resultado: {} }), 'x'.repeat(70 * 1024)]) {
      const s = await servidor((c) => c.end(resposta));
      const r = await PO.ponte(s.sock, ['--op', 'estado'], '');
      await s.fechar();
      assert.equal(r.codigo, 3, JSON.stringify(resposta.slice(0, 40)));
    }
  });
  test('socket inexistente ou conexão encerrada sem ler → 3', async () => {
    assert.equal((await PO.ponte(path.join(base, 'nao-existe.sock'), ['--op', 'estado'], '')).codigo, 3);
    const s = await servidor(() => {});
    const srv2 = net.createServer((c) => c.destroy());
    const sock2 = path.join(path.dirname(s.sock), 'f.sock');
    await new Promise((r) => srv2.listen(sock2, r));
    assert.equal((await PO.ponte(sock2, ['--op', 'estado'], '')).codigo, 3);
    await new Promise((r) => srv2.close(r)); await s.fechar();
  });
  test('prazo da ponte: servidor que não responde → 3 dentro do prazo', async () => {
    const s = await servidor(() => {});
    const t0 = Date.now();
    assert.equal((await PO.ponte(s.sock, ['--op', 'estado'], '', { prazoMs: 300 })).codigo, 3);
    assert.ok(Date.now() - t0 < 5000);
    await s.fechar();
  });
  test('linha de comando da ponte: socket e argumentos da linha de comando, credencial da entrada, resposta repassada', async () => {
    const s = await servidor((c) => c.end(linha({ ok: true, resultado: { a: 1 } })));
    const escritos = [];
    const codigo = await PO.principal([s.sock, '--op', 'preparar', '--id', '900-1'], { lerEntrada: () => JSON.stringify(CRED), saida: { write: (t) => escritos.push(t) } });
    assert.equal(codigo, 0);
    assert.deepEqual(escritos, [linha({ ok: true, resultado: { a: 1 } })]);
    assert.equal(s.recebidos[0], `["--op","preparar","--id","900-1"]\n${JSON.stringify(CRED)}\n`);
    const semEntrada = await PO.principal([s.sock, '--op', 'estado'], { lerEntrada: () => { throw new Error('EAGAIN'); }, saida: { write: (t) => escritos.push(t) } });
    assert.equal(semEntrada, 0);
    assert.equal(s.recebidos[1], '["--op","estado"]\n');
    const vazio = [];
    assert.equal(await PO.principal(['rel.sock', '--op', 'estado'], { lerEntrada: () => '', saida: { write: (t) => vazio.push(t) } }), 2);
    assert.deepEqual(vazio, []);
    await s.fechar();
  });
  test('entrada inválida da própria ponte: socket relativo, credencial com quebra de linha → 2 sem conectar', async () => {
    assert.equal((await PO.ponte('rel.sock', ['--op', 'estado'], '')).codigo, 2);
    assert.equal((await PO.ponte(path.join(base, 'x.sock'), ['--op', 'estado'], '{"a":1}\n{"b":2}')).codigo, 2);
    assert.equal((await PO.ponte(path.join(base, 'x.sock'), ['--op', 1], '')).codigo, 2);
  });
});

describe('cliente do agente: ponte fixa, sem sudo, sem credencial em argv ou ambiente', () => {
  const SOCKET = '/run/safework-executor-nginx/executor.sock';
  const csp = { executorHomologado: 'ENSAIO', executor: { socket: SOCKET } };
  test('argv: node, ponte e socket fixos e a operação; credencial só no stdin do preparar; ambiente vazio', () => {
    const vistos = [];
    const c = CL.criarClienteExecutor(csp, { spawn: (bin, argv, op) => { vistos.push({ bin, argv, op }); return { status: 0, signal: null, stdout: linha({ ok: true, resultado: {} }) }; },
      credenciais: () => CRED });
    c.preparar({ id: '900-1' });
    c.ativar({ id: '900-1' });
    assert.deepEqual([vistos[0].bin, ...vistos[0].argv], [process.execPath, CL.PONTE, SOCKET, '--op', 'preparar', '--id', '900-1']);
    assert.ok(!JSON.stringify(vistos[0].argv).includes('segredo-exemplo'));
    assert.deepEqual(JSON.parse(vistos[0].op.input), CRED);
    assert.equal(vistos[1].op.input, '');
    for (const v of vistos) assert.deepEqual(v.op.env, {});
    assert.equal(CL.PONTE, path.join(RAIZ, 'deploy/hml/nginx/ponte-executor.js'));
    assert.equal(CL.SUDO, undefined);
  });
  test('saída 3 da ponte (sem resposta) vira EXECUTOR_SEM_RESPOSTA; 2 vira EXECUTOR_FALHOU', () => {
    const cliente = (r) => CL.criarClienteExecutor(csp, { spawn: () => r, credenciais: () => CRED });
    assert.throws(() => cliente({ status: 3, signal: null, stdout: '' }).ativar({ id: '900-1' }), (e) => e.codigo === 'EXECUTOR_SEM_RESPOSTA');
    assert.throws(() => cliente({ status: 2, signal: null, stdout: '' }).ativar({ id: '900-1' }), (e) => e.codigo === 'EXECUTOR_FALHOU');
  });
  test('socket inválido na configuração: recusa', () => {
    for (const socket of [undefined, 'rel.sock', '/run/../tmp/x.sock', '/run/safework-executor-nginx//executor.sock']) {
      assert.throws(() => CL.criarClienteExecutor({ ...csp, executor: { socket } }), (e) => e.codigo === 'EXECUTOR_INVALIDO', String(socket));
    }
    assert.throws(() => CL.criarClienteExecutor({ ...csp, executor: { lancador: IN.LANCADOR_INSTALADO } }), (e) => e.codigo === 'EXECUTOR_INVALIDO');
  });
  test('ponta a ponta com a ponte real e um servidor em outro processo', () => {
    const dir = fs.mkdtempSync(path.join(base, 'e2e-'));
    const sock = path.join(dir, 'e.sock'); const registro = path.join(dir, 'pedidos.log'); const pronto = path.join(dir, 'pronto');
    const script = path.join(dir, 'srv.js');
    fs.writeFileSync(script, `const net=require('net'),fs=require('fs');const s=net.createServer((c)=>{const p=[];c.on('data',(b)=>p.push(b));c.on('end',()=>{const t=Buffer.concat(p).toString();fs.appendFileSync(${JSON.stringify(registro)},JSON.stringify(t)+'\\n');c.end(t.startsWith('["--op","ativar"')?'':JSON.stringify({ok:true,resultado:{rotulo:'r'}})+'\\n');});});s.listen(${JSON.stringify(sock)},()=>fs.writeFileSync(${JSON.stringify(pronto)},'1'));setTimeout(()=>s.close(),20000);`);
    const srv = cp.spawn(process.execPath, [script], { stdio: 'ignore' });
    try {
      const t0 = Date.now(); while (!fs.existsSync(pronto) && Date.now() - t0 < 10000) cp.spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},50)']);
      const c = CL.criarClienteExecutor({ ...csp, executor: { socket: sock } }, { credenciais: () => CRED });
      assert.deepEqual(c.preparar({ id: '900-1' }), { rotulo: 'r' });
      assert.throws(() => c.ativar({ id: '900-1' }), (e) => e.codigo === 'EXECUTOR_SEM_RESPOSTA');
      const pedidos = fs.readFileSync(registro, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(pedidos[0], `["--op","preparar","--id","900-1"]\n${JSON.stringify(CRED)}\n`);
      assert.equal(pedidos[1], '["--op","ativar","--id","900-1"]\n');
    } finally { srv.kill(); }
  });
  test('configuração de apoio v3 usa o socket', () => {
    assert.equal(CSP_HABILITADA.executor.socket, SOCKET);
    assert.equal(CSP_HABILITADA.executor.lancador, undefined);
  });
});

describe('unidades systemd do executor e ausência de sudoers', () => {
  const textos = () => ({
    socket: fs.readFileSync(path.join(RAIZ, IN.UNIDADE_SOCKET_MODELO), 'utf8'),
    servico: fs.readFileSync(path.join(RAIZ, IN.UNIDADE_SERVICO_MODELO), 'utf8'),
  });
  test('modelos renderizados para o usuário do agente: socket 0660 root:<agente>, uma conexão, ExecStart fixo e prazo', () => {
    const r = IN.renderizarUnidadesExecutor(textos(), 'safework-deploy');
    assert.match(r.socket, /^ListenStream=\/run\/safework-executor-nginx\/executor\.sock$/m);
    assert.match(r.socket, /^SocketGroup=safework-deploy$/m);
    assert.match(r.socket, /^SocketMode=0660$/m);
    assert.match(r.socket, /^MaxConnections=1$/m);
    assert.match(r.servico, new RegExp(`^ExecStart=${IN.LANCADOR_INSTALADO.replace(/[.]/g, '\\.')} --via-unidade$`, 'm'));
    assert.match(r.servico, /^RuntimeMaxSec=110$/m);
    assert.ok(110 + 5 < CL.TEMPO_CLIENTE_MS / 1000, 'a instância termina antes de o cliente desistir');
    assert.ok(!/USUARIO_DO_AGENTE/.test(r.socket + r.servico));
  });
  test('usuário inválido, root ou modelo alterado: recusa', () => {
    const t = textos();
    for (const u of ['root', '', 'a b', 'safework-deploy\nSocketMode=0666', '../x']) {
      assert.throws(() => IN.renderizarUnidadesExecutor(t, u), (e) => e.codigo === 'UNIDADES_INVALIDAS', JSON.stringify(u));
    }
    for (const [campo, de, para] of [
      ['socket', 'SocketMode=0660', 'SocketMode=0666'], ['socket', 'MaxConnections=1', 'MaxConnections=8'], ['socket', 'Accept=yes', 'Accept=no'],
      ['socket', 'ListenStream=/run/safework-executor-nginx/executor.sock', 'ListenStream=127.0.0.1:9000'], ['socket', 'SocketUser=root', 'SocketUser=safework-deploy'],
      ['servico', 'lancador-executor.sh --via-unidade', 'lancador-executor.sh --via-unidade --op ativar'], ['servico', 'User=root', 'User=safework-deploy'], ['servico', 'RuntimeMaxSec=110', 'RuntimeMaxSec=900'],
      ['servico', 'NoNewPrivileges=yes', 'NoNewPrivileges=no'], ['servico', 'StandardInput=socket', 'StandardInput=null'],
    ]) {
      const alterado = { ...t, [campo]: t[campo].replace(de, para) };
      assert.notEqual(alterado[campo], t[campo], `${campo}: ${de}`);
      assert.throws(() => IN.renderizarUnidadesExecutor(alterado, 'safework-deploy'), (e) => e.codigo === 'UNIDADES_INVALIDAS', `${campo}: ${para}`);
    }
    assert.throws(() => IN.renderizarUnidadesExecutor({ ...t, servico: `${t.servico}Environment=NODE_OPTIONS=--require=/tmp/x\n` }, 'safework-deploy'), (e) => e.codigo === 'UNIDADES_INVALIDAS');
  });
  test('não há sudoers do executor no repositório nem validador de sudoers', () => {
    assert.equal(fs.existsSync(path.join(RAIZ, 'deploy/hml/nginx/sudoers-executor.modelo')), false);
    assert.equal(IN.validarSudoers, undefined);
    assert.ok(!IN.arquivosDoPacote(RAIZ).some((f) => f.includes('/systemd/')), 'unidades fora do pacote fechado');
  });
});
