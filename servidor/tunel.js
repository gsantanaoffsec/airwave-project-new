// Mantém o túnel gratuito da Cloudflare aberto e informa a situação do link público.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { devNull } from 'node:os';

const ESPERAS_PARA_REABRIR = [2_000, 5_000, 10_000, 30_000];
const ESPERA_NO_LIMITE = 120_000; // o bloqueio dura 1 hora e novas tentativas não o prolongam
const ESPERA_ANTES_DE_CONFERIR = 3_000;
const INTERVALO_ENTRE_CONFERENCIAS = 1_000;
const SEGUIDAS_PARA_FICAR_PRONTO = 3; // o link novo costuma responder, sumir e voltar antes de firmar
const PRAZO_PARA_FICAR_PRONTO = 90_000;
const INTERVALO_VIGIA = 30_000;

/** Acha o endereço público no texto do cloudflared, sem confundir com o endereço da API deles. */
export function acharEndereco(texto) {
  return texto.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
}

const esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms).unref?.(); });

export class Tunel {
  #processo = null;
  #porta = 0;
  #ativo = false;
  #quedas = 0;
  #porTcp = false;
  #reabertura = null;
  #prazo = null;
  #vigia = null;

  /**
   * situacao: 'desligado' | 'abrindo' | 'pronto' | 'instavel' | 'erro'
   * motivo: em 'erro', 'falta-cloudflared' | 'nao-abre' | 'limite' | 'sem-endereco' | 'caiu'.
   * Em 'instavel', 'sem-conexao' quando o túnel nem chegou a se conectar.
   */
  estado = { situacao: 'desligado', url: null, motivo: null };

  /** `conferir(url, conexoes)` responde se o endereço público chega mesmo neste app. */
  constructor({ executavel, conferir, aoMudar = () => {}, criarProcesso = spawn }) {
    Object.assign(this, { executavel, conferir, aoMudar, criarProcesso });
  }

  iniciar(porta) {
    this.#porta = porta;
    this.#ativo = true;
    this.#abrir();
  }

