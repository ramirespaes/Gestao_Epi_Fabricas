'use strict';

// O runner já iniciou a coleta. Removemos a variável global para preservar o ambiente mínimo dos demais filhos;
// só os testes de CLI autorizados a recebem explicitamente.
const path = require('node:path');
const diretorio = process.env.NODE_V8_COVERAGE;
delete process.env.NODE_V8_COVERAGE;

const autorizados = new Set([
  path.resolve(__dirname, '../../cobertura/preparar-artefato.js'),
  path.resolve(__dirname, '../../cobertura/normalizar-lcov.js'),
  path.resolve(__dirname, '../conferir-conjunto.js'),
  path.resolve(__dirname, '../gerar-release.js'),
  path.resolve(__dirname, '../validar-automatico.js'),
  path.resolve(__dirname, '../validar-commit.js'),
]);

function ambienteParaCli(script, ambiente) {
  if (!autorizados.has(path.resolve(script))) throw new Error('CLI_NAO_AUTORIZADO');
  const { NODE_V8_COVERAGE: _descartar, ...isolado } = ambiente;
  return diretorio ? { ...isolado, NODE_V8_COVERAGE: diretorio } : isolado;
}

module.exports = { ambienteParaCli };
