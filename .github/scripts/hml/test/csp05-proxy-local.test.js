'use strict';
// CSP-05: políticas do proxy local (5800) tiradas do selo CSP-01 da release cujo Portal é exatamente a árvore servida.
// Só o módulo é exercitado: nenhum servidor, porta ou processo é criado.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.resolve(__dirname, '../../../..');
const S = require(path.join(RAIZ, 'deploy/hml/csp/selo-csp'));
const { gerarRelease } = require(path.join(RAIZ, '.github/scripts/hml/gerar-release'));
const L = () => require(path.join(RAIZ, 'deploy/hml/csp/proxy-local-csp'));

const COMMIT = '972bce7b77fc0cfef3d7fbb0fdb787abd7bd6c84';
const ROTULO = 'hml-20261206T120000-972bce7';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let base; let release; let seloArq; let selo;

const copiar = (de, para) => fs.cpSync(de, para, { recursive: true });
const recusa = (fn, codigo) => assert.throws(fn, (e) => { assert.equal(e.codigo, codigo, e.message); return true; });
const regravarSelo = (alterar) => {
  const s = JSON.parse(fs.readFileSync(seloArq)); alterar(s);
  for (const p of Object.values(s.politicas)) p.sha256 = sha(p.politica);
  const arq = path.join(base, `selo-${crypto.randomUUID()}.json`);
  fs.writeFileSync(arq, `${JSON.stringify(s, null, 2)}\n`);
  return arq;
};

before(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'csp05-'));
  release = path.join(base, 'release');
  gerarRelease({ saida: release, commit: COMMIT, rotulo: ROTULO, atual: true, agora: Date.parse('2026-12-06T12:00:00Z') });
  seloArq = path.join(base, 'selo-csp.json');
  fs.writeFileSync(seloArq, S.gerarSelo({ dir: release, commit: COMMIT, rotulo: ROTULO }));
  selo = JSON.parse(fs.readFileSync(seloArq));
});
after(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('CSP-05 — inicialização: pacote, selo e política coerentes', () => {
  test('aceita a árvore servida igual ao Portal da release e aplica a política de cada perfil', () => {
    const r = L().carregarPoliticasLocais({ release, selo: seloArq, raiz: path.join(release, 'portal') });
    assert.deepEqual(r.identidade, { commit: COMMIT, rotulo: ROTULO, seloSha256: sha(fs.readFileSync(seloArq)) });
    assert.equal(r.cspPara('/portal/'), selo.politicas.portal.politica);
    assert.equal(r.cspPara('/pages/dashboard.html'), selo.politicas.portal.politica);
    assert.equal(r.cspPara('/pages/atendimento-token.html'), selo.politicas.atendimento.politica);
    assert.equal(r.cspPara('/totem/previa.html'), selo.politicas.previa.politica);
    assert.equal(r.cspPara('/js/api.js'), null, 'CSP só em HTML, como no Nginx');
  });

  test('uma cópia idêntica fora da release também é aceita (o que vale é o conteúdo servido)', () => {
    const raiz = path.join(base, 'copia-ok'); copiar(path.join(release, 'portal'), raiz);
    assert.equal(L().carregarPoliticasLocais({ release, selo: seloArq, raiz }).cspPara('/portal/'), selo.politicas.portal.politica);
  });

  test('selo ausente ou ilegível: recusa', () => {
    recusa(() => L().carregarPoliticasLocais({ release, selo: path.join(base, 'nao-existe.json'), raiz: path.join(release, 'portal') }), 'SELO_AUSENTE');
    recusa(() => L().carregarPoliticasLocais({ release, selo: undefined, raiz: path.join(release, 'portal') }), 'SELO_AUSENTE');
  });

  test('política desatualizada no selo (hash removido, sha recalculado): recusa', () => {
    const arq = regravarSelo((s) => { s.politicas.portal.politica = s.politicas.portal.politica.replace(/ 'sha256-[^']+'/, ''); });
    recusa(() => L().carregarPoliticasLocais({ release, selo: arq, raiz: path.join(release, 'portal') }), 'INLINE_DIVERGENTE');
  });

  test('política da variante do Totem trocada: recusa', () => {
    const arq = regravarSelo((s) => { s.politicas.previa.politica = s.politicas.portal.politica; });
    recusa(() => L().carregarPoliticasLocais({ release, selo: arq, raiz: path.join(release, 'portal') }), 'VARIANTE_TOTEM');
  });

  test('selo de outra release: recusa', () => {
    const outra = path.join(base, 'outra');
    gerarRelease({ saida: outra, commit: 'a'.repeat(40), rotulo: 'hml-20261201T120000-aaaaaaa', atual: true, agora: Date.parse('2026-12-01T12:00:00Z') });
    const arq = path.join(base, 'selo-outra.json');
    fs.writeFileSync(arq, S.gerarSelo({ dir: outra, commit: 'a'.repeat(40), rotulo: 'hml-20261201T120000-aaaaaaa' }));
    recusa(() => L().carregarPoliticasLocais({ release, selo: arq, raiz: path.join(release, 'portal') }), 'IDENTIDADE_INVALIDA');
  });

  test('árvore servida divergente do pacote selado (HTML alterado, arquivo a mais, a menos ou link): recusa', () => {
    const casos = {
      alterado: (d) => fs.appendFileSync(path.join(d, 'portal', 'index.html'), '<script>x()</script>'),
      aMais: (d) => fs.writeFileSync(path.join(d, 'pages', 'nova.html'), '<!doctype html>'),
      aMenos: (d) => fs.rmSync(path.join(d, 'totem', 'previa.html')),
      link: (d) => { fs.rmSync(path.join(d, 'favicon.svg')); fs.symlinkSync(path.join(release, 'portal', 'favicon.svg'), path.join(d, 'favicon.svg')); },
    };
    for (const [nome, alterar] of Object.entries(casos)) {
      const raiz = path.join(base, `raiz-${nome}`); copiar(path.join(release, 'portal'), raiz); alterar(raiz);
      recusa(() => L().carregarPoliticasLocais({ release, selo: seloArq, raiz }), 'PACOTE_DIVERGENTE');
    }
  });

  test('release sem os arquivos de identidade: recusa', () => {
    recusa(() => L().carregarPoliticasLocais({ release: path.join(release, 'portal'), selo: seloArq, raiz: path.join(release, 'portal') }), 'RELEASE_INVALIDA');
  });
});

describe('CSP-05 — durante o serviço: o arquivo entregue precisa ser o selado', () => {
  test('conferirArquivo aceita os bytes do manifesto e recusa qualquer outro conteúdo ou caminho', () => {
    const r = L().carregarPoliticasLocais({ release, selo: seloArq, raiz: path.join(release, 'portal') });
    const bytes = fs.readFileSync(path.join(release, 'portal', 'portal', 'index.html'));
    assert.equal(r.conferirArquivo('portal/index.html', bytes), true);
    assert.equal(r.conferirArquivo('portal/index.html', Buffer.concat([bytes, Buffer.from(' ')])), false);
    assert.equal(r.conferirArquivo('pages/inexistente.html', bytes), false);
  });
});
