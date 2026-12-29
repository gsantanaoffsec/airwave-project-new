// Janelas de escolha: qualidade da transmissão e convite.
import { $, avisar, definirTexto } from './dom.js';
import { emMbps, kbpsMaximo, PREFERENCIA_INICIAL } from './qualidade.js';

const GUARDADA = 'airwave.qualidade';
// Só os navegadores baseados no Chromium capturam som junto com a tela.
const capturaSom = 'userAgentData' in navigator;

const TEXTOS = {
  transmitir: ['Transmitir tela', 'Escolher tela'],
  trocar: ['Trocar tela', 'Escolher outra tela'],
  ajustar: ['Qualidade da transmissão', 'Aplicar'],
};

// No seletor do navegador, o som de janelas e da tela inteira vem desligado.
const AVISOS_DE_SOM = {
  fonte: 'Se escolher uma janela, ligue a opção de áudio que aparece embaixo dela, porque vem desligada. Em abas, já vem ligada. Para a tela inteira, escolha "Do computador".',
  sistema: 'Escolha a tela inteira e ligue a opção de áudio que aparece embaixo. Se vocês conversam por voz em outro app, seus amigos vão ouvir a própria voz de volta.',
  nenhum: '',
};
const SO_IMAGEM = 'Este navegador transmite só a imagem. Para incluir o som, use o Chrome ou o Edge.';

for (const dialogo of document.querySelectorAll('.dialogo')) {
  dialogo.addEventListener('click', ({ target }) => {
    if (target.closest('[data-fechar]')) dialogo.close();
  });
}

function preferenciaGuardada() {
  try {
    return { ...PREFERENCIA_INICIAL, ...JSON.parse(localStorage.getItem(GUARDADA)) };
  } catch {
    return PREFERENCIA_INICIAL;
  }
}

/** modo: 'transmitir', 'trocar' ou 'ajustar'. Devolve as opções, ou null se a pessoa cancelar. */
export function pedirQualidade(modo, maxEspectadores) {
  const dialogo = $('#dialogo-qualidade');
  const form = $('#form-qualidade');
  const [titulo, confirmar] = TEXTOS[modo];
  definirTexto($('#titulo-qualidade'), titulo);
  definirTexto($('#confirmar-qualidade'), confirmar);
  $('#escolha-som').hidden = modo === 'ajustar' || !capturaSom;

  for (const [campo, valor] of Object.entries(preferenciaGuardada())) {
    if (form.elements[campo]) form.elements[campo].value = String(valor);
  }

  const ler = () => ({
    altura: Number(form.elements.altura.value),
    fps: Number(form.elements.fps.value),
    prioridade: form.elements.prioridade.value,
    som: capturaSom ? form.elements.som.value : 'nenhum',
  });

  function explicar() {
    const opcoes = ler();
    const kbps = kbpsMaximo(opcoes, Math.round(screen.height * devicePixelRatio));
    definirTexto(
      $('#estimativa'),
      `Usa até ${emMbps(kbps)} do seu upload por espectador: ${emMbps(kbps * maxEspectadores)} com ${maxEspectadores} assistindo.`,
    );
    const aviso = modo === 'ajustar' ? '' : capturaSom ? AVISOS_DE_SOM[opcoes.som] : SO_IMAGEM;
    $('#aviso-som').hidden = !aviso;
    definirTexto($('#aviso-som'), aviso);
  }

  return new Promise((resolver) => {
    const escutas = new AbortController();
    const terminar = (resultado) => {
      escutas.abort();
      dialogo.close();
      resolver(resultado);
    };
    form.addEventListener('change', explicar, { signal: escutas.signal });
    form.addEventListener('submit', (evento) => {
      evento.preventDefault();
      const opcoes = ler();
      localStorage.setItem(GUARDADA, JSON.stringify(opcoes));
      terminar(opcoes);
    }, { signal: escutas.signal });
    dialogo.addEventListener('close', () => terminar(null), { signal: escutas.signal });
    explicar();
    dialogo.showModal();
  });
}

