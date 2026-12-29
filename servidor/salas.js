// Regras das salas: quem está nela, quem transmite e quem assiste.
// Não conhece rede: recebe mensagens já lidas e entrega texto pela função `enviar` de cada pessoa.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const ALFABETO = 'abcdefghjkmnpqrstuvwxyz23456789'; // sem i, l, o, 0 e 1, que se confundem
const JANELA_DE_FALHAS = 5 * 60_000;
const MAX_FALHAS_POR_ORIGEM = 8;
const MAX_FALHAS_POR_SALA = 100;
const MAX_FILA = 300;
const MAX_MINIATURA = 60_000;
const INTERVALO_MINIATURA = 1500;
const TOTAL_DE_CORES = 8;
const ALTURAS = new Set([0, 720, 1080, 1440]); // 0 = resolução original
const QUADROS = new Set([15, 30, 60]);
const SUPERFICIES = new Set(['monitor', 'window', 'browser']);
const FORMATO_MINIATURA = /^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export class ErroSala extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.codigo = codigo;
  }
}

/** Compara textos sem revelar, pelo tempo gasto, quantos caracteres conferem. O que não é texto vale como vazio. */
export function iguais(a, b) {
  const resumo = (valor) => createHash('sha256').update(typeof valor === 'string' ? valor : '').digest();
  return timingSafeEqual(resumo(a), resumo(b));
}

export function codigoAleatorio(tamanho) {
  let codigo = '';
  while (codigo.length < tamanho) {
    for (const byte of randomBytes(tamanho)) {
      // 248 é o maior múltiplo de 31 em um byte; acima dele algumas letras sairiam mais que outras.
      if (byte < 248 && codigo.length < tamanho) codigo += ALFABETO[byte % ALFABETO.length];
    }
  }
  return codigo;
}

function textoLimpo(valor, maximo) {
  if (typeof valor !== 'string') return '';
  const limpo = valor
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...limpo].slice(0, maximo).join('').trim();
}

export class Salas {
  #salas = new Map();
  #falhas = new Map();

  constructor({
    maxEspectadores = 5,
    maxParticipantes = 12,
    esperaQueda = 120_000, // mais do que a página insiste em voltar, para quem ainda tenta achar a mesma vaga
    esperaRecarga = 6_000,
    agora = Date.now,
  } = {}) {
    Object.assign(this, { maxEspectadores, maxParticipantes, esperaQueda, esperaRecarga, agora });
  }

  criar({ nome, senha } = {}) {
    const nomeLimpo = textoLimpo(nome, 40);
    if (!nomeLimpo) throw new ErroSala('nome-invalido', 'Dê um nome para a sala.');
    if (typeof senha !== 'string' || senha.length < 4 || senha.length > 64) {
      throw new ErroSala('senha-invalida', 'A senha precisa ter de 4 a 64 caracteres.');
    }
    const codigo = codigoAleatorio(10);
    this.#salas.set(codigo, { codigo, nome: nomeLimpo, senha, participantes: new Map() });
    return { codigo, nome: nomeLimpo };
  }

  /** O que qualquer pessoa com o link pode saber antes de digitar a senha. */
  consultar(codigo) {
    const sala = this.#salas.get(codigo);
    return sala ? { codigo: sala.codigo, nome: sala.nome } : null;
  }

