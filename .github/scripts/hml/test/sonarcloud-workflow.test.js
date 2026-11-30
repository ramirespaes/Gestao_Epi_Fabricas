'use strict';
// PR B (L2): contrato estático do workflow de análise SonarCloud. O segredo só pode existir no passo do scanner, o código do
// commit analisado nunca é executado, a definição vem sempre da main (workflow_run) e o job fica inativo enquanto
// vars.SONAR_CI_HABILITADO não for 'true'.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RAIZ = path.resolve(__dirname, '../../../..');
const CAMINHO = path.join(RAIZ, '.github/workflows/sonarcloud.yml');
const ler = () => fs.readFileSync(CAMINHO, 'utf8');
const semComentarios = () => ler().split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#.*$/, '')).join('\n');
const SCANNER = 'SonarSource/sonarqube-scan-action@70bad232163b09d998ea0707ee80c0ec80798c16';

function passos() {
  const y = semComentarios();
  const ini = y.indexOf('\n    steps:\n');
  return y.slice(ini).split(/\n {6}- name: /).slice(1).map((b) => ({ nome: b.split('\n')[0], corpo: b }));
}
const passo = (prefixo) => passos().find((p) => p.nome.startsWith(prefixo));
const yamlRuby = (t) => {
  const r = spawnSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: false))', CAMINHO], { encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') { t.diagnostic('ruby ausente: só a verificação textual foi feita'); return null; }
  assert.equal(r.status, 0, `YAML inválido: ${r.stderr}`);
  return JSON.parse(r.stdout);
};

describe('sonarcloud.yml: gatilho, permissões e inatividade', () => {
  test('dispara só pelo término do CI (workflow_run), sem pull_request_target, push, PR ou disparo manual', (t) => {
    const y = semComentarios();
    assert.match(y, /\non:\n {2}workflow_run:\n {4}workflows: \["CI"\]\n {4}types: \[completed\]\n/);
    assert.doesNotMatch(y, /pull_request_target|workflow_dispatch|^\s{2}(push|pull_request|schedule):/m);
    const j = yamlRuby(t);
    // No YAML 1.1 do Ruby a chave "on" vira o booleano true.
    if (j) assert.deepEqual(Object.keys(j.on ?? j.true), ['workflow_run']);
  });
  test('permissões vazias no topo e mínimas no único job', (t) => {
    const y = semComentarios();
    assert.match(y, /\npermissions: \{\}\n/);
    const j = yamlRuby(t);
    if (j) {
      assert.deepEqual(j.permissions, {});
      assert.deepEqual(Object.keys(j.jobs), ['analisar']);
      assert.deepEqual(j.jobs.analisar.permissions, { contents: 'read', actions: 'read', 'pull-requests': 'read' });
      assert.equal(j.jobs.analisar.environment, 'sonarcloud');
    }
  });
  test('o job só roda com o interruptor explícito, CI verde do próprio repositório e push na main ou PR', () => {
    const se = semComentarios().match(/\n {4}if: >-\n([\s\S]*?)\n {4}runs-on:/)[1].replace(/\s+/g, ' ').trim();
    assert.ok(se.startsWith("vars.SONAR_CI_HABILITADO == 'true' &&"), se);
    for (const trecho of ["github.event.workflow_run.conclusion == 'success'", "github.event.workflow_run.path == '.github/workflows/ci.yml'",
      'github.event.workflow_run.head_repository.full_name == github.repository',
      "(github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'main')", "github.event.workflow_run.event == 'pull_request'"]) {
      assert.ok(se.includes(trecho), trecho);
    }
  });
});

