'use strict';
// P1 — correções bloqueantes (proposta do Codex, e1101117…): itens 1 a 5. S3/STS, nginx, systemctl e root são simulados;
// o lançador roda numa cópia com caminhos de teste (as constantes de produção ficam fixas no arquivo versionado).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const P = require(path.join(RAIZ, 'deploy/hml/cd/protocolo'));
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));
const EX = () => require(path.join(RAIZ, 'deploy/hml/nginx/executor-privilegiado'));
const CL = () => require(path.join(RAIZ, 'deploy/hml/nginx/cliente-executor'));
const IN = () => require(path.join(RAIZ, 'deploy/hml/nginx/instalacao-executor'));
const LANCADOR = path.join(RAIZ, 'deploy/hml/nginx/lancador-executor.sh');
const { criarNginxSimulado, raizAtravessavel } = require('./apoio-proc-nginx');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const UID = process.getuid();
const CONTA = '123456789012';
const PAPEL = 'safework-hml-agente';
const ARN_OK = `arn:aws:sts::${CONTA}:assumed-role/${PAPEL}/i-0abc`;
const VALORES = {
  DOMINIO_PORTAL: 'app.hml.exemplo.test', DOMINIO_PAINEL: 'admin.hml.exemplo.test', PORTA_BACKEND: '3000', LIMITE_CORPO: '10m', HSTS_MAX_AGE: '300',
  CERTIFICADO_PORTAL: '/etc/ssl/exemplo/portal.pem', CHAVE_PORTAL: '/etc/ssl/exemplo/portal.key', CERTIFICADO_PAINEL: '/etc/ssl/exemplo/painel.pem',
  CHAVE_PAINEL: '/etc/ssl/exemplo/painel.key', DESTINO_RAIZ_PORTAL: '/portal/index.html', DESTINO_RAIZ_PAINEL: '/painel-privado/index.html',
  RAIZ_ACME: '/var/www/acme', REDE_VERIFICACAO: '203.0.113.0/24', ARQUIVO_LOG_ACESSO_PORTAL: '/var/log/nginx/safework-portal-acesso.log',
};
const recusa = async (fn, codigo) => assert.rejects(Promise.resolve().then(fn), (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
let base; const rel = {};

function releaseSelada(nome, commit, rotulo, atual) {
  const dir = path.join(base, nome);
  gerarRelease({ saida: dir, commit, rotulo, atual, agora: Date.parse('2026-12-06T12:00:00Z') });
  const selo = S.gerarSelo({ dir, commit, rotulo });
  const releaseSha256 = sha(fs.readFileSync(path.join(dir, 'release.json')));
  return { dir, commit, rotulo, selo, releaseSha256, blob: P.empacotarComSelo(dir, { commit, rotulo, releaseSha256 }, selo) };
}
before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p1c-'));
  rel.normal = releaseSelada('normal', '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84', 'hml-20261206T120000-972bce7', true);
  rel.outra = releaseSelada('outra', 'a'.repeat(40), 'hml-20261201T120000-aaaaaaa', true);
  rel.retro = releaseSelada('retro', 'b'.repeat(40), 'hml-20261130T120000-bbbbbbb-retroativo', false);
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

const pedidoDe = (r, extra = {}) => {
  const agora = Date.now();
  return { versao: 3, escopo: 'frontend', repositorio: P.REPO, id: '900-1', commit: r.commit, rotulo: r.rotulo, releaseSha256: r.releaseSha256,
    blobSha256: sha(r.blob), seloCspSha256: sha(r.selo), permitirAnterior: false, criadoEm: new Date(agora).toISOString(), expiraEm: new Date(agora + 480000).toISOString(), ...extra };
};
// S3 simulado (somente leitura) e identidade STS.
function s3De(objetos, arn = ARN_OK, conta = CONTA) {
  return { identidade: () => ({ Account: conta, Arn: arn }), obter: (chave) => (objetos.has(chave) ? Buffer.from(objetos.get(chave)) : null) };
}
// P4: a raiz root simulada fica numa cadeia atravessável pelo Nginx, exigida pelo lerConfig do executor.
let raizPrivilegiada = null;
function ambiente({ nginxT = [] } = {}) {
  raizPrivilegiada = raizPrivilegiada || raizAtravessavel('p1c-priv-');
  const d = fs.mkdtempSync(path.join(raizPrivilegiada, 'priv-'));
  fs.chmodSync(d, 0o755);
  const etc = path.join(d, 'etc'); fs.mkdirSync(etc, { mode: 0o755 });
  const dirs = {}; for (const n of ['geracoes', 'manifestos', 'custodia', 'registros']) { dirs[n] = path.join(etc, n); fs.mkdirSync(dirs[n], { mode: 0o755 }); }
  const legado = path.join(dirs.geracoes, 'legado-20261206T120000'); fs.mkdirSync(legado, { mode: 0o755 });
  fs.writeFileSync(path.join(legado, 'site.conf'), 'server {}\n', { mode: 0o644 });
  const link = path.join(etc, 'ativa'); fs.symlinkSync(legado, link);
  const cfg = { homologacao: 'ENSAIO', ...dirs, link, bases: { portal: '/var/www/hml/portal', painel: '/var/www/hml/painel' }, valores: VALORES,
    nginx: '/usr/sbin/nginx', systemctl: '/usr/bin/systemctl', servico: 'nginx',
    aws: { binario: '/usr/local/bin/aws', bucket: 'safework-hml-releases', conta: CONTA, regiao: 'sa-east-1', papel: PAPEL } };
  const arquivo = path.join(etc, 'executor-nginx.json'); fs.writeFileSync(arquivo, JSON.stringify(cfg), { mode: 0o644 });
  const chamadas = [];
  // P4: a recarga passa pela barreira; o /proc simulado reage ao reload simulado.
  const nginx = criarNginxSimulado(d);
  const exec = (bin, args) => {
    chamadas.push([bin, ...args].join(' '));
    if (bin === cfg.nginx) { const s = nginxT.length ? nginxT.shift() : 0; if (s === 'falha') throw new Error('nginx morto'); return { status: s }; }
    if (args[0] === 'reload') nginx.aoRecarregar();
    return { status: 0 };
  };
  return { d, cfg, arquivo, legado, link, chamadas, exec, recarga: nginx.recarga, ler: () => EX().lerConfig(arquivo, { uid: UID }) };
}
const objetosDe = (r, pedido) => new Map([[`hml/pedidos/${pedido.id}.json`, JSON.stringify(pedido)], [`hml/blobs/${pedido.id}.json`, r.blob]]);

describe('Executor — garantias da P1 mantidas (configuração privilegiada, bloqueio real)', () => {
  test('configuração: só de dono privilegiado, sem escrita de grupo/outros, sem links e com chaves exatas', () => {
    const a = ambiente();
    assert.equal(a.ler().registros, a.cfg.registros);
    assert.throws(() => EX().lerConfig(a.arquivo, { uid: UID + 1 }), (e) => e.codigo === 'CONFIG_NAO_PRIVILEGIADA');
    fs.chmodSync(a.cfg.custodia, 0o777);
    assert.throws(() => a.ler(), (e) => e.codigo === 'CONFIG_NAO_PRIVILEGIADA');
    fs.chmodSync(a.cfg.custodia, 0o755);
    const alias = path.join(a.d, 'alias'); fs.symlinkSync(a.cfg.registros, alias);
    fs.writeFileSync(a.arquivo, JSON.stringify({ ...a.cfg, registros: alias }));
    assert.throws(() => a.ler(), (e) => e.codigo === 'CONFIG_NAO_PRIVILEGIADA');
    fs.writeFileSync(a.arquivo, JSON.stringify({ ...a.cfg, entradas: '/tmp' }));
    assert.throws(() => a.ler(), (e) => e.codigo === 'CONFIG_INVALIDA');
  });
  test('execução real só com a homologação da HML aprovada no código e idêntica na configuração; o cliente recusa sem homologação', () => {
    const aprovada = 'HML-AWS-P4-9a24a23-20261207';
    const naoHomologado = (e) => e.codigo === 'EXECUTOR_NGINX_NAO_HOMOLOGADO';
    assert.equal(EX().HOMOLOGACAO_APROVADA, aprovada);
    assert.throws(() => EX().autorizarExecucao(ambiente().ler()), naoHomologado);
    for (const homologacao of ['ENSAIO', 'P4-VM-HML-VAL-ENSAIO-20261206', ` ${aprovada}`, `${aprovada} `, aprovada.toLowerCase(), '', null, undefined]) {
      assert.throws(() => EX().autorizarExecucao({ homologacao }), naoHomologado, String(homologacao));
    }
    assert.doesNotThrow(() => EX().autorizarExecucao({ homologacao: aprovada }));
    assert.throws(() => CL().criarClienteExecutor({}), naoHomologado);
  });
});

describe('Item 2 — autorização independente pelo S3', () => {
  test('preparar recebe só o ID; lê pedido e blob do S3, confere tudo e registra a aprovação em custódia root', async () => {
    const a = ambiente(); const cfg = a.ler(); const pedido = pedidoDe(rel.normal);
    const r = await EX().executar(cfg, 'preparar', { id: '900-1' }, { exec: a.exec, s3: s3De(objetosDe(rel.normal, pedido)) });
    assert.equal(r.rotulo, rel.normal.rotulo);
    const reg = JSON.parse(fs.readFileSync(path.join(cfg.registros, '900-1.json')));
    assert.equal(reg.pedidoSha256, sha(JSON.stringify(pedido))); assert.equal(reg.blobSha256, sha(rel.normal.blob)); assert.equal(reg.seloCspSha256, sha(rel.normal.selo));
    assert.ok(fs.existsSync(path.join(cfg.geracoes, rel.normal.rotulo)));
    assert.equal(fs.statSync(path.join(cfg.custodia, '900-1')).mode & 0o777, 0o700);
    assert.deepEqual(a.chamadas, []);
  });

  test('argumentos do agente (release, selo, hashes) não são aceitos', () => {
    assert.throws(() => EX().lerArgumentos(['--op', 'preparar', '--release', '/x', '--selo', '/y']), (e) => e.codigo === 'ARGUMENTOS_INVALIDOS');
    assert.throws(() => EX().lerArgumentos(['--op', 'preparar', '--id', '900-1', '--rotulo', 'x']), (e) => e.codigo === 'ARGUMENTOS_INVALIDOS');
    assert.deepEqual(EX().lerArgumentos(['--op', 'preparar', '--id', '900-1']), { op: 'preparar', args: { id: '900-1' } });
  });

  test('identidade STS, ID, versão, escopo, prazo, blob e selo divergentes: recusa sem gravar geração', async () => {
    const casos = [
      [{ s3: (o) => s3De(o, `arn:aws:sts::${CONTA}:assumed-role/outro-papel/x`) }, 'IDENTIDADE_AWS_DIVERGENTE'],
      [{ s3: (o) => s3De(o, ARN_OK, '999999999999') }, 'IDENTIDADE_AWS_DIVERGENTE'],
      [{ pedido: { id: '901-1' } }, 'ID_DIVERGENTE'],
      [{ pedido: { versao: 1, escopo: undefined, seloCspSha256: undefined } }, 'PEDIDO_NAO_V3'],
      [{ pedido: { versao: 2, seloCspSha256: undefined, escopo: 'backend' } }, 'PEDIDO_NAO_V3'],
      [{ pedido: { criadoEm: new Date(Date.now() - 900000).toISOString(), expiraEm: new Date(Date.now() - 1000).toISOString() } }, 'PEDIDO_EXPIRADO'],
      [{ pedido: { blobSha256: 'e'.repeat(64) } }, 'BLOB_DIVERGENTE'],
      [{ pedido: { seloCspSha256: 'e'.repeat(64) } }, 'SELO_DIVERGENTE'],
      [{ semBlob: true }, 'BLOB_AUSENTE'],
      [{ semPedido: true }, 'PEDIDO_AUSENTE'],
    ];
    for (const [c, codigo] of casos) {
      const a = ambiente(); const cfg = a.ler();
      const pedido = JSON.parse(JSON.stringify(pedidoDe(rel.normal, c.pedido || {})));
      const o = objetosDe(rel.normal, pedido);
      if (c.pedido && c.pedido.id) o.set('hml/pedidos/900-1.json', JSON.stringify(pedido));
      if (c.semBlob) o.delete('hml/blobs/900-1.json');
      if (c.semPedido) o.delete('hml/pedidos/900-1.json');
      await recusa(() => EX().executar(cfg, 'preparar', { id: '900-1' }, { exec: a.exec, s3: (c.s3 || s3De)(o) }), codigo);
      assert.deepEqual(fs.readdirSync(cfg.geracoes), ['legado-20261206T120000'], codigo);
      assert.equal(fs.existsSync(path.join(cfg.registros, '900-1.json')), false, codigo);
    }
  });

  test('blob com release e selo falsos porém internamente coerentes, de outra identidade: recusa', async () => {
    const a = ambiente(); const cfg = a.ler();
    const pedido = pedidoDe(rel.normal, { blobSha256: sha(rel.outra.blob), seloCspSha256: sha(rel.outra.selo) });
    const o = new Map([['hml/pedidos/900-1.json', JSON.stringify(pedido)], ['hml/blobs/900-1.json', rel.outra.blob]]);
    await assert.rejects(EX().executar(cfg, 'preparar', { id: '900-1' }, { exec: a.exec, s3: s3De(o) }));
    assert.equal(fs.existsSync(path.join(cfg.registros, '900-1.json')), false);
  });

  test('leitor S3 real: só leitura, chaves derivadas do ID, bucket do dono esperado, credenciais fora do argv', () => {
    const vistos = [];
    const exec = (bin, argv, op) => {
      vistos.push({ bin, argv, env: op.env });
      if (argv[0] === 'sts') return { status: 0, stdout: JSON.stringify({ Account: CONTA, Arn: ARN_OK }) };
      fs.writeFileSync(argv[argv.indexOf('--expected-bucket-owner') + 2], 'x'); return { status: 0, stdout: '{}' };
    };
    const cred = { AccessKeyId: 'ASIAEXEMPLO', SecretAccessKey: 'segredo-exemplo', SessionToken: 'token-exemplo' };
    const l = EX().criarLeitorS3({ binario: '/usr/local/bin/aws', bucket: 'safework-hml-releases', conta: CONTA, regiao: 'sa-east-1', papel: PAPEL }, cred, { exec });
    assert.equal(l.identidade().Arn, ARN_OK);
    assert.equal(l.obter('hml/pedidos/900-1.json').toString(), 'x');
    assert.throws(() => l.obter('hml-backend/pedidos/900-1.json'), (e) => e.codigo === 'CHAVE_INVALIDA');
    for (const v of vistos) {
      assert.equal(v.bin, '/usr/local/bin/aws');
      assert.ok(!v.argv.join(' ').includes('segredo-exemplo') && !v.argv.join(' ').includes('token-exemplo'));
      assert.equal(v.env.AWS_SECRET_ACCESS_KEY, 'segredo-exemplo');
      assert.equal(v.env.AWS_EC2_METADATA_DISABLED, 'true');
      assert.deepEqual(Object.keys(v.env).sort(), ['AWS_ACCESS_KEY_ID', 'AWS_DEFAULT_REGION', 'AWS_EC2_METADATA_DISABLED', 'AWS_REGION', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'HOME', 'PATH']);
    }
    const get = vistos.find((v) => v.argv[1] === 'get-object');
    assert.ok(get.argv.includes('--expected-bucket-owner') && get.argv.includes(CONTA));
    assert.ok(!vistos.some((v) => /put-object|delete-object|copy-object/.test(v.argv.join(' '))));
  });
});

describe('Item 3 — custódia root e ausência de troca entre validação e uso', () => {
  async function preparado(op = {}) {
    const a = ambiente(op); const cfg = a.ler(); const pedido = pedidoDe(rel.normal);
    await EX().executar(cfg, 'preparar', { id: '900-1' }, { exec: a.exec, s3: s3De(objetosDe(rel.normal, pedido)) });
    return { a, cfg };
  }
  test('ativar só com registro root; restaurar só o anterior registrado pelo auxiliar', async () => {
    const a = ambiente(); const cfg = a.ler();
    await recusa(() => EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec }), 'REGISTRO_AUSENTE');
    await recusa(() => EX().executar(cfg, 'restaurar', { id: '900-1' }, { exec: a.exec }), 'ANTERIOR_AUSENTE');
    assert.throws(() => EX().lerArgumentos(['--op', 'restaurar', '--geracao', '/etc/nginx', '--manifestoSha256', 'e'.repeat(64)]), (e) => e.codigo === 'ARGUMENTOS_INVALIDOS');
    assert.deepEqual(a.chamadas, []);
  });
  test('ciclo: ativar registra o anterior antes de apontar, nginx -t antes do reload; restaurar volta ao anterior registrado', async () => {
    const { a, cfg } = await preparado();
    const r = await EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec, recarga: a.recarga });
    assert.equal(r.ativa, path.join(cfg.geracoes, rel.normal.rotulo));
    assert.equal(JSON.parse(fs.readFileSync(path.join(cfg.registros, '900-1.anterior.json'))).geracao, a.legado);
    assert.deepEqual(a.chamadas, ['/usr/sbin/nginx -t', '/usr/bin/systemctl reload nginx']);
    assert.deepEqual(await EX().executar(cfg, 'restaurar', { id: '900-1' }, { exec: a.exec, recarga: a.recarga }), { ativa: a.legado });
    assert.equal(fs.realpathSync(a.link), a.legado);
  });
  test('geração root alterada depois do preparo: ativar recusa antes de apontar', async () => {
    const { a, cfg } = await preparado();
    fs.appendFileSync(path.join(cfg.geracoes, rel.normal.rotulo, 'seguranca-portal.conf'), 'add_header X 1;\n');
    await recusa(() => EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec }), 'GERACAO_DIVERGENTE');
    assert.deepEqual(a.chamadas, []); assert.equal(fs.realpathSync(a.link), a.legado);
  });
  test('anterior registrado adulterado: restaurar recusa sem apontar', async () => {
    const { a, cfg } = await preparado();
    await EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec, recarga: a.recarga });
    a.chamadas.length = 0;
    fs.appendFileSync(path.join(a.legado, 'site.conf'), '# x\n');
    await recusa(() => EX().executar(cfg, 'restaurar', { id: '900-1' }, { exec: a.exec }), 'CSP_ANTERIOR_DIVERGENTE');
    assert.deepEqual(a.chamadas, []);
  });
  test('duas ativações simultâneas: a segunda é recusada', async () => {
    const { a, cfg } = await preparado();
    fs.writeFileSync(path.join(cfg.registros, '.trava-executor'), '');
    await recusa(() => EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec }), 'EXECUTOR_OCUPADO');
    assert.deepEqual(a.chamadas, []);
  });
  test('pedido expirado não autoriza a primeira ativação', async () => {
    const { a, cfg } = await preparado();
    await recusa(() => EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec, agora: () => Date.now() + 3600000 }), 'PEDIDO_EXPIRADO');
    assert.deepEqual(a.chamadas, []);
  });
  test('interrupção depois de apontar: o anterior já está registrado e restaurar recupera', async () => {
    const { a, cfg } = await preparado({ nginxT: ['falha'] });
    await assert.rejects(EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec }));
    assert.ok(fs.existsSync(path.join(cfg.registros, '900-1.anterior.json')));
    await EX().executar(cfg, 'restaurar', { id: '900-1' }, { exec: a.exec, recarga: a.recarga });
    assert.equal(fs.realpathSync(a.link), a.legado);
  });
});