  /** Só para o dono: inclui a senha, para ele poder passá-la aos amigos. */
  listarParaDono() {
    return [...this.#salas.values()].map(({ codigo, nome, senha, participantes }) => ({
      codigo, nome, senha, pessoas: participantes.size,
    }));
  }

  entrar({ codigo, nome, senha, dono = false, origem = 'local' }) {
    const sala = this.#buscar(codigo);
    const nomeLimpo = textoLimpo(nome, 24);
    if (!nomeLimpo) throw new ErroSala('nome-invalido', 'Digite seu nome para entrar.');
    if (!dono) this.#conferirSenha(sala, senha, origem);
    this.#abrirVaga(sala, nomeLimpo);
    const participante = {
      id: codigoAleatorio(8),
      chave: randomBytes(24).toString('base64url'),
      nome: nomeLimpo,
      cor: this.#corLivre(sala),
      sala,
      enviar: null,
      desligar: null,
      saida: null,
      fila: [],
      transmissao: null,
      assistindo: new Set(),
      miniatura: null,
      ultimaMiniatura: 0,
    };
    sala.participantes.set(participante.id, participante);
    return participante;
  }

  /** Devolve a vaga guardada. `recarregou` indica que a página perdeu os vídeos que tinha abertos. */
  retomar({ codigo, id, chave, recarregou = false }) {
    const participante = this.#buscar(codigo).participantes.get(id);
    if (!participante || !iguais(chave, participante.chave)) {
      throw new ErroSala('sessao-expirada', 'Sua entrada expirou. Entre de novo com a senha.');
    }
    if (recarregou) {
      participante.fila = [];
      participante.assistindo.clear();
      this.#limparTransmissao(participante);
    }
    return participante;
  }

  /** Liga a pessoa à conexão atual e conta a novidade para a sala. */
  conectar(participante, enviar, desligar = null) {
    clearTimeout(participante.saida);
    participante.saida = null;
    const desligarAnterior = participante.desligar;
    participante.enviar = enviar;
    participante.desligar = desligar;
    desligarAnterior?.();

    for (const outro of participante.sala.participantes.values()) {
      if (outro !== participante && outro.miniatura) {
        enviar(JSON.stringify({ t: 'miniatura', de: outro.id, img: outro.miniatura }));
      }
    }
    this.#anunciar(participante.sala);
    for (const texto of participante.fila.splice(0)) enviar(texto);
  }

  /** A conexão caiu: guarda a vaga por um tempo. Ignora avisos de conexões já substituídas. */
  cair(participante, enviar, { recarga = false } = {}) {
    if (participante.enviar !== enviar) return;
    participante.enviar = null;
    participante.desligar = null;
    participante.saida = setTimeout(
      () => this.sair(participante),
      recarga ? this.esperaRecarga : this.esperaQueda,
    );
    participante.saida.unref?.();
    this.#anunciar(participante.sala);
  }

  sair(participante) {
    const { sala } = participante;
    clearTimeout(participante.saida);
    participante.enviar = null;
    participante.desligar = null;
    if (!sala.participantes.delete(participante.id)) return;
    this.#limparTransmissao(participante);
    this.#anunciar(sala);
  }

  receber(participante, mensagem) {
    switch (mensagem?.t) {
      case 'transmitir': return this.#transmitir(participante, mensagem.info);
      case 'parar': return this.#parar(participante);
      case 'assistir': return this.#assistir(participante, mensagem.de);
      case 'deixar': return this.#deixar(participante, mensagem.de);
      case 'sinal': return this.#sinal(participante, mensagem);
      case 'miniatura': return this.#receberMiniatura(participante, mensagem.img);
      default: throw new ErroSala('mensagem-invalida', 'Mensagem desconhecida.');
    }
  }

  /** Avisa todas as salas, por exemplo quando o app está fechando. */
  avisarTodos(mensagem) {
    const texto = JSON.stringify(mensagem);
    for (const sala of this.#salas.values()) {
      for (const participante of sala.participantes.values()) participante.enviar?.(texto);
    }
  }

  #buscar(codigo) {
    const sala = this.#salas.get(codigo);
    if (!sala) throw new ErroSala('sala-inexistente', 'Esta sala não existe mais. Peça um link novo.');
    return sala;
  }

  /**
   * Quem está sem conexão cede a vaga a alguém de mesmo nome, que deve ser a própria pessoa voltando por
   * outro link. Em uma sala cheia, cede a qualquer um, a não ser que esteja transmitindo.
   */
  #abrirVaga(sala, nome) {
    const cheia = sala.participantes.size >= this.maxParticipantes;
    const ausentes = [...sala.participantes.values()].filter((p) => !p.enviar);
    const quemCede = ausentes.find((p) => p.nome.toLowerCase() === nome.toLowerCase())
      ?? (cheia && ausentes.find((p) => !p.transmissao));
    if (quemCede) this.sair(quemCede);
    else if (cheia) throw new ErroSala('sala-cheia', `A sala já tem ${this.maxParticipantes} pessoas.`);
  }

  #corLivre(sala) {
    const usadas = new Set([...sala.participantes.values()].map((p) => p.cor));
    for (let cor = 0; cor < TOTAL_DE_CORES; cor++) if (!usadas.has(cor)) return cor;
    return sala.participantes.size % TOTAL_DE_CORES;
  }

  #conferirSenha(sala, senha, origem) {
    const daOrigem = `${sala.codigo}|${origem}`;
    if (this.#falhasRecentes(daOrigem) >= MAX_FALHAS_POR_ORIGEM
      || this.#falhasRecentes(sala.codigo) >= MAX_FALHAS_POR_SALA) {
      throw new ErroSala('muitas-tentativas', 'Muitas senhas erradas. Espere 5 minutos e tente de novo.');
    }
    if (iguais(senha, sala.senha)) {
      this.#falhas.delete(daOrigem);
      return;
    }
    for (const chave of [daOrigem, sala.codigo]) {
      this.#falhas.set(chave, [...(this.#falhas.get(chave) ?? []), this.agora()]);
    }
    throw new ErroSala('senha-incorreta', 'Senha incorreta. Confira com quem mandou o link.');
  }

  #falhasRecentes(chave) {
    const limite = this.agora() - JANELA_DE_FALHAS;
    const recentes = (this.#falhas.get(chave) ?? []).filter((momento) => momento > limite);
    if (recentes.length) this.#falhas.set(chave, recentes);
    else this.#falhas.delete(chave);
    return recentes.length;
  }

  #transmitir(participante, info) {
    if (!ALTURAS.has(info?.altura) || !QUADROS.has(info?.fps)) {
      throw new ErroSala('mensagem-invalida', 'Qualidade de transmissão desconhecida.');
    }
    participante.transmissao = {
      id: participante.transmissao?.id ?? codigoAleatorio(8),
      altura: info.altura,
      fps: info.fps,
      som: info.som === true,
      superficie: SUPERFICIES.has(info.superficie) ? info.superficie : 'monitor',
    };
    this.#anunciar(participante.sala);
  }

  #parar(participante) {
    if (!participante.transmissao) return;
    this.#limparTransmissao(participante);
    this.#anunciar(participante.sala);
  }

  #limparTransmissao(participante) {
    participante.transmissao = null;
    participante.miniatura = null;
    participante.ultimaMiniatura = 0;
    for (const outro of participante.sala.participantes.values()) outro.assistindo.delete(participante.id);
  }

  #assistir(participante, idAlvo) {
    const alvo = participante.sala.participantes.get(idAlvo);
    if (!alvo?.transmissao || alvo === participante) {
      throw new ErroSala('transmissao-encerrada', 'Esta transmissão já terminou.');
    }
    if (participante.assistindo.has(idAlvo)) return;
    const publico = this.#publico(alvo);
    if (publico.length >= this.maxEspectadores) {
      const ausente = publico.find((p) => !p.enviar); // quem está sem conexão cede o lugar
      if (!ausente) throw new ErroSala('transmissao-cheia', `Esta transmissão chegou ao limite de espectadores (${this.maxEspectadores}).`);
      ausente.assistindo.delete(idAlvo);
    }
    participante.assistindo.add(idAlvo);
    this.#anunciar(participante.sala);
  }

  #deixar(participante, idAlvo) {
    if (participante.assistindo.delete(idAlvo)) this.#anunciar(participante.sala);
  }

  #sinal(participante, { para, sessao, dados }) {
    const destino = participante.sala.participantes.get(para);
    // Só passa sinal entre um transmissor e um espectador dele.
    const ligados = destino
      && (destino.assistindo.has(participante.id) || participante.assistindo.has(destino.id));
    if (!ligados || typeof sessao !== 'string' || typeof dados !== 'object' || !dados) return;
    const texto = JSON.stringify({ t: 'sinal', de: participante.id, sessao, dados });
    if (destino.enviar) destino.enviar(texto);
    else if (destino.fila.length < MAX_FILA) destino.fila.push(texto);
  }

  #receberMiniatura(participante, img) {
    if (!participante.transmissao) return;
    if (typeof img !== 'string' || img.length > MAX_MINIATURA || !FORMATO_MINIATURA.test(img)) {
      throw new ErroSala('mensagem-invalida', 'Miniatura inválida.');
    }
    const agora = this.agora();
    if (agora - participante.ultimaMiniatura < INTERVALO_MINIATURA) return;
    participante.ultimaMiniatura = agora;
    participante.miniatura = img;
    const texto = JSON.stringify({ t: 'miniatura', de: participante.id, img });
    for (const outro of participante.sala.participantes.values()) {
      if (outro !== participante) outro.enviar?.(texto);
    }
  }

  #publico(alvo) {
    return [...alvo.sala.participantes.values()].filter((p) => p.assistindo.has(alvo.id));
  }

  #anunciar(sala) {
    const texto = JSON.stringify({
      t: 'sala',
      nome: sala.nome,
      maxEspectadores: this.maxEspectadores,
      participantes: [...sala.participantes.values()].map((p) => ({
        id: p.id,
        nome: p.nome,
        cor: p.cor,
        conectado: p.enviar !== null,
        transmissao: p.transmissao,
        espectadores: this.#publico(p).map(({ id }) => id),
      })),
    });
    for (const participante of sala.participantes.values()) participante.enviar?.(texto);
  }
}
