'use strict';
// Apoio da barreira de recarga (P4): /proc simulado de um Nginx (master, workers e sockets de escuta) que reage ao
// `systemctl reload` simulado, com relógio virtual e leitor de /proc com ganchos (desaparecimento e reuso de PID durante a
// leitura). Não é arquivo de teste (o padrão da suíte é *.test.js).
const fs = require('node:fs');
const path = require('node:path');

const MASTER = 100;
const ESCUTA = ['7001', '7002'];

// modos (um por recarga, o último se repete): normal | recusada | atrasada | tardia | sem-escuta | antigo-mantem |
// master-trocado | reuso-pid | proc-ilegivel | sockets-alterados
function criarNginxSimulado(base, { modos = ['normal'], atraso = 3, workers = 2, longa = false } = {}) {
  let modo = modos[0];
  const raiz = fs.mkdtempSync(path.join(base, 'proc-'));
  fs.mkdirSync(path.join(raiz, 'net'));
  let tempo = 0; let proximoPid = 200; let proximoInicio = 9000; const pendentes = []; const tardias = []; const recargas = [];
  let escuta = [...ESCUTA];
  const negados = [];
  const tabela = () => {
    const linhas = escuta.map((i, n) => `   ${n}: 00000000:01BB 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 ${i} 1 0000000000000000`);
    fs.writeFileSync(path.join(raiz, 'net/tcp'), `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n${linhas.join('\n')}\n`);
    fs.writeFileSync(path.join(raiz, 'net/tcp6'), '  sl  local_address remote_address st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n');
  };
  const processo = (pid, ppid, inicio, inodes) => {
    const d = path.join(raiz, String(pid));
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(path.join(d, 'fd'), { recursive: true });
    fs.writeFileSync(path.join(d, 'stat'), `${pid} (nginx) S ${ppid} 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${inicio} 0 0\n`);
    inodes.forEach((i, n) => fs.symlinkSync(`socket:[${i}]`, path.join(d, 'fd', String(n + 6))));
  };
  const inicioDe = (pid) => fs.readFileSync(path.join(raiz, String(pid), 'stat'), 'utf8').split(' ')[21];
  const sair = (pid) => fs.rmSync(path.join(raiz, String(pid)), { recursive: true, force: true });
  tabela();
  processo(MASTER, 1, '5000', escuta);
  const ativos = [];
  for (let i = 0; i < workers; i++) { const pid = 101 + i; processo(pid, MASTER, `${5001 + i}`, escuta); ativos.push(pid); }

  // Workers novos com escuta (ou sem, no modo sem-escuta); anteriores perdem a escuta e ficam só com uma conexão aberta
  // (conexão longa) ou terminam. reuso-pid: o primeiro novo reutiliza o PID de um anterior que terminou.
  function transicao(m) {
    if (m === 'sockets-alterados') { escuta = ['7001', '7003']; tabela(); processo(MASTER, 1, '5000', escuta); }
    const anteriores = ativos.splice(0);
    anteriores.forEach((pid, n) => {
      if (m === 'antigo-mantem' && n === 0) return;
      if (longa || n > 0) processo(pid, MASTER, inicioDe(pid), ['8100']);
      else sair(pid);
    });
    for (let i = 0; i < workers; i++) {
      const pid = m === 'reuso-pid' && i === 0 ? anteriores[0] : proximoPid++;
      if (m === 'reuso-pid' && i === 0) sair(pid);
      processo(pid, MASTER, `${proximoInicio++}`, m === 'sem-escuta' ? ['8200'] : escuta);
      ativos.push(pid);
    }
  }
  function aoRecarregar() {
    modo = modos[Math.min(recargas.length, modos.length - 1)];
    recargas.push(tempo);
    const m = modo;
    if (m === 'recusada') return;
    if (m === 'tardia') { tardias.push(() => transicao('normal')); return; }
    if (m === 'master-trocado') { pendentes.push(() => processo(MASTER, 1, '6000', escuta)); return; }
    if (m === 'proc-ilegivel') { pendentes.push(() => { fs.rmSync(path.join(raiz, 'net'), { recursive: true, force: true }); }); return; }
    const passos = m === 'atrasada' ? atraso : 1;
    for (let i = 1; i < passos; i++) pendentes.push(() => {});
    pendentes.push(() => transicao(m));
  }
  // Leitor de /proc com ganchos de uso único antes de ler os descritores de um PID.
  const ganchos = new Map();
  const leitor = {
    readFileSync: (...a) => fs.readFileSync(...a),
    readlinkSync: (...a) => fs.readlinkSync(...a),
    readdirSync: (p, ...a) => {
      const m = /\/(\d+)\/fd$/.exec(String(p));
      if (m && ganchos.has(Number(m[1]))) { const g = ganchos.get(Number(m[1])); ganchos.delete(Number(m[1])); g(); }
      return fs.readdirSync(p, ...a);
    },
  };
  const negar = (rel) => { const p = path.join(raiz, rel); fs.chmodSync(p, 0o000); negados.push(p); };
  const liberar = () => { for (const p of negados.splice(0)) { try { fs.chmodSync(p, fs.statSync(p).isDirectory() ? 0o755 : 0o644); } catch { /* removido */ } } };
  const recarga = {
    procRaiz: raiz,
    mainPid: () => MASTER,
    relogio: () => tempo,
    esperar: async (ms) => { tempo += ms; const p = pendentes.shift(); if (p) p(); },
    leitor,
  };
  return {
    raiz, recarga, aoRecarregar, recargas, tempo: () => tempo, avancar: (ms) => { tempo += ms; }, sair, processo, inicioDe, MASTER, ESCUTA, ativos,
    aplicarTardias: () => { for (const t of tardias.splice(0)) t(); },
    aoLerDescritores: (pid, fn) => ganchos.set(pid, fn), negar, liberar,
  };
}

// Raiz de fixture que o worker do Nginx consegue atravessar até a raiz (/tmp e ancestrais com x para todos), como a
// instalação real; o temporário do usuário (0700 no macOS, mkdtemp 0700) não serve. Removida ao fim do processo.
const raizes = [];
function raizAtravessavel(prefixo) {
  const r = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), prefixo));
  fs.chmodSync(r, 0o755);
  if (raizes.length === 0) process.on('exit', () => { for (const d of raizes) fs.rmSync(d, { recursive: true, force: true }); });
  raizes.push(r);
  return r;
}

module.exports = { criarNginxSimulado, raizAtravessavel };