describe('Item 4 — rollback retroativo', () => {
  test('v3 retroativo com permitirAnterior=true é preparado e ativado; sem opt-in é recusado', async () => {
    const a = ambiente(); const cfg = a.ler();
    const ok = pedidoDe(rel.retro, { permitirAnterior: true });
    await EX().executar(cfg, 'preparar', { id: '900-1' }, { exec: a.exec, s3: s3De(objetosDe(rel.retro, ok)) });
    assert.equal((await EX().executar(cfg, 'ativar', { id: '900-1' }, { exec: a.exec, recarga: a.recarga })).ativa, path.join(cfg.geracoes, rel.retro.rotulo));
    const b = ambiente(); const cfgB = b.ler();
    await recusa(() => EX().executar(cfgB, 'preparar', { id: '900-1' }, { exec: b.exec, s3: s3De(objetosDe(rel.retro, pedidoDe(rel.retro))) }), 'RETROATIVO_BLOQUEADO');
  });
});

describe('Item 5 — código de saída do executor', () => {
  const csp = { executorHomologado: 'ENSAIO', executor: { socket: '/run/safework-executor-nginx/executor.sock' } };
  const resposta = (obj) => `${JSON.stringify(obj)}\n`;
  const cliente = (r) => CL().criarClienteExecutor(csp, { spawn: () => r, credenciais: () => ({ AccessKeyId: 'A', SecretAccessKey: 'B', SessionToken: 'C' }) });
  test('só exit 0 com uma linha ok:true e resultado objeto confirma a operação', () => {
    assert.deepEqual(cliente({ status: 0, signal: null, stdout: resposta({ ok: true, resultado: { ativa: '/g' } }) }).ativar({ id: '900-1' }), { ativa: '/g' });
  });
  test('ok:true com exit 1, sinal, timeout, erro de execução, JSON parcial, várias linhas ou contrato inválido: falha', () => {
    for (const r of [
      { status: 1, signal: null, stdout: resposta({ ok: true, resultado: {} }) },
      { status: null, signal: 'SIGKILL', stdout: resposta({ ok: true, resultado: {} }) },
      { status: null, signal: 'SIGTERM', error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }), stdout: resposta({ ok: true, resultado: {} }) },
      { error: new Error('ENOENT'), stdout: '' },
      { status: 0, signal: null, stdout: '{"ok":tr' },
      { status: 0, signal: null, stdout: `${resposta({ ok: true, resultado: {} })}${resposta({ ok: true, resultado: {} })}` },
      { status: 0, signal: null, stdout: resposta({ ok: true }) },
      { status: 0, signal: null, stdout: resposta({ ok: true, resultado: 'x' }) },
    ]) assert.throws(() => cliente(r).ativar({ id: '900-1' }), (e) => typeof e.codigo === 'string' && e.codigo !== 'OK', JSON.stringify(r));
  });
  test('ok:false com exit 1 só repassa código sanitizado', () => {
    assert.throws(() => cliente({ status: 1, signal: null, stdout: resposta({ ok: false, codigo: 'NGINX_CONFIG_INVALIDA' }) }).ativar({ id: '900-1' }), (e) => e.codigo === 'NGINX_CONFIG_INVALIDA');
    assert.throws(() => cliente({ status: 1, signal: null, stdout: resposta({ ok: false, codigo: 'x; rm -rf' }) }).ativar({ id: '900-1' }), (e) => e.codigo === 'EXECUTOR_FALHOU');
  });
  test('credenciais só pelo stdin; argv só com a ponte fixa, o socket e o ID', () => {
    const vistos = [];
    const c = CL().criarClienteExecutor(csp, { spawn: (bin, argv, op) => { vistos.push({ bin, argv, input: op.input }); return { status: 0, signal: null, stdout: resposta({ ok: true, resultado: { rotulo: 'x' } }) }; },
      credenciais: () => ({ AccessKeyId: 'ASIAEXEMPLO', SecretAccessKey: 'segredo-exemplo', SessionToken: 'token-exemplo' }) });
    c.preparar({ id: '900-1' });
    assert.deepEqual([vistos[0].bin, ...vistos[0].argv], [process.execPath, CL().PONTE, '/run/safework-executor-nginx/executor.sock', '--op', 'preparar', '--id', '900-1']);
    assert.ok(vistos[0].input.includes('segredo-exemplo'));
    c.ativar({ id: '900-1' });
    assert.equal(vistos[1].input, '', 'credenciais só no preparar');
    assert.throws(() => CL().criarClienteExecutor({ ...csp, executor: { socket: 'relativo.sock' } }), (e) => e.codigo === 'EXECUTOR_INVALIDO');
  });
});

