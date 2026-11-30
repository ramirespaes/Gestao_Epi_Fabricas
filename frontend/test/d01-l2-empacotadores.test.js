'use strict';

const { describe, test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * D01 L2 (duplicação SonarCloud): os dois empacotadores passam a usar publicacao/empacotamento-comum.js para o que era
 * idêntico. A caracterização fixa código, mensagem e efeito de cada recusa nos dois módulos, inclusive a ordem das
 * validações, que difere entre eles; o restante da regressão está em publicacao*.test.js e sonar-c02.test.js.
 */

const RAIZ = path.resolve(__dirname, '..');
const COMUM = path.join(RAIZ, 'publicacao', 'empacotamento-comum.js');
const cliente = require('../publicacao/empacotar');
const painel = require('../publicacao/empacotar-painel');

const temporarios = [];
afterEach(() => {
  while (temporarios.length) fs.rmSync(temporarios.pop(), { recursive: true, force: true });
});

function escrever(raiz, rel, conteudo) {
  const abs = path.join(raiz, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, conteudo);
}

// Frontend mínimo para os dois empacotadores, com links simbólicos para dentro e para fora dele.
function montar() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'epi-d01-l2-'));
  temporarios.push(base);
  const raiz = path.join(base, 'frontend');
  escrever(raiz, 'pages/a.html', '<link rel="stylesheet" href="../css/a.css"><script src="../js/a.js"></script>');
  escrever(raiz, 'css/a.css', 'body{background:url("../img/x.png")}');
  escrever(raiz, 'js/a.js', 'void 0;');
  escrever(raiz, 'img/x.png', 'png');
  escrever(raiz, 'painel-privado/p.html', '<link rel="stylesheet" href="p.css"><script src="p.js"></script>');
  escrever(raiz, 'painel-privado/p.css', 'a{background:url(x.png)}');
  escrever(raiz, 'painel-privado/p.js', 'void 0;');
  escrever(raiz, 'painel-privado/x.png', 'png');
  escrever(base, 'externo/x.js', 'void 0;');
  fs.symlinkSync('../js/a.js', path.join(raiz, 'pages', 'link.js'));
  fs.symlinkSync('p.js', path.join(raiz, 'painel-privado', 'link.js'));
  fs.symlinkSync('../../externo/x.js', path.join(raiz, 'pages', 'fora.js'));
  fs.symlinkSync('../../externo', path.join(raiz, 'pages', 'ext'));
  fs.symlinkSync('../../externo', path.join(raiz, 'painel-privado', 'ext'));
  fs.symlinkSync(raiz, path.join(base, 'atalho'));
  let n = 0;
  return { base, raiz, saida: () => path.join(base, `saida-${(n += 1)}`) };
}

const BASE = {
  cliente: ['pages/a.html', 'css/a.css', 'js/a.js', 'img/x.png'],
  painel: ['painel-privado/p.html', 'painel-privado/p.css', 'painel-privado/p.js', 'painel-privado/x.png'],
};
const MODULOS = { cliente, painel };

// Resultado observável de uma chamada: recusa (código e mensagem, com o temporário neutralizado) ou sucesso, e se escreveu.
function observar(f, fn, saida) {
  try {
    const r = fn();
    return { ok: true, arquivos: r.arquivos, escreveu: fs.existsSync(saida) };
  } catch (erro) {
    return { codigo: erro.codigo, mensagem: erro.message.split(f.base).join('<T>'), escreveu: fs.existsSync(saida) };
  }
}
const recusa = (codigo, mensagem) => ({ codigo, mensagem, escreveu: false });

function entradas(qual, extras, preparar) {
  const f = montar();
  if (preparar) preparar(f);
  const saida = f.saida();
  return observar(f, () => MODULOS[qual].empacotar({ saida, arquivos: [...BASE[qual], ...extras], raiz: f.raiz }), saida);
}

