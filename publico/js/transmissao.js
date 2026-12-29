// Captura a tela e envia direto para cada espectador, uma conexão por pessoa.
import { medir, semPlacaDeVideo } from './medicao.js';
import { kbpsMaximo, limitesDeVideo } from './qualidade.js';
import { comInicioRapido } from './sdp.js';

const KBPS_INICIAL = 2_500;
const MAX_TENTATIVAS = 4;
const ESPERA_INSTAVEL = 4_000;

// No Windows, o codificador que o Chrome escolhe sozinho (D3D12) perde quadros ao capturar abas ou com
// três ou mais espectadores. Pedir camadas de tempo o faz usar o Media Foundation, na mesma placa.
const camadasDoSistema = () => (navigator.userAgentData?.platform === 'Windows' ? 'L1T3' : null);

export function podeTransmitir() {
  return Boolean(navigator.mediaDevices?.getDisplayMedia) && !navigator.userAgentData?.mobile;
}

/** som: 'fonte' (só da janela ou aba), 'sistema' (computador inteiro, ao escolher a tela) ou 'nenhum'. */
function pedidoDeCaptura(opcoes) {
  const pedido = {
    video: limitesDeVideo(opcoes),
    audio: false,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    monitorTypeSurfaces: 'include',
  };
  if (opcoes.som !== 'nenhum') {
    // Os filtros são para voz e estragam som de jogo e de filme.
    pedido.audio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      restrictOwnAudio: true, // não reenvia o som das transmissões que você está assistindo
    };
    pedido.systemAudio = opcoes.som === 'sistema' ? 'include' : 'exclude';
    pedido.windowAudio = 'window'; // com 'system' o Chrome não oferece som nenhum para janelas
  }
  return pedido;
}

/** O H.264 costuma ser codificado pela placa de vídeo, o que alivia o processador durante jogos. */
function preferirH264(transceptor) {
  const nota = ({ mimeType, sdpFmtpLine = '' }) => {
    if (mimeType !== 'video/H264') return 2;
    return sdpFmtpLine.includes('packetization-mode=1') ? 0 : 1;
  };
  for (const lado of [RTCRtpReceiver, RTCRtpSender]) {
    try {
      const { codecs } = lado.getCapabilities('video');
      transceptor.setCodecPreferences([...codecs].sort((a, b) => nota(a) - nota(b)));
      return;
    } catch {
      // Navegadores divergem sobre qual das duas listas vale aqui.
    }
  }
}

/**
 * Com camadas de tempo, esta extensão conta a quem assiste quais quadros são dispensáveis. Bastam alguns
 * milissegundos de atraso para o navegador jogar fora metade deles. Sem ela, todos são exibidos.
 */
export function exigirTodosOsQuadros(transceptor) {
  const extensoes = transceptor.getHeaderExtensionsToNegotiate?.();
  if (!extensoes) return;
  transceptor.setHeaderExtensionsToNegotiate(extensoes.map((extensao) => (
    extensao.uri.includes('dependency-descriptor') ? { ...extensao, direction: 'stopped' } : extensao
  )));
}

/** Um pedido de outro caminho fica sem resposta se a pessoa estiver fora, por exemplo com o celular dormindo. */
const perdida = ({ tentativas, pc }) => tentativas > 0 && pc.connectionState !== 'connected'
  && (pc.signalingState === 'have-local-offer' || pc.connectionState === 'failed');

/** Eventos: 'mudou' (qualidade, fonte ou conexões) e 'parou'. */
export class Transmissao extends EventTarget {
  #enviarSinal;
  #ice;
  #fluxo = null;
  #opcoes = null;
  #pares = new Map();
  #camadas = null;
  #leiturasSemPlaca = 0;

  constructor({ enviarSinal, ice }) {
    super();
    this.#enviarSinal = enviarSinal;
    this.#ice = ice;
  }

