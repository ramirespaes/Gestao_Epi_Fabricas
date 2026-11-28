(function () {
  'use strict';

  /**
   * Ambiente inicial autenticado (Pacote 4). Usuário e empresa exibidos
   * vêm do servidor (GET /auth/global/me, que só apresenta um contexto
   * empresarial válido E da mesma identidade). Sem contexto -> seleção de
   * empresa; sem sessão -> login.
   *
   *   TROCAR DE EMPRESA -> empresas.html (a sessão atual só é revogada
   *                        quando outra empresa é efetivamente escolhida)
   *   Sair da empresa   -> POST /auth/logout (mantém o login global) e
   *                        volta à seleção, sem pedir senha
   *   Sair              -> POST /auth/global/logout (encerra tudo)
   */

  window.EpiHttp.configurar({ baseUrl: window.SAFEWORK_PORTAL_API_BASE_URL });
  var Portal = window.EpiPortal;
  var el = function (id) { return document.getElementById(id); };
  function ir(destino) { window.location.href = Portal.decisao.pagina(destino); }

  var CAMPOS_DA_SESSAO = ['empresa-cnpj', 'usuario-nome', 'usuario-email', 'usuario-perfil', 'empresa-ativa'];
  var BOTOES_DE_SAIDA = ['botao-sair-empresa', 'botao-sair'];
  var SAIDA_NAO_CONFIRMADA = {
    empresa: 'Não foi possível confirmar a saída da empresa com o servidor. A sessão desta empresa pode continuar ativa. Verifique a conexão, aguarde um instante e clique em Sair da empresa novamente.',
    tudo: 'Não foi possível confirmar a saída com o servidor. Sua sessão pode continuar ativa. Verifique a conexão, aguarde um instante e clique em Sair novamente.',
  };
  var saindo = false;

  /** Nada da sessão fica visível enquanto ela não é confirmada de novo. */
  function ocultarProtegido() {
    el('conteudo').classList.add('oculto');
    el('acoes').classList.add('oculto');
    el('botao-trocar').classList.add('oculto');
    el('modulos-mensagem').classList.add('oculto');
    CAMPOS_DA_SESSAO.forEach(function (id) { el(id).textContent = ''; });
    el('empresa-nome').textContent = 'SafeWork — Gestão de EPIs';
    window.EpiPermissoes.aplicarMenu(null, document.querySelectorAll('a[data-pagina]'));
    el('mensagem').textContent = '';
    el('mensagem').className = 'mensagem';
    el('carregando').classList.remove('oculto');
  }

  function carregar() {
  Portal.acoes.sessao().then(function (r) {
    el('carregando').classList.add('oculto');
    var destino = Portal.decisao.destinoDaSessao(r);
    if (destino !== 'inicio') {
      if (!r.ok && r.status !== 401) {
        el('mensagem').textContent = Portal.mensagens.deErro(r);
        el('mensagem').className = 'mensagem erro';
        return;
      }
      ir(destino);
      return;
    }

    var ctx = r.dados.contexto;
    el('empresa-nome').textContent = ctx.empresa.nome;
    el('empresa-cnpj').textContent = 'CNPJ ' + Portal.render.formatarCnpj(ctx.empresa.cnpj);
    el('usuario-nome').textContent = ctx.usuario.nome;
    el('usuario-email').textContent = ctx.usuario.email;
    el('usuario-perfil').textContent = Portal.render.rotuloPerfil(ctx.usuario.perfil);
    el('empresa-ativa').textContent = ctx.empresa.nome;
    if (Portal.decisao.podeTrocar(r.dados)) el('botao-trocar').classList.remove('oculto');
    el('acoes').classList.remove('oculto');
    el('conteudo').classList.remove('oculto');

    // Bloco 9, Etapa C, Parte C1: os links dos módulos administrativos nascem
    // ocultos e só aparecem com a permissão efetiva desta empresa, calculada
    // pelo servidor. Falha na consulta: continuam ocultos (falha fechada).
    var links = document.querySelectorAll('a[data-pagina]');
    // Empresa, usuário e perfil exibidos nesta página precisam coincidir com
    // os da resposta (correção pós-auditoria da C1); senão, falha fechada.
    window.EpiPermissoes.carregar(window.EpiPermissoes.esperadoDoContexto(ctx)).then(function (p) {
      window.EpiPermissoes.aplicarMenu(p.ok ? p.permissoes : null, links);
      if (!p.ok) {
        el('modulos-mensagem').textContent = p.motivo === 'CONTEXTO_DIVERGENTE'
          ? window.EpiPermissoes.MENSAGENS.CONTEXTO_DIVERGENTE
          : window.EpiPermissoes.MENSAGENS.FALHA;
        el('modulos-mensagem').classList.remove('oculto');
      }
    }).catch(function () {
      window.EpiPermissoes.aplicarMenu(null, links);
    });
  }).catch(function () {
    el('carregando').classList.add('oculto');
    el('mensagem').textContent = 'Não foi possível falar com o servidor. Verifique sua conexão.';
    el('mensagem').className = 'mensagem erro';
  });
  }

  carregar();

  // Página restaurada pelo navegador (BFCache) depois de "Sair" ou de uma
  // troca de empresa/identidade em outra aba: o DOM antigo volta sem
  // recarregar. Tudo da sessão some e a consulta é refeita — encerrada
  // leva ao login; válida reapresenta empresa, usuário e módulos da sessão
  // ATUAL. Nenhum bloqueio do histórico do navegador.
  window.addEventListener('pageshow', function (evento) {
    if (!evento || !evento.persisted) return;
    habilitarSaida(true);
    ocultarProtegido();
    carregar();
  });

  function habilitarSaida(habilitar) {
    saindo = !habilitar;
    BOTOES_DE_SAIDA.forEach(function (id) { el(id).disabled = !habilitar; });
  }

  // O cookie é HttpOnly: só a resposta 2xx do servidor confirma que a
  // sessão foi revogada. Sem ela a página continua como está e avisa.
  function sair(requisitar, destino, aviso) {
    if (saindo) return;
    habilitarSaida(false);
    el('mensagem').textContent = '';
    el('mensagem').className = 'mensagem';
    // Falha depois da resposta (ex.: a navegação) segue o caminho da saída não confirmada: botões de volta e aviso.
    var naoConfirmada = function () {
      habilitarSaida(true);
      el('mensagem').textContent = aviso;
      el('mensagem').className = 'mensagem erro';
    };
    Promise.resolve().then(requisitar).then(function (r) { return !!(r && r.ok === true); }, function () { return false; }).then(function (confirmada) {
      if (confirmada) { ir(destino); return; }
      naoConfirmada();
    }).catch(naoConfirmada);
  }

  el('botao-trocar').addEventListener('click', function () { ir('selecionar'); });

  el('botao-sair-empresa').addEventListener('click', function () {
    sair(function () { return Portal.acoes.sairDaEmpresa(); }, 'selecionar', SAIDA_NAO_CONFIRMADA.empresa);
  });

  el('botao-sair').addEventListener('click', function () {
    sair(function () { return Portal.acoes.sairCompletamente(); }, 'login', SAIDA_NAO_CONFIRMADA.tudo);
  });
})();
