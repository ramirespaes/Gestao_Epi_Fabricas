'use strict';

/**
 * P6 — ponte do agente (sem privilégio) até o executor do Nginx pelo socket local da unidade safework-executor-nginx.
 * Uso: node ponte-executor.js <socket> --op <operação> [--chave valor]...; a credencial temporária (só no preparar)
 * chega pelo stdin e segue como segunda linha do pedido, nunca em argv. Envia o pedido, fecha a escrita e aceita uma
 * única linha de resposta, com tamanho e prazo limitados. Saída: 0 com ok:true; 1 com ok:false e código sanitizado;
 * 3 sem resposta válida (o executor pode ter agido: o cliente trata como sem resposta); 2 entrada da própria ponte inválida.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const LIMITE_RESPOSTA = 64 * 1024;
// Abaixo do TEMPO_CLIENTE_MS (120 s) do cliente e acima do RuntimeMaxSec (110 s) mais o TimeoutStopSec (5 s) da instância.
const PRAZO_RESPOSTA_MS = 117000;
const CODIGO = /^[A-Z][A-Z0-9_]{0,63}$/;

function classificar(texto) {
  if (!texto.endsWith('\n') || texto.indexOf('\n') !== texto.length - 1) return 3;
  let r;
  try { r = JSON.parse(texto); } catch { return 3; }
  if (r && r.ok === true && r.resultado && typeof r.resultado === 'object' && !Array.isArray(r.resultado)) return 0;
  if (r && r.ok === false && CODIGO.test(r.codigo || '')) return 1;
  return 3;
}

function ponte(socket, argv, credencial, { prazoMs = PRAZO_RESPOSTA_MS, limite = LIMITE_RESPOSTA } = {}) {
  const valido = typeof socket === 'string' && path.isAbsolute(socket) && path.normalize(socket) === socket
    && Array.isArray(argv) && argv.every((a) => typeof a === 'string') && typeof credencial === 'string' && !/[\r\n]/.test(credencial);
  if (!valido) return Promise.resolve({ codigo: 2, texto: '' });
  const pedido = `${JSON.stringify(argv)}\n${credencial ? `${credencial}\n` : ''}`;
  return new Promise((resolve) => {
    const partes = []; let total = 0; let excedeu = false; let fim = false;
    const conexao = net.createConnection(socket);
    const concluir = () => {
      if (fim) return;
      fim = true; clearTimeout(prazo); conexao.destroy();
      const texto = Buffer.concat(partes).toString('utf8');
      const codigo = excedeu ? 3 : classificar(texto);
      resolve({ codigo, texto: codigo === 3 ? '' : texto });
    };
    const prazo = setTimeout(() => { excedeu = true; concluir(); }, prazoMs);
    conexao.on('connect', () => conexao.end(pedido));
    conexao.on('data', (b) => { total += b.length; if (total > limite) { excedeu = true; concluir(); } else partes.push(b); });
    // Erro de escrita (o executor respondeu e fechou antes de ler tudo) não descarta uma resposta já recebida.
    conexao.on('error', () => {});
    conexao.on('close', concluir);
  });
}

async function principal(args, { lerEntrada = () => fs.readFileSync(0, 'utf8'), saida = process.stdout } = {}) {
  const [socket, ...argv] = args;
  let credencial = '';
  try { credencial = lerEntrada(); } catch { credencial = ''; }
  const { codigo, texto } = await ponte(socket, argv, credencial);
  if (texto) saida.write(texto);
  return codigo;
}

if (require.main === module) principal(process.argv.slice(2)).then((codigo) => { process.exitCode = codigo; }, () => { process.exitCode = 3; });

module.exports = { ponte, principal, classificar, LIMITE_RESPOSTA, PRAZO_RESPOSTA_MS };