const AVISOS_DO_TUNEL = {
  desligado: 'O link público está desligado. Só este computador consegue abrir a sala.',
  abrindo: 'Criando o link público. Pode levar até um minuto.',
  instavel: 'O link público não está respondendo. Confira sua internet ou crie outro link.',
  'sem-conexao': 'O link foi criado, mas o túnel não conseguiu se conectar. A rede deste computador pode estar bloqueando. Tente outra internet.',
  'sem-endereco': 'Não foi possível criar o link público. Confira sua internet. Se ela estiver funcionando, a rede deste computador pode estar bloqueando a Cloudflare. O Airwave continua tentando.',
  caiu: 'O link público caiu. Abrindo outro…',
  limite: 'Muitos links foram criados em pouco tempo, e a Cloudflare bloqueou novos por até 1 hora. O Airwave continua tentando.',
  'nao-abre': 'O Windows não conseguiu abrir o arquivo cloudflared.exe, da pasta bin. Veja se o antivírus o bloqueou.',
  'falta-cloudflared': 'Falta o arquivo cloudflared.exe na pasta bin. Sem ele, só este computador abre a sala. Assim que você o colocar lá, o link é criado.',
};

/** Só para o dono, `aoMostrarLink(url)` conta qual link pronto apareceu no convite. */
export function mostrarConvite({ codigo, nomeDaSala, dono, aoMostrarLink }) {
  const dialogo = $('#dialogo-convite');
  const escutas = new AbortController();
  const { signal } = escutas;
  let convite = { link: `${location.origin}/sala/${codigo}`, senha: null };

  function desenhar({ link, senha, aviso = null, podeTrocar = false }) {
    convite = { link, senha };
    $('#convite-aviso').hidden = !aviso;
    definirTexto($('#convite-aviso'), aviso ?? '');
    $('#convite-dados').hidden = !link;
    $('#convite-link').value = link ?? '';
    $('#convite-senha').hidden = !senha;
    definirTexto($('#convite-senha strong'), senha ?? '');
    $('#convite-ajuda').hidden = !dono;
    $('#copiar-link').hidden = !link;
    $('#copiar-convite').hidden = !link || !senha;
    $('#convite-novo').hidden = !podeTrocar;
  }

  async function atualizar() {
    try {
      const { salas, tunel } = await dono.consultar();
      const senha = salas.find((sala) => sala.codigo === codigo)?.senha ?? null;
      const link = tunel.url && `${tunel.url}/sala/${codigo}`;
      desenhar({
        link,
        senha,
        aviso: AVISOS_DO_TUNEL[tunel.motivo ?? tunel.situacao],
        podeTrocar: tunel.situacao === 'instavel' && !tunel.motivo,
      });
      if (tunel.situacao === 'pronto') aoMostrarLink(tunel.url);
    } catch (erro) {
      desenhar({ link: null, senha: null, aviso: erro.message });
    }
  }

  async function copiar(texto, confirmacao) {
    try {
      await navigator.clipboard.writeText(texto);
      avisar(confirmacao);
      dialogo.close();
    } catch {
      $('#convite-link').select();
      avisar('Não consegui copiar. Selecione o link e use Ctrl+C.', { falha: true });
    }
  }

  $('#copiar-link').addEventListener('click', () => copiar(convite.link, 'Link copiado.'), { signal });
  $('#copiar-convite').addEventListener('click', () => copiar(
    `Entra na sala "${nomeDaSala}" do Airwave: ${convite.link}\nSenha: ${convite.senha}`,
    'Link e senha copiados.',
  ), { signal });
  $('#convite-novo').addEventListener('click', async () => {
    await dono.reiniciarTunel();
    await atualizar();
  }, { signal });

  if (dono) {
    desenhar({ link: null, senha: null, aviso: AVISOS_DO_TUNEL.abrindo });
    atualizar();
    const repeticao = setInterval(atualizar, 2_000);
    signal.addEventListener('abort', () => clearInterval(repeticao));
  } else {
    desenhar(convite);
  }
  dialogo.addEventListener('close', () => escutas.abort(), { signal });
  dialogo.showModal();
}

export function fecharDialogos() {
  for (const aberto of document.querySelectorAll('dialog[open]')) aberto.close();
}

/** Aviso final: esta pessoa saiu da sala, mas pode voltar. */
export function mostrarFim(mensagem, aoContinuar) {
  definirTexto($('#fim-texto'), mensagem);
  const dialogo = $('#dialogo-fim');
  dialogo.addEventListener('close', aoContinuar, { once: true });
  $('#fim-acao').addEventListener('click', () => dialogo.close(), { once: true });
  dialogo.showModal();
}