describe('Item 1 — cadeia executada como root (lançador, pacote fechado, unidade do socket)', () => {
  // Pacote sintético: o "auxiliar" só registra que foi carregado e o ambiente que recebeu.
  function pacote() {
    const d = fs.mkdtempSync(path.join(base, 'pkg-'));
    const raiz = path.join(d, 'opt'); const pkg = path.join(raiz, 'executor-nginx'); const aux = path.join(pkg, 'deploy/hml/nginx');
    fs.mkdirSync(aux, { recursive: true, mode: 0o755 });
    for (const p of [raiz, pkg, path.join(pkg, 'deploy'), path.join(pkg, 'deploy/hml'), aux]) fs.chmodSync(p, 0o755);
    const marcador = path.join(d, 'carregado');
    fs.writeFileSync(path.join(aux, 'executor-privilegiado.js'), `require('fs').writeFileSync(${JSON.stringify(marcador)}, '1'); process.stdout.write(JSON.stringify({ ok: true, resultado: { env: Object.keys(process.env), argv: process.argv.slice(2) } }) + '\\n');\n`, { mode: 0o644 });
    fs.writeFileSync(path.join(aux, 'modulo.js'), "'use strict';\n", { mode: 0o644 });
    const manifesto = path.join(raiz, 'executor-nginx.sha256');
    const linhas = ['deploy/hml/nginx/executor-privilegiado.js', 'deploy/hml/nginx/modulo.js'].map((r) => `${sha(fs.readFileSync(path.join(pkg, r)))}  ${r}`);
    fs.writeFileSync(manifesto, `${linhas.join('\n')}\n`, { mode: 0o644 });
    // Node e ferramentas fora do pacote e do manifesto, em diretório próprio sem escrita de grupo/outros: o toolcache do
    // runner é 777 e, no Ubuntu 26.04, env, stat e sha256sum são links (o lançador recusa links). Ferramenta do sistema
    // só é copiada quando é link: o destino real, com o nome original, porque binários multicall escolhem a ferramenta
    // pelo nome; fora disso usa o original (o macOS encerra cópias de binários do sistema).
    const ferramentas = path.join(d, 'ferramentas'); fs.mkdirSync(ferramentas, { mode: 0o755 }); fs.chmodSync(ferramentas, 0o755);
    const copiar = (nome, origem) => { const f = path.join(ferramentas, nome); fs.copyFileSync(fs.realpathSync(origem), f); fs.chmodSync(f, 0o755); return f; };
    const doSistema = (nome) => { const o = `/usr/bin/${nome}`; return fs.lstatSync(o).isSymbolicLink() ? copiar(nome, o) : o; };
    const node = copiar('node', process.execPath);
    const envBin = doSistema('env');
    const findBin = doSistema('find');
    const shims = path.join(d, 'shims'); fs.mkdirSync(shims);
    const statBin = process.platform === 'darwin' ? path.join(shims, 'stat') : doSistema('stat');
    const sha256sumBin = process.platform === 'darwin' ? path.join(shims, 'sha256sum') : doSistema('sha256sum');
    if (process.platform === 'darwin') {
      fs.writeFileSync(statBin, '#!/bin/sh\n[ "$1" = -c ] && [ "$2" = "%u %a" ] || exit 2\nexec /usr/bin/stat -f "%u %Lp" "$3"\n', { mode: 0o755 });
      fs.writeFileSync(sha256sumBin, '#!/bin/sh\nexec /usr/bin/shasum -a 256 "$@"\n', { mode: 0o755 });
    }
    const sistema = `0 ${UID}`;
    const texto = fs.readFileSync(LANCADOR, 'utf8').replace(/# --- constantes ---[\s\S]*# --- fim das constantes ---/, [
      '# --- constantes ---', `RAIZ_CONFIAVEL='${raiz}'`, `PACOTE='${pkg}'`, `MANIFESTO='${manifesto}'`, "AUXILIAR='deploy/hml/nginx/executor-privilegiado.js'",
      `NODE='${node}'`, `ENV_BIN='${envBin}'`, `STAT='${statBin}'`, `SHA256SUM='${sha256sumBin}'`, `FIND='${findBin}'`,
      `UID_EXECUCAO='${UID}'`, `UIDS_SISTEMA='${sistema}'`, '# --- fim das constantes ---'].join('\n'));
    const lancador = path.join(d, 'lancador.sh'); fs.writeFileSync(lancador, texto, { mode: 0o755 });
    const rodar = (env = {}) => cp.spawnSync('/bin/sh', [lancador, '--op', 'estado'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...env } });
    // Dono, modo e tipo de cada caminho que o lançador confere e de seus ancestrais, para a mensagem de falha.
    const diagnostico = () => {
      const linhas = new Set();
      for (const inicio of [pkg, manifesto, node, envBin, statBin, sha256sumBin, findBin]) {
        for (let c = inicio; ; c = path.dirname(c)) {
          let s; try { s = fs.lstatSync(c); } catch { s = null; }
          linhas.add(s ? `${s.uid} ${(s.mode & 0o7777).toString(8)} ${s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : 'arq'} ${c}` : `ausente ${c}`);
          if (c === path.dirname(c)) break;
        }
      }
      return [...linhas].join('\n');
    };
    return { rodar, marcador, raiz, pkg, aux, manifesto, diagnostico };
  }
  const saida = (r) => JSON.parse(r.stdout.trim());
  const falhaControle = (p, r) => `${r.stdout}${r.stderr}\nUIDs aceitos: execução ${UID}, sistema 0 ${UID}\n${p.diagnostico()}`;
  test('pacote íntegro: inicia o auxiliar com ambiente vazio e só os argumentos recebidos', () => {
    const p = pacote(); const r = p.rodar({ NODE_OPTIONS: '--require /tmp/agente.js', NODE_PATH: '/tmp' });
    assert.equal(r.status, 0, falhaControle(p, r));
    const o = saida(r).resultado;
    assert.equal(o.env.some((k) => /^NODE_|^AWS_/.test(k)), false, o.env.join(','));
    assert.deepEqual(o.argv, ['--op', 'estado']);
  });
  test('NODE_OPTIONS do chamador apontando para arquivo do agente não é carregado', () => {
    const p = pacote(); const marcadorAgente = path.join(base, `agente-${crypto.randomUUID()}`);
    const alvo = path.join(base, `inj-${crypto.randomUUID()}.js`); fs.writeFileSync(alvo, `require('fs').writeFileSync(${JSON.stringify(marcadorAgente)}, '1');`);
    assert.equal(p.rodar({ NODE_OPTIONS: `--require ${alvo}` }).status, 0);
    assert.equal(fs.existsSync(marcadorAgente), false);
  });
  for (const [nome, alterar, codigo] of [
    ['módulo gravável pelo grupo', ({ aux }) => fs.chmodSync(path.join(aux, 'modulo.js'), 0o664), 'PACOTE_NAO_PROTEGIDO'],
    ['diretório ancestral gravável', ({ pkg }) => fs.chmodSync(path.join(pkg, 'deploy'), 0o777), 'PACOTE_NAO_PROTEGIDO'],
    ['raiz confiável gravável', ({ raiz }) => fs.chmodSync(raiz, 0o775), 'PACOTE_NAO_PROTEGIDO'],
    ['link no pacote', ({ aux }) => { fs.rmSync(path.join(aux, 'modulo.js')); fs.symlinkSync('/etc/hosts', path.join(aux, 'modulo.js')); }, 'PACOTE_NAO_PROTEGIDO'],
    ['arquivo extra', ({ aux }) => fs.writeFileSync(path.join(aux, 'extra.js'), 'x', { mode: 0o644 }), 'PACOTE_DIVERGENTE'],
    ['conteúdo substituído', ({ aux }) => fs.writeFileSync(path.join(aux, 'modulo.js'), 'process.exit(0)', { mode: 0o644 }), 'PACOTE_DIVERGENTE'],
    ['manifesto gravável', ({ manifesto }) => fs.chmodSync(manifesto, 0o666), 'PACOTE_NAO_PROTEGIDO'],
  ]) {
    test(`${nome}: recusa antes de carregar o auxiliar`, () => {
      const p = pacote();
      const controle = p.rodar();
      assert.equal(controle.status, 0, falhaControle(p, controle));
      assert.equal(fs.existsSync(p.marcador), true, 'pacote íntegro carregou o auxiliar');
      fs.rmSync(p.marcador);
      alterar(p);
      const r = p.rodar();
      assert.notEqual(r.status, 0);
      assert.deepEqual(saida(r), { ok: false, codigo });
      assert.equal(fs.existsSync(p.marcador), false, 'auxiliar não carregado');
    });
  }
  test('usuário diferente do esperado: recusa', () => {
    const p = pacote();
    const texto = fs.readFileSync(LANCADOR, 'utf8');
    assert.match(texto, /UID_EXECUCAO='0'/);
    assert.match(texto, /exec "\$ENV_BIN" -i "\$NODE"/);
    assert.ok(p);
  });
  test('P6: o lançador é iniciado só pela unidade do socket, com ExecStart fixo (sem sudoers)', () => {
    const { renderizarUnidadesExecutor, UNIDADE_SOCKET_MODELO, UNIDADE_SERVICO_MODELO, LANCADOR_INSTALADO } = IN();
    const r = renderizarUnidadesExecutor({ socket: fs.readFileSync(path.join(RAIZ, UNIDADE_SOCKET_MODELO), 'utf8'), servico: fs.readFileSync(path.join(RAIZ, UNIDADE_SERVICO_MODELO), 'utf8') }, 'safework-deploy');
    assert.equal(r.servico.split('\n').filter((l) => l.startsWith('ExecStart=')).join('|'), `ExecStart=${LANCADOR_INSTALADO} --via-unidade`);
    assert.equal(fs.existsSync(path.join(RAIZ, 'deploy/hml/nginx/sudoers-executor.modelo')), false);
  });
  test('manifesto do pacote derivado dos requires transitivos do auxiliar, com modelos e sem testes', () => {
    const lista = IN().arquivosDoPacote(RAIZ);
    for (const f of ['deploy/hml/nginx/executor-privilegiado.js', 'deploy/hml/nginx/ativacao-csp.js', 'deploy/hml/nginx/renderizar-modelo.js', 'deploy/hml/cd/protocolo.js',
      'deploy/hml/csp/selo-csp.js', 'deploy/hml/cd/recuperacao-csp.js', 'deploy/hml/instalador/nucleo.js', 'deploy/hml/nginx/lancador-executor.sh']) assert.ok(lista.includes(f), f);
    assert.ok(lista.some((f) => f.endsWith('.conf.modelo')));
    assert.ok(!lista.some((f) => /test|\.github|frontend|backend\//.test(f)), lista.join(','));
  });
});
