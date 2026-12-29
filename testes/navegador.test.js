// Funções do navegador que não dependem dele.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as proximoCiclo } from 'node:timers/promises';
import { Canal } from '../publico/js/canal.js';
import { Dono, vigiarLink } from '../publico/js/dono.js';
import { medir, semPlacaDeVideo } from '../publico/js/medicao.js';
import { emSeguida, motivoDaFalha } from '../publico/js/palco.js';
import {
  emMbps, kbpsMaximo, larguras, limitesDeVideo, melhorGrade, rotuloDeQualidade,
} from '../publico/js/qualidade.js';
import { Recepcao } from '../publico/js/recepcao.js';
import { comInicioRapido, comSomEstereo } from '../publico/js/sdp.js';
import { exigirTodosOsQuadros, Transmissao } from '../publico/js/transmissao.js';

test('a taxa cresce com a qualidade e nunca passa do que a tela tem', () => {
  assert.equal(kbpsMaximo({ altura: 1080, fps: 60 }), 8_000);
  assert.equal(kbpsMaximo({ altura: 1080, fps: 60 }, 700), 4_500, 'janela pequena');
  assert.equal(kbpsMaximo({ altura: 720, fps: 30 }, 2160), 3_000);
  assert.equal(kbpsMaximo({ altura: 0, fps: 60 }, 1440), 12_000, 'original de um monitor 1440p');
  assert.equal(kbpsMaximo({ altura: 0, fps: 60 }, 1600), 20_000);
  assert.equal(kbpsMaximo({ altura: 0, fps: 60 }), 20_000);
});

test('limites, rótulos e Mbps', () => {
  assert.deepEqual(limitesDeVideo({ altura: 1080, fps: 60 }), {
    width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 60, max: 60 },
  });
  assert.deepEqual(limitesDeVideo({ altura: 0, fps: 30 }).width, { max: 3840 }, 'original vai até 4K');
  assert.equal(rotuloDeQualidade({ altura: 0, fps: 60 }), 'Original 60 fps');
  assert.equal(emMbps(4_500), '4,5 Mbps');
  assert.equal(emMbps(8_000), '8 Mbps');
});

test('a grade escolhe a divisão que deixa os quadros maiores', () => {
  assert.deepEqual(melhorGrade(1, 1600, 900), { colunas: 1, largura: 1600 });
  assert.equal(melhorGrade(2, 1600, 900).colunas, 2);
  assert.equal(melhorGrade(2, 500, 900).colunas, 1);
  assert.equal(melhorGrade(4, 1600, 900).colunas, 2);
  assert.equal(melhorGrade(5, 1600, 900).colunas, 3);
  const { colunas, largura } = melhorGrade(4, 1000, 700, 12);
  assert.ok(largura * colunas + 12 * (colunas - 1) <= 1000);
});

test('o destaque só é oferecido quando deixa a imagem maior do que na grade', () => {
  const computador = larguras(2, 1632, 803);
  assert.equal(computador.podeDestacar, true);
  assert.ok(computador.emDestaque > computador.naGrade);
  assert.ok(((computador.emDestaque + computador.naFaixa) * 9) / 16 + 12 <= 803, 'os dois cabem no palco');

  const { naFaixa } = larguras(5, 400, 800);
  assert.ok(naFaixa * 4 + 12 * 3 <= 400, 'a faixa cabe na largura do celular');
  assert.equal(larguras(2, 823, 240).podeDestacar, false, 'celular deitado');
  assert.equal(larguras(1, 1632, 803).podeDestacar, false, 'uma transmissão já ocupa tudo');
});

test('o aviso de falha só manda conferir a própria internet quando o outro lado está bem', () => {
  assert.match(motivoDaFalha({ nome: 'Ana', conectou: true, ausente: false }), /Confira sua internet/);
  assert.match(motivoDaFalha({ nome: 'Ana', conectou: false, ausente: false }), /bloqueando/);
  for (const conectou of [true, false]) {
    assert.match(motivoDaFalha({ nome: 'Ana', conectou, ausente: true }), /^Ana está sem conexão. Se voltar logo,/, 'depois de um tempo, ela volta sem transmitir');
  }
});

const SDP = [
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 103 104', 'a=rtpmap:96 VP8/90000',
  'a=rtpmap:103 H264/90000', 'a=fmtp:103 packetization-mode=1;profile-level-id=42001f',
  'a=rtpmap:104 rtx/90000', 'a=fmtp:104 apt=103', '',
].join('\r\n');

