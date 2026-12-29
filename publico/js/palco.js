// O palco: um quadro por transmissão, em grade ou com um em destaque.
import { botaoIcone, definirTexto, el, icone, onda, rotularBotao } from './dom.js';
import { emMbps, larguras } from './qualidade.js';

const ESCONDER_CONTROLES_APOS = 2_500;

const botao = (texto, aoClicar, tipo = '.principal') => el(`button.botao${tipo}`, { type: 'button', onclick: aoClicar }, texto);

/** Por que o vídeo não chega, para quem assiste. */
export function motivoDaFalha({ nome, ausente, conectou }) {
  if (ausente) return `${nome} está sem conexão. Se voltar logo, o vídeo recomeça sozinho.`;
  if (conectou) return `A conexão com ${nome} caiu e ainda não voltou. Confira sua internet.`;
  return `Não deu para conectar com ${nome}. A rede de um de vocês pode estar bloqueando a conexão direta.`;
}

class Quadro {
  #acoes;
  #dados = {};
  #desenhado = '';
  #mudo = false;
  #volumeAudivel = 100;
  #podeDestacar = false;
  #descanso = null;

  constructor(id, acoes) {
    this.id = id;
    this.#acoes = acoes;

    this.video = el('video', { autoplay: true, playsInline: true, onclick: () => { if (this.#podeDestacar && !this.#emTelaCheia) acoes.destacar(id); } });
    this.miniatura = el('img.quadro-miniatura', { alt: '', hidden: true });
    this.centro = el('div.quadro-centro');
    this.qualidade = el('span.selo');
    this.publico = el('span', {});
    this.nome = el('span.quadro-nome');

    this.botaoMudo = botaoIcone('volume', 'Silenciar', () => this.#alternarSom());
    this.volume = el('input', {
      type: 'range', min: 0, max: 100, value: 100, oninput: () => this.#mudarVolume(), onchange: () => this.#lembrarVolume(),
    });
    this.volume.setAttribute('aria-label', 'Volume');
    this.grupoVolume = el('span.volume', {}, this.botaoMudo, this.volume);
    this.botaoDetalhes = botaoIcone('detalhes', 'Detalhes da conexão', () => this.#alternarDetalhes());
    this.botaoDestaque = botaoIcone('destaque', 'Destacar', () => acoes.destacar(id));
    this.botaoFlutuante = botaoIcone('flutuante', 'Janela flutuante', () => this.#flutuar());
    this.botaoDeixar = botaoIcone('fechar', 'Parar de assistir', () => acoes.deixar(id));
    this.controles = el(
      'div.controles', {},
      this.grupoVolume,
      el('span.extras', {}, this.botaoDetalhes, this.botaoDestaque, this.botaoFlutuante),
      botaoIcone('cheia', 'Tela cheia', () => this.telaCheia()), this.botaoDeixar,
    );
    this.detalhes = el('div.quadro-detalhes', { hidden: true });

    const acordar = () => this.#acordar();
    this.raiz = el(
      'article.quadro', { onpointermove: acordar, onclick: acordar, onkeydown: acordar }, // um toque sem arrastar só gera o clique
      this.miniatura, this.video, this.centro,
      el('div.quadro-topo', {}, el('span.selo-vivo', {}, 'Ao vivo'), this.qualidade, el('span.selo', {}, icone('olho'), this.publico)),
      el('div.quadro-pe', {}, this.nome, this.controles),
      this.detalhes,
    );
  }

  /** dados: { nome, proprio, qualidade, som, espectadores, limite, estado, conectou, fluxo, miniatura, ausente } */
  atualizar(dados) {
    this.#dados = dados;
    const { nome, proprio, estado, fluxo, miniatura } = dados;
    this.raiz.dataset.estado = estado;
    this.raiz.setAttribute('aria-label', proprio ? 'Sua transmissão' : `Transmissão de ${nome}`);
    definirTexto(this.nome, proprio ? `${nome} (você)` : nome);
    definirTexto(this.qualidade, dados.qualidade);
    definirTexto(this.publico, String(dados.espectadores));

    const comVideo = Boolean(fluxo) && ['ao-vivo', 'instavel', 'propria'].includes(estado);
    if (this.video.srcObject !== fluxo) {
      this.video.srcObject = fluxo;
      if (fluxo) this.#tocar();
      else this.#fecharJanelas();
    }
    this.video.hidden = !comVideo;
    this.miniatura.hidden = comVideo || !miniatura;
    if (miniatura && this.miniatura.src !== miniatura) this.miniatura.src = miniatura;

    this.controles.hidden = !comVideo && !proprio;
    this.grupoVolume.hidden = proprio || !dados.som;
    this.botaoFlutuante.hidden = !comVideo || !document.pictureInPictureEnabled;
    this.botaoDeixar.hidden = proprio;
    this.#desenharCentro();
  }

  posicionar({ emFoco, naFaixa, podeDestacar }) {
    this.#podeDestacar = podeDestacar;
    this.raiz.classList.toggle('na-faixa', naFaixa);
    this.raiz.classList.toggle('destacavel', podeDestacar);
    this.raiz.classList.toggle('so-nome', podeDestacar && !emFoco); // se for pequeno: um toque o destaca, com os botões
    this.botaoDestaque.hidden = !podeDestacar;
    this.botaoDestaque.setAttribute('aria-pressed', String(emFoco));
    rotularBotao(this.botaoDestaque, 'destaque', emFoco ? 'Voltar para a grade' : 'Destacar');
  }

  mostrarMedidas(linhas) {
    if (this.detalhes.hidden) return;
    this.detalhes.replaceChildren(...linhas.map((linha) => el('div', {}, linha)));
  }

  remover() {
    clearTimeout(this.#descanso);
    this.#fecharJanelas();
    this.video.srcObject = null;
    this.raiz.remove();
  }

  get #emTelaCheia() { return document.fullscreenElement === this.raiz; }

  telaCheia() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (this.raiz.requestFullscreen) this.raiz.requestFullscreen().then(() => this.#girar()).catch(() => {});
    else this.video.webkitEnterFullscreen?.(); // iPhone só abre o próprio vídeo
  }

  /** Num celular com o giro automático desligado, a imagem ficaria pequena no meio da tela. O computador recusa o pedido. */
  #girar() {
    return screen.orientation.lock(this.video.videoWidth < this.video.videoHeight ? 'portrait' : 'landscape');
  }

  /** Sem vídeo, a tela cheia e a janela flutuante ficariam vazias. */
  #fecharJanelas() {
    if (document.pictureInPictureElement === this.video) document.exitPictureInPicture().catch(() => {});
    if (this.#emTelaCheia) document.exitFullscreen().catch(() => {});
  }

  #desenharCentro() {
    const {
      nome, estado, conectou, limite, ausente, proprio, fluxo,
    } = this.#dados;
    const chave = [nome, estado, conectou, limite, ausente, Boolean(fluxo)].join('|');
    if (chave === this.#desenhado) return;
    this.#desenhado = chave;
    const deixar = () => this.#acoes.deixar(this.id);
    const conteudo = {
      convite: () => [botao('Assistir', () => this.#acoes.assistir(this.id))],
      lotada: () => [el('p', {}, `Já tem ${limite} ${limite === 1 ? 'pessoa' : 'pessoas'} assistindo, que é o limite.`)],
      conectando: () => [onda(), el('p', { role: 'status' }, ausente ? `Esperando ${nome} voltar…` : `Conectando com ${nome}…`), botao('Cancelar', deixar, '')],
      instavel: () => [onda(), el('p', { role: 'status' }, 'A conexão caiu. Tentando voltar…')],
      falhou: () => [
        el('p', { role: 'alert' }, motivoDaFalha(this.#dados)),
        el('div.grupo', {}, botao('Tentar de novo', () => this.#acoes.tentarDeNovo(this.id)), botao('Cancelar', deixar, '')),
      ],
      propria: () => (proprio && !fluxo ? [el('p', {}, 'Você está transmitindo a tela inteira.')] : []),
      'ao-vivo': () => [],
    }[estado]();
    this.centro.replaceChildren(...conteudo);
  }

  async #tocar() {
    this.video.muted = this.#dados.proprio || this.#mudo;
    try {
      await this.video.play();
    } catch (erro) {
      if (erro.name !== 'NotAllowedError') return;
      // O navegador só libera som depois de um clique na página.
      this.#silenciar(true);
      this.video.play().catch(() => {});
    }
  }

  #silenciar(mudo) {
    this.#mudo = mudo;
    this.video.muted = mudo;
    rotularBotao(this.botaoMudo, mudo ? 'mudo' : 'volume', mudo ? 'Ativar som' : 'Silenciar');
  }

  #mudarVolume() {
    this.video.volume = this.volume.valueAsNumber / 100;
    this.#silenciar(this.volume.valueAsNumber === 0);
  }

  /** O evento 'change' vem ao soltar o controle. Os valores do caminho até o zero não interessam. */
  #lembrarVolume() {
    if (this.volume.valueAsNumber > 0) this.#volumeAudivel = Math.max(10, this.volume.valueAsNumber);
  }

  #alternarSom() {
    if (this.#mudo && this.volume.valueAsNumber === 0) {
      this.volume.value = this.#volumeAudivel;
      this.#mudarVolume();
    } else {
      this.#silenciar(!this.#mudo);
    }
  }

  #alternarDetalhes() {
    this.detalhes.hidden = !this.detalhes.hidden;
    this.botaoDetalhes.setAttribute('aria-pressed', String(!this.detalhes.hidden));
    this.detalhes.replaceChildren('Medindo…');
  }

  #flutuar() {
    const operacao = document.pictureInPictureElement === this.video
      ? document.exitPictureInPicture()
      : this.video.requestPictureInPicture();
    operacao.catch((erro) => console.warn('Janela flutuante:', erro));
  }

  #acordar() {
    this.raiz.classList.remove('parado');
    clearTimeout(this.#descanso);
    this.#descanso = setTimeout(() => this.raiz.classList.add('parado'), ESCONDER_CONTROLES_APOS);
  }
}

/** Clique duplo. Em telas de toque, o navegador pode entregar os dois toques como cliques separados. */
export const emSeguida = (antes, agora) => agora.detail > 1 || (
  agora.detail === 1 // pelo teclado é zero
  && agora.timeStamp - antes.timeStamp < 500
  && Math.hypot(agora.clientX - antes.clientX, agora.clientY - antes.clientY) < 30
);

/** O que está agora no lugar do clique. Nem sempre é o alvo dele: ao soltar a barra de volume, o alvo é a barra. */
function noLugarDe({ clientX, clientY }) {
  const no = document.elementFromPoint(clientX, clientY);
  return no?.closest('button') ?? no;
}

export class Palco {
  #raiz;
  #acoes;
  #quadros = new Map();
  #foco = null;
  #clique = null;
  #quebra = el('div.quebra', { hidden: true });

  /** acoes: { assistir(id), deixar(id), tentarDeNovo(id) } */
  constructor(raiz, acoes) {
    this.#raiz = raiz;
    this.#acoes = { ...acoes, destacar: (id) => this.destacar(this.#foco === id ? null : id) };
    raiz.append(this.#quebra);
    // No clique duplo, o primeiro clique pode mudar os quadros de lugar, trocar os botões ou fechar um diálogo.
    // Vale o que estava embaixo dele, e não o que parar embaixo do segundo.
    document.addEventListener('click', (evento) => {
      const antes = this.#clique;
      if (!antes || !emSeguida(antes.evento, evento)) {
        const quadro = [...this.#quadros.values()].find(({ video }) => video === evento.target);
        this.#clique = { evento, embaixo: noLugarDe(evento), quadro, foco: this.#foco };
      } else if (raiz.contains(evento.target) && (antes.quadro || antes.embaixo !== noLugarDe(antes.evento))) {
        evento.stopPropagation();
      }
    }, true);
    raiz.addEventListener('dblclick', () => {
      const { quadro, foco } = this.#clique;
      if (!quadro) return;
      this.destacar(foco);
      quadro.telaCheia();
    });
    new ResizeObserver(() => this.#arrumar()).observe(raiz);
  }

  atualizar(lista) {
    for (const [id, quadro] of this.#quadros) {
      if (lista.some((dados) => dados.id === id)) continue;
      quadro.remover();
      this.#quadros.delete(id);
    }
    for (const dados of lista) {
      let quadro = this.#quadros.get(dados.id);
      if (!quadro) {
        quadro = new Quadro(dados.id, this.#acoes);
        this.#quadros.set(dados.id, quadro);
        this.#raiz.append(quadro.raiz);
      }
      quadro.atualizar(dados);
    }
    this.#arrumar();
  }

  destacar(id) {
    this.#foco = id;
    this.#arrumar();
  }

  /** medidas: uma por conexão; `nome` identifica o espectador na própria transmissão. */
  mostrarMedidas(id, medidas) {
    const linhas = medidas.map((m) => [
      m.nome,
      `${m.largura}×${m.altura}`,
      `${m.fps} fps`,
      emMbps(m.kbps),
      m.atrasoMs === null ? null : `${m.atrasoMs} ms`,
      m.perda >= 0.005 ? `${Math.round(m.perda * 100)}% perdido` : null,
      m.retransmitida ? 'pelo retransmissor' : 'conexão direta',
      m.naPlaca === false ? 'vídeo feito pelo processador' : null,
    ].filter(Boolean).join(' · '));
    this.#quadros.get(id)?.mostrarMedidas(linhas.length ? linhas : ['Ninguém assistindo ainda.']);
  }

  #arrumar() {
    const total = this.#quadros.size;
    if (!total) return;
    const espaco = getComputedStyle(this.#raiz);
    const { width, height } = this.#raiz.getBoundingClientRect(); // clientWidth arredonda, e o quadro que não cabe desce
    const {
      naGrade, emDestaque, naFaixa, podeDestacar,
    } = larguras(total, width - parseFloat(espaco.paddingLeft) * 2, height - parseFloat(espaco.paddingTop) * 2);
    const comFoco = podeDestacar && this.#quadros.has(this.#foco);

    this.#raiz.style.setProperty('--largura-faixa', `${naFaixa}px`);
    this.#raiz.style.setProperty('--largura-quadro', `${comFoco ? emDestaque : naGrade}px`);
    this.#quebra.hidden = !comFoco;
    for (const [id, item] of this.#quadros) {
      item.posicionar({ emFoco: comFoco && id === this.#foco, naFaixa: comFoco && id !== this.#foco, podeDestacar });
    }
  }
}
