// Conversa com o servidor da sala. Se a internet oscila, volta sozinho para a mesma vaga.

const ESPERAS = [300, 1_000, 2_000, 3_000, 5_000];
const DESISTIR_APOS = 90_000;
const LACUNA_DE_SONO = 30_000; // acordado, o aparelho nunca demora tanto entre duas tentativas
const PRAZO_PARA_ENTRAR = 12_000;
const INTERVALO_PING = 15_000;
const PRAZO_PONG = 8_000;
const MAX_FILA = 300;

export class ErroCanal extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.codigo = codigo;
  }
}

const semConexao = () => new ErroCanal(
  'sem-conexao',
  'Não foi possível falar com a sala. Confira sua internet. Se ela estiver normal, peça um link novo a quem criou a sala.',
);

/** Espera o tempo pedido ou até a internet voltar, o que vier primeiro. */
function esperar(ms) {
  return new Promise((resolver) => {
    const pronto = () => {
      clearTimeout(prazo);
      removeEventListener('online', pronto);
      resolver();
    };
    const prazo = setTimeout(pronto, ms);
    addEventListener('online', pronto);
  });
}

/**
 * Eventos: 'reconectando', 'reconectado' (detail = resposta de entrada) e
 * 'encerrado' (detail = { codigo, mensagem }), que é definitivo.
 */
export class Canal extends EventTarget {
  #ws = null;
  #credenciais = null;
  #sessao = null;
  #encerrado = false;
  #aoReceber = null;
  #recebidasAntes = [];
  #sinaisPendentes = [];
  #ping = null;
  #prazoPong = null;

  /** O que a aba guarda para voltar depois de recarregar: a vaga e, se ela expirar, como entrar de novo. */
  get sessao() { return { ...this.#sessao, credenciais: this.#credenciais }; }

  entrar(credenciais) {
    this.#credenciais = credenciais;
    return this.#abrir({ t: 'entrar', ...credenciais });
  }

  /** Volta à sala depois de a página recarregar. */
  async retomar({ credenciais, ...sessao }) {
    this.#credenciais = credenciais;
    this.#sessao = sessao;
    const extra = { recarregou: true };
    try {
      return await this.#voltar(extra);
    } catch (erro) {
      if (erro.codigo !== 'sem-conexao') throw erro;
      return this.#insistir(extra);
    }
  }

  /** Define quem trata as mensagens e entrega as que chegaram antes disso. */
  escutar(funcao) {
    this.#aoReceber = funcao;
    for (const mensagem of this.#recebidasAntes.splice(0)) funcao(mensagem);
  }

  enviar(mensagem) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(mensagem));
    // Os outros tipos não precisam de fila: ao voltar, a sala confere e reenvia o que mudou.
    else if (mensagem.t === 'sinal' && this.#sinaisPendentes.length < MAX_FILA) this.#sinaisPendentes.push(mensagem);
  }

  sair() {
    this.#encerrado = true;
    this.#pararPulso();
    this.enviar({ t: 'sair' });
    this.#ws?.close(1000);
  }

  #abrir(primeira) {
    return new Promise((resolver, rejeitar) => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      let dentro = false;
      const prazo = setTimeout(() => ws.close(), PRAZO_PARA_ENTRAR);

      ws.onopen = () => ws.send(JSON.stringify(primeira));
      ws.onmessage = ({ data }) => {
        const mensagem = JSON.parse(data);
        if (dentro) {
          if (this.#ws === ws) this.#tratar(mensagem);
          return;
        }
        if (mensagem.t === 'entrou') {
          dentro = true;
          clearTimeout(prazo);
          this.#ws = ws;
          this.#sessao = { sala: mensagem.sala.codigo, id: mensagem.voce.id, chave: mensagem.voce.chave };
          this.#ligarPulso();
          resolver(mensagem);
        } else if (mensagem.t === 'erro') {
          clearTimeout(prazo);
          rejeitar(new ErroCanal(mensagem.codigo, mensagem.mensagem));
        }
      };
      ws.onclose = ({ code }) => {
        clearTimeout(prazo);
        if (!dentro) rejeitar(semConexao());
        else if (this.#ws === ws) this.#perder(code);
      };
    });
  }

  #tratar(mensagem) {
    if (mensagem.t === 'pong') {
      clearTimeout(this.#prazoPong);
      this.#prazoPong = null;
    } else if (mensagem.t === 'encerrada') {
      this.#encerrar('sala-encerrada', 'Quem criou a sala fechou o Airwave. Para continuar, peça um link novo.');
    } else if (this.#aoReceber) {
      this.#aoReceber(mensagem);
    } else {
      this.#recebidasAntes.push(mensagem);
    }
  }

  #ligarPulso() {
    this.#pararPulso();
    this.#ping = setInterval(() => {
      if (this.#prazoPong) return;
      this.enviar({ t: 'ping' });
      this.#prazoPong = setTimeout(() => {
        // Conexão morta sem aviso: não espera o fechamento, que pode demorar minutos.
        const ws = this.#ws;
        this.#perder();
        ws?.close();
      }, PRAZO_PONG);
    }, INTERVALO_PING);
  }

  #pararPulso() {
    clearInterval(this.#ping);
    clearTimeout(this.#prazoPong);
    this.#prazoPong = null;
  }

  #encerrar(codigo, mensagem) {
    if (this.#encerrado) return;
    this.#encerrado = true;
    this.#pararPulso();
    this.#ws?.close();
    this.dispatchEvent(new CustomEvent('encerrado', { detail: { codigo, mensagem } }));
  }

  async #perder(codigoDeFechamento) {
    this.#ws = null;
    this.#pararPulso();
    if (this.#encerrado) return;
    if (codigoDeFechamento === 4009) {
      this.#encerrar('outra-aba', 'Você abriu esta sala em outra aba.');
      return;
    }

    let entrou;
    try {
      entrou = await this.#insistir();
    } catch (erro) {
      this.#encerrar(erro.codigo, erro.message);
      return;
    }
    if (this.#encerrado) return;
    this.dispatchEvent(new CustomEvent('reconectado', { detail: entrou }));
    for (const sinal of this.#sinaisPendentes.splice(0)) this.enviar(sinal);
  }

  /** Tenta voltar à sala até conseguir, até ela recusar ou até passar tempo demais. */
  async #insistir(extra) {
    this.dispatchEvent(new Event('reconectando'));
    let tentando = 0;
    let ultima = Date.now();
    for (let tentativa = 0; ; tentativa++) {
      await esperar(ESPERAS[Math.min(tentativa, ESPERAS.length - 1)]);
      if (this.#encerrado) return null;
      try {
        return await this.#voltar(extra);
      } catch (erro) {
        const passou = Date.now() - ultima;
        ultima += passou;
        tentando = passou > LACUNA_DE_SONO ? 0 : tentando + passou;
        if (erro.codigo !== 'sem-conexao' || tentando > DESISTIR_APOS) throw erro;
      }
    }
  }

  async #voltar(extra) {
    try {
      return await this.#abrir({ t: 'retomar', ...this.#sessao, ...extra });
    } catch (erro) {
      // A vaga expirou, mas dá para entrar de novo sem pedir a senha outra vez.
      if (erro.codigo !== 'sessao-expirada' || !this.#credenciais) throw erro;
      this.#sinaisPendentes = [];
      return this.#abrir({ t: 'entrar', ...this.#credenciais });
    }
  }
}
