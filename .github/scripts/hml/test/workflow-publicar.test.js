'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const raiz = path.resolve(__dirname, '../../../..');
const yaml = fs.readFileSync(path.join(raiz, '.github/workflows/deploy-hml.yml'), 'utf8');
// Só o job publicar: do cabeçalho dele até o próximo job (ou o fim do arquivo), sem as linhas em branco e os comentários
// que antecedem esse próximo job.
const job = yaml.split('\n  publicar:\n')[1].split(/\n {2}\w+:\n/)[0].replace(/(?:\n(?:[ \t]*#[^\n]*|[ \t]*))+$/, '\n');
test('o recorte examinado é exclusivamente o job publicar: termina no último passo dele, sem nada do job seguinte', () => {
  assert.ok(job.endsWith('        run: node deploy/hml/cd/publicar.js\n'), 'o recorte termina no último passo do publicar');
  assert.doesNotMatch(job, /^ {2}\w+:$/m, 'nenhum outro job dentro do recorte');
  assert.doesNotMatch(job, /conjunto|release-backend|empacotar-backend|continue-on-error|failure\(/);
  // P1 (aprovada por Ramires): oitavo passo, o download do selo CSP desta execução.
  assert.equal((job.match(/^ {6}- name: /gm) || []).length, 8, 'os oito passos do publicar, e só eles');
});
test('só publicar recebe OIDC e permanece atrás do environment e dos dois interruptores', () => {
  assert.equal((yaml.match(/id-token: write/g) || []).length, 1);
  assert.doesNotMatch(yaml.split('\n  publicar:\n')[0], /id-token|aws-actions/);
  assert.match(job, /needs: \[validar, empacotar\]/);
  assert.match(job, /environment: homologacao/);
  for (const requisito of ["inputs.publicar == true", "vars.HML_PUBLICACAO_HABILITADA == 'true'", "github.ref == 'refs/heads/main'", "github.repository == 'ramirespaes/Gestao_Epi_Fabricas'", "github.event_name == 'workflow_dispatch'"]) assert.ok(job.includes(requisito));
  assert.match(yaml, /publicar:\n\s+description:[^\n]*\n\s+required: false\n\s+type: boolean\n\s+default: false/);
  // Única exceção, autorizada na correção das Etapas 3B-3/3B-4: o job final "conjunto" (prepara o backend, sem
  // credenciais e sem publicar) não reprova a execução. Validar, empacotar e publicar seguem sem continue-on-error.
  const [ateOPublicar, conjunto = ''] = yaml.split('\n  conjunto:\n');
  assert.doesNotMatch(ateOPublicar, /continue-on-error/);
  assert.deepEqual(conjunto.match(/^.*continue-on-error.*$/gm), ['    continue-on-error: true'], 'só no nível do job conjunto, uma vez');
  assert.doesNotMatch(yaml, /if:.*always\(|\bsecrets\.|self-hosted/);
});
test('controlador e artefato são imutáveis e release conferida antes das credenciais', () => {
  assert.match(job, /ref: \$\{\{ github.workflow_sha \}\}/);
  assert.match(job, /artifact-ids: \$\{\{ needs.empacotar.outputs.artifact_id \}\}/);
  assert.doesNotMatch(job, /ref: main|run-id:|repository:/);
  assert.match(job, /HML_COMMIT: \$\{\{ needs.validar.outputs.commit \}\}/);
  assert.match(job, /HML_RELEASE_SHA256: \$\{\{ needs.empacotar.outputs.release_sha256 \}\}/);
  assert.ok(job.indexOf('p.conferirRelease') < job.indexOf('uses: aws-actions/'));
  assert.ok(job.indexOf('p.validarDestino') < job.indexOf('uses: aws-actions/'));
  assert.match(yaml, /release_sha256: \$\{\{ steps.selo.outputs.release_sha256 \}\}/);
  assert.match(job, /audience: sts.amazonaws.com/);
  assert.match(job, /unset-current-credentials: true/);
  assert.match(job, /mask-aws-account-id: true/);
});
test('todas as ações estão na allowlist com SHA completo; sem comandos remotos embutidos', () => {
  const permitidos = new Set(['actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1', 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333', 'aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e']);
  for (const m of yaml.matchAll(/uses: (\S+)/g)) assert.ok(permitidos.has(m[1]), m[1]);
  assert.doesNotMatch(job, /\bssh\b|\bsudo\b|systemctl|psql|db:migrate|git (push|commit)/);
  for (const bloco of job.split(/\n\s+run:/).slice(1)) assert.doesNotMatch(bloco.split(/\n\s+- name:/)[0], /\$\{\{/);
  assert.match(yaml, /group: deploy-hml\n\s+cancel-in-progress: false/);
});
test('modelos IAM separam os canais; configuração entregue está desligada', () => {
  const ler = nome => JSON.parse(fs.readFileSync(path.join(raiz, 'deploy/hml/cd', nome)));
  const trust = ler('iam-confianca.modelo.json').Statement[0];
  assert.equal(trust.Condition.StringEquals['token.actions.githubusercontent.com:aud'], 'sts.amazonaws.com');
  assert.equal(trust.Condition.StringEquals['token.actions.githubusercontent.com:sub'], 'repo:ramirespaes/Gestao_Epi_Fabricas:environment:homologacao');
  const pub = ler('iam-publicador.modelo.json'), agente = ler('iam-agente.modelo.json');
  assert.deepEqual(pub.Statement.filter(s => s.Action === 's3:PutObject').flatMap(s => s.Resource), ['arn:aws:s3:::BUCKET/hml/blobs/*', 'arn:aws:s3:::BUCKET/hml/pedidos/*']);
  assert.deepEqual(agente.Statement.filter(s => s.Action === 's3:PutObject').map(s => s.Resource), ['arn:aws:s3:::BUCKET/hml/recibos/*']);
  assert.doesNotMatch(JSON.stringify([pub, agente]), /DeleteObject|iam:|lightsail:|ssm:|ec2:|PutObjectAcl/);
  const cfg = ler('agente.config.exemplo.json');
  assert.equal(cfg.habilitado, false);
  assert.equal(cfg.isolamentoRevisado, 'PENDENTE');
  const bucket = ler('s3-politica.modelo.json');
  assert.ok(JSON.stringify(bucket).includes('s3:if-none-match'));
});
