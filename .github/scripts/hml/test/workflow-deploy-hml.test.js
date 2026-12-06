'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Invariantes dos jobs sem credenciais, preservadas na etapa de publicação.
 */

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const CAMINHO = path.join(REPO, '.github', 'workflows', 'deploy-hml.yml');
const texto = fs.readFileSync(CAMINHO, 'utf8');
const pins = { '3d3c42e5aac5ba805825da76410c181273ba90b1': 'v7', '949feb2413d6458794dcd2491c4babbbce0c15c1': 'v7', 'cf430e030ddbb5b0abf93d22962f4752f3646cd9': 'v7' };
const preparacao = texto.split('\n  publicar:\n')[0];
const semComentarios = preparacao.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').replace(/@([0-9a-f]{40})[^\n]*/g, (_, sha) => `@${pins[sha] || sha}`);
const ACOES_PERMITIDAS = new Set(['actions/checkout@v7', 'actions/setup-node@v7', 'actions/upload-artifact@v7']);

describe('deploy-hml.yml — validar e empacotar continuam sem capacidade de publicar', () => {
  test('gatilhos: somente workflow_run do CI (main, concluído) e o workflow_dispatch manual, com commit e confirmação obrigatórios', () => {
    const gatilhos = semComentarios.match(/^on:\n([\s\S]*?)^\S/m)[1];
    assert.deepEqual([...gatilhos.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ['workflow_run', 'workflow_dispatch']);
    for (const proibido of ['push', 'pull_request', 'pull_request_target', 'schedule', 'repository_dispatch', 'release', 'workflow_call']) assert.doesNotMatch(gatilhos, new RegExp(`^ {2}${proibido}:`, 'm'), proibido);
    const run = gatilhos.match(/^ {2}workflow_run:\n((?: {4}.*\n)+)/m)[1];
    assert.match(run, /workflows: \["CI"\]/);
    assert.match(run, /types: \[completed\]/);
    assert.match(run, /branches: \[main\]/);
    assert.match(semComentarios, /commit:\n\s+description:[^\n]*\n\s+required: true\n\s+type: string/);
    assert.match(semComentarios, /confirmacao:\n\s+description:[^\n]*\n\s+required: true/);
    assert.match(semComentarios, /permitir_commit_anterior:[\s\S]*?default: false/);
  });

  test('permissões mínimas e globais: só leitura, sem escrita, sem id-token', () => {
    const bloco = semComentarios.match(/^permissions:\n((?: {2}.*\n)+)/m)[1];
    // S8264: actions: read só no job validar, o único que lista as execuções do CI.
    assert.deepEqual(bloco.trim().split('\n').map((l) => l.trim()), ['contents: read']);
    assert.doesNotMatch(semComentarios, /:\s*write\b/);
    assert.doesNotMatch(semComentarios, /id-token/);
    const empacotar = semComentarios.split('\n  empacotar:\n')[1];
    const validar = semComentarios.split('\n  validar:\n')[1].split('\n  empacotar:\n')[0];
    assert.match(validar, /\n    permissions:\n      contents: read\n      actions: read\n(?!      )/);
    assert.doesNotMatch(empacotar, /^\s*permissions:/m, 'empacotar herda só contents: read');
    assert.equal((semComentarios.match(/^\s*permissions:/gm) || []).length, 2, 'só o topo e o job validar declaram permissões');
  });

  test('não usa segredos, environments, variáveis de nuvem nem credenciais', () => {
    for (const proibido of [/\bsecrets\./i, /\bsecrets:/i, /^\s*environment:/m, /\bvars\./, /AWS_/i, /aws-actions/i, /configure-aws/i, /\bLIGHTSAIL/i, /\bSSH_/i, /\bPRIVATE_KEY/i, /\bTOKEN\b(?!.*github\.token)/]) {
      assert.doesNotMatch(semComentarios, proibido, String(proibido));
    }
    assert.equal((semComentarios.match(/\$\{\{\s*github\.token\s*\}\}/g) || []).length, 1, 'único uso de credencial: o token efêmero de leitura da API');
  });

  test('não contém transmissão nem operação de servidor: ssh, scp, sftp, rsync, aws, curl, wget, systemctl, docker, nginx', () => {
    const comandos = semComentarios.split('\n').filter((l) => /^\s*(run:|- run:|[|>]|\s+\S)/.test(l)).join('\n');
    for (const proibido of [/\bssh\b/, /\bscp\b/, /\bsftp\b/, /\brsync\b/, /\baws\b(?! )?(?=\s|$)/, /\bcurl\b/, /\bwget\b/, /\bsystemctl\b/, /\bdocker\b/, /\bnginx\b/, /\bsudo\b/, /\bpsql\b/, /\bnpm (run )?(deploy|migrate)/, /db:migrate(?!:verificar)/, /\bgit (push|commit|tag|checkout -b)\b/, /\bgit merge(?!-base)\b/]) {
      assert.doesNotMatch(comandos, proibido, String(proibido));
    }
  });

  test('só usa as ações oficiais previstas, em versão maior fixada, e nenhuma ação de terceiros', () => {
    const usos = [...semComentarios.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
    assert.ok(usos.length >= 4);
    for (const uso of usos) assert.ok(ACOES_PERMITIDAS.has(uso), `ação não prevista: ${uso}`);
  });

  test('todo checkout é sem credenciais persistidas; o job de pacotes usa o commit validado e o de validação lê a main', () => {
    const checkouts = [...semComentarios.matchAll(/uses: actions\/checkout@v7\n((?:\s+.*\n)+?)\s*(?:- name:|$)/g)].map((m) => m[1]);
    assert.equal(checkouts.length, 2);
    for (const c of checkouts) assert.match(c, /persist-credentials: false/);
    assert.match(checkouts[0], /ref: main/);
    assert.match(checkouts[0], /fetch-depth: 0/);
    assert.match(checkouts[1], /ref: \$\{\{ needs\.validar\.outputs\.commit \}\}/);
  });

  test('entradas do usuário nunca são interpoladas em run: passam por env', () => {
    const blocosRun = semComentarios.split(/^\s*run:/m).slice(1).map((b) => b.split(/\n\s*- name:|\n\s*uses:/)[0]);
    for (const bloco of blocosRun) {
      assert.doesNotMatch(bloco, /\$\{\{\s*inputs\./, `interpolação de input em run: ${bloco.slice(0, 60)}`);
      assert.doesNotMatch(bloco, /\$\{\{\s*github\.event\./, 'interpolação de evento em run');
      assert.doesNotMatch(bloco, /\$\{\{\s*needs\./, 'interpolação de saída de job em run');
    }
  });

  test('a decisão de commit usa o script testado, falha fechado e o empacotamento depende dela', () => {
    assert.match(semComentarios, /node \.github\/scripts\/hml\/validar-commit\.js --fatos/);
    assert.match(semComentarios, /git merge-base --is-ancestor/);
    assert.match(semComentarios, /actions\/workflows\/ci\.yml\/runs\?head_sha=/);
    assert.match(semComentarios, /empacotar:\n\s+name:[^\n]*\n\s+needs: validar/);
    assert.doesNotMatch(semComentarios, /continue-on-error|if:\s*always\(\)|if:\s*\$\{\{\s*!cancelled/);
  });

  test('só roda a partir do YAML da main: a primeira etapa de validar recusa qualquer outra ref', () => {
    const primeira = semComentarios.match(/steps:\n\s+- name: ([^\n]+)\n\s+env:\n([\s\S]*?)run: \|\n([\s\S]*?)\n\s+- name:/)[0];
    assert.match(primeira, /REF_DO_WORKFLOW: \$\{\{ github\.ref \}\}/);
    assert.match(primeira, /\[ "\$REF_DO_WORKFLOW" = "refs\/heads\/main" \] \|\| \{[^}]*exit 1; \}/);
  });

  test('o job de pacotes confere que o checkout é o commit validado e que a árvore está limpa, antes de executar qualquer script', () => {
    const empacotar = semComentarios.match(/^ {2}empacotar:\n([\s\S]*)$/m)[1];
    const passos = [...empacotar.matchAll(/^ {6}- name: ([^\n]+)/gm)].map((m) => m[1]);
    assert.ok(passos.indexOf('Conferir que o checkout é exatamente o commit validado') === 1, 'logo depois do checkout');
    assert.match(empacotar, /\[ "\$\(git rev-parse HEAD\)" = "\$COMMIT" \] \|\| \{[^}]*exit 1; \}/);
    assert.match(empacotar, /\[ -z "\$\(git status --porcelain\)" \] \|\| \{[^}]*exit 1; \}/);
  });

  test('os testes de .github/scripts/hml rodam no job validar por glob entre aspas, que o Node 22 aceita (diretório como argumento não funciona)', () => {
    const validar = semComentarios.match(/^ {2}validar:\n([\s\S]*?)^ {2}empacotar:/m)[1];
    assert.match(validar, /run: node --test "\.github\/scripts\/hml\/test\/\*\.test\.js"/);
    assert.doesNotMatch(semComentarios, /node --test \.github\/scripts\/hml\/test\s*$/m);
  });

  test('concorrência serializada sem cancelar execução em andamento', () => {
    assert.match(semComentarios, /concurrency:\n\s+group: deploy-hml\n\s+cancel-in-progress: false/);
  });

  test('gera os dois pacotes por gerar-release.js, confere com sha256sum e guarda só como artefato de retenção curta', () => {
    assert.match(semComentarios, /node \.github\/scripts\/hml\/gerar-release\.js --saida/);
    assert.match(semComentarios, /sha256sum -c --quiet \.\.\/manifesto-portal\.sha256/);
    assert.match(semComentarios, /sha256sum -c --quiet \.\.\/manifesto-painel\.sha256/);
    assert.match(semComentarios, /uses: actions\/upload-artifact@v7/);
    assert.match(semComentarios, /if-no-files-found: error/);
    assert.match(semComentarios, /retention-days: 14/);
    assert.match(semComentarios, /node --test test\/publicacao\.test\.js test\/publicacao-painel\.test\.js/);
  });

  test('preparação mantém dois jobs; publicação tem contrato de segurança próprio', () => {
    const jobs = semComentarios.match(/^jobs:\n([\s\S]*)$/m)[1];
    assert.deepEqual([...jobs.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ['validar', 'empacotar']);
  });

  test('o CI existente continua sem deploy e não é acionado por este workflow', () => {
    const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.doesNotMatch(ci, /deploy-hml|workflow_dispatch|aws|ssh/i);
    assert.match(ci, /- name: Homologação - testes dos scripts e do workflow de preparação\n\s+run: node --test "\.github\/scripts\/hml\/test\/\*\.test\.js"\n/, 'o CI executa os testes de .github/scripts/hml');
    assert.match(ci, /\n {2}verificacoes-sem-banco:[\s\S]*?Homologação - testes[\s\S]*?\n {2}integracao-postgresql:/, 'o passo está no job sem banco');
  });
});

// CSP-01: o selo das políticas CSP é gerado e verificado no empacotamento, fora da release, e vira artefato próprio.
describe('deploy-hml.yml — selo CSP no empacotamento (CSP-01)', () => {
  const empacotar = texto.split('\n  empacotar:\n')[1].split('\n  publicar:\n')[0];
  const passosEmp = [...empacotar.matchAll(/^ {6}- name: ([^\n]+)/gm)].map((m) => m[1]);
  const bloco = (nome) => { const i = empacotar.indexOf(`- name: ${nome}`); return i === -1 ? '' : empacotar.slice(i).split(/\n {6}- name: /)[0]; };
  const SELAR = 'Selar as políticas CSP do pacote (artefato separado, fora da release)';
  const GUARDAR_SELO = 'Guardar o selo CSP como artefato próprio (entregue ao publicador desta execução)';

  test('os dois passos existem, uma vez, depois de fixar o hash da release e antes de guardar a release', () => {
    const i = (n) => passosEmp.indexOf(n);
    for (const n of [SELAR, GUARDAR_SELO]) assert.equal(passosEmp.filter((p) => p === n).length, 1, n);
    assert.ok(i('Fixar hash da release antes da aprovação') >= 0);
    assert.deepEqual([i(SELAR), i(GUARDAR_SELO), i('Guardar release como artefato da execução')], [i('Fixar hash da release antes da aprovação') + 1, i('Fixar hash da release antes da aprovação') + 2, i('Fixar hash da release antes da aprovação') + 3]);
  });

  test('gera e verifica obrigatoriamente, com a identidade fixada; o selo fica fora de $RUNNER_TEMP/release', () => {
    const b = bloco(SELAR);
    assert.match(b, /RELEASE_SHA256: \$\{\{ steps\.selo\.outputs\.release_sha256 \}\}/);
    assert.match(b, /node deploy\/hml\/csp\/selo-csp\.js gerar --release "\$RUNNER_TEMP\/release" --commit "\$COMMIT" --rotulo "\$ROTULO" --saida "\$RUNNER_TEMP\/selo-csp\/selo-csp\.json"/);
    assert.match(b, /node deploy\/hml\/csp\/selo-csp\.js verificar --release "\$RUNNER_TEMP\/release" --selo "\$RUNNER_TEMP\/selo-csp\/selo-csp\.json" --commit "\$COMMIT" --rotulo "\$ROTULO" --release-sha256 "\$RELEASE_SHA256"/);
    assert.doesNotMatch(b, /\|\| *true|continue-on-error|set \+e/, 'falha do selo interrompe o job');
    assert.doesNotMatch(b, /\$RUNNER_TEMP\/release\/[^"]*selo/, 'nada do selo dentro da release');
  });

  // P1 (aprovada por Ramires): a publicação passa a receber o selo, mas só o desta execução, por ID, com o hash do CI.
  test('o selo é artefato próprio, fora da release; a publicação recebe só o desta execução, por ID e com o hash do CI', () => {
    const b = bloco(GUARDAR_SELO);
    assert.match(b, /id: selo_artefato\n/);
    assert.match(b, /name: selo-csp-\$\{\{ needs\.validar\.outputs\.rotulo \}\}/);
    assert.match(b, /path: \$\{\{ runner\.temp \}\}\/selo-csp\n/);
    assert.match(b, /if-no-files-found: error/);
    assert.match(bloco('Guardar release como artefato da execução'), /path: \$\{\{ runner\.temp \}\}\/release\n/);
    assert.match(texto, /\n {6}selo_csp_sha256: \$\{\{ steps\.selo_csp\.outputs\.selo_csp_sha256 \}\}\n {6}selo_artifact_id: \$\{\{ steps\.selo_artefato\.outputs\.artifact-id \}\}\n/);
    const publicar = texto.split('\n  publicar:\n')[1].split(/\n {2}\w+:\n/)[0];
    const baixar = publicar.split('- name: Baixar somente o selo CSP produzido nesta execução')[1].split(/\n {6}- name: /)[0];
    assert.match(baixar, /artifact-ids: \$\{\{ needs\.empacotar\.outputs\.selo_artifact_id \}\}\n {10}path: \$\{\{ runner\.temp \}\}\/selo-aprovado\n/);
    assert.doesNotMatch(baixar, /pattern:|name:|run-id:|repository:|github-token:|merge-multiple/, 'só por ID, desta execução');
    // 5 menções: artifact-ids e path do download; caminho (selo-aprovado/selo-csp.json, duas) e hash nas variáveis.
    assert.equal((publicar.match(/selo_csp|selo-csp|selo_artifact_id|selo-aprovado/g) || []).length, 5, 'só o download e as duas variáveis do publicador');
    assert.match(publicar, /HML_SELO_CSP: \$\{\{ runner\.temp \}\}\/selo-aprovado\/selo-csp\.json\n {10}HML_SELO_CSP_SHA256: \$\{\{ needs\.empacotar\.outputs\.selo_csp_sha256 \}\}\n/);
    assert.ok(publicar.indexOf('Baixar somente o selo CSP') < publicar.indexOf('uses: aws-actions/'), 'selo obtido antes das credenciais');
  });

  test('sem permissões novas: o empacotar continua sem bloco permissions próprio, sem credenciais e sem environment', () => {
    assert.doesNotMatch(empacotar, /^ {4}permissions:/m);
    assert.doesNotMatch(empacotar, /environment:|id-token|aws-actions|secrets\./);
  });
});