describe('sonarcloud.yml: isolamento do segredo e do código analisado', () => {
  test('toda ação é fixada por SHA completo; o scanner é a v8.5.1 conferida', () => {
    const usos = [...semComentarios().matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    assert.ok(usos.length >= 5);
    for (const u of usos) assert.match(u, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, u);
    assert.equal(usos.filter((u) => u === SCANNER).length, 2);
  });
  test('o segredo aparece só no env dos dois passos do scanner; nenhum outro passo usa secrets ou GITHUB_TOKEN no scanner', () => {
    const y = semComentarios();
    assert.equal((y.match(/secrets\./g) || []).length, 2);
    for (const p of passos()) {
      const scanner = p.corpo.includes(`uses: ${SCANNER}`);
      if (scanner) {
        assert.match(p.corpo, /\n {8}env:\n {10}SONAR_TOKEN: \$\{\{ secrets\.SONAR_TOKEN \}\}\n/, p.nome);
        assert.doesNotMatch(p.corpo, /GITHUB_TOKEN|github\.token|GH_TOKEN/, p.nome);
      } else {
        assert.doesNotMatch(p.corpo, /secrets\./, p.nome);
      }
    }
  });
  test('o commit analisado é só lido: checkout sem credencial em fonte/, nada é executado a partir dele', () => {
    const fonte = passo('Checkout do commit analisado');
    assert.match(fonte.corpo, /ref: \$\{\{ github\.event\.workflow_run\.head_sha \}\}\n/);
    assert.match(fonte.corpo, /path: fonte\n/);
    assert.match(fonte.corpo, /persist-credentials: false\n/);
    const confiavel = passo('Checkout da main');
    assert.match(confiavel.corpo, /ref: \$\{\{ github\.sha \}\}\n/);
    assert.match(confiavel.corpo, /path: confiavel\n/);
    assert.match(confiavel.corpo, /persist-credentials: false\n/);
    const execucoes = passos().map((p) => (p.corpo.match(/\n {8}run: [|>]?([\s\S]*?)(?=\n {8}[a-z-]+:|$)/) || [])[1] || '').join('\n');
    assert.doesNotMatch(execucoes, /\bnpm\b|\bnpx\b|\byarn\b|node\s+(\.\/)?fonte\/|bash\s+fonte\/|sh\s+fonte\/|\bsource\b|set -x/);
    assert.match(execucoes, /node confiavel\/\.github\/scripts\/cobertura\/normalizar-lcov\.js /);
  });
  test('parâmetros críticos do scanner vêm por -D, com as propriedades da cópia confiável e a revisão do CI', () => {
    for (const p of passos().filter((x) => x.corpo.includes(`uses: ${SCANNER}`))) {
      for (const trecho of ['projectBaseDir: fonte', '-Dproject.settings=${{ github.workspace }}/confiavel/sonar-project.properties',
        '-Dsonar.host.url=https://sonarcloud.io', '-Dsonar.organization=ramirespaes', '-Dsonar.projectKey=ramirespaes_Gestao_Epi_Fabricas',
        '-Dsonar.scm.revision=${{ github.event.workflow_run.head_sha }}', '-Dsonar.javascript.lcov.reportPaths=${{ steps.normalizar.outputs.relatorios }}',
        '-Dsonar.qualitygate.wait=false']) {
        assert.ok(p.corpo.includes(trecho), `${p.nome}: ${trecho}`);
      }
      assert.doesNotMatch(p.corpo, /\s-X\b|sonar\.verbose|sonar\.scanner\.proxy|skipSignatureVerification/, p.nome);
    }
    assert.match(passo('Análise SonarCloud — pull request').corpo, /if: steps\.alvo\.outputs\.tipo == 'pr'\n[\s\S]*-Dsonar\.pullrequest\.key=\$\{\{ steps\.alvo\.outputs\.pr \}\}/);
    assert.match(passo('Análise SonarCloud — main').corpo, /if: steps\.alvo\.outputs\.tipo == 'main'\n[\s\S]*-Dsonar\.branch\.name=main/);
  });
  test('a origem é conferida pela API antes de baixar artefatos: execução do ci.yml, mesmo SHA, sucesso e mesmo repositório', () => {
    const alvo = passo('Conferir a execução do CI');
    for (const trecho of ['[[ "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]]', 'actions/runs/$RUN_ID', '"$caminho" != ".github/workflows/ci.yml"', '"$sha" != "$HEAD_SHA"', '"$conclusao" != "success"', '"$evento" != "$EVENTO"', '"$origem" != "$REPOSITORIO"', 'exit 1',
      'commits/$HEAD_SHA/pulls', '.head.sha==\\"$HEAD_SHA\\"', '.head.repo.full_name==\\"$REPOSITORIO\\"']) {
      assert.ok(alvo.corpo.includes(trecho), trecho);
    }
    const nomes = passos().map((p) => p.nome);
    assert.ok(nomes.indexOf(alvo.nome) < nomes.findIndex((n) => n.startsWith('Baixar os relatórios')));
    const baixar = passo('Baixar os relatórios');
    assert.match(baixar.corpo, /run-id: \$\{\{ github\.event\.workflow_run\.id \}\}\n/);
    assert.match(baixar.corpo, /pattern: cobertura-\*\n/);
  });
  test('dados do evento entram nos scripts só por variáveis de ambiente, nunca interpolados no shell', () => {
    for (const p of passos()) {
      const run = (p.corpo.match(/\n {8}run: [|>]?([\s\S]*?)(?=\n {8}[a-z-]+:|$)/) || [])[1] || '';
      assert.doesNotMatch(run, /\$\{\{/, `${p.nome}: expressão dentro do run`);
    }
  });
});

describe('sonarcloud.yml: A1 — links simbólicos no commit analisado', () => {
  test('um passo sem segredo recusa qualquer link simbólico (índice do Git e sistema de arquivos, sem seguir links) antes dos artefatos e do scanner', () => {
    const nomes = passos().map((p) => p.nome);
    const iFonte = nomes.findIndex((n) => n.startsWith('Checkout do commit analisado'));
    const iLinks = nomes.findIndex((n) => n.startsWith('Recusar links simbólicos'));
    const iBaixar = nomes.findIndex((n) => n.startsWith('Baixar os relatórios'));
    const iScanner = nomes.findIndex((n) => n.startsWith('Análise SonarCloud'));
    assert.ok(iFonte >= 0 && iLinks > iFonte && iLinks < iBaixar && iLinks < iScanner, JSON.stringify(nomes));
    const corpo = passos()[iLinks].corpo;
    assert.match(corpo, /\n {8}id: links\n/);
    assert.match(corpo, /git -C fonte ls-files -s/);
    assert.match(corpo, /\$1 == "120000"/);
    assert.match(corpo, /find fonte -path fonte\/\.git -prune -o -type l -print/);
    assert.doesNotMatch(corpo, /find\s+-L|-follow|readlink\s+-f|realpath/);
    assert.match(corpo, /exit 1/);
    assert.doesNotMatch(corpo, /secrets\.|SONAR_TOKEN/);
  });
});

describe('sonarcloud.yml: A2 — a árvore analisada é a árvore testada pelo CI', () => {
  test('em PR, só analisa se a main atual for ancestral do head (o merge testado pelo CI tem a mesma árvore do head); senão registra o motivo', () => {
    const alvo = passo('Conferir a execução do CI').corpo;
    for (const trecho of ['compare/main...$HEAD_SHA', '.behind_by', '[[ "$atras" =~ ^[0-9]+$ ]]', 'tipo=pr-desatualizado', 'motivo=']) {
      assert.ok(alvo.includes(trecho), trecho);
    }
    assert.ok(alvo.indexOf('.behind_by') < alvo.indexOf('echo "tipo=pr"'), 'a equivalência é comprovada antes de marcar o alvo como pr');
  });
  test('checkout do commit, links, Node, download e normalização só rodam com alvo comprovado (main ou pr)', () => {
    const cond = "if: steps.alvo.outputs.tipo == 'main' || steps.alvo.outputs.tipo == 'pr'";
    for (const prefixo of ['Checkout da main', 'Checkout do commit analisado', 'Recusar links simbólicos', 'Node 22', 'Baixar os relatórios', 'Conferir e normalizar']) {
      assert.ok(passo(prefixo).corpo.includes(cond), prefixo);
    }
  });
  test('o resumo registra o motivo da análise não realizada (PR desatualizado ou link simbólico)', () => {
    const r = passo('Resumo da análise').corpo;
    assert.match(r, /MOTIVO: \$\{\{ steps\.alvo\.outputs\.motivo \}\}/);
    assert.match(r, /LINKS: \$\{\{ steps\.links\.outcome \}\}/);
    assert.match(r, /análise não realizada/);
  });
});

describe('sonarcloud.yml: comportamento dos scripts de A1 e A2 (executados de verdade)', () => {
  const os = require('node:os');
  const script = (t, nome) => {
    const j = yamlRuby(t);
    if (!j) return null;
    return j.jobs.analisar.steps.find((s) => s.name.startsWith(nome)).run;
  };
  const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sonar-wf-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
  const bash = (cwd, corpo, env = {}) => spawnSync('bash', ['-c', corpo], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });

  test('A1: aceita árvore sem links; recusa link versionado, link só no disco e não segue links; ignora .git', (t) => {
    const corpo = script(t, 'Recusar links simbólicos');
    if (!corpo) return;
    const preparar = (d) => {
      const fonte = path.join(d, 'fonte');
      fs.mkdirSync(path.join(fonte, 'src'), { recursive: true });
      fs.writeFileSync(path.join(fonte, 'src', 'a.js'), 'x\n');
      const g = (args) => spawnSync('git', ['-C', fonte, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
      g(['init', '-q']); g(['add', '.']); g(['commit', '-qm', 'base']);
      return { fonte, g };
    };
    const limpo = temp(t); preparar(limpo);
    assert.equal(bash(limpo, corpo).status, 0, 'árvore limpa');
    const versionado = temp(t); { const { fonte, g } = preparar(versionado); fs.symlinkSync('/proc/self/environ', path.join(fonte, 'src', 'env.js')); g(['add', '.']); g(['commit', '-qm', 'link']); }
    // wc -l do BSD (macOS) alinha o número com espaços; no Linux do runner não.
    const r1 = bash(versionado, corpo); assert.equal(r1.status, 1); assert.match(r1.stdout, /link simbólico \(\s*1 no índice,\s*1 no disco\)/);
    const soDisco = temp(t); { const { fonte } = preparar(soDisco); fs.symlinkSync(path.join(fonte, 'src'), path.join(fonte, 'ciclo')); }
    const r2 = bash(soDisco, corpo); assert.equal(r2.status, 1); assert.match(r2.stdout, /\(\s*0 no índice,\s*1 no disco\)/);
    const dentroDoGit = temp(t); { const { fonte } = preparar(dentroDoGit); fs.symlinkSync('/etc/hosts', path.join(fonte, '.git', 'ligacao')); }
    assert.equal(bash(dentroDoGit, corpo).status, 0, '.git é ignorado');
  });

  test('resumo: escreve o motivo do PR desatualizado e a recusa por link simbólico; sem motivo, não declara análise não realizada', (t) => {
    const corpo = script(t, 'Resumo da análise');
    if (!corpo) return;
    const rodar = (env) => {
      const d = temp(t);
      const resumo = path.join(d, 'resumo.md');
      const r = bash(d, corpo, { HEAD_SHA: 'b'.repeat(40), EVENTO: 'pull_request', RUNNER_TEMP: d, GITHUB_STEP_SUMMARY: resumo, ...env });
      assert.equal(r.status, 0, r.stderr);
      return fs.readFileSync(resumo, 'utf8');
    };
    assert.match(rodar({ TIPO: 'pr-desatualizado', PR: '7', MOTIVO: 'PR #7 não contém a main atual (3 commit(s) atrás)', LINKS: '' }), /^- análise não realizada: PR #7 não contém a main atual \(3 commit\(s\) atrás\)$/m);
    assert.match(rodar({ TIPO: 'pr', PR: '7', MOTIVO: '', LINKS: 'failure' }), /^- análise não realizada: o commit analisado contém link simbólico$/m);
    assert.doesNotMatch(rodar({ TIPO: 'main', PR: '', MOTIVO: '', LINKS: 'success' }), /análise não realizada/);
  });

  test('A2: PR atualizado → tipo=pr; PR atrás da main → tipo=pr-desatualizado com motivo, sem falhar; resposta inválida → falha', (t) => {
    const corpo = script(t, 'Conferir a execução do CI');
    if (!corpo) return;
    const SHA = 'a'.repeat(40);
    const rodar = (atras) => {
      const d = temp(t);
      const bin = path.join(d, 'bin'); fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'gh'), [
        '#!/usr/bin/env bash',
        'case "$2" in',
        `  */actions/runs/*) printf '.github/workflows/ci.yml\\t${SHA}\\tsuccess\\tpull_request\\tdono/repo\\n' ;;`,
        `  */commits/*/pulls) printf '7\\tfeature/x\\n' ;;`,
        '  */compare/*) printf "%s\\n" "$ATRAS" ;;',
        '  *) exit 9 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const saida = path.join(d, 'saida');
      fs.writeFileSync(saida, '');
      const r = bash(d, corpo, { PATH: `${bin}:${process.env.PATH}`, REPOSITORIO: 'dono/repo', RUN_ID: '1', HEAD_SHA: SHA, EVENTO: 'pull_request', GITHUB_OUTPUT: saida, ATRAS: atras });
      return { status: r.status, saida: fs.readFileSync(saida, 'utf8') };
    };
    const ok = rodar('0');
    assert.equal(ok.status, 0); assert.match(ok.saida, /^tipo=pr$/m); assert.match(ok.saida, /^pr=7$/m); assert.doesNotMatch(ok.saida, /motivo=/);
    const atrasado = rodar('3');
    assert.equal(atrasado.status, 0); assert.match(atrasado.saida, /^tipo=pr-desatualizado$/m); assert.match(atrasado.saida, /^motivo=PR #7 não contém a main atual \(3 commit\(s\) atrás\)/m); assert.doesNotMatch(atrasado.saida, /^tipo=pr$/m);
    const invalido = rodar('abc');
    assert.equal(invalido.status, 1); assert.doesNotMatch(invalido.saida, /^tipo=/m);
  });
});
