// Ajudantes para montar a interface.

const SVG = 'http://www.w3.org/2000/svg';

export const $ = (seletor, base = document) => base.querySelector(seletor);

/** el('p.classe', { propriedade: valor, onclick: funcao }, ...filhos) */
export function el(marca, propriedades = {}, ...filhos) {
  const [nome, ...classes] = marca.split('.');
  const no = document.createElement(nome);
  no.className = classes.join(' ');
  for (const [chave, valor] of Object.entries(propriedades)) {
    if (chave.startsWith('on')) no.addEventListener(chave.slice(2), valor);
    else if (chave in no) no[chave] = valor;
    else no.setAttribute(chave, valor);
  }
  no.append(...filhos.filter((filho) => filho != null));
  return no;
}

export function icone(nome) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icone');
  svg.setAttribute('aria-hidden', 'true');
  const uso = document.createElementNS(SVG, 'use');
  uso.setAttribute('href', `#i-${nome}`);
  svg.append(uso);
  return svg;
}

export function botaoIcone(nome, rotulo, aoClicar) {
  const botao = el('button.botao-icone', { type: 'button', onclick: aoClicar }, icone(nome));
  rotularBotao(botao, nome, rotulo);
  return botao;
}

export function rotularBotao(botao, nome, rotulo) {
  if (botao.title === rotulo) return;
  botao.title = rotulo;
  botao.setAttribute('aria-label', rotulo);
  $('use', botao).setAttribute('href', `#i-${nome}`);
}

/** Indicador de espera com a onda da marca. */
export function onda() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'onda');
  svg.setAttribute('viewBox', '0 0 48 14');
  svg.setAttribute('aria-hidden', 'true');
  const linha = document.createElementNS(SVG, 'path');
  linha.setAttribute('d', 'M-12 7q6-9 12 0t12 0 12 0 12 0 12 0 12 0 12 0');
  svg.append(linha);
  return svg;
}

export function definirTexto(no, texto) {
  if (no.textContent !== texto) no.textContent = texto;
}

export function avisar(texto, { falha = false } = {}) {
  const aviso = el(falha ? 'p.falha' : 'p', {}, texto);
  $('#avisos').append(aviso);
  setTimeout(() => aviso.remove(), falha ? 9_000 : 4_500);
}