test('o clique duplo é reconhecido com o mouse e com o dedo', () => {
  const clique = (timeStamp, clientX, detail = 1) => ({ timeStamp, clientX, clientY: 300, detail });
  const primeiro = clique(1_000, 200);
  assert.equal(emSeguida(primeiro, clique(1_250, 208)), true, 'dois toques que o navegador entrega separados');
  assert.equal(emSeguida(primeiro, clique(1_800, 200, 2)), true, 'com o mouse vale o intervalo escolhido no Windows');
  assert.equal(emSeguida(primeiro, clique(1_250, 320)), false, 'dois botões');
  assert.equal(emSeguida(primeiro, clique(1_800, 200)), false, 'duas decisões');
  assert.equal(emSeguida(clique(1_000, 0, 0), clique(1_250, 0, 0)), false, 'a tecla Enter não tem lugar na tela');
});

test('o som ganha estéreo sem mexer nas outras linhas', () => {
  const linhas = comSomEstereo(SDP).split('\r\n');
  assert.ok(linhas.includes('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=160000'));
  assert.deepEqual(linhas.filter((l) => !l.startsWith('a=fmtp:111')), SDP.split('\r\n').filter((l) => !l.startsWith('a=fmtp:111')));
});

test('o início rápido vale para codecs com e sem linha de parâmetros', () => {
  const linhas = comInicioRapido(SDP, 2500).split('\r\n');
  assert.ok(linhas.includes('a=fmtp:103 packetization-mode=1;profile-level-id=42001f;x-google-start-bitrate=2500'));
  assert.equal(linhas[linhas.indexOf('a=rtpmap:96 VP8/90000') + 1], 'a=fmtp:96 x-google-start-bitrate=2500');
  assert.ok(linhas.includes('a=fmtp:104 apt=103'));
  assert.ok(linhas.every((linha) => !linha.includes('\n')));
});

/** Conexão de mentira que devolve as estatísticas no formato do Chrome. */
const conexao = (video) => ({
  getStats: async () => new Map([
    ['T', { id: 'T', type: 'transport', selectedCandidatePairId: 'P' }],
    ['P', { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.042 }],
    ['L', { id: 'L', type: 'local-candidate', candidateType: 'srflx' }],
    ['R', { id: 'R', type: 'remote-candidate', candidateType: video.vizinho ?? 'srflx' }],
    ['A', { id: 'A', type: 'outbound-rtp', kind: 'audio', bytesSent: 999_999 }],
    ['C', { id: 'C', type: 'codec', mimeType: video.codec ?? 'video/H264' }],
    ['V', { id: 'V', type: 'outbound-rtp', kind: 'video', codecId: 'C', frameWidth: 1920, frameHeight: 1080, framesPerSecond: 59.6, ...video }],
  ]),
});

test('a medição ignora o som, calcula a taxa entre leituras e percebe o retransmissor', async () => {
  const memoria = {};
  const primeira = await medir(conexao({ bytesSent: 1_000 }), memoria);
  assert.deepEqual(
    [primeira.largura, primeira.altura, primeira.fps, primeira.kbps, primeira.atrasoMs, primeira.retransmitida],
    [1920, 1080, 60, 0, 42, false],
  );
  memoria.leitura.agora -= 1_000;
  const segunda = await medir(conexao({ bytesSent: 501_000, vizinho: 'relay' }), memoria);
  assert.ok(segunda.kbps > 3_500 && segunda.kbps <= 4_000, `${segunda.kbps} kbps`);
  assert.equal(segunda.retransmitida, true);
});

test('só considera a placa de vídeo fora de uso quando nenhuma conexão passa por ela', async () => {
  const ler = (video) => medir(conexao(video), {});
  const placa = await ler({ powerEfficientEncoder: true });
  const processador = await ler({ powerEfficientEncoder: false });
  const desconhecida = await ler({});
  const semH264 = await ler({ powerEfficientEncoder: false, codec: 'video/VP8' });
  const reduzida = await ler({ powerEfficientEncoder: false, frameHeight: 270 });
  assert.equal(semPlacaDeVideo([]), false);
  assert.equal(semPlacaDeVideo([processador]), true);
  assert.equal(semPlacaDeVideo([processador, placa]), false, 'limite de sessões da placa');
  assert.equal(semPlacaDeVideo([desconhecida]), false, 'ainda sem quadros ou navegador que não informa');
  assert.equal(semPlacaDeVideo([semH264]), false, 'nesse codec a placa não entra mesmo');
  assert.equal(semPlacaDeVideo([reduzida]), false, 'imagem pequena vai sempre pelo processador');
  assert.equal(semPlacaDeVideo([processador, semH264, reduzida]), true);
});