  /** Descarta o endereço atual e pede um novo. */
  reiniciar() {
    if (!this.#ativo) return;
    this.#quedas = 0;
    this.#encerrarProcesso();
    this.iniciar(this.#porta);
  }

  parar() {
    this.#ativo = false;
    this.#encerrarProcesso();
    this.#mudar({ situacao: 'desligado', url: null, motivo: null });
  }

  #encerrarProcesso() {
    clearTimeout(this.#reabertura);
    clearTimeout(this.#prazo);
    clearInterval(this.#vigia);
    const processo = this.#processo;
    this.#processo = null; // quem escuta o processo antigo percebe que ele não vale mais
    processo?.kill();
  }

  #mudar(novo) {
    const mudou = Object.keys(novo).some((chave) => this.estado[chave] !== novo[chave]);
    this.estado = { ...this.estado, ...novo };
    if (mudou) this.aoMudar(this.estado);
  }

  #abrir() {
    if (!existsSync(this.executavel)) {
      this.#reabrirDepois('falta-cloudflared');
      return;
    }
    this.#mudar({ situacao: 'abrindo', url: null, motivo: null });
    let processo;
    try {
      processo = this.criarProcesso(
        this.executavel,
        // Configuração vazia: quem já usa o cloudflared tem outra guardada, e ela desviaria o link para outro lugar.
        [
          'tunnel', '--config', devNull, '--no-autoupdate', '--url', `http://127.0.0.1:${this.#porta}`,
          ...(this.#porTcp ? ['--protocol', 'http2'] : []),
        ],
        // Fora da janela do app. Dentro dela, o Windows encerraria o túnel antes de avisar o app do fechamento.
        { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
      );
    } catch { // arquivo incompleto ou bloqueado pelo antivírus
      this.#reabrirDepois('nao-abre');
      return;
    }
    this.#processo = processo;

    let texto = '';
    let url = null;
    // Em uma rede que bloqueia o túnel, o cloudflared mostra o endereço e tenta se conectar para sempre.
    this.#prazo = setTimeout(
      () => this.#mudar({ situacao: 'instavel', url, motivo: 'sem-conexao' }),
      PRAZO_PARA_FICAR_PRONTO,
    );
    const lerSaida = (parte) => {
      if (this.#processo !== processo) return;
      texto = (texto + parte).slice(-8_000);
      url ??= acharEndereco(texto);
      // Em uma rede sem UDP, ele sugere trocar de protocolo, mas não troca sozinho.
      if (!this.#porTcp && texto.includes('suggested_protocol=http2')) {
        this.#porTcp = true;
        this.#encerrarProcesso();
        this.#abrir();
        return;
      }
      if (url && texto.includes('Registered tunnel connection')) {
        clearTimeout(this.#prazo);
        processo.stderr.off('data', lerSaida);
        processo.stderr.resume(); // continua esvaziando a saída para o processo não travar
        this.#confirmar(processo, url);
      }
    };
    processo.stderr.setEncoding('utf8');
    processo.stderr.on('data', lerSaida);

    const aoTerminar = (motivo) => {
      if (this.#processo !== processo) return;
      this.#processo = null;
      clearTimeout(this.#prazo);
      clearInterval(this.#vigia);
      this.#reabrirDepois(motivo);
    };
    processo.on('error', () => aoTerminar('nao-abre'));
    // 'close' vem depois de toda a saída ser lida, e é nela que está o motivo.
    processo.on('close', () => {
      if (/status(?:_code="| )429/.test(texto)) aoTerminar('limite');
      else aoTerminar(url ? 'caiu' : 'sem-endereco');
    });
  }

  #reabrirDepois(motivo) {
    const espera = motivo === 'limite'
      ? ESPERA_NO_LIMITE
      : ESPERAS_PARA_REABRIR[Math.min(this.#quedas, ESPERAS_PARA_REABRIR.length - 1)];
    this.#quedas += 1;
    this.#mudar({ situacao: 'erro', url: null, motivo });
    this.#reabertura = setTimeout(() => { if (this.#ativo) this.#abrir(); }, espera);
  }

  async #confirmar(processo, url) {
    const limite = Date.now() + PRAZO_PARA_FICAR_PRONTO;
    let seguidas = 0;
    await esperar(ESPERA_ANTES_DE_CONFERIR);
    while (this.#processo === processo && seguidas < SEGUIDAS_PARA_FICAR_PRONTO && Date.now() < limite) {
      seguidas = await this.#chega(url) ? seguidas + 1 : 0;
      if (seguidas < SEGUIDAS_PARA_FICAR_PRONTO) await esperar(INTERVALO_ENTRE_CONFERENCIAS);
    }
    if (this.#processo !== processo) return;
    this.#quedas = 0;
    this.#mudar({ situacao: seguidas === SEGUIDAS_PARA_FICAR_PRONTO ? 'pronto' : 'instavel', url, motivo: null });
    this.#vigiar(processo, url);
  }

  async #chega(url, conexoes) {
    try {
      return await this.conferir(url, conexoes);
    } catch {
      return false;
    }
  }

  #vigiar(processo, url) {
    let falhas = 0;
    clearInterval(this.#vigia);
    this.#vigia = setInterval(async () => {
      // Para um link que já funcionava, uma conexão basta: perder uma entre várias não é queda.
      const chegou = await this.#chega(url, this.estado.situacao === 'pronto' ? 1 : undefined);
      if (this.#processo !== processo) return;
      falhas = chegou ? 0 : falhas + 1;
      if (chegou) this.#mudar({ situacao: 'pronto' });
      else if (falhas >= 2) this.#mudar({ situacao: 'instavel' });
    }, INTERVALO_VIGIA);
    this.#vigia.unref?.();
  }
}
