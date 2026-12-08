'use strict';
// P4 — barreira de confirmação da recarga do Nginx no executor privilegiado real (executar), com /proc, master e relógio
// simulados (apoio-proc-nginx). A recarga só é confirmada com o mesmo master (PID + início), um worker novo com todos os
// sockets de escuta e nenhum worker anterior em escuta; qualquer falta de evidência é NGINX_RECARGA_NAO_CONFIRMADA.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const EX = require(path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado'));
const { verificarPublicacao } = require(path.join(RAIZ, 'deploy/hml/verificacao/verificar-publicacao'));
const apoio = require('./apoio-executor-p4');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const recusa = async (p, codigo) => assert.rejects(p, (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
let base;
before(() => { base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p4b-')); });
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

// Executor real com raiz simulada, geração preparada pelo próprio `preparar` e o /proc simulado (apoio-executor-p4).
const preparado = (opcoesNginx = {}) => apoio.preparado(base, opcoesNginx);
const recargas = (a) => a.recargas();

describe('barreira — confirmação da transição', () => {
  test('reload bem-sucedido: confirmado quando o worker novo assume a escuta e os anteriores a perdem', async () => {
    const a = await preparado();
    assert.deepEqual(await a.ativar(), { anterior: a.legado, ativa: a.nova });
    assert.equal(a.nginx.tempo(), 50, 'uma sondagem antes da transição e a confirmação depois dela');
    assert.deepEqual(a.chamadas, ['/usr/sbin/nginx -t', '/usr/bin/systemctl reload nginx']);
  });

  test('transição atrasada: espera, pelo relógio monotônico, até a troca efetiva', async () => {
    const a = await preparado({ modos: ['atrasada'], atraso: 8 });
    await a.ativar();
    assert.equal(a.nginx.tempo(), 400);
  });

  test('worker antigo com conexão longa: não é esperado nem encerrado; basta não estar mais em escuta', async () => {
    const a = await preparado({ longa: true });
    await a.ativar();
    for (const pid of [101, 102]) assert.ok(fs.existsSync(path.join(a.nginx.raiz, String(pid))), `worker antigo ${pid} segue vivo`);
  });

  test('reutilização de PID: o worker novo com PID de um anterior (outro início) conta como novo', async () => {
    const a = await preparado({ modos: ['reuso-pid'] });
    await a.ativar();
    assert.equal(a.ativa(), a.nova);
  });
});

describe('barreira — falha fechada (NGINX_RECARGA_NAO_CONFIRMADA)', () => {
  // A restauração usa a mesma barreira e propaga o código: cada modo é exercitado na recarga da restauração.
  const restaurarCom = async (modo) => { const a = await preparado({ modos: ['normal', modo] }); await a.ativar(); return a; };

  test('reload recusado pelo master (anteriores seguem em escuta, nenhum novo): expira em 30 s', async () => {
    const a = await restaurarCom('recusada');
    const t0 = a.nginx.tempo();
    await recusa(a.restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA');
    assert.equal(a.nginx.tempo() - t0, 30000, 'prazo de 30 s em passos de 50 ms, sem estender');
  });

  test('worker novo sem socket de escuta', async () => { await recusa((await restaurarCom('sem-escuta')).restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA'); });

  test('worker anterior mantendo socket de escuta', async () => { await recusa((await restaurarCom('antigo-mantem')).restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA'); });

  test('master trocado (mesmo PID, outro início): recusa na primeira evidência', async () => {
    const a = await restaurarCom('master-trocado');
    const t0 = a.nginx.tempo();
    await recusa(a.restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA');
    assert.equal(a.nginx.tempo() - t0, 50);
  });

  test('leitura de /proc inconsistente durante a recarga: recusa sem esperar o prazo', async () => {
    const a = await restaurarCom('proc-ilegivel');
    const t0 = a.nginx.tempo();
    await recusa(a.restaurar(), 'NGINX_RECARGA_NAO_CONFIRMADA');
    assert.equal(a.nginx.tempo() - t0, 50);
  });

  test('sem evidência antes da recarga: recusa sem recarregar', async () => {
    const a = await preparado();
    fs.rmSync(path.join(a.nginx.raiz, String(a.nginx.MASTER)), { recursive: true, force: true });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(recargas(a), 0, 'nenhum reload sem evidência prévia');
  });
});

describe('barreira — ativação, rollback e recuperação', () => {
  test('reload comprovadamente não executado (falha do spawn): rollback confirmado pela mesma barreira, NGINX_RECARGA_FALHOU com a anterior ativa', async () => {
    let n = 0;
    const a = await apoio.preparado(base, {}, { comando: (bin, args) => (args[0] === 'reload' && n++ === 0 ? apoio.NAO_EXECUTADO : null) });
    await recusa(a.ativar(), 'NGINX_RECARGA_FALHOU');
    assert.equal(a.ativa(), a.legado);
    assert.equal(recargas(a), 2);
  });

  test('B1: reload sinalizado sem confirmação (master recusa): nenhum segundo reload, apontamento de volta ao anterior e NGINX_ESTADO_INCERTO', async () => {
    const a = await preparado({ modos: ['recusada', 'normal'] });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.ativa(), a.legado);
    assert.equal(recargas(a), 1, 'um efeito tardio da primeira recarga ainda é possível; não se recarrega de novo');
  });

  test('nenhum worker em escuta depois de uma recarga: o rollback não tem evidência e resulta em NGINX_ESTADO_INCERTO', async () => {
    const a = await preparado({ modos: ['sem-escuta', 'normal'] });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(recargas(a), 1, 'sem evidência prévia, o rollback não recarrega');
  });

  test('ativação e rollback não confirmados: NGINX_ESTADO_INCERTO (nunca sucesso)', async () => {
    const a = await preparado({ modos: ['recusada'] });
    await recusa(a.ativar(), 'NGINX_ESTADO_INCERTO');
    assert.equal(recargas(a), 1);
  });

  test('restauração (recuperação CSP-04) confirmada pela barreira volta ao anterior registrado', async () => {
    const a = await preparado();
    await a.ativar();
    assert.deepEqual(await a.restaurar(), { ativa: a.legado });
    assert.equal(recargas(a), 2);
  });

  test('barreira confirmada não substitui a verificação HTTP: CSP divergente continua reprovando', async () => {
    const a = await preparado();
    await a.ativar();
    const corpo = '<p>oi</p>';
    const s = http.createServer((q, r) => {
      const h = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' };
      if (q.url === '/versao.json') { r.writeHead(200, h); return r.end(JSON.stringify(VERSAO)); }
      if (q.url === '/index.html') { r.writeHead(200, { ...h, 'Content-Security-Policy': "default-src 'self'" }); return r.end(corpo); }
      r.writeHead(404, h); return r.end('nao');
    });
    await new Promise((ok) => { s.listen(0, '127.0.0.1', ok); });
    try {
      const v = await verificarPublicacao({ baseUrl: `http://127.0.0.1:${s.address().port}`, tipo: 'estatico', versaoEsperada: VERSAO, manifesto: { 'index.html': sha(corpo) } });
      assert.equal(v.ok, false);
      assert.deepEqual(v.verificacoes.filter((x) => !x.ok).map((x) => x.nome), ['CABECALHOS']);
    } finally { s.closeAllConnections(); await new Promise((ok) => { s.close(ok); }); }
  });
});
const VERSAO = { componente: 'portal', rotulo: 'hml-20261107T120000-aaaaaaa', commit: 'a'.repeat(40), manifestoSha256: 'e'.repeat(64) };

describe('barreira — não pode ser desativada na execução real', () => {
  test('sem fontes injetadas, executar usa as fontes reais e falha fechado fora de um Nginx comprovado', async () => {
    const a = await preparado();
    await recusa(EX.executar(a.cfg, 'ativar', { id: '900-1' }, { exec: a.exec }), 'NGINX_ESTADO_INCERTO');
    assert.equal(a.ativa(), a.legado);
  });

  test('principal (lançador) não repassa fontes de evidência ao executar', () => {
    assert.match(EX.principal.toString(), /executar\(cfg, op, args, \{ s3 \}\)/);
    assert.doesNotMatch(EX.principal.toString(), /recarga/);
  });
});
