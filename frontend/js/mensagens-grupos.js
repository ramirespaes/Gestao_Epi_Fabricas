(function (global) {
  'use strict';

  function deErro(resposta, textos) {
    if (!resposta || resposta.ok) return '';

    if (resposta.status === 400 && Array.isArray(resposta.detalhes) && resposta.detalhes.length > 0) {
      var primeiro = resposta.detalhes[0];
      if (primeiro && primeiro.codigo && textos[primeiro.codigo]) return textos[primeiro.codigo];
      if (primeiro && primeiro.mensagem) return primeiro.mensagem;
    }

    if (resposta.codigo && textos[resposta.codigo]) return textos[resposta.codigo];
    return resposta.mensagem || 'Não foi possível concluir a operação.';
  }

  global.EpiMensagensGrupos = { deErro: deErro };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.EpiMensagensGrupos;
})(typeof window !== 'undefined' ? window : globalThis);
