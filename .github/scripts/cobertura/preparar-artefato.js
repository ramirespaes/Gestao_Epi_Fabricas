'use strict';

// Prepara um diretório de relatórios de cobertura para virar artefato do CI: exige ao menos um LCOV e um TAP não vazios,
// confere que todo SF do LCOV é relativo, sem "..", e existe em <base>, recusa conteúdo com padrão de credencial e grava
// SHA256SUMS. Uso: node preparar-artefato.js <diretorio> <base> [--recusar-testes]. Com --recusar-testes, um SF de arquivo
// de teste (pasta test/ ou *.test.js / *.integration.js) recusa o relatório: teste não conta como código de produto.
// Falha fechada (código 1); nunca ecoa o conteúdo recusado.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CREDENCIAIS = [
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsq[apu]_[0-9a-f]{40}\b/,
];

function recusar(codigo, detalhe) {
  process.stderr.write(`RECUSADO: ${codigo} ${detalhe}\n`);
  process.exit(1);
}

const ARQUIVO_DE_TESTE = /(?:(^|[\\/])test[\\/])|(?:\.(test|integration)\.js$)/;

function conferirLcov(nome, texto, base, recusarTestes) {
  const caminhos = texto.split('\n').filter((l) => l.startsWith('SF:')).map((l) => l.slice(3));
  if (caminhos.length === 0) recusar('LCOV_SEM_ARQUIVOS', nome);
  for (const sf of caminhos) {
    if (path.isAbsolute(sf) || sf.split(/[\\/]/).includes('..')) recusar('SF_INVALIDO', nome);
    if (!fs.statSync(path.join(base, sf), { throwIfNoEntry: false })?.isFile()) recusar('SF_INEXISTENTE', nome);
    if (recusarTestes && ARQUIVO_DE_TESTE.test(sf)) recusar('SF_DE_TESTE', nome);
  }
}

function main([dir, base, ...opcoes]) {
  if (!dir || !base || opcoes.some((o) => o !== '--recusar-testes')) recusar('USO', 'node preparar-artefato.js <diretorio> <base> [--recusar-testes]');
  const recusarTestes = opcoes.includes('--recusar-testes');
  const arquivos = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== 'SHA256SUMS')
    .map((e) => e.name)
    .sort();
  if (!arquivos.some((n) => n.endsWith('lcov.info'))) recusar('LCOV_AUSENTE', dir);
  if (!arquivos.some((n) => n.endsWith('.tap'))) recusar('TAP_AUSENTE', dir);
  const linhas = [];
  for (const nome of arquivos) {
    const conteudo = fs.readFileSync(path.join(dir, nome));
    if (conteudo.length === 0) recusar('RELATORIO_VAZIO', nome);
    const texto = conteudo.toString('utf8');
    if (CREDENCIAIS.some((re) => re.test(texto))) recusar('CREDENCIAL', nome);
    if (nome.endsWith('lcov.info')) conferirLcov(nome, texto, base, recusarTestes);
    linhas.push(`${crypto.createHash('sha256').update(conteudo).digest('hex')}  ${nome}`);
  }
  const somas = `${linhas.join('\n')}\n`;
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), somas);
  process.stdout.write(somas);
}

main(process.argv.slice(2));
