// Recebe as transmissões que esta pessoa escolheu assistir.
import { medir } from './medicao.js';
import { comSomEstereo } from './sdp.js';

const PRAZO_PARA_CONECTAR = 20_000;

/**
 * Situações: 'conectando', 'ao-vivo', 'instavel' (caiu e está tentando voltar) e 'falhou'.
 * `conectou` separa quem perdeu a conexão de quem nunca conseguiu uma.
 * Evento: 'mudou'.
 */
export class Recepcao extends EventTarget {
  #enviarSinal;
  #ice;
  #registros = new Map();

  constructor({ enviarSinal, ice }) {
    super();
    this.#enviarSinal = enviarSinal;
    this.#ice = ice;
  }

  ids() { return [...this.#registros.keys()]; }
  obter(id) { return this.#registros.get(id); }

  /** Prepara o recebimento; a conexão começa quando chegar a oferta de quem transmite. */
  abrir(id) {
    if (this.#registros.has(id)) return;
    const registro = {
      situacao: 'conectando',
      conectou: false,
      fluxo: null,
      pc: null,
      sessao: null,
      trabalho: Promise.resolve(),
      prazo: null,
    };
    this.#registros.set(id, registro);
    this.#marcarPrazo(registro);
    this.#avisar();
  }

  fechar(id) {
    const registro = this.#registros.get(id);
    if (!registro) return;
    this.#registros.delete(id);
    clearTimeout(registro.prazo);
    registro.pc?.close();
    this.#avisar();
  }

  receberSinal(de, sessao, { descricao, candidato }) {
    const registro = this.#registros.get(de);
    if (!registro) return;
    registro.trabalho = registro.trabalho.then(async () => {
      if (this.#registros.get(de) !== registro) return;
      // Uma resposta aqui é sobra de uma transmissão minha que já terminou.
      if (descricao?.type === 'offer') await this.#responder(de, registro, sessao, descricao);
      else if (candidato && registro.sessao === sessao) await registro.pc.addIceCandidate(candidato);
    }).catch((erro) => {
      if (this.#registros.get(de) === registro) console.warn('Conexão com transmissor:', erro);
    });
  }

  async medir(id) {
    const registro = this.#registros.get(id);
    return registro?.pc ? medir(registro.pc, registro) : null;
  }

  #avisar() {
    this.dispatchEvent(new Event('mudou'));
  }

  #marcarPrazo(registro) {
    clearTimeout(registro.prazo);
    registro.prazo = setTimeout(() => this.#mudar(registro, 'falhou'), PRAZO_PARA_CONECTAR);
  }

  #mudar(registro, situacao) {
    if (registro.situacao === situacao) return;
    registro.situacao = situacao;
    this.#avisar();
  }

  async #responder(de, registro, sessao, descricao) {
    if (registro.sessao !== sessao) this.#criarConexao(de, registro, sessao);
    const { pc } = registro;
    await pc.setRemoteDescription(descricao);
    const resposta = await pc.createAnswer();
    try {
      await pc.setLocalDescription({ type: 'answer', sdp: comSomEstereo(resposta.sdp) });
    } catch {
      await pc.setLocalDescription(resposta); // navegador que não aceita o ajuste: segue em mono
    }
    this.#enviarSinal(de, sessao, { descricao: { type: 'answer', sdp: pc.localDescription.sdp } });
  }

  #criarConexao(de, registro, sessao) {
    registro.pc?.close();
    const pc = new RTCPeerConnection({ iceServers: this.#ice(), bundlePolicy: 'max-bundle' });
    Object.assign(registro, { pc, sessao, fluxo: new MediaStream(), leitura: null });

    pc.addEventListener('track', ({ track }) => {
      registro.fluxo.addTrack(track);
      this.#avisar();
    });
    pc.addEventListener('icecandidate', ({ candidate }) => {
      if (candidate) this.#enviarSinal(de, sessao, { candidato: candidate.toJSON() });
    });
    pc.addEventListener('connectionstatechange', () => {
      if (registro.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        clearTimeout(registro.prazo);
        registro.conectou = true;
        this.#mudar(registro, 'ao-vivo');
      } else if (['disconnected', 'failed'].includes(pc.connectionState) && registro.situacao === 'ao-vivo') {
        // Quem transmite tenta outro caminho; o prazo decide quando desistir.
        this.#marcarPrazo(registro);
        this.#mudar(registro, 'instavel');
      }
    });
  }
}
