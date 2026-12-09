(function (global) {
  'use strict';

  /**
   * EpiPaginaBase — utilitários de página copiados de js/main.js (Bloco 9,
   * Etapa C, Parte C2, item 24 do planejamento): menu lateral no celular e
   * aviso flutuante ("toast"), e o separador de milhar comum às páginas.
   *
   * Existe para que as páginas integradas ao backend real não carreguem
   * js/main.js (que traz o login simulado, o mock de estoque e as
   * permissões locais do protótipo). main.js e db-api.js seguem intocados
   * servindo as páginas antigas.
   *
   * Sem estado, sem localStorage/sessionStorage, sem cookie. O `document`
   * pode ser injetado (testes sem navegador); o padrão é o da janela.
   */

  var CORES_TOAST = { success: '#34C759', error: '#FF3B30', warning: '#FF9500', info: '#007AFF' };

  function documento(d) {
    return d || global.document;
  }

  function obterHttp(modulo) {
    var cliente = global.EpiHttp;
    if (!cliente) throw new Error('EpiHttp não carregado: inclua js/api-http.js antes de js/' + modulo + '.js');
    return cliente;
  }

  function criarNo(doc, tag, atributos, filhos) {
    var el = doc.createElement(tag);
    Object.keys(atributos || {}).forEach(function (k) {
      var v = atributos[k];
      if (v === null || v === undefined || v === false) return;
      el.setAttribute(k, String(v));
    });
    (filhos || []).forEach(function (f) {
      if (f === null || f === undefined || f === false) return;
      el.appendChild(typeof f === 'string' ? doc.createTextNode(f) : f);
    });
    return el;
  }

  function criarNoSolicitacao(doc, tag, atributos, filhos) {
    var el = doc.createElement(tag);
    Object.keys(atributos || {}).forEach(function (k) {
      var v = atributos[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'texto') el.textContent = String(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (filhos || []).forEach(function (f) { if (f) el.appendChild(typeof f === 'string' ? doc.createTextNode(f) : f); });
    return el;
  }

  function avisoSolicitacao(doc, caixa, tipo, texto, cores, mostrar) {
    caixa.textContent = '';
    if (!texto) { mostrar(caixa, false); return; }
    caixa.appendChild(criarNoSolicitacao(doc, 'div', { class: 'notice', style: cores[tipo], role: tipo === 'erro' ? 'alert' : 'status', texto: texto }));
    mostrar(caixa, true);
  }

  function paginacao(d, quantidade, limitePadrao) {
    function inteiroPositivo(v) { return typeof v === 'number' && Math.floor(v) === v && v > 0; }
    var pagina = inteiroPositivo(d.pagina) ? d.pagina : 1;
    var limite = inteiroPositivo(d.limite) ? d.limite : limitePadrao;
    var total = typeof d.total === 'number' && d.total >= 0 ? d.total : quantidade;
    if (!quantidade) return { texto: '', anterior: pagina > 1, proxima: false };
    var de = (pagina - 1) * limite + 1;
    var ate = (pagina - 1) * limite + quantidade;
    return { texto: de + '–' + ate + ' de ' + total, anterior: pagina > 1, proxima: ate < total };
  }

  // Overlay em <button> (S6848): focável e exposto só com o menu aberto. Overlays em <div> não mudam.
  function sincronizarOverlay(doc) {
    var overlay = typeof doc.querySelector === 'function' ? doc.querySelector('.mobile-overlay') : null;
    if (!overlay || overlay.tagName !== 'BUTTON' || typeof doc.body.classList.contains !== 'function') return;
    var aberto = doc.body.classList.contains('mobile-menu-open');
    overlay.setAttribute('tabindex', aberto ? '0' : '-1');
    if (aberto) overlay.removeAttribute('aria-hidden');
    else overlay.setAttribute('aria-hidden', 'true');
  }

  function toggleSidebar(d) {
    var doc = documento(d);
    doc.body.classList.toggle('mobile-menu-open');
    sincronizarOverlay(doc);
  }

  function closeMobileMenu(d) {
    var doc = documento(d);
    doc.body.classList.remove('mobile-menu-open');
    sincronizarOverlay(doc);
  }

  /**
   * Mesmo visual do showToast de main.js: pílula fixa no rodapé, 3 s.
   * `agendar(fn)` substitui o setTimeout nos testes.
   */
  function showToast(msg, type, d, agendar) {
    var doc = documento(d);
    var t = doc.createElement('div');
    t.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:'
      + (CORES_TOAST[type] || CORES_TOAST.info) + ';color:#fff;padding:10px 20px;border-radius:99px;font-size:13px;'
      + 'font-weight:500;z-index:9999;box-shadow:0 4px 20px rgba(0,0,0,0.2);white-space:nowrap';
    t.textContent = msg;
    doc.body.appendChild(t);
    var depois = typeof agendar === 'function' ? agendar : function (fn) { setTimeout(fn, 3000); };
    depois(function () { t.remove(); });
    return t;
  }

  // Mesmo resultado de String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.') em tempo linear: ponto antes de cada dígito
  // precedido de letra, dígito ou _ cuja sequência de dígitos até o fim tenha tamanho múltiplo de 3.
  function milhar(n) {
    var s = String(n);
    var digitos = [];
    var seguidos = 0;
    for (var i = s.length - 1; i >= 0; i -= 1) { seguidos = /\d/.test(s.charAt(i)) ? seguidos + 1 : 0; digitos[i] = seguidos; }
    var saida = '';
    for (var p = 0; p < s.length; p += 1) {
      if (p > 0 && digitos[p] > 0 && digitos[p] % 3 === 0 && /\w/.test(s.charAt(p - 1))) saida += '.';
      saida += s.charAt(p);
    }
    return saida;
  }

  global.EpiPaginaBase = {
    obterHttp: obterHttp,
    criarNo: criarNo,
    criarNoSolicitacao: criarNoSolicitacao,
    avisoSolicitacao: avisoSolicitacao,
    paginacao: paginacao,
    toggleSidebar: toggleSidebar,
    closeMobileMenu: closeMobileMenu,
    showToast: showToast,
    milhar: milhar,
  };

  // Os mesmos nomes globais que o HTML original usa em onclick="...":
  // a marcação do protótipo continua válida sem main.js.
  global.toggleSidebar = function () { toggleSidebar(); };
  global.closeMobileMenu = function () { closeMobileMenu(); };
  global.showToast = function (msg, type) { return showToast(msg, type); };

  // O fundo escurecido do menu no celular fecha o menu sem onclick no HTML (S6848).
  var doc = global.document;
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', function (evento) {
      var alvo = evento && evento.target;
      if (!alvo || !alvo.classList || !alvo.classList.contains('mobile-overlay')) return;
      closeMobileMenu();
      // Fechado pelo overlay em <button>, o foco volta ao botão que abre o menu.
      var gatilho = alvo.tagName === 'BUTTON' ? doc.querySelector('.mobile-global-menu') : null;
      if (gatilho && typeof gatilho.focus === 'function') gatilho.focus();
    });
  }

  // Páginas com topbar do celular e sem overlay na marcação recebem um, logo antes da topbar (lugar original).
  function garantirOverlay(d) {
    if (d.querySelector('.mobile-overlay')) return;
    var topbar = d.querySelector('.mobile-topbar');
    if (!topbar || !topbar.parentNode) return;
    var overlay = d.createElement('div');
    overlay.className = 'mobile-overlay';
    topbar.parentNode.insertBefore(overlay, topbar);
  }

  if (doc && typeof doc.querySelector === 'function' && typeof doc.createElement === 'function') {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { garantirOverlay(doc); });
    else garantirOverlay(doc);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.EpiPaginaBase;
  }
})(typeof window !== 'undefined' ? window : globalThis);