  get ativa() { return this.#fluxo !== null; }
  get fluxo() { return this.#fluxo; }
  get opcoes() { return this.#opcoes; }

  /** O que a sala mostra aos outros sobre esta transmissão. */
  info() {
    const { altura, fps } = this.#opcoes;
    return {
      altura,
      fps,
      som: this.#trilha('audio')?.readyState === 'live',
      superficie: this.#trilha('video').getSettings().displaySurface,
    };
  }

  /** Abre a escolha de tela. Se já estiver transmitindo, troca a fonte sem derrubar ninguém. */
  async iniciar(opcoes) {
    const fluxo = await navigator.mediaDevices.getDisplayMedia(pedidoDeCaptura(opcoes));
    const anterior = this.#fluxo;
    this.#fluxo = fluxo;
    this.#opcoes = { ...opcoes };
    this.#camadas = camadasDoSistema();
    this.#leiturasSemPlaca = 0;
    const video = this.#trilha('video');
    const audio = this.#trilha('audio');
    this.#aplicarPrioridade();
    if (audio) audio.contentHint = 'music';

    // 'ended' vem quando a pessoa para pela barra do navegador ou fecha a janela capturada.
    video.addEventListener('ended', () => { if (this.#fluxo === fluxo) this.parar(); });
    audio?.addEventListener('ended', () => { if (this.#fluxo === fluxo) this.#avisar('mudou'); });

    for (const par of this.#pares.values()) {
      this.#enfileirar(par, async () => {
        await par.video.replaceTrack(video);
        await par.audio.replaceTrack(audio ?? null);
        await this.#ajustarEnvio(par);
      });
    }
    anterior?.getTracks().forEach((trilha) => trilha.stop());
    this.#avisar('mudou');
  }

  async mudarQualidade({ altura, fps, prioridade }) {
    if (!this.ativa) return;
    this.#opcoes = { ...this.#opcoes, altura, fps, prioridade };
    this.#aplicarPrioridade();
    await this.#trilha('video').applyConstraints(limitesDeVideo(this.#opcoes));
    this.#ajustarTodos();
    this.#avisar('mudou');
  }

  parar() {
    if (!this.ativa) return;
    this.#fluxo.getTracks().forEach((trilha) => trilha.stop());
    this.#fluxo = null;
    for (const id of [...this.#pares.keys()]) this.#fecharPar(id);
    this.#avisar('parou');
  }

  /** Abre e fecha conexões até baterem com a lista de espectadores da sala. */
  atualizarEspectadores(ids) {
    for (const id of [...this.#pares.keys()]) if (!ids.includes(id)) this.#fecharPar(id);
    if (!this.ativa) return;
    for (const id of ids) {
      const par = this.#pares.get(id);
      if (!par) {
        this.#abrirPar(id);
      } else if (perdida(par)) {
        // A sala avisa quando a pessoa volta, e uma conexão nova resolve. Se o aviso era de outra coisa, o próximo repete.
        this.#fecharPar(id);
        this.#abrirPar(id, { tentativas: 1 });
      }
    }
  }

  /** O que foi negociado durante uma queda pode ter se perdido. `atualizarEspectadores` abre outras no lugar. */
  fecharCaidas() {
    for (const [id, { pc }] of this.#pares) if (pc.connectionState !== 'connected') this.#fecharPar(id);
  }

  /** Devolve false quando o sinal não é de uma conexão desta transmissão. */
  receberSinal(de, sessao, { descricao, candidato }) {
    const par = this.#pares.get(de);
    if (par?.sessao !== sessao) return false;
    this.#enfileirar(par, async () => {
      if (descricao && par.pc.signalingState === 'have-local-offer') {
        await par.pc.setRemoteDescription({ type: 'answer', sdp: comInicioRapido(descricao.sdp, KBPS_INICIAL) });
        await this.#ajustarEnvio(par);
      } else if (candidato) {
        await par.pc.addIceCandidate(candidato);
      }
    });
    return true;
  }

  async medir() {
    const medidas = [];
    for (const [id, par] of this.#pares) {
      const medida = await medir(par.pc, par);
      if (medida) medidas.push({ id, conectada: par.pc.connectionState === 'connected', ...medida });
    }
    if (!this.ativa) return medidas;
    // Uma leitura isolada pode enganar: ao mudar o tamanho da imagem, o Chrome troca de codificador.
    this.#leiturasSemPlaca = semPlacaDeVideo(medidas) ? this.#leiturasSemPlaca + 1 : 0;
    if (this.#camadas === 'L1T3' && this.#leiturasSemPlaca >= 2) {
      this.#camadas = 'L1T1'; // esta placa não codifica em camadas: volta ao pedido comum
    }
    // O teto da taxa também muda, quando a pessoa aumenta ou diminui a janela que está transmitindo.
    const ajuste = JSON.stringify(this.#codificacao());
    for (const par of this.#pares.values()) if (par.ajuste !== ajuste) this.#enfileirar(par, () => this.#ajustarEnvio(par));
    return medidas;
  }

  #trilha(tipo) {
    return this.#fluxo?.getTracks().find((trilha) => trilha.kind === tipo);
  }

  #avisar(evento) {
    this.dispatchEvent(new Event(evento));
  }

  /** 'motion' sacrifica nitidez para manter os quadros; 'detail' faz o contrário. */
  #aplicarPrioridade() {
    this.#trilha('video').contentHint = this.#opcoes.prioridade === 'nitidez' ? 'detail' : 'motion';
  }

  #codificacao() {
    const kbps = kbpsMaximo(this.#opcoes, this.#trilha('video').getSettings().height);
    return {
      maxBitrate: kbps * 1_000,
      maxFramerate: this.#opcoes.fps,
      ...(this.#camadas && { scalabilityMode: this.#camadas }),
    };
  }

  /** Uma operação por vez em cada conexão; um erro não impede as seguintes. */
  #enfileirar(par, operacao) {
    par.trabalho = par.trabalho
      .then(() => (par.fechado ? undefined : operacao()))
      .catch((erro) => { if (!par.fechado) console.warn('Conexão com espectador:', erro); });
  }

  #abrirPar(id, { tentativas = 0 } = {}) {
    const pc = new RTCPeerConnection({ iceServers: this.#ice(), bundlePolicy: 'max-bundle' });
    const codificacao = this.#codificacao();
    const emVideo = pc.addTransceiver(this.#trilha('video'), {
      direction: 'sendonly', streams: [this.#fluxo], sendEncodings: [codificacao],
    });
    preferirH264(emVideo);
    exigirTodosOsQuadros(emVideo);
    // O canal de som existe mesmo sem som, para a troca de fonte não exigir nova negociação.
    const emAudio = pc.addTransceiver(this.#trilha('audio') ?? 'audio', {
      direction: 'sendonly', streams: [this.#fluxo],
    });
    const par = {
      id,
      pc,
      sessao: crypto.randomUUID(),
      video: emVideo.sender,
      audio: emAudio.sender,
      ajuste: JSON.stringify(codificacao), // o último pedido feito a este codificador
      trabalho: Promise.resolve(),
      tentativas,
      espera: null,
      fechado: false,
    };
    this.#pares.set(id, par);

    pc.addEventListener('icecandidate', ({ candidate }) => {
      if (candidate) this.#enviarSinal(id, par.sessao, { candidato: candidate.toJSON() });
    });
    pc.addEventListener('connectionstatechange', () => this.#aoMudarConexao(par));
    this.#negociar(par);
  }

  #fecharPar(id) {
    const par = this.#pares.get(id);
    this.#pares.delete(id);
    par.fechado = true;
    clearTimeout(par.espera);
    par.pc.close();
  }

  #negociar(par, { reiniciar = false } = {}) {
    this.#enfileirar(par, async () => {
      await par.pc.setLocalDescription(await par.pc.createOffer({ iceRestart: reiniciar }));
      this.#enviarSinal(par.id, par.sessao, { descricao: { type: 'offer', sdp: par.pc.localDescription.sdp } });
    });
  }

  #aoMudarConexao(par) {
    if (par.fechado) return;
    clearTimeout(par.espera);
    const { connectionState: estado } = par.pc;
    if (estado === 'connected') par.tentativas = 0;
    if (estado === 'failed') this.#procurarOutroCaminho(par);
    if (estado === 'disconnected') {
      par.espera = setTimeout(() => this.#procurarOutroCaminho(par), ESPERA_INSTAVEL);
    }
    this.#avisar('mudou');
  }

  #procurarOutroCaminho(par) {
    if (par.fechado || par.tentativas >= MAX_TENTATIVAS) return;
    par.tentativas += 1;
    this.#negociar(par, { reiniciar: true });
  }

  #ajustarTodos() {
    for (const par of this.#pares.values()) this.#enfileirar(par, () => this.#ajustarEnvio(par));
  }

  async #ajustarEnvio(par) {
    if (!this.ativa) return;
    const parametros = par.video.getParameters();
    if (!parametros.encodings?.length) return;
    const codificacao = this.#codificacao();
    par.ajuste = JSON.stringify(codificacao);
    Object.assign(parametros.encodings[0], codificacao);
    await par.video.setParameters(parametros);
  }
}