describe('D01 L2 — caracterização das entradas (mesmo resultado antes e depois)', () => {
  const comuns = [
    ['vazia', '', recusa('ENTRADA_INVALIDA', 'entrada não canônica: ""')],
    ['absoluta', '/x', recusa('ENTRADA_INVALIDA', 'entrada não canônica: "/x"')],
    ['barra invertida', 'a\\b', recusa('ENTRADA_INVALIDA', 'entrada não canônica: "a\\\\b"')],
    ['ponto inicial', './x', recusa('ENTRADA_INVALIDA', 'entrada não canônica: "./x"')],
    ['subida no meio', 'pages/../js/a.js', recusa('ENTRADA_INVALIDA', 'entrada não canônica: "pages/../js/a.js"')],
    ['subida pura', '..', recusa('ENTRADA_INVALIDA', 'entrada não canônica: ".."')],
  ];
  for (const qual of ['cliente', 'painel']) {
    for (const [nome, entrada, esperado] of comuns) {
      test(`${qual}: entrada ${nome}`, () => assert.deepEqual(entradas(qual, [entrada]), esperado));
    }
    test(`${qual}: duplicada e lista vazia`, () => {
      assert.deepEqual(entradas(qual, [BASE[qual][0]]), recusa('ENTRADA_INVALIDA', `entrada duplicada: ${BASE[qual][0]}`));
      const f = montar();
      const saida = f.saida();
      assert.deepEqual(observar(f, () => MODULOS[qual].empacotar({ saida, arquivos: [], raiz: f.raiz }), saida), recusa('ENTRADA_INVALIDA', 'allowlist vazia'));
    });
  }

  test('cliente: diretório, ausente, links simbólicos e caminho real fora do frontend', () => {
    assert.deepEqual(entradas('cliente', ['pages']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: pages'));
    assert.deepEqual(entradas('cliente', ['pages/nao.html']), recusa('ARQUIVO_AUSENTE', 'arquivo inexistente: pages/nao.html'));
    assert.deepEqual(entradas('cliente', ['pages/link.js']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: pages/link.js'));
    assert.deepEqual(entradas('cliente', ['pages/fora.js']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: pages/fora.js'));
    assert.deepEqual(entradas('cliente', ['pages/ext/x.js']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: pages/ext/x.js'));
  });

  test('painel: diretório, ausente, links simbólicos e caminho real fora do frontend', () => {
    assert.deepEqual(entradas('painel', ['painel-privado']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: painel-privado'));
    assert.deepEqual(entradas('painel', ['painel-privado/nao.html']), recusa('ARQUIVO_AUSENTE', 'arquivo inexistente: painel-privado/nao.html'));
    assert.deepEqual(entradas('painel', ['painel-privado/link.js']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: painel-privado/link.js'));
    assert.deepEqual(entradas('painel', ['painel-privado/ext/x.js']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: painel-privado/ext/x.js'));
  });

  test('ordem das recusas: o cliente aplica NUNCA_PUBLICAR antes de olhar o arquivo; o painel, depois', () => {
    assert.deepEqual(entradas('cliente', ['js/main.js']), recusa('NUNCA_PUBLICAR', 'js/main.js nunca entra no pacote do cliente'));
    assert.deepEqual(entradas('cliente', ['painel-privado/p.js']), recusa('NUNCA_PUBLICAR', 'painel-privado/p.js nunca entra no pacote do cliente'));
    assert.deepEqual(entradas('painel', ['js/nao-existe.js']), recusa('ARQUIVO_AUSENTE', 'arquivo inexistente: js/nao-existe.js'));
    assert.deepEqual(entradas('painel', ['js/a.js']), recusa('NUNCA_PUBLICAR', 'js/a.js nunca entra no pacote do Painel Privado'));
    assert.deepEqual(entradas('painel', ['pages/link.js']), recusa('ENTRADA_INVALIDA', 'não é arquivo regular dentro do frontend: pages/link.js'));
  });
});

describe('D01 L2 — caracterização das referências carregadas', () => {
  const pagina = (qual, html) => entradas(qual, [qual === 'cliente' ? 'pages/r.html' : 'painel-privado/r.html'],
    (f) => escrever(f.raiz, qual === 'cliente' ? 'pages/r.html' : 'painel-privado/r.html', html));
  const ok = (qual, extra) => ({ ok: true, arquivos: [...BASE[qual], extra].sort(), escreveu: true });

  test('cliente', () => {
    const r = 'pages/r.html';
    assert.deepEqual(pagina('cliente', '<img src="%2e%2e/%2e%2e/segredo.png">'), recusa('RECURSO_FORA_DA_ALLOWLIST', `${r} carrega %2e%2e/%2e%2e/segredo.png, que não está na allowlist`));
    assert.deepEqual(pagina('cliente', '<img src="..%2F..%2Fsegredo.png">'), recusa('RECURSO_FORA_DA_ALLOWLIST', `${r} carrega ..%2F..%2Fsegredo.png, que não está na allowlist`));
    assert.deepEqual(pagina('cliente', '<img src="%E0%A4%A.png">'), recusa('RECURSO_FORA_DA_ALLOWLIST', `${r} carrega %E0%A4%A.png, que não está na allowlist`));
    assert.deepEqual(pagina('cliente', '<img src="/img/y.png">'), recusa('RECURSO_FORA_DA_ALLOWLIST', `${r} carrega /img/y.png, que não está na allowlist`));
    assert.deepEqual(pagina('cliente', '<script src="//host/x.js"></script>'), recusa('SCRIPT_EXTERNO', `${r} carrega script de fora do pacote: //host/x.js`));
    assert.deepEqual(pagina('cliente', '<img src="/img/x.png">'), ok('cliente', r));
    assert.deepEqual(pagina('cliente', '<img src="../img/x.png?v=1#a">'), ok('cliente', r));
    assert.deepEqual(pagina('cliente', '<link rel="stylesheet" href="data:text/css,a">'), ok('cliente', r));
  });

  test('painel', () => {
    const r = 'painel-privado/r.html';
    assert.deepEqual(pagina('painel', '<img src="%2e%2e/%2e%2e/segredo.png">'), recusa('RECURSO_FORA_DA_ALLOWLIST', `${r} carrega %2e%2e/%2e%2e/segredo.png, que não está na allowlist`));
    assert.deepEqual(pagina('painel', '<img src="%E0%A4%A.png">'), recusa('RECURSO_FORA_DA_ALLOWLIST', `${r} carrega %E0%A4%A.png, que não está na allowlist`));
    assert.deepEqual(pagina('painel', '<script src="//host/x.js"></script>'), recusa('SCRIPT_EXTERNO', `${r} carrega script de fora do pacote: //host/x.js`));
    assert.deepEqual(pagina('painel', '<link rel="stylesheet" href="data:text/css,a">'), recusa('RECURSO_EXTERNO', `${r} carrega recurso de fora do pacote: data:text/css,a`));
    assert.deepEqual(pagina('painel', '<a href="fora.html">x</a>'), recusa('LINK_FORA_DO_PACOTE', `${r} leva a fora.html, que não está no pacote`));
    assert.deepEqual(pagina('painel', '<iframe src="p.html"></iframe>'), recusa('HTML_PERIGOSO', `${r} usa <iframe, recusado no pacote do Painel`));
    assert.deepEqual(pagina('painel', '<img src="/painel-privado/x.png">'), ok('painel', r));
    assert.deepEqual(pagina('painel', '<img src="x.png?v=1#a">'), ok('painel', r));
    assert.deepEqual(entradas('painel', ['painel-privado/r.css'], (f) => escrever(f.raiz, 'painel-privado/r.css', '@import "y.css";')),
      recusa('RECURSO_FORA_DA_ALLOWLIST', 'painel-privado/r.css carrega y.css, que não está na allowlist'));
    assert.deepEqual(entradas('painel', ['vendor/qrcode-generator-2.0.4.js'], (f) => escrever(f.raiz, 'vendor/qrcode-generator-2.0.4.js', 'alterado')),
      recusa('INTEGRIDADE_DIVERGENTE', 'vendor/qrcode-generator-2.0.4.js tem SHA-256 diferente do fixado'));
  });
});

describe('D01 L2 — caracterização da saída, da verificação e da falha na cópia', () => {
  for (const qual of ['cliente', 'painel']) {
    test(`${qual}: saída ausente, dentro do frontend (direto e por link simbólico), ocupada ou arquivo`, () => {
      const f = montar();
      const m = MODULOS[qual];
      const tentar = (saida) => observar(f, () => m.empacotar({ saida, arquivos: BASE[qual], raiz: f.raiz }), saida || f.saida());
      assert.deepEqual(tentar(''), recusa('SAIDA_INVALIDA', 'informe o diretório de saída (--saida)'));
      assert.deepEqual(tentar(undefined), recusa('SAIDA_INVALIDA', 'informe o diretório de saída (--saida)'));
      assert.deepEqual(tentar(path.join(f.raiz, 'dist')), recusa('SAIDA_INVALIDA', 'a saída não pode ficar dentro do código-fonte do frontend'));
      assert.deepEqual(tentar(path.join(f.base, 'atalho', 'dist')), recusa('SAIDA_INVALIDA', 'a saída não pode ficar dentro do código-fonte do frontend'));
      const ocupada = f.saida();
      escrever(ocupada, 'sobra.txt', 'x');
      assert.deepEqual(tentar(ocupada), { codigo: 'SAIDA_INVALIDA', mensagem: `a saída precisa ser um diretório novo ou vazio: ${ocupada.split(f.base).join('<T>')}`, escreveu: true });
      assert.deepEqual(fs.readdirSync(ocupada), ['sobra.txt']);
      const arquivo = path.join(f.base, 'um-arquivo');
      fs.writeFileSync(arquivo, 'x');
      assert.equal(tentar(arquivo).mensagem, 'a saída precisa ser um diretório novo ou vazio: <T>/um-arquivo');
      const vazia = f.saida();
      fs.mkdirSync(vazia);
      assert.deepEqual(tentar(vazia), { ok: true, arquivos: [...BASE[qual]].sort(), escreveu: true });
    });

    test(`${qual}: verificarPacote detecta arquivo a mais, a menos e item que não é arquivo regular`, () => {
      const f = montar();
      const m = MODULOS[qual];
      const saida = f.saida();
      const r = m.empacotar({ saida, arquivos: BASE[qual], raiz: f.raiz });
      const opcoes = qual === 'cliente' ? BASE[qual] : { arquivos: BASE[qual], manifesto: r.manifesto };
      const verificar = () => observar(f, () => { m.verificarPacote(saida, opcoes); return { arquivos: null }; }, saida);
      assert.deepEqual(verificar(), { ok: true, arquivos: null, escreveu: true });
      escrever(saida, 'z/extra.txt', 'x');
      assert.equal(verificar().mensagem, 'pacote diferente da allowlist — a mais: [z/extra.txt]; a menos: []');
      fs.rmSync(path.join(saida, 'z'), { recursive: true });
      const removido = BASE[qual][2];
      fs.renameSync(path.join(saida, removido), path.join(f.base, 'guardado'));
      assert.equal(verificar().mensagem, `pacote diferente da allowlist — a mais: []; a menos: [${removido}]`);
      fs.symlinkSync(path.join(f.base, 'guardado'), path.join(saida, removido));
      assert.deepEqual(verificar(), { codigo: 'PACOTE_DIVERGENTE', mensagem: `item que não é arquivo regular no pacote: ${removido}`, escreveu: true });
      if (qual === 'painel') {
        fs.rmSync(path.join(saida, removido));
        fs.writeFileSync(path.join(saida, removido), 'alterado');
        assert.equal(verificar().mensagem, `conteúdo diferente do manifesto: ${removido}`);
      }
    });

    test(`${qual}: falha no meio da cópia — o cliente deixa o que copiou; o painel desfaz só o que escreveu`, (t) => {
      const original = fs.copyFileSync;
      let copias = 0;
      t.mock.method(fs, 'copyFileSync', (...args) => {
        copias += 1;
        if (copias === 2) throw new Error('falha simulada');
        return original(...args);
      });
      const f = montar();
      const nova = f.saida();
      const r1 = observar(f, () => MODULOS[qual].empacotar({ saida: nova, arquivos: BASE[qual], raiz: f.raiz }), nova);
      assert.deepEqual(r1, { codigo: undefined, mensagem: 'falha simulada', escreveu: qual === 'cliente' });
      // A pasta do segundo arquivo já foi criada quando a cópia falha.
      if (qual === 'cliente') assert.deepEqual(fs.readdirSync(nova).sort(), ['css', 'pages']);
      copias = 0;
      const existente = f.saida();
      fs.mkdirSync(existente);
      observar(f, () => MODULOS[qual].empacotar({ saida: existente, arquivos: BASE[qual], raiz: f.raiz }), existente);
      assert.deepEqual(fs.readdirSync(existente).sort(), qual === 'cliente' ? ['css', 'pages'] : [], 'o destino vazio prévio fica vazio no painel');
    });
  }

  test('toda cópia usa COPYFILE_EXCL: nenhum arquivo do pacote é sobrescrito', (t) => {
    const original = fs.copyFileSync;
    const modos = [];
    t.mock.method(fs, 'copyFileSync', (origem, destino, modo) => { modos.push(modo); return original(origem, destino, modo); });
    for (const qual of ['cliente', 'painel']) {
      const f = montar();
      MODULOS[qual].empacotar({ saida: f.saida(), arquivos: BASE[qual], raiz: f.raiz });
    }
    assert.equal(modos.length, BASE.cliente.length + BASE.painel.length);
    assert.ok(modos.every((m) => m === fs.constants.COPYFILE_EXCL));
  });

  test('lerAllowlist recusa arquivo sem a lista, cada um com a própria mensagem', () => {
    const f = montar();
    const arquivo = path.join(f.base, 'lista.json');
    fs.writeFileSync(arquivo, '{"outra": []}');
    assert.throws(() => cliente.lerAllowlist(arquivo), { codigo: 'ENTRADA_INVALIDA', message: 'allowlist sem a lista "arquivos"' });
    assert.throws(() => painel.lerAllowlist(arquivo), { codigo: 'ENTRADA_INVALIDA', message: 'allowlist do Painel sem a lista "arquivos"' });
  });
});

describe('D01 L2 — superfície e classes de erro independentes', () => {
  test('mesmos exports de antes, cada módulo com a própria ErroPublicacao', () => {
    assert.deepEqual(Object.keys(cliente).sort(), ['ErroPublicacao', 'NUNCA_PUBLICAR', 'empacotar', 'lerAllowlist', 'verificarPacote']);
    assert.deepEqual(Object.keys(painel).sort(), ['COMPARTILHADOS_PERMITIDOS', 'ErroPublicacao', 'HASHES_FIXOS', 'empacotar', 'lerAllowlist', 'verificarPacote']);
    assert.notEqual(cliente.ErroPublicacao, painel.ErroPublicacao);
    for (const [m, outro] of [[cliente, painel], [painel, cliente]]) {
      const f = montar();
      try {
        m.empacotar({ saida: '', arquivos: m === cliente ? BASE.cliente : BASE.painel, raiz: f.raiz });
        assert.fail('deveria recusar');
      } catch (erro) {
        assert.ok(erro instanceof m.ErroPublicacao, 'erro da classe do próprio módulo');
        assert.ok(!(erro instanceof outro.ErroPublicacao), 'e não da classe do outro');
        assert.equal(erro.name, 'ErroPublicacao');
      }
    }
  });
});

describe('D01 L2 — módulo comum neutro', () => {
  const semComentarios = (texto) => texto.split('\n').filter((l) => !/^\s*(?:\/\/|\/\*|\*)/.test(l)).join('\n');

  test('existe, depende só de node:fs e node:path, não importa empacotador e não define ErroPublicacao', () => {
    assert.ok(fs.existsSync(COMUM), 'publicacao/empacotamento-comum.js ausente');
    const codigo = semComentarios(fs.readFileSync(COMUM, 'utf8'));
    assert.deepEqual([...codigo.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]).sort(), ['node:fs', 'node:path']);
    assert.doesNotMatch(codigo, /class\s+ErroPublicacao/);
  });

  test('não é publicado: fora das duas allowlists e de qualquer pacote', () => {
    for (const lista of [cliente.lerAllowlist(), painel.lerAllowlist()]) {
      assert.ok(!lista.includes('publicacao/empacotamento-comum.js'));
      assert.ok(!lista.some((f) => f.startsWith('publicacao/')));
    }
  });

  test('os dois empacotadores usam o módulo comum, não se importam e não repetem as funções compartilhadas', () => {
    for (const rel of ['publicacao/empacotar.js', 'publicacao/empacotar-painel.js']) {
      const codigo = semComentarios(fs.readFileSync(path.join(RAIZ, rel), 'utf8'));
      assert.match(codigo, /require\('\.\/empacotamento-comum'\)/, rel);
      assert.match(codigo, /class ErroPublicacao extends Error/, `${rel}: classe própria`);
      for (const nome of ['absoluto', 'dentroDe', 'caminhoReal', 'valoresDoAtributo', 'validarSaida', 'listarPacote']) {
        assert.doesNotMatch(codigo, new RegExp(`function ${nome}\\(`), `${rel}: ${nome} vem do módulo comum`);
      }
    }
  });
});