/** Troca objetos globais do navegador durante um teste. */
function comNavegador(t, globais) {
  for (const [nome, valor] of Object.entries(globais)) {
    const antes = Object.getOwnPropertyDescriptor(globalThis, nome);
    Object.defineProperty(globalThis, nome, { value: valor, configurable: true, writable: true });
    t.after(() => (antes ? Object.defineProperty(globalThis, nome, antes) : delete globalThis[nome]));
  }
}

function armazenamento(inicial = {}) {
  const itens = new Map(Object.entries(inicial));
  return {
    getItem: (chave) => itens.get(chave) ?? null,
    setItem: (chave, valor) => { itens.set(chave, valor); },
    removeItem: (chave) => { itens.delete(chave); },
  };
}

test('uma aba antiga não apaga a chave que a aba nova acabou de guardar', async (t) => {
  const localStorage = armazenamento({ 'airwave.dono': 'antiga' });
  comNavegador(t, {
    localStorage,
    location: { hash: '', pathname: '/' },
    fetch: async () => {
      localStorage.setItem('airwave.dono', 'nova');
      return { ok: false, json: async () => ({ codigo: 'so-o-dono' }) };
    },
  });
  assert.equal(await Dono.abrir(), null, 'a antiga não vale mais');
  assert.equal(localStorage.getItem('airwave.dono'), 'nova');
});

test('quem criou a sala fica sabendo quando o link público cai ou muda', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  comNavegador(t, { sessionStorage: armazenamento() });
  let tunel;
  const textos = [];
  const abrir = (codigo) => vigiarLink({ consultar: async () => ({ salas: [], tunel }) }, codigo, (texto) => textos.push(texto));
  const vigia = abrir('sala-1');
  const passar = async (situacao, url = null) => {
    tunel = { situacao, url, motivo: null };
    t.mock.timers.tick(5_000);
    await proximoCiclo();
  };

  await passar('abrindo');
  await passar('pronto', 'https://a');
  assert.deepEqual(textos, [], 'a primeira abertura não é novidade');

  await passar('instavel', 'https://a');
  await passar('pronto', 'https://a');
  assert.deepEqual(textos.map(Boolean), [true, false], 'voltar no mesmo endereço encerra o aviso');

  await passar('erro');
  await passar('abrindo');
  assert.equal(textos.length, 3, 'o mesmo aviso não se repete');
  assert.match(textos.at(-1), /fora do ar/);
  await passar('pronto', 'https://b');
  assert.match(textos.at(-1), /mudou/);

  vigia.marcarVisto('https://b');
  await proximoCiclo();
  assert.equal(textos.at(-1), '', 'depois de ver o convite, o aviso sai');
  assert.equal(textos.length, 5);

  tunel = { situacao: 'pronto', url: 'https://c', motivo: null };
  vigia.marcarVisto('https://b'); // o link mudou com o convite aberto, e a pessoa só viu o antigo
  await passar('pronto', 'https://c');
  assert.match(textos.at(-1), /mudou/, 'o link novo ainda não foi visto');

  textos.length = 0;
  abrir('sala-1'); // a página foi recarregada
  await passar('pronto', 'https://c');
  assert.match(textos.at(-1), /mudou/, 'recarregar a página não esquece o aviso');

  textos.length = 0;
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setInterval'] });
  abrir('sala-2');
  await passar('pronto', 'https://c');
  assert.deepEqual(textos, [], 'em uma sala nova, ninguém recebeu o link antigo');
});

/**
 * Entra em uma sala por um WebSocket de mentira. `rede.funciona` diz se as próximas conexões dão certo,
 * e `rede.vagaExpirou` faz a sala recusar a volta para a vaga anterior.
 */
