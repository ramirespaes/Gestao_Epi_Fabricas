(function (global) {
  'use strict';

  // Moldura visual das páginas operacionais. Permissões e sessão permanecem
  // sob EpiPermissoes e EpiSessaoEmpresarial; todos os links nascem ocultos.
  var ITENS = [["section","Visão geral"],["link","dashboard","dashboard.html","blue","dashboard","Dashboard"],["link","reports","reports.html","indigo","analytics","Relatórios"],["section","Estoque"],["link","materials","materials.html","teal","inventory_2","Gestão de estoque"],["pending","orange","shopping_cart","Compras / Entradas"],["link","stockValidity","stock-validity.html","red","event_busy","Validade de estoque"],["link","availableItems","available-items.html","green","checklist","Análise de estoque"],["link","operations","operations.html","gray","receipt_long","Operações de estoque"],["link","employeeGroups","employee-groups.html","purple","group_work","Gestão de GHE"],["pending","purple","rule_settings","Regras Função / Setor"],["section","Entregas"],["link","deliveredItems","delivered-items.html","green","inventory","EPIs Entregues"],["link","epiFicha","epi-ficha.html","brown","description","Ficha de EPI"],["link","funcionarios","funcionarios.html","teal","people","Cadastro de Colaboradores"],["link","employeeHistory","employee-history.html","blue","history","Histórico de Funcionários"],["section","Solicitações"],["pending","blue","badge","Autoatendimento (Totem)"],["link","request","request.html","blue","assignment","Pedido de EPI"],["link","supervisorApproval","supervisor-approval.html","orange","fact_check","Aprovação da Segurança do Trabalho"],["link","stockRequests","stock-requests.html","red","playlist_add_check_circle","Entregas por solicitação"],["section","Administração"],["link","grupos-acesso","grupos-acesso.html","indigo","groups","Grupos de Acesso"],["link","grupo-permissoes","grupo-permissoes.html","indigo","lock_person","Permissões do Grupo"],["link","grupo-usuarios","grupo-usuarios.html","indigo","group_add","Integrantes do Grupo"],["link","autorizacoes-individuais","autorizacoes-individuais.html","indigo","verified_user","Autorizações Individuais"],["link","importEmployees","import-employees.html","green","upload_file","Importar Funcionários"],["link","newUser","new-user.html","green","person_add","Novo Usuário"],["link","userAdmin","user-admin.html","indigo","group","Administração de Usuários"],["link","gestaoUsuarios","gestao-usuarios.html","indigo","manage_accounts","Gestão de Usuários"],["link","config","config.html","gray","settings","Configurações"],["pending","teal","support_agent","Suporte"],["pending","blue","mark_email_read","Gestão de E-mails"],["pending","indigo","privacy_tip","Privacidade / LGPD"],["home","../portal/inicio.html","blue","home","Início"]];
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // Páginas abertas pelo menu dinâmico (permissoes-efetivas.js) trazem o próprio item: no lugar do pendente
  // (['trocar', rótulo]) ou logo depois de Configurações (['apos', página]). Nas demais páginas o menu é ITENS.
  var DADOS_EMPRESA = ['link', 'companyData', 'company-data.html', 'teal', 'apartment', 'Dados da Empresa'];
  var VARIANTES = {
    atendimentoToken: [['trocar', 'Autoatendimento (Totem)', ['link', 'atendimentoToken', 'atendimento-token.html', 'blue', 'badge', 'Atendimento Token']]],
    companyData: [['apos', 'config', DADOS_EMPRESA]],
    lgpd: [['apos', 'config', DADOS_EMPRESA], ['trocar', 'Privacidade / LGPD', ['link', 'lgpd', 'lgpd.html', 'indigo', 'privacy_tip', 'Privacidade / LGPD']]],
    support: [['trocar', 'Suporte', ['link', 'support', 'support.html', 'teal', 'support_agent', 'Suporte']]],
  };

  function itensDaPagina(pagina) {
    var itens = ITENS.slice();
    (VARIANTES[pagina] || []).forEach(function (v) {
      for (var i = 0; i < itens.length; i += 1) {
        if (v[0] === 'trocar' && itens[i][0] === 'pending' && itens[i][3] === v[1]) { itens[i] = v[2]; return; }
        if (v[0] === 'apos' && itens[i][0] === 'link' && itens[i][1] === v[1]) { itens.splice(i + 1, 0, v[2]); return; }
      }
    });
    return itens;
  }

  function elemento(doc, tag, classe, texto) {
    var el = doc.createElement(tag);
    if (classe) el.className = classe;
    if (texto !== undefined) el.textContent = texto;
    return el;
  }

  function icone(doc, cor, simbolo) {
    return elemento(doc, 'div', 'nav-icon ' + cor, simbolo);
  }

  function montarMenu(doc, pagina) {
    var nav = elemento(doc, 'nav', 'nav');
    itensDaPagina(pagina).forEach(function (item) {
      if (item[0] === 'section') {
        nav.appendChild(elemento(doc, 'div', 'nav-section', item[1]));
        return;
      }
      var a = doc.createElement('a');
      if (item[0] === 'pending') {
        a.className = 'nav-pendente';
        a.setAttribute('aria-disabled', 'true');
        a.setAttribute('title', 'Em integração');
        a.appendChild(icone(doc, item[1], item[2]));
        a.appendChild(doc.createTextNode(item[3]));
        a.appendChild(elemento(doc, 'span', 'nav-etiqueta', 'Em integração'));
      } else if (item[0] === 'home') {
        a.setAttribute('href', item[1]);
        a.appendChild(icone(doc, item[2], item[3]));
        a.appendChild(doc.createTextNode(item[4]));
      } else {
        if (item[1] === pagina) {
          a.className = 'active';
          a.setAttribute('role', 'link');
          a.setAttribute('tabindex', '0');
          a.setAttribute('aria-current', 'page');
        } else {
          a.setAttribute('href', item[2]);
        }
        a.setAttribute('data-pagina', item[1]);
        a.setAttribute('style', 'display:none');
        a.style.display = 'none';
        a.appendChild(icone(doc, item[3], item[4]));
        a.appendChild(doc.createTextNode(item[5]));
      }
      nav.appendChild(a);
    });
    return nav;
  }

  function montarMarca(doc) {
    var marca = elemento(doc, 'div', 'brand');
    var esquerda = elemento(doc, 'div', 'brand-left');
    var badge = elemento(doc, 'div', 'brand-badge', 'security');
    var textos = doc.createElement('div');
    var versao = elemento(doc, 'div', 'brand-sub', 'v1.0');
    versao.setAttribute('style', 'font-size:11px;color:var(--on-surface-variant);margin-top:2px;');
    textos.appendChild(elemento(doc, 'div', 'brand-title', 'Gestão de EPIs'));
    textos.appendChild(versao);
    esquerda.appendChild(badge);
    esquerda.appendChild(textos);
    marca.appendChild(esquerda);
    return marca;
  }

  function montarTopo(doc, pagina) {
    var topo = elemento(doc, 'div', 'mobile-topbar');
    topo.appendChild(elemento(doc, 'div', 'mobile-topbar-icon', 'safety_check'));
    topo.appendChild(elemento(doc, 'span', 'mobile-topbar-title', 'Gestão de EPIs'));
    if (pagina === 'dashboard') {
      var conta = elemento(doc, 'div', 'dashboard-account-slot');
      conta.id = 'contaUsuarioTopo';
      topo.appendChild(conta);
    }
    return topo;
  }

  function montarBotao(doc, id) {
    var botao = elemento(doc, 'button', 'mobile-global-menu');
    if (id) botao.id = id;
    botao.setAttribute('type', 'button');
    botao.setAttribute('aria-label', 'Abrir menu');
    var svg = doc.createElementNS(SVG_NS, 'svg');
    [['width', '20'], ['height', '14'], ['viewBox', '0 0 20 14'], ['fill', 'none'], ['xmlns', SVG_NS]].forEach(function (par) {
      svg.setAttribute(par[0], par[1]);
    });
    [1, 7, 13].forEach(function (y) {
      var linha = doc.createElementNS(SVG_NS, 'line');
      [['x1', '0'], ['y1', String(y)], ['x2', '20'], ['y2', String(y)], ['stroke', '#1C1C1E'],
        ['stroke-width', '1.8'], ['stroke-linecap', 'round']].forEach(function (par) {
        linha.setAttribute(par[0], par[1]);
      });
      svg.appendChild(linha);
    });
    botao.appendChild(svg);
    botao.addEventListener('click', function () { global.EpiPaginaBase.toggleSidebar(); });
    return botao;
  }

  // `opcoes.idBotao` preserva o ID que a página já dava ao botão do menu móvel.
  function montar(pagina, opcoes) {
    var doc = global.document;
    var layout = doc.querySelector('.layout');
    var conteudo = layout && layout.querySelector('.content');
    if (!conteudo || doc.querySelector('.sidebar') || !global.EpiPaginaBase || !itensDaPagina(pagina).some(function (item) { return item[0] === 'link' && item[1] === pagina; })) return false;
    try {
      // Construir antes de inserir mantém o bloqueio estático se houver falha.
      var topo = montarTopo(doc, pagina);
      var botao = montarBotao(doc, opcoes && opcoes.idBotao);
      var lateral = elemento(doc, 'aside', 'sidebar');
      lateral.appendChild(montarMarca(doc));
      lateral.appendChild(montarMenu(doc, pagina));
      layout.insertBefore(lateral, layout.firstChild);
      layout.parentNode.insertBefore(topo, layout);
      layout.parentNode.insertBefore(botao, layout);
      return true;
    } catch (_) {
      return false;
    }
  }

  // A tela de sessão continua estática no HTML. Estas funções só controlam
  // sua apresentação; a decisão de acesso permanece nos módulos existentes.
  function manterBloqueio(mensagem) {
    var doc = global.document;
    var conteudo = doc.querySelector('.content');
    var tela = doc.getElementById('telaSessao');
    var texto = doc.getElementById('telaSessaoMensagem');
    if (conteudo) conteudo.style.display = 'none';
    if (mensagem && texto) texto.textContent = mensagem;
    if (tela) tela.style.display = 'flex';
  }

  // Negação ou falha do RBAC: o conteúdo segue bloqueado e a tela anuncia o alerta com o caminho de volta ao Portal.
  function avisarBloqueio(mensagem) {
    var doc = global.document;
    var texto = doc.getElementById('telaSessaoMensagem');
    var portal = doc.getElementById('telaSessaoPortal');
    manterBloqueio(mensagem);
    if (texto) {
      texto.setAttribute('role', 'alert');
      texto.setAttribute('aria-live', 'assertive');
    }
    if (portal) portal.style.display = '';
  }

  function liberarConteudo() {
    var doc = global.document;
    var conteudo = doc.querySelector('.content');
    var tela = doc.getElementById('telaSessao');
    if (!conteudo || !tela) return false;
    conteudo.style.display = '';
    tela.style.display = 'none';
    return true;
  }

  // `conteudo` faz a volta pelo histórico ocultar o main.content até a sessão e o RBAC serem revalidados.
  function elementosSessao(extras) {
    var doc = global.document;
    var elementos = {
      tela: doc.getElementById('telaSessao'),
      mensagem: doc.getElementById('telaSessaoMensagem'),
      linkPortal: doc.getElementById('telaSessaoPortal'),
      conteudo: doc.querySelector('.content'),
    };
    Object.keys(extras || {}).forEach(function (chave) { elementos[chave] = extras[chave]; });
    return elementos;
  }

  // Ordem: sessão; bloqueio; permissões (o aviso mantém o bloqueio); liberação da tela; só então a carga da página.
  function iniciarSessao(opcoes) {
    var doc = global.document;
    return global.EpiSessaoEmpresarial.montar({
      elementos: elementosSessao(),
      aoEncerrar: opcoes.aoEncerrar,
    }).then(function (contexto) {
      if (!contexto) return undefined;
      manterBloqueio();
      return global.EpiPermissoes.prepararPagina({
        pagina: opcoes.pagina,
        contexto: contexto,
        links: doc.querySelectorAll('.nav a[data-pagina]'),
        aviso: function (mensagem) { opcoes.aviso(mensagem); manterBloqueio(mensagem); },
      }).then(function (acesso) {
        if (!acesso || !liberarConteudo()) return undefined;
        return opcoes.aoLiberar();
      });
    });
  }

  global.EpiMolduraPaginas = {
    montar: montar, manterBloqueio: manterBloqueio, avisarBloqueio: avisarBloqueio, liberarConteudo: liberarConteudo, elementosSessao: elementosSessao, iniciarSessao: iniciarSessao,
  };
})(typeof window !== 'undefined' ? window : globalThis);
