// A sala aberta: liga o canal, a transmissão, as recepções e a interface.
import { fecharDialogos, mostrarConvite, mostrarFim, pedirQualidade } from './dialogos.js';
import { $, avisar, definirTexto, el } from './dom.js';
import { vigiarLink } from './dono.js';
import { tirarMiniatura } from './miniatura.js';
import { Palco } from './palco.js';
import { rotuloDeQualidade } from './qualidade.js';
import { Recepcao } from './recepcao.js';
import { podeTransmitir, Transmissao } from './transmissao.js';

const INTERVALO_MINIATURA = 10_000;
const INTERVALO_MEDICAO = 2_000;
const LEITURAS_PARA_DAR_DICA = 5;
const juntar = new Intl.ListFormat('pt-BR');

/**
 * `guardarSessao(sessao | null)` permite voltar à vaga depois de recarregar a página.
 * `aoEncerrar(mensagem)` assume a tela quando a sala deixa de existir.
 */
export function abrirSala({ canal, entrou, dono, guardarSessao, aoEncerrar }) {
  let eu = entrou.voce.id;
  let { ice } = entrou;
  let retrato = { participantes: [], maxEspectadores: 0 };
  let retratoChegou = false;
  let voltouAgora = false;
  let ultimaInfo = '';
  let minhaMiniatura = null;
  let leiturasNoLimite = 0;
  let reconectando = false;
  let avisoDoLink = '';
  let acabou = false;
  const miniaturas = new Map();
  const { codigo, nome: nomeDaSala } = entrou.sala;

  const enviarSinal = (para, sessao, dados) => canal.enviar({ t: 'sinal', para, sessao, dados });
  const transmissao = new Transmissao({ enviarSinal, ice: () => ice });
  const recepcao = new Recepcao({ enviarSinal, ice: () => ice });
  const palco = new Palco($('#palco'), { assistir, deixar, tentarDeNovo });
  const pessoa = (id) => retrato.participantes.find((p) => p.id === id);
  const nomeDe = (id) => pessoa(id)?.nome ?? 'Alguém';

  // Assistir

  function assistir(id) {
    palco.destacar(recepcao.ids().length ? null : id);
    recepcao.abrir(id);
    canal.enviar({ t: 'assistir', de: id });
  }

  function deixar(id) {
    recepcao.fechar(id);
    canal.enviar({ t: 'deixar', de: id });
  }

  function tentarDeNovo(id) {
    deixar(id);
    assistir(id);
  }

  // Transmitir

  function comoIncluirSom(somPedido) {
    // O navegador só oferece o som da tela inteira se ele for pedido antes da escolha.
    return somPedido === 'fonte' && transmissao.info().superficie === 'monitor'
      ? 'Transmitindo sem som. Para incluir o da tela inteira, use "Trocar tela" e escolha o som "Do computador".'
      : 'Transmitindo sem som. Para incluir, use "Trocar tela" e ligue a opção de áudio ao escolher.';
  }

  async function escolherTela(modo) {
    const opcoes = await pedirQualidade(modo, retrato.maxEspectadores);
    if (!opcoes) return;
    try {
      await transmissao.iniciar(opcoes);
    } catch (erro) {
      if (erro.name === 'NotAllowedError') avisar('Nenhuma tela foi escolhida.');
      else avisar(`Não foi possível capturar a tela (${erro.name}). Tente escolher outra.`, { falha: true });
      return;
    }
    if (acabou) { // a sala foi encerrada com a escolha de tela aberta
      transmissao.parar();
      return;
    }
    if (opcoes.som !== 'nenhum' && !transmissao.info().som) avisar(comoIncluirSom(opcoes.som));
    atualizarMiniatura();
  }

  async function ajustarQualidade() {
    const opcoes = await pedirQualidade('ajustar', retrato.maxEspectadores);
    if (!opcoes) return;
    try {
      await transmissao.mudarQualidade(opcoes);
    } catch {
      avisar('Esta tela não aceitou a nova qualidade. Use "Trocar tela" para aplicá-la.', { falha: true });
    }
  }

  function contarTransmissao() {
    const info = transmissao.ativa ? transmissao.info() : null;
    const texto = JSON.stringify(info);
    if (texto === ultimaInfo) return;
    ultimaInfo = texto;
    canal.enviar(info ? { t: 'transmitir', info } : { t: 'parar' });
  }

  async function atualizarMiniatura() {
    if (!transmissao.ativa) return;
    const [trilha] = transmissao.fluxo.getVideoTracks();
    const img = await tirarMiniatura(trilha).catch(() => null);
    if (!img || !transmissao.ativa) return;
    minhaMiniatura = img;
    canal.enviar({ t: 'miniatura', img });
    desenhar();
  }

  transmissao.addEventListener('mudou', () => { contarTransmissao(); desenhar(); });
  transmissao.addEventListener('parou', () => {
    minhaMiniatura = null;
    leiturasNoLimite = 0;
    contarTransmissao();
    desenhar();
  });
  recepcao.addEventListener('mudou', desenhar);

  // Mensagens da sala

  function receber(mensagem) {
    if (mensagem.t === 'sala') aplicarRetrato(mensagem);
    if (mensagem.t === 'sinal') {
      const { de, sessao, dados } = mensagem;
      // Duas pessoas podem assistir uma à outra: a sessão diz de qual conexão é o sinal.
      if (!transmissao.receberSinal(de, sessao, dados)) recepcao.receberSinal(de, sessao, dados);
    }
    if (mensagem.t === 'miniatura') {
      miniaturas.set(mensagem.de, mensagem.img);
      desenhar();
    }
    if (mensagem.t === 'erro') {
      avisar(mensagem.mensagem, { falha: true });
      if (mensagem.de) recepcao.fechar(mensagem.de);
    }
  }

  function aplicarRetrato(novo) {
    const anterior = retrato;
    retrato = novo;
    for (const id of recepcao.ids()) {
      if (pessoa(id)?.transmissao) continue;
      const nome = anterior.participantes.find((p) => p.id === id)?.nome;
      if (nome) avisar(`${nome} parou de transmitir.`);
      recepcao.fechar(id);
    }
    for (const id of miniaturas.keys()) if (!pessoa(id)?.transmissao) miniaturas.delete(id);
    if (retratoChegou) {
      for (const p of novo.participantes) {
        const antes = anterior.participantes.find((outro) => outro.id === p.id);
        if (p.id !== eu && p.transmissao && p.transmissao.id !== antes?.transmissao?.id) {
          avisar(`${p.nome} começou a transmitir.`);
        }
      }
    }
    retratoChegou = true;
    if (voltouAgora) {
      voltouAgora = false;
      reenviarSituacao();
    }
    transmissao.atualizarEspectadores(pessoa(eu)?.espectadores ?? []);
    desenhar();
  }

  /** Depois de uma queda, corrige o que mudou enquanto a sala não nos ouvia. */
  function reenviarSituacao() {
    ultimaInfo = '';
    contarTransmissao();
    transmissao.fecharCaidas();
    for (const id of recepcao.ids()) {
      // Sair e voltar faz quem transmite abrir uma conexão nova, no lugar da que se perdeu na queda.
      if (recepcao.obter(id).situacao !== 'ao-vivo') canal.enviar({ t: 'deixar', de: id });
      canal.enviar({ t: 'assistir', de: id });
    }
    for (const p of retrato.participantes) {
      if (p.espectadores.includes(eu) && !recepcao.obter(p.id)) canal.enviar({ t: 'deixar', de: p.id });
    }
  }

  function contarSituacao() {
    definirTexto($('#situacao'), reconectando ? 'Reconectando à sala…' : avisoDoLink);
  }

  canal.addEventListener('reconectando', () => {
    reconectando = true;
    contarSituacao();
  });
  canal.addEventListener('reconectado', ({ detail }) => {
    eu = detail.voce.id;
    ({ ice } = detail);
    voltouAgora = true;
    guardarSessao(canal.sessao);
    reconectando = false;
    contarSituacao();
  });
  canal.addEventListener('encerrado', ({ detail }) => {
    acabou = true;
    // Sem conexão, a sala pode continuar aberta. Com a sessão guardada, "Entrar de novo" não pede a senha.
    if (detail.codigo !== 'sem-conexao') guardarSessao(null);
    reconectando = false;
    contarSituacao();
    for (const id of recepcao.ids()) recepcao.fechar(id);
    transmissao.parar();
    fecharDialogos();
    if (['sala-encerrada', 'sala-inexistente'].includes(detail.codigo)) aoEncerrar(detail.mensagem);
    else mostrarFim(detail.mensagem, () => location.reload());
  });

  // Interface

  function dadosDoQuadro(p) {
    const proprio = p.id === eu;
    const registro = recepcao.obter(p.id);
    const lotada = p.espectadores.filter((id) => pessoa(id).conectado).length >= retrato.maxEspectadores;
    // Mostrar a própria tela inteira ao vivo criaria um túnel de imagens; nesse caso fica a miniatura.
    const minhaPrevia = p.transmissao.superficie === 'monitor' ? null : transmissao.fluxo;
    return {
      id: p.id,
      nome: p.nome,
      proprio,
      ausente: !p.conectado,
      qualidade: rotuloDeQualidade(p.transmissao),
      som: p.transmissao.som,
      espectadores: p.espectadores.length,
      limite: retrato.maxEspectadores,
      estado: proprio ? 'propria' : registro?.situacao ?? (lotada ? 'lotada' : 'convite'),
      conectou: Boolean(registro?.conectou),
      fluxo: (proprio ? minhaPrevia : registro?.fluxo) ?? null,
      miniatura: (proprio ? minhaMiniatura : miniaturas.get(p.id)) ?? null,
    };
  }

  function linhaDaPessoa(p) {
    const linhas = [];
    if (!p.conectado) linhas.push(el('span.pessoa-estado', {}, 'Reconectando…'));
    if (p.transmissao) {
      linhas.push(el('span.pessoa-estado.vivo', {}, `Transmitindo em ${rotuloDeQualidade(p.transmissao)}`));
      if (p.espectadores.length) {
        linhas.push(el('span.pessoa-estado', {}, `Quem assiste: ${juntar.format(p.espectadores.map(nomeDe))}`));
      }
    }
    const inicial = [...p.nome][0].toLocaleUpperCase('pt-BR');
    return el(
      `li.pessoa${p.conectado ? '' : '.ausente'}`, {},
      el(`span.avatar.cor-${p.cor}`, { 'aria-hidden': 'true' }, inicial),
      el('div', {}, el('span.pessoa-nome', {}, p.nome, p.id === eu ? el('small', {}, ' (você)') : null), ...linhas),
    );
  }

  function desenharVazio(transmissoes) {
    const sozinho = retrato.participantes.length < 2;
    const convidar = sozinho || !podeTransmitir();
    $('#palco-vazio').hidden = transmissoes.length > 0;
    definirTexto($('#vazio-titulo'), sozinho ? 'Sala aberta' : 'Ninguém está transmitindo');
    definirTexto($('#vazio-texto'), sozinho && podeTransmitir()
      ? 'Mande o link para seus amigos. Você já pode começar a transmitir enquanto eles entram.'
      : 'Quando alguém transmitir a tela, ela aparece aqui.');
    definirTexto($('#vazio-acao'), convidar ? 'Convidar amigos' : 'Transmitir tela');
    $('#vazio-acao').onclick = convidar ? convite : () => escolherTela('transmitir');
  }

  function desenhar() {
    const transmissoes = retrato.participantes
      .filter((p) => p.transmissao && (p.id !== eu || transmissao.ativa))
      .sort((a, b) => (a.id === eu) - (b.id === eu));
    palco.atualizar(transmissoes.map(dadosDoQuadro));
    desenharVazio(transmissoes);

    const total = retrato.participantes.length;
    definirTexto($('#titulo-pessoas'), `${total} ${total === 1 ? 'pessoa' : 'pessoas'} na sala`);
    $('#lista-pessoas').replaceChildren(...retrato.participantes.map(linhaDaPessoa));

    const espectadores = pessoa(eu)?.espectadores ?? [];
    $('#barra-parada').hidden = transmissao.ativa;
    $('#barra-ativa').hidden = !transmissao.ativa;
    if (transmissao.ativa) {
      const publico = { 0: 'ninguém assistindo', 1: '1 pessoa assistindo' }[espectadores.length]
        ?? `${espectadores.length} pessoas assistindo`;
      definirTexto($('#resumo'), `${rotuloDeQualidade(transmissao.opcoes)}, ${publico}`);
    } else {
      definirTexto($('#dica'), '');
    }
  }

  const vigia = dono && vigiarLink(dono, codigo, (texto) => {
    avisoDoLink = texto;
    contarSituacao();
  });

  function convite() {
    mostrarConvite({ codigo, nomeDaSala, dono, aoMostrarLink: vigia?.marcarVisto });
  }

  // Medições

  function darDica(medidas) {
    const limites = medidas.filter((m) => m.conectada).map((m) => m.limite);
    const motivo = ['cpu', 'bandwidth'].find((tipo) => limites.includes(tipo));
    leiturasNoLimite = motivo ? leiturasNoLimite + 1 : 0;
    const dica = {
      cpu: 'Seu PC está no limite para enviar nesta qualidade. Diminua os quadros por segundo ou a resolução.',
      bandwidth: 'A internet não está dando conta desta qualidade para todos. Diminua a resolução para a imagem fluir melhor.',
    }[motivo];
    definirTexto($('#dica'), leiturasNoLimite >= LEITURAS_PARA_DAR_DICA ? dica : '');
  }

  async function medirTudo() {
    for (const id of recepcao.ids()) {
      const medida = await recepcao.medir(id);
      if (medida) palco.mostrarMedidas(id, [medida]);
    }
    if (!transmissao.ativa) return;
    const medidas = await transmissao.medir();
    palco.mostrarMedidas(eu, medidas.map((m) => ({ ...m, nome: nomeDe(m.id) })));
    if (transmissao.ativa) darDica(medidas);
  }

  setInterval(atualizarMiniatura, INTERVALO_MINIATURA);
  setInterval(() => medirTudo().catch((erro) => console.warn('Medição:', erro)), INTERVALO_MEDICAO);

  $('#botao-convidar').addEventListener('click', convite);
  $('#botao-transmitir').addEventListener('click', () => escolherTela('transmitir'));
  $('#botao-trocar').addEventListener('click', () => escolherTela('trocar'));
  $('#botao-qualidade').addEventListener('click', ajustarQualidade);
  $('#botao-parar').addEventListener('click', () => transmissao.parar());
  $('#botao-sair').addEventListener('click', () => {
    transmissao.parar();
    canal.sair();
    guardarSessao(null);
    location.assign(dono ? '/' : location.pathname);
  });
  addEventListener('beforeunload', (evento) => { if (transmissao.ativa) evento.preventDefault(); });

  $('#botao-transmitir').hidden = !podeTransmitir();
  $('#sem-captura').hidden = podeTransmitir();
  definirTexto($('#sala-nome'), nomeDaSala);
  document.title = `${nomeDaSala} | Airwave`;
  $('#portal').hidden = true;
  $('#sala').hidden = false;
  canal.escutar(receber);
}
