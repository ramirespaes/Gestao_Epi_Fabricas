'use strict';
// Etapa 2B: o CD do frontend, o instalador, a coordenação e os workflows não mudam. Os hashes são os da main em 35a2fb4.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const PROTEGIDOS = {
  'deploy/hml/cd/agente.js': 'a587acdb127b9bd81c7db926408d3247a0396df353ab85812a82417c164a2336',
  'deploy/hml/cd/protocolo.js': '5c574f934d0c16584e46822ae780d94a12497670029a0345217149e391137f61',
  'deploy/hml/cd/publicar.js': '6b0f84c70827fa75c3caecb4ad70623a06ed149c66f2d19d3ce2fa53c4eec92a',
  'deploy/hml/cd/s3.js': 'd62e413f70a0fc76fff97d5e3e3154add8aa810b2a2fa09be358a6ef8239335d',
  'deploy/hml/cd/iam-agente.modelo.json': '0b58d02217ef3acf6552fa69ea7ac940e327fa7fea6c1432223501b38f5c7926',
  'deploy/hml/cd/iam-confianca.modelo.json': 'c2b8e3a80f819c5361e25b8f8ff6b1b5e20a26ec76014762d2ad64d8738787d2',
  'deploy/hml/cd/iam-publicador.modelo.json': '7116581dd561f30e2e2bf9d57e9f46fd31407c0d52e7f3f1a4737025e84bb298',
  'deploy/hml/cd/s3-politica.modelo.json': 'ce87a8822db428c15db1ba2029b76c2824423f19e444620a34900245881a609d',
  'deploy/hml/cd/agente.config.exemplo.json': '2fdfb589a3b8f6d844979f1687272b63852ce5c803dbe66f7b9afee613e64c1c',
  'deploy/hml/instalador/ancora.js': '8aef3e40d69dc38b1ad0e59dd4819f071e4ad307f878888ea4b1d6d611ff8b30',
  // S7773 (29/11/2026): compatibilidade.js e coordenacao.js mudaram só por NaN -> Number.NaN, aprovado por Ramires.
  'deploy/hml/instalador/compatibilidade.js': '13c9006da569a4a271f0f7092b53d709e430641d7ea91efb08906a535ed11c83',
  // 3B-2B-3B (D1): coordenacao.js e instalar-release.js mudaram só pela homologação do provedor do guardião.
  // 4C (D-H1 e D-H2): instalar-release.js mudou só pela adoção da primeira release do backend, pela confirmação dela e
  // pelo leitor da identidade do serviço.
  'deploy/hml/instalador/coordenacao.js': '49040411b3cb721234879c627d7f65dfd4141690e51f882841abd4158cefabfb',
  'deploy/hml/instalador/erros.js': 'fed004c3471a32d1000b98ce070a78d22e8d5a43e601dc9b873f60216cc4b3ac',
  // Correção A (pedido 45240585273-1): instalar-release.js mudou só pela selagem do node_modules no preparo.
  // Correção B (B1): mudou só pela confirmação da recuperação sem reinício e pela leitura dessa confirmação.
  'deploy/hml/instalador/instalar-release.js': 'a6ea30d55d8a858303fa93a4502b101f05c94de9e01f753ba960a97a47d3fff3',
  // S2871: nucleo.js e empacotar-backend.js mudaram só pelo comparador explícito porCodigoUtf16 (s2871-ordenacao-cd.test.js).
  'deploy/hml/instalador/nucleo.js': '828e0b3a181e925cf94ada119787657204f834853370f0604162b62c0f936748',
  'deploy/hml/empacotar-backend.js': '4a78bc70af41a327a73e33da73548e1d38c3aa9f10b7a28a5b4acf7fc6251d9e',
  // S6505: ci.yml mudou só pelo --ignore-scripts nas duas instalações (ci-ignore-scripts.test.js).
  // PR A da cobertura: mudou só pela geração e publicação dos 4 relatórios LCOV (HML com cobertura em passo próprio; o
  // passo HML original ficou idêntico) e pelo limite de 40 min da integração (cobertura-ci.test.js e
  // ci-runner-postgres16.test.js); nomes dos jobs, instalações e marcação do banco inalterados.
  // Correção da HML (PR A): só a exclusão explícita de .github/scripts/hml/test/** e --recusar-testes no preparo da HML.
  '.github/workflows/ci.yml': 'b75f8f5901132fc57b528d7764de5bff10255ab77ff15960488d31d4deb7d5bf',
  '.github/workflows/deploy-hml-backend.yml': 'f1f3afb14770541fa86dfb7f1797fdf15ab30ee257f87a8afabade93ed52b0e1',
  // Etapas 3B-3/3B-4: ganhou só o job final "conjunto" (prepara e confere o backend, sem publicar). Todo o texto
  // anterior a ele continua com o hash 1e4a6bf8…, provado em workflow-unificado.test.js.
  // S8264: actions: read saiu do topo e foi para o job validar; desfeita essa mudança, o hash 1e4a6bf8… se mantém.
  '.github/workflows/deploy-hml.yml': '41fad287387070e2f446700ce680998d510d790c8cdc97e207d112b025bfaddf',
};
const HASHES_ATUAIS = {
  '.github/workflows/ci.yml': '061c178bad954002658c917b22be6e3a9a5d843fd8626a31f368ffa5b83eea91',
  '.github/workflows/deploy-hml-backend.yml': 'fb8726a0a616b4e237425694a8831ff13a02d284f50740db9fc891f71f588cae',
  '.github/workflows/deploy-hml.yml': '8dc676a67f66490d8a6a59972d795d072f0b29556b419490d492f243b1733381',
};
const comPinsAnteriores = (rel, texto) => [
  ['actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1', rel === '.github/workflows/ci.yml' ? 'actions/checkout@v4' : 'actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2'],
  ['actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0', rel === '.github/workflows/ci.yml' ? 'actions/setup-node@v4' : 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0'],
  ['actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2', 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2'],
  ['actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2', 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0'],
  ['aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e # v6.3.2', 'aws-actions/configure-aws-credentials@b47578312673ae6fa5b5096b330d9fbac3d116df # v4.2.1'],
].reduce((atual, [novo, anterior]) => atual.replaceAll(novo, anterior), texto);
const sha = (conteudo) => crypto.createHash('sha256').update(conteudo).digest('hex');

describe('preservação do frontend e das proteções do backend', () => {
  for (const [rel, esperado] of Object.entries(PROTEGIDOS)) {
    test(`hash inalterado: ${rel}`, () => {
      const conteudo = fs.readFileSync(path.join(RAIZ, rel));
      if (HASHES_ATUAIS[rel]) {
        assert.equal(sha(conteudo), HASHES_ATUAIS[rel], rel);
        assert.equal(sha(comPinsAnteriores(rel, conteudo.toString('utf8'))), esperado, rel);
      } else {
        assert.equal(sha(conteudo), esperado, rel);
      }
    });
  }

  test('o agente do frontend continua recusando o componente backend', () => {
    const { validarConfiguracao } = require(path.join(RAIZ, 'deploy/hml/cd/agente'));
    assert.throws(() => validarConfiguracao({ habilitado: false }), (e) => e.codigo === 'AGENTE_DESABILITADO');
  });

  test('nenhum provedor de coordenação foi homologado e o atestado manual não libera o backend', () => {
    const C = require(path.join(RAIZ, 'deploy/hml/instalador/coordenacao'));
    assert.equal(C.provedorHomologado(async () => ({ situacao: 'LIVRE', origem: 'x', consultadoEm: new Date().toISOString() })), false);
    const r = C.avaliarCoordenacao({ tipo: 'backend', estado: undefined, atestado: true });
    assert.equal(r.ok, false);
    assert.equal(r.bloqueio.codigo, 'COORDENACAO_NAO_CONFIRMADA');
    assert.throws(() => C.homologarProvedorParaTeste(() => {}), /só existe em testes/);
  });

  test('o workflow do backend continua inerte: só dispara manualmente e o interruptor próprio é exigido', () => {
    const yml = fs.readFileSync(path.join(RAIZ, '.github/workflows/deploy-hml-backend.yml'), 'utf8');
    assert.match(yml, /workflow_dispatch:/);
    assert.doesNotMatch(yml, /^\s*(push|pull_request|schedule):/m);
    assert.match(yml, /vars\.HML_BACKEND_PUBLICACAO_HABILITADA == 'true'/);
    assert.match(yml, /environment: homologacao-backend/);
  });

  test('os arquivos da Etapa 2B não aparecem nos workflows nem nos modelos do frontend', () => {
    for (const rel of ['.github/workflows/deploy-hml.yml', 'deploy/hml/cd/iam-publicador.modelo.json', 'deploy/hml/cd/iam-agente.modelo.json']) {
      assert.doesNotMatch(fs.readFileSync(path.join(RAIZ, rel), 'utf8'), /hml-backend|agente-backend|precondicao-migrations/, rel);
    }
  });
});
