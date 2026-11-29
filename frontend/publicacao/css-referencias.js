'use strict';

/**
 * Referências url(...) de uma folha de estilo, para os dois empacotadores (cliente e Painel Privado). Módulo neutro:
 * não depende de nada e nenhum empacotador importa o outro.
 *
 * Mesmo resultado, na mesma ordem, de
 *   [...css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)].map((m) => m[2])
 * em tempo linear (a expressão tinha retrocesso super-linear, S8786). Depois de "url(" e dos espaços: com aspas, o valor
 * vai até a primeira aspa ou ")" seguinte, que precisa ser a mesma aspa, seguida só de espaços e ")"; sem aspas, vai até o
 * primeiro caractere entre aspas e ")", que precisa ser ")"; com ")" logo depois dos espaços, o valor é o último espaço.
 */

const ESPECIAIS = new Set(['"', "'", ')']);
const ehEspaco = (c) => /\s/.test(c);

function urlsDeCss(css) {
  const n = css.length;
  // Fim da corrida de caracteres que não são aspas nem ")"; guardado para que nenhum trecho seja relido.
  let corridaDe = -1;
  let corridaAte = -1;
  const fimDaCorrida = (i) => {
    if (i >= corridaDe && i <= corridaAte) return corridaAte;
    let j = i;
    while (j < n && !ESPECIAIS.has(css[j])) j += 1;
    corridaDe = i;
    corridaAte = j;
    return j;
  };
  const depoisDosEspacos = (i) => {
    let j = i;
    while (j < n && ehEspaco(css[j])) j += 1;
    return j;
  };
  const ler = (inicio) => {
    const i = depoisDosEspacos(inicio);
    const c = css[i];
    if (c === '"' || c === "'") {
      const fim = fimDaCorrida(i + 1);
      if (fim === i + 1 || css[fim] !== c) return null;
      const fecha = depoisDosEspacos(fim + 1);
      return css[fecha] === ')' ? { valor: css.slice(i + 1, fim), proximo: fecha + 1 } : null;
    }
    if (c === ')') return i > inicio ? { valor: css[i - 1], proximo: i + 1 } : null;
    if (i >= n) return null;
    const fim = fimDaCorrida(i);
    return css[fim] === ')' ? { valor: css.slice(i, fim), proximo: fim + 1 } : null;
  };

  const saida = [];
  const candidato = /url\(/gi;
  for (let m = candidato.exec(css); m !== null; m = candidato.exec(css)) {
    const lido = ler(m.index + 4);
    if (lido === null) {
      candidato.lastIndex = m.index + 1;
    } else {
      saida.push(lido.valor);
      candidato.lastIndex = lido.proximo;
    }
  }
  return saida;
}

module.exports = { urlsDeCss };
