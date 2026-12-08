'use strict';
// P4 — consistência do layout do executor: o caminho que o sudoers concede e o cliente chama é o lançador do pacote
// fechado montado pelo gerarManifesto real, e o lançador aceita esse pacote.
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const IN = require(path.join(RAIZ, 'deploy/hml/nginx/instalacao-executor'));
const CL = require(path.join(RAIZ, 'deploy/hml/nginx/cliente-executor'));
const { CSP_HABILITADA } = require('./apoio-v3');

const textoLancador = fs.readFileSync(path.join(RAIZ, 'deploy/hml/nginx/lancador-executor.sh'), 'utf8');
const constante = (nome) => new RegExp(`^${nome}='([^']*)'$`, 'm').exec(textoLancador)[1];
const PACOTE = constante('PACOTE');
const manifesto = IN.gerarManifesto(RAIZ);
const entradas = manifesto.trimEnd().split('\n').map((l) => ({ sha: l.slice(0, 64), rel: l.slice(66) }));
const entradaDoLancador = entradas.find((e) => e.rel.endsWith('/lancador-executor.sh'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const base = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP || os.tmpdir()), 'p4l-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

describe('caminho do lançador: pacote, manifesto, sudoers e cliente', () => {
  test('LANCADOR_INSTALADO é o PACOTE do lançador mais a entrada do lançador no manifesto', () => {
    assert.ok(entradaDoLancador, 'lançador no manifesto');
    assert.equal(IN.LANCADOR_INSTALADO, path.posix.join(PACOTE, entradaDoLancador.rel));
    assert.equal(IN.LANCADOR_INSTALADO, '/opt/safework/executor-nginx/deploy/hml/nginx/lancador-executor.sh');
  });
  test('P6: a unidade do executor inicia exatamente esse caminho (ExecStart fixo) e o socket é o da configuração de apoio', () => {
    const r = IN.renderizarUnidadesExecutor({ socket: fs.readFileSync(path.join(RAIZ, IN.UNIDADE_SOCKET_MODELO), 'utf8'), servico: fs.readFileSync(path.join(RAIZ, IN.UNIDADE_SERVICO_MODELO), 'utf8') }, 'safework-deploy');
    assert.match(r.servico, new RegExp(`^ExecStart=${IN.LANCADOR_INSTALADO.replace(/[.]/g, '\\.')} --via-unidade$`, 'm'));
    assert.match(r.socket, new RegExp(`^ListenStream=${CSP_HABILITADA.executor.socket.replace(/[.]/g, '\\.')}$`, 'm'));
  });
  test('o cliente chama a ponte com o socket da configuração (sem sudo)', () => {
    const vistos = [];
    const c = CL.criarClienteExecutor(CSP_HABILITADA, {
      spawn: (bin, argv) => { vistos.push([bin, ...argv]); return { status: 0, signal: null, stdout: `${JSON.stringify({ ok: true, resultado: {} })}\n` }; },
      credenciais: () => ({ AccessKeyId: 'A', SecretAccessKey: 'B', SessionToken: 'C' }) });
    c.ativar({ id: '900-1' });
    assert.deepEqual(vistos[0].slice(0, 3), [process.execPath, CL.PONTE, CSP_HABILITADA.executor.socket]);
  });
});

describe('pacote montado pelo gerarManifesto real e conferido pelo lançador', () => {
  // Monta raiz/opt/executor-nginx com as 19 entradas do manifesto (mesmo layout de /opt/safework) e roda o lançador real
  // com as constantes apontadas para ela. Node e ferramentas de sistema que são links: cópias protegidas fora do pacote.
  function montar() {
    const d = fs.mkdtempSync(path.join(base, 'pkg-'));
    const raiz = path.join(d, 'opt'); const pkg = path.join(raiz, 'executor-nginx'); const arqManifesto = path.join(raiz, 'executor-nginx.sha256');
    for (const { rel } of entradas) {
      const destino = path.join(pkg, rel);
      fs.mkdirSync(path.dirname(destino), { recursive: true, mode: 0o755 });
      fs.copyFileSync(path.join(RAIZ, rel), destino); fs.chmodSync(destino, rel.endsWith('.sh') ? 0o755 : 0o644);
    }
    // Diretórios em 755 independentemente do umask.
    for (const e of fs.readdirSync(pkg, { withFileTypes: true, recursive: true })) if (e.isDirectory()) fs.chmodSync(path.join(e.parentPath, e.name), 0o755);
    for (const p of [raiz, pkg]) fs.chmodSync(p, 0o755);
    fs.writeFileSync(arqManifesto, manifesto, { mode: 0o644 });
    const ferramentas = path.join(d, 'ferramentas'); fs.mkdirSync(ferramentas, { mode: 0o755 }); fs.chmodSync(ferramentas, 0o755);
    const copiar = (nome, origem) => { const f = path.join(ferramentas, nome); fs.copyFileSync(fs.realpathSync(origem), f); fs.chmodSync(f, 0o755); return f; };
    const doSistema = (nome) => { const o = `/usr/bin/${nome}`; return fs.lstatSync(o).isSymbolicLink() ? copiar(nome, o) : o; };
    const node = copiar('node', process.execPath);
    let statBin; let sha256sumBin;
    if (process.platform === 'darwin') {
      statBin = path.join(ferramentas, 'stat'); sha256sumBin = path.join(ferramentas, 'sha256sum');
      fs.writeFileSync(statBin, '#!/bin/sh\n[ "$1" = -c ] && [ "$2" = "%u %a" ] || exit 2\nexec /usr/bin/stat -f "%u %Lp" "$3"\n', { mode: 0o755 });
      fs.writeFileSync(sha256sumBin, '#!/bin/sh\nexec /usr/bin/shasum -a 256 "$@"\n', { mode: 0o755 });
    } else { statBin = doSistema('stat'); sha256sumBin = doSistema('sha256sum'); }
    const uid = process.getuid();
    const instalado = path.join(pkg, path.posix.relative(PACOTE, IN.LANCADOR_INSTALADO));
    const texto = fs.readFileSync(instalado, 'utf8').replace(/# --- constantes ---[\s\S]*# --- fim das constantes ---/, [
      '# --- constantes ---', `RAIZ_CONFIAVEL='${raiz}'`, `PACOTE='${pkg}'`, `MANIFESTO='${arqManifesto}'`, "AUXILIAR='deploy/hml/nginx/executor-privilegiado.js'",
      `NODE='${node}'`, `ENV_BIN='${doSistema('env')}'`, `STAT='${statBin}'`, `SHA256SUM='${sha256sumBin}'`, `FIND='${doSistema('find')}'`,
      `UID_EXECUCAO='${uid}'`, `UIDS_SISTEMA='0 ${uid}'`, '# --- fim das constantes ---'].join('\n'));
    const ensaio = path.join(d, 'lancador-ensaio.sh'); fs.writeFileSync(ensaio, texto, { mode: 0o755 });
    const rodar = () => cp.spawnSync('/bin/sh', [ensaio, '--op', 'estado'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    return { pkg, instalado, rodar };
  }
  const saida = (r) => JSON.parse(r.stdout.trim());

  test('o caminho concedido pelo sudoers existe no pacote, é arquivo regular e tem o hash do manifesto', () => {
    const { instalado } = montar();
    assert.equal(entradas.length, 19);
    const st = fs.lstatSync(instalado);
    assert.ok(st.isFile() && !st.isSymbolicLink());
    assert.equal(sha(fs.readFileSync(instalado)), entradaDoLancador.sha);
  });
  test('o lançador aceita o pacote do manifesto e só então inicia o auxiliar real', () => {
    const r = montar().rodar();
    // Sem root, o auxiliar real recusa logo na entrada: a cadeia do lançador foi percorrida até o Node.
    if (process.getuid() !== 0) assert.deepEqual(saida(r), { ok: false, codigo: 'EXECUTOR_SEM_PRIVILEGIO' }, r.stdout + r.stderr);
    assert.equal(r.status, 1);
  });
  test('cópia do lançador fora do manifesto (raiz do pacote) continua recusada', () => {
    const p = montar();
    fs.copyFileSync(p.instalado, path.join(p.pkg, 'lancador-executor.sh')); fs.chmodSync(path.join(p.pkg, 'lancador-executor.sh'), 0o755);
    assert.deepEqual(saida(p.rodar()), { ok: false, codigo: 'PACOTE_DIVERGENTE' });
  });
});