async function canalDeTeste(t) {
  const rede = { funciona: true, vagaExpirou: false, atual: null, tentativas: 0, pedidos: [] };
  comNavegador(t, {
    location: { protocol: 'https:', host: 'x' },
    addEventListener() {},
    removeEventListener() {},
    WebSocket: class {
      static OPEN = 1;

      readyState = 0;

      constructor() {
        rede.tentativas += 1;
        rede.atual = this;
        queueMicrotask(() => {
          if (!rede.funciona) { this.close(); return; }
          this.readyState = 1;
          this.onopen();
        });
      }

      send(texto) {
        const pedido = JSON.parse(texto);
        if (!['entrar', 'retomar'].includes(pedido.t)) return;
        rede.pedidos.push(pedido);
        const resposta = pedido.t === 'retomar' && rede.vagaExpirou
          ? { t: 'erro', codigo: 'sessao-expirada', mensagem: 'Entre de novo.' }
          : { t: 'entrou', sala: { codigo: 's' }, voce: { id: 'eu', chave: 'c' } };
        queueMicrotask(() => this.onmessage({ data: JSON.stringify(resposta) }));
      }

      close(code = 1006) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        queueMicrotask(() => this.onclose({ code }));
      }
    },
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const eventos = [];
  const abrir = () => {
    const canal = new Canal();
    for (const nome of ['reconectando', 'reconectado', 'encerrado']) canal.addEventListener(nome, () => eventos.push(nome));
    return canal;
  };
  const canal = abrir();
  await canal.entrar({ sala: 's', nome: 'Ana', senha: 'gol2026' });
  /** Uma página nova, que só conhece o que a anterior guardou como texto. */
  const recarregar = () => abrir().retomar(JSON.parse(JSON.stringify(canal.sessao)));
  const passar = async (segundos, passo = 1) => {
    for (let i = 0; i < segundos; i += passo) { t.mock.timers.tick(passo * 1_000); await proximoCiclo(); }
  };
  return { rede, eventos, passar, recarregar };
}

test('o tempo com o aparelho dormindo não conta para desistir da sala', async (t) => {
  const { rede, eventos, passar } = await canalDeTeste(t);
  rede.funciona = false;
  rede.atual.close();
  await passar(5);
  await passar(600, 600); // dez minutos de uma vez, como acontece ao acordar
  assert.deepEqual(eventos, ['reconectando'], 'ao acordar, a internet ainda está voltando');
  await passar(20);
  rede.funciona = true;
  await passar(6);
  assert.deepEqual(eventos, ['reconectando', 'reconectado']);
});

test('sem conseguir voltar, desiste depois de um minuto e meio de tentativas', async (t) => {
  const { rede, eventos, passar } = await canalDeTeste(t);
  rede.funciona = false;
  rede.atual.close();
  await passar(85);
  assert.deepEqual(eventos, ['reconectando']);
  await passar(15);
  assert.deepEqual(eventos, ['reconectando', 'encerrado']);
  const { tentativas } = rede;
  await passar(60);
  assert.equal(rede.tentativas, tentativas);
});

test('quem recarrega a página com a internet oscilando continua tentando voltar à vaga', async (t) => {
  const { rede, eventos, passar, recarregar } = await canalDeTeste(t);
  rede.funciona = false;
  const volta = recarregar();
  volta.catch(() => {});
  await passar(5);
  assert.deepEqual(eventos, ['reconectando'], 'a página precisa contar que está tentando');
  rede.funciona = true;
  await passar(6);
  assert.equal((await volta).voce.id, 'eu');
  assert.deepEqual(rede.pedidos.at(-1), { t: 'retomar', sala: 's', id: 'eu', chave: 'c', recarregou: true });
});

test('quem já recarregou a página volta de uma queda longa sem digitar a senha de novo', async (t) => {
  const { rede, eventos, passar, recarregar } = await canalDeTeste(t);
  await recarregar();
  rede.vagaExpirou = true;
  rede.atual.close();
  await passar(3);
  assert.deepEqual(eventos, ['reconectando', 'reconectado']);
  assert.deepEqual(rede.pedidos.at(-1), { t: 'entrar', sala: 's', nome: 'Ana', senha: 'gol2026' });
});

test('uma resposta atrasada da minha transmissão não troca a conexão com quem eu assisto', async (t) => {
  const conexoes = [];
  comNavegador(t, {
    MediaStream: class { addTrack() {} },
    RTCPeerConnection: class extends EventTarget {
      fechada = false;

      constructor() { super(); conexoes.push(this); }

      async setRemoteDescription() {}

      async createAnswer() { return { type: 'answer', sdp: '' }; }

      async setLocalDescription(descricao) { this.localDescription = descricao; }

      close() { this.fechada = true; }
    },
  });
  const respostas = [];
  const recepcao = new Recepcao({ enviarSinal: (...sinal) => respostas.push(sinal), ice: () => [] });
  t.after(() => recepcao.fechar('ana'));
  recepcao.abrir('ana');
  recepcao.receberSinal('ana', 'sessao-dela', { descricao: { type: 'offer', sdp: '' } });
  await proximoCiclo();
  assert.equal(respostas.length, 1);

  recepcao.receberSinal('ana', 'minha-sessao-antiga', { descricao: { type: 'answer', sdp: '' } });
  await proximoCiclo();
  assert.equal(conexoes.length, 1);
  assert.equal(conexoes[0].fechada, false);
  assert.equal(respostas.length, 1);
});

/** Uma transmissão no ar com conexões de mentira, cujo estado o teste escolhe. */
async function transmissaoDeTeste(t, { plataforma, opcoes } = {}) {
  const conexoes = [];
  const tela = { height: 1080 };
  const video = {
    kind: 'video', getSettings: () => tela, addEventListener() {}, stop() {},
  };
  const semCodecs = { getCapabilities: () => ({ codecs: [] }) };
  comNavegador(t, {
    navigator: {
      userAgentData: { platform: plataforma },
      mediaDevices: { getDisplayMedia: async () => ({ getTracks: () => [video] }) },
    },
    RTCRtpReceiver: semCodecs,
    RTCRtpSender: semCodecs,
    RTCPeerConnection: class extends EventTarget {
      connectionState = 'new';

      signalingState = 'stable';

      estatisticas = {};

      constructor() { super(); conexoes.push(this); }

      addTransceiver(_, { sendEncodings: [envio] = [] }) {
        this.envio ??= envio;
        const sender = {
          getParameters: () => ({ encodings: [{}] }),
          setParameters: async ({ encodings: [novo] }) => { this.envio = novo; },
          replaceTrack: async () => {},
        };
        return { sender, setCodecPreferences() {} };
      }

      getStats() { return conexao(this.estatisticas).getStats(); }

      async createOffer() { return { type: 'offer', sdp: '' }; }

      async setLocalDescription(descricao) {
        this.localDescription = descricao;
        this.signalingState = 'have-local-offer';
      }

      async setRemoteDescription() { this.signalingState = 'stable'; }

      close() { this.connectionState = 'closed'; }
    },
  });
  const ofertas = [];
  const transmissao = new Transmissao({ enviarSinal: (para, sessao) => ofertas.push({ para, sessao }), ice: () => [] });
  const iniciar = () => transmissao.iniciar({ altura: 1080, fps: 30, prioridade: 'fluidez', som: 'nenhum', ...opcoes });
  await iniciar();
  return { transmissao, conexoes, ofertas, tela, iniciar };
}

test('na volta de uma queda, recomeça só a conexão de quem ficou sem o vídeo', async (t) => {
  const { transmissao, conexoes, ofertas } = await transmissaoDeTeste(t);
  transmissao.atualizarEspectadores(['beto', 'caio']);
  await proximoCiclo();
  conexoes[0].connectionState = 'connected';
  conexoes[1].connectionState = 'disconnected';

  transmissao.fecharCaidas();
  transmissao.atualizarEspectadores(['beto', 'caio']);
  await proximoCiclo();
  assert.deepEqual(conexoes.map((conexao) => conexao.connectionState), ['connected', 'closed', 'new']);
  assert.deepEqual(ofertas.map(({ para }) => para), ['beto', 'caio', 'caio']);
  assert.notEqual(ofertas[1].sessao, ofertas[2].sessao, 'sinais atrasados da conexão antiga são ignorados');
});

test('quem volta depois de um pedido de reconexão perdido recebe outra conexão', async (t) => {
  const { transmissao, conexoes, ofertas } = await transmissaoDeTeste(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mudar = (conexao, estado) => {
    conexao.connectionState = estado;
    conexao.dispatchEvent(new Event('connectionstatechange'));
  };
  transmissao.atualizarEspectadores(['beto', 'caio', 'davi']);
  await proximoCiclo();
  for (const conexao of conexoes) mudar(conexao, 'connected');
  mudar(conexoes[1], 'disconnected');
  t.mock.timers.tick(4_000); // o pedido sai enquanto o celular do Caio dorme
  await proximoCiclo();
  mudar(conexoes[2], 'disconnected'); // acabou de oscilar: ainda pode voltar sozinha

  transmissao.atualizarEspectadores(['beto', 'caio', 'davi']); // a sala avisa que o Caio voltou
  await proximoCiclo();
  const estados = () => conexoes.map(({ connectionState }) => connectionState);
  assert.deepEqual(estados(), ['connected', 'closed', 'disconnected', 'new']);
  assert.deepEqual(ofertas.map(({ para }) => para), ['beto', 'caio', 'davi', 'caio', 'caio']);
  assert.notEqual(ofertas[3].sessao, ofertas[4].sessao);

  transmissao.atualizarEspectadores(['beto', 'caio', 'davi']); // o aviso anterior era de outra mudança na sala
  assert.deepEqual(estados(), ['connected', 'closed', 'disconnected', 'closed', 'new']);
  await proximoCiclo();

  transmissao.receberSinal('caio', ofertas.at(-1).sessao, { descricao: { type: 'answer', sdp: '' } });
  await proximoCiclo();
  mudar(conexoes[4], 'connecting');
  transmissao.atualizarEspectadores(['beto', 'caio', 'davi']);
  assert.equal(conexoes.length, 5, 'o Caio respondeu: a conexão que está quase pronta não é jogada fora');

  mudar(conexoes[4], 'failed');
  transmissao.atualizarEspectadores(['beto', 'caio', 'davi']);
  assert.equal(conexoes.length, 6, 'a que falhou é trocada');
  mudar(conexoes[5], 'connected');
  transmissao.atualizarEspectadores(['beto', 'caio', 'davi']);
  assert.equal(conexoes.length, 6, 'depois de ligada, ninguém mexe');
});

test('as camadas só são deixadas de lado se a placa não as fizer, e voltam na próxima transmissão', async (t) => {
  const { transmissao, conexoes, iniciar } = await transmissaoDeTeste(t, { plataforma: 'Windows' });
  transmissao.atualizarEspectadores(['beto']);
  assert.equal(conexoes[0].envio.scalabilityMode, 'L1T3');

  const modoDepoisDe = async (estatisticas) => {
    conexoes[0].estatisticas = estatisticas;
    await transmissao.medir();
    await proximoCiclo();
    return conexoes[0].envio.scalabilityMode;
  };
  const semH264 = { powerEfficientEncoder: false, codec: 'video/VP8' };
  assert.equal(await modoDepoisDe(semH264), 'L1T3');
  assert.equal(await modoDepoisDe(semH264), 'L1T3', 'um espectador sem H.264 não diz nada sobre a placa');
  assert.equal(await modoDepoisDe({ powerEfficientEncoder: false }), 'L1T3', 'uma leitura isolada pode enganar');
  assert.equal(await modoDepoisDe({ powerEfficientEncoder: true }), 'L1T3');
  assert.equal(await modoDepoisDe({ powerEfficientEncoder: false }), 'L1T3');
  assert.equal(await modoDepoisDe({ powerEfficientEncoder: false }), 'L1T1');

  transmissao.parar();
  await iniciar();
  transmissao.atualizarEspectadores(['beto']);
  assert.equal(conexoes[1].envio.scalabilityMode, 'L1T3');
});

test('o teto da taxa acompanha a tela transmitida, mesmo que ela passe por um tamanho provisório', async (t) => {
  const { transmissao, conexoes, tela, iniciar } = await transmissaoDeTeste(t, { opcoes: { fps: 60 } });
  const tetoDepoisDeMedir = async () => {
    await transmissao.medir();
    await proximoCiclo();
    return conexoes[0].envio.maxBitrate;
  };
  tela.height = 700;
  transmissao.atualizarEspectadores(['beto']);
  assert.equal(conexoes[0].envio.maxBitrate, 4_500_000);
  tela.height = 1080;
  assert.equal(await tetoDepoisDeMedir(), 8_000_000, 'a janela cresceu');

  tela.height = 700; // a tela recém-escolhida ainda informa outro tamanho
  await iniciar();
  await proximoCiclo();
  tela.height = 1080;
  assert.equal(await tetoDepoisDeMedir(), 8_000_000, 'troca de tela');
});

test('quem assiste não recebe a lista de quadros dispensáveis', () => {
  let pedidas = null;
  const transceptor = {
    getHeaderExtensionsToNegotiate: () => [
      { uri: 'urn:3gpp:video-orientation', direction: 'sendrecv' },
      { uri: 'https://aomediacodec.github.io/av1-rtp-spec/#dependency-descriptor-rtp-header-extension', direction: 'sendrecv' },
    ],
    setHeaderExtensionsToNegotiate: (lista) => { pedidas = lista; },
  };
  exigirTodosOsQuadros(transceptor);
  assert.deepEqual(pedidas.map((extensao) => extensao.direction), ['sendrecv', 'stopped']);
  assert.doesNotThrow(() => exigirTodosOsQuadros({}), 'navegador sem essa opção');
});
