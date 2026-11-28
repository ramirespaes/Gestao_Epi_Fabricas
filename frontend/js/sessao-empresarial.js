(function (global) {
  'use strict';

  /**
   * EpiSessaoEmpresarial — sessão empresarial REAL para as páginas de
   * frontend/pages/ (Bloco 9, Etapa C, Parte C0).
   *
   * Camada comum que substitui, nas páginas integradas, qualquer login
   * próprio (o formulário antigo por CNPJ das telas do Incremento 8 e o
   * login simulado de js/main.js). A única fonte de "quem está usando e em
   * qual empresa" passa a ser o servidor:
   *
   *   GET  /api/auth/me          sessão empresarial (cookie HttpOnly gepi_sessao)
   *                              -> { usuario, empresa } | 401
   *   GET  /api/auth/global/me   só para saber se há mais de uma empresa
   *                              (exibir "Trocar de empresa"); não autoriza nada
   *   POST /api/auth/global/logout  "Sair" (encerra sessão global e empresarial)
   *
   * Sem sessão válida (401, ou resposta sem o formato esperado) a página é
   * levada ao Portal do Cliente (frontend/portal/), que faz o login global
   * e a seleção de empresa. "Trocar de empresa" também é do Portal: ele
   * revalida o vínculo no servidor e revoga a sessão anterior.
   *
   * O QUE ESTE MÓDULO NUNCA FAZ:
   *   - não lê nem grava token, sessão ou identidade em localStorage,
   *     sessionStorage, cookie legível ou URL (a sessão vive só no cookie
   *     HttpOnly, invisível a este código);
   *   - não usa js/db-api.js (banco simulado epi_db_v2) nem js/main.js
   *     (login simulado) — as páginas integradas não carregam esses
   *     arquivos;
   *   - não decide autorização: o contexto em memória serve para EXIBIR
   *     nome, empresa e perfil. Cada operação continua sendo autorizada
   *     pelo backend (RBAC), que responde 401/403 quando for o caso.
   *
   * O QUE ELE LIMPA, POR DEFESA: rastros do protótipo que poderiam ser
   * confundidos com uma sessão — a chave 'epi-session-user' que js/main.js
   * grava em localStorage, sessionStorage e cookie legível, e o parâmetro
   * ?_s=<base64> que js/main.js acrescenta aos links do menu. Isso impede
   * que uma página do protótipo, aberta depois no mesmo navegador, se
   * apresente como "logada" com o usuário de exemplo enquanto há uma
   * empresa real autenticada. O banco simulado (epi_db_v2) NÃO é apagado:
   * pertence às páginas ainda não integradas e não é lido aqui.
   *
   * A `janela` (location, history, storages, document) é injetável para
   * teste sem navegador, como o `fetch` em js/api-http.js.
   */

  var PORTAL = {
    login: '../portal/index.html',
    empresas: '../portal/empresas.html',
    inicio: '../portal/inicio.html',
    trocarSenha: '../portal/trocar-senha.html',
  };

  // Rastros do protótipo (js/main.js): SESSION_KEY e o parâmetro de URL.
  var CHAVE_SESSAO_LEGADA = 'epi-session-user';
  var PARAMETRO_SESSAO_LEGADA = '_s';

  var PERFIS = ['MASTER', 'ADMINISTRADOR', 'SUPERVISOR', 'USUARIO'];
  var ROTULOS_PERFIL = { MASTER: 'Master', ADMINISTRADOR: 'Administrador', SUPERVISOR: 'Supervisor', USUARIO: 'Usuário' };

  var MENSAGENS = {
    VERIFICANDO: 'Verificando sua sessão…',
    FALHA: 'Não foi possível confirmar sua sessão agora. Verifique a conexão e tente novamente pelo Portal do Cliente.',
    IP_NAO_PERMITIDO: 'Seu acesso a esta empresa não é permitido a partir deste endereço de rede. Procure o administrador da empresa ou volte ao Portal do Cliente.',
    FALHA_SAIDA: 'Não foi possível confirmar a saída com o servidor. Sua sessão pode continuar ativa. Verifique a conexão e clique em Sair novamente.',
  };

  var janelaInjetada = null;
  var contextoAtual = null;
  // Quem quer ser consultado quando a página volta pelo histórico com a MESMA
  // sessão (EpiPermissoes, desde a 12G-1). Uma lista por montar(): cada página
  // tem a sua.
  var ouvintesDaRevalidacao = [];

  function janela() { return janelaInjetada || global; }

  function http() {
    var cliente = global.EpiHttp;
    if (!cliente) {
      throw new Error('EpiHttp não carregado: inclua js/api-http.js antes de js/sessao-empresarial.js');
    }
    return cliente;
  }

  function inteiroPositivo(v) { return typeof v === 'number' && Number.isFinite(v) && Math.floor(v) === v && v > 0; }
  function texto(v) { return typeof v === 'string' && v.length > 0; }

  /**
   * Aceita só o formato que o backend devolve; copia apenas os campos de
   * exibição (lista explícita). Qualquer outra coisa é tratada como
   * ausência de sessão — nunca como sessão parcial.
   */
  function validarContexto(dados) {
    if (!dados || typeof dados !== 'object') return null;
    var u = dados.usuario;
    var e = dados.empresa;
    if (!u || !e) return null;
    if (!inteiroPositivo(u.id) || !texto(u.nome) || PERFIS.indexOf(u.perfil) === -1) return null;
    if (!inteiroPositivo(e.id) || !texto(e.nome)) return null;
    return {
      usuario: { id: u.id, nome: u.nome, email: typeof u.email === 'string' ? u.email : null, perfil: u.perfil },
      empresa: { id: e.id, nome: e.nome, cnpj: typeof e.cnpj === 'string' ? e.cnpj : null },
    };
  }

  function copiar(ctx) {
    return ctx === null ? null : {
      usuario: { id: ctx.usuario.id, nome: ctx.usuario.nome, email: ctx.usuario.email, perfil: ctx.usuario.perfil },
      empresa: { id: ctx.empresa.id, nome: ctx.empresa.nome, cnpj: ctx.empresa.cnpj },
    };
  }

  /** Remove a "sessão" do protótipo das três camadas onde js/main.js a grava. Nunca lança. */
  function removerSessaoLegada(j) {
    try { if (j.localStorage) j.localStorage.removeItem(CHAVE_SESSAO_LEGADA); } catch (e) { /* armazenamento indisponível */ }
    try { if (j.sessionStorage) j.sessionStorage.removeItem(CHAVE_SESSAO_LEGADA); } catch (e) { /* idem */ }
    try { if (j.document) j.document.cookie = CHAVE_SESSAO_LEGADA + '=; path=/; max-age=0'; } catch (e) { /* idem */ }
  }

  /** Tira ?_s= da barra de endereço sem recarregar. Devolve true se havia. */
  function removerParametroDaUrl(j) {
    var loc = j.location;
    if (!loc || typeof loc.search !== 'string' || loc.search.length === 0) return false;
    var parametros = new URLSearchParams(loc.search);
    if (!parametros.has(PARAMETRO_SESSAO_LEGADA)) return false;
    parametros.delete(PARAMETRO_SESSAO_LEGADA);
    var resto = parametros.toString();
    if (j.history && typeof j.history.replaceState === 'function') {
      j.history.replaceState(null, '', loc.pathname + (resto ? '?' + resto : '') + (loc.hash || ''));
    }
    return true;
  }

  function irPara(destino) {
    var j = janela();
    j.location.replace(PORTAL[destino] || PORTAL.login);
  }

  /**
   * Confirma a sessão empresarial no servidor.
   *
   * @returns {Promise<{autenticado: true, contexto: object, podeTrocar: boolean}
   *   | {autenticado: false, motivo: 'SEM_SESSAO'|'RESPOSTA_INVALIDA'|'FALHA'}>}
   *   SEM_SESSAO e RESPOSTA_INVALIDA já redirecionaram ao Portal. FALHA
   *   (rede, 5xx) não redireciona: a página mostra o aviso — mandar ao
   *   login por uma queda de rede apagaria o contexto sem motivo.
   */
  async function iniciar(opcoes) {
    var o = opcoes || {};
    janelaInjetada = o.janela || null;
    var j = janela();
    contextoAtual = null;

    removerParametroDaUrl(j);
    removerSessaoLegada(j);

    var resposta = await http().requisitar('GET', '/auth/me');
    if (!resposta.ok) {
      if (resposta.status === 401) {
        irPara('login');
        return { autenticado: false, motivo: 'SEM_SESSAO' };
      }
      // Senha provisória: o servidor recusa tudo até a troca; a página vai à troca do Portal.
      if (resposta.status === 403 && resposta.codigo === 'TROCA_SENHA_OBRIGATORIA') {
        irPara('trocarSenha');
        return { autenticado: false, motivo: 'TROCA_SENHA_OBRIGATORIA' };
      }
      // Restrição por IP do usuário na empresa (decidida só no servidor): a
      // sessão existe, mas não vale deste endereço; a tela fica fechada.
      if (resposta.status === 403 && resposta.codigo === 'ACESSO_IP_NAO_PERMITIDO') {
        return { autenticado: false, motivo: 'FALHA', mensagem: MENSAGENS.IP_NAO_PERMITIDO };
      }
      return { autenticado: false, motivo: 'FALHA' };
    }

    var ctx = validarContexto(resposta.dados);
    if (ctx === null) {
      irPara('login');
      return { autenticado: false, motivo: 'RESPOSTA_INVALIDA' };
    }
    contextoAtual = ctx;
    // Configurações: a aparência da pessoa (tema e modo visual) vem com
    // /auth/me e é aplicada em toda página integrada; o servidor sempre vence
    // o cache de pintura inicial de js/tema.js.
    if (global.EpiTema && typeof global.EpiTema.aplicarPreferencias === 'function' && resposta.dados && resposta.dados.preferencias) {
      global.EpiTema.aplicarPreferencias(resposta.dados.preferencias);
    }

    // Só apresentação: "Trocar de empresa" aparece quando a pessoa tem
    // mais de uma empresa autorizada. Falha aqui não derruba a página.
    var podeTrocar = false;
    try {
      var global_ = await http().requisitar('GET', '/auth/global/me');
      podeTrocar = !!(global_.ok && global_.dados && Array.isArray(global_.dados.empresas) && global_.dados.empresas.length > 1);
    } catch (e) {
      podeTrocar = false;
    }

    return { autenticado: true, contexto: copiar(ctx), podeTrocar: podeTrocar };
  }

  /** 401 durante o uso: o servidor encerrou a sessão. Volta ao Portal. */
  function sessaoEncerrada() {
    contextoAtual = null;
    irPara('login');
  }

  /**
   * "Sair": pede ao servidor o encerramento das sessões global e
   * empresarial e SÓ ENTÃO vai ao Portal (correção pós-auditoria da C0).
   *
   * A saída só é tratada como concluída com resposta 2xx do backend: é
   * ele quem revoga as sessões e remove os cookies HttpOnly (que este
   * código não consegue ler nem apagar). Falha de rede ou resposta de erro
   * NÃO confirmam nada. Nesse caso a página continua onde está, com o
   * contexto intacto, e a pessoa pode tentar de novo. Nunca se afirma uma
   * revogação que não aconteceu.
   *
   * @returns {Promise<{ok: true} | {ok: false, motivo: 'REDE'|'HTTP', status: number, mensagem: string}>}
   */
  async function sair() {
    var resposta;
    try {
      resposta = await http().requisitar('POST', '/auth/global/logout');
    } catch (erro) {
      return { ok: false, motivo: 'REDE', status: 0, mensagem: MENSAGENS.FALHA_SAIDA };
    }
    if (!resposta || !resposta.ok) {
      var status = resposta && typeof resposta.status === 'number' ? resposta.status : 0;
      return { ok: false, motivo: status === 0 ? 'REDE' : 'HTTP', status: status, mensagem: MENSAGENS.FALHA_SAIDA };
    }
    contextoAtual = null;
    // A aparência é da pessoa que saiu: o cache de pintura não fica para a próxima.
    if (global.EpiTema && typeof global.EpiTema.limparCache === 'function') global.EpiTema.limparCache();
    irPara('login');
    return { ok: true };
  }

  /** "Trocar de empresa": a escolha e a revalidação são do Portal. */
  function trocarEmpresa() {
    irPara('empresas');
  }

  function rotuloIdentificacao(ctx) {
    if (!ctx) return '';
    return ctx.usuario.nome + ' · ' + ctx.empresa.nome + ' · ' + (ROTULOS_PERFIL[ctx.usuario.perfil] || ctx.usuario.perfil);
  }

  /**
   * Liga a sessão aos elementos comuns da página: tela de verificação,
   * identificação, "Sair" e "Trocar de empresa". Devolve o contexto quando
   * a sessão é válida, ou null (a página não carrega dado nenhum).
   *
   * "Sair": o botão fica desabilitado enquanto o servidor responde. Com a
   * saída confirmada, `aoEncerrar` limpa a tela e a página vai ao Portal.
   * Sem confirmação, a tela NÃO é limpa (a sessão pode continuar ativa),
   * `aoFalharSaida(mensagem)` exibe o aviso e o botão volta a ficar
   * disponível para uma nova tentativa.
   *
   * `usuario` e `empresa` são opcionais: o bloco de conta do Dashboard mostra
   * o nome e a empresa separados, sempre como texto. `conteudo`, também
   * opcional, é o conteúdo protegido: na volta pelo histórico ele fica oculto
   * durante a revalidação e só volta ao estado anterior se ela liberar.
   *
   * @param {{elementos: {tela, mensagem, linkPortal, identificacao, usuario, empresa, botaoSair, botaoTrocar, conteudo},
   *          aoEncerrar?: Function, aoFalharSaida?: Function, janela?: object}} opcoes
   */
  async function montar(opcoes) {
    var o = opcoes || {};
    var el = o.elementos || {};
    var aoEncerrar = typeof o.aoEncerrar === 'function' ? o.aoEncerrar : function () {};
    var aoFalharSaida = typeof o.aoFalharSaida === 'function' ? o.aoFalharSaida : function () {};
    var ouvintes = [];
    ouvintesDaRevalidacao = ouvintes;

    if (el.mensagem) el.mensagem.textContent = MENSAGENS.VERIFICANDO;

    var r;
    try {
      r = await iniciar({ janela: o.janela });
    } catch (erro) {
      r = { autenticado: false, motivo: 'FALHA' };
    }

    if (!r.autenticado) {
      if (r.motivo === 'FALHA') {
        if (el.mensagem) el.mensagem.textContent = r.mensagem || MENSAGENS.FALHA;
        if (el.linkPortal) el.linkPortal.style.display = '';
      }
      return null;
    }

    if (el.identificacao) el.identificacao.textContent = rotuloIdentificacao(r.contexto);
    mostrarConta(el, r.contexto);
    if (el.botaoTrocar) {
      el.botaoTrocar.style.display = r.podeTrocar ? '' : 'none';
      el.botaoTrocar.addEventListener('click', function () { aoEncerrar(); trocarEmpresa(); });
    }
    if (el.botaoSair) {
      el.botaoSair.addEventListener('click', function () {
        if (el.botaoSair.disabled) return;
        el.botaoSair.disabled = true;
        return sair().then(function (resultado) {
          if (resultado.ok) {
            aoEncerrar();
            return resultado;
          }
          el.botaoSair.disabled = false;
          aoFalharSaida(resultado.mensagem);
          return resultado;
        });
      });
    }
    if (el.tela) el.tela.style.display = 'none';
    registrarRestauracao(o, el, r.contexto, ouvintes);
    return r.contexto;
  }

  /**
   * Registra quem decide, depois de uma volta pelo histórico com a MESMA
   * sessão, se a página pode reaparecer como estava. `fn(contexto)` devolve
   * {acao: 'liberar' | 'recarregar' | 'encerrada' | 'bloquear', mensagem?}.
   * Enquanto decide, a tela de verificação continua cobrindo a página.
   */
  function aoRevalidar(fn) {
    if (typeof fn === 'function') ouvintesDaRevalidacao.push(fn);
  }

  // A decisão mais restritiva vence; erro de um ouvinte é falha fechada.
  var PESO = { liberar: 0, recarregar: 1, bloquear: 2, encerrada: 3 };
  async function decidirRevalidacao(ouvintes, contexto) {
    var decisao = { acao: 'liberar' };
    for (var i = 0; i < ouvintes.length; i += 1) {
      var d;
      try {
        d = await ouvintes[i](copiar(contexto));
      } catch (erro) {
        d = { acao: 'bloquear', mensagem: MENSAGENS.FALHA };
      }
      if (!d || !Object.prototype.hasOwnProperty.call(PESO, d.acao)) d = { acao: 'bloquear', mensagem: MENSAGENS.FALHA };
      if (PESO[d.acao] > PESO[decisao.acao]) decisao = d;
    }
    return decisao;
  }

  /**
   * Página restaurada pelo navegador (BFCache: evento pageshow com
   * persisted=true) depois de um logout, ou de uma troca de sessão em outra
   * aba: o DOM antigo volta sem recarregar e sem nenhuma requisição, então
   * a sessão é revalidada no servidor com a tela de verificação cobrindo a
   * página e a identificação limpa. Encerrada -> Portal (e aoEncerrar
   * limpa os dados); mesmo contexto -> a tela some; outra empresa, usuário
   * ou perfil -> dados limpos e página recarregada para a sessão atual;
   * falha de comunicação -> aviso e link para o Portal, nada revelado.
   * Nenhum bloqueio do histórico do navegador. Janelas sem
   * addEventListener (testes antigos) seguem aceitas.
   */
  function registrarRestauracao(o, el, contextoExibido, ouvintes) {
    var j = janela();
    if (!j || typeof j.addEventListener !== 'function') return;
    var aoEncerrar = typeof o.aoEncerrar === 'function' ? o.aoEncerrar : function () {};
    j.addEventListener('pageshow', function (evento) {
      if (!evento || !evento.persisted) return undefined;
      return revalidar(o, el, contextoExibido, aoEncerrar, ouvintes);
    });
  }

  /** Nome e empresa do bloco de conta; sem contexto, os dois ficam vazios. */
  function mostrarConta(el, ctx) {
    if (el.usuario) el.usuario.textContent = ctx ? ctx.usuario.nome : '';
    if (el.empresa) el.empresa.textContent = ctx ? ctx.empresa.nome : '';
  }

  function mesmoContexto(a, b) {
    return !!(a && b && a.empresa.id === b.empresa.id && a.usuario.id === b.usuario.id && a.usuario.perfil === b.usuario.perfil);
  }

  async function revalidar(o, el, contextoExibido, aoEncerrar, ouvintes) {
    // Coberto não basta: leitor de tela e Tab ainda alcançariam o conteúdo antigo.
    var conteudoAntes = el.conteudo ? el.conteudo.style.display : null;
    if (el.conteudo) el.conteudo.style.display = 'none';
    if (el.tela) el.tela.style.display = '';
    if (el.mensagem) el.mensagem.textContent = MENSAGENS.VERIFICANDO;
    if (el.linkPortal) el.linkPortal.style.display = 'none';
    if (el.identificacao) el.identificacao.textContent = '';
    mostrarConta(el, null);

    var r;
    try {
      r = await iniciar({ janela: o.janela });
    } catch (erro) {
      r = { autenticado: false, motivo: 'FALHA' };
    }

    if (!r.autenticado) {
      if (r.motivo === 'FALHA') {
        if (el.mensagem) el.mensagem.textContent = r.mensagem || MENSAGENS.FALHA;
        if (el.linkPortal) el.linkPortal.style.display = '';
        return;
      }
      aoEncerrar(); // SEM_SESSAO / RESPOSTA_INVALIDA: iniciar já levou ao Portal
      return;
    }

    if (mesmoContexto(r.contexto, contextoExibido)) {
      // As permissões podem ter mudado enquanto a página estava guardada (12G-1):
      // os ouvintes decidem antes de a tela sair, e a página antiga não reaparece à toa.
      var decisao = await decidirRevalidacao(ouvintes || [], r.contexto);
      if (decisao.acao !== 'liberar') {
        aoEncerrar();
        if (decisao.acao === 'recarregar') {
          var jr = janela();
          jr.location.replace(jr.location.pathname + (jr.location.search || '') + (jr.location.hash || ''));
        } else if (decisao.acao === 'bloquear') {
          if (el.mensagem) el.mensagem.textContent = decisao.mensagem || MENSAGENS.FALHA;
          if (el.linkPortal) el.linkPortal.style.display = '';
        }
        return;
      }
      if (el.identificacao) el.identificacao.textContent = rotuloIdentificacao(r.contexto);
      mostrarConta(el, r.contexto);
      if (el.botaoTrocar) el.botaoTrocar.style.display = r.podeTrocar ? '' : 'none';
      if (el.conteudo) el.conteudo.style.display = conteudoAntes;
      if (el.tela) el.tela.style.display = 'none';
      return;
    }

    // Outra empresa/usuário/perfil: nada do contexto antigo pode ficar na
    // tela; a página recarrega e refaz sessão e permissões do zero.
    aoEncerrar();
    var j = janela();
    j.location.replace(j.location.pathname + (j.location.search || '') + (j.location.hash || ''));
  }

  function contexto() { return copiar(contextoAtual); }

  global.EpiSessaoEmpresarial = {
    iniciar: iniciar,
    montar: montar,
    aoRevalidar: aoRevalidar,
    sessaoEncerrada: sessaoEncerrada,
    sair: sair,
    trocarEmpresa: trocarEmpresa,
    contexto: contexto,
    rotuloIdentificacao: rotuloIdentificacao,
    PORTAL: PORTAL,
    MENSAGENS: MENSAGENS,
    CHAVE_SESSAO_LEGADA: CHAVE_SESSAO_LEGADA,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.EpiSessaoEmpresarial;
  }
})(typeof window !== 'undefined' ? window : globalThis);
