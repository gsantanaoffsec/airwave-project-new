// Páginas, API do dono e WebSocket. Traduz a rede para as regras de salas.js.
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { isIPv6 } from 'node:net';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { contar } from './janela.js';
import { ErroSala, iguais } from './salas.js';

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const MAX_CORPO = 4_096;
const MAX_MENSAGEM = 100 * 1024;
const MAX_CONEXOES = 200;
const MAX_SEM_ENTRAR = 8; // conexões de um mesmo endereço que ainda não entraram em uma sala
const MAX_SEM_LER = 4 * 1024 * 1024; // bytes à espera de alguém que parou de ler
const PRAZO_PARA_ENTRAR = 10_000;
const PRAZO_PARA_FECHAR = 5_000;
const INTERVALO_PULSO = 20_000;

/** Lista os arquivos servíveis uma vez; um pedido só alcança o que está nesta lista. */
function listarPublicos(pasta) {
  const arquivos = new Map();
  for (const item of readdirSync(pasta, { recursive: true, withFileTypes: true })) {
    const tipo = TIPOS[path.extname(item.name)];
    if (!item.isFile() || !tipo) continue;
    const completo = path.join(item.parentPath, item.name);
    arquivos.set(`/${path.relative(pasta, completo).split(path.sep).join('/')}`, { completo, tipo });
  }
  return arquivos;
}

function criarLimitador(capacidade, porSegundo) {
  let saldo = capacidade;
  let antes = performance.now();
  return () => {
    const agora = performance.now();
    saldo = Math.min(capacidade, saldo + ((agora - antes) / 1000) * porSegundo);
    antes = agora;
    if (saldo < 1) return false;
    saldo -= 1;
    return true;
  };
}

async function lerJson(pedido) {
  let texto = '';
  for await (const parte of pedido) {
    texto += parte;
    if (texto.length > MAX_CORPO) throw new ErroSala('pedido-invalido', 'Pedido grande demais.');
  }
  try {
    return JSON.parse(texto);
  } catch {
    throw new ErroSala('pedido-invalido', 'Pedido em formato inválido.');
  }
}

function mesmaOrigem(pedido) {
  try {
    return new URL(pedido.headers.origin).host === pedido.headers.host;
  } catch {
    return false;
  }
}

/** Pelo túnel, o pedido traz o endereço público e o IP de quem pediu; só este PC usa o endereço local. */
function vemDestePc({ headers }) {
  return !headers['cf-connecting-ip'] && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(headers.host ?? '');
}

/** De um IPv6 valem só os 64 bits iniciais, porque cada casa recebe um bloco inteiro de endereços. */
export function origemDe(endereco) {
  if (!isIPv6(endereco)) return endereco;
  const [inicio, fim] = endereco.split('::').map((parte) => parte.split(':').filter(Boolean));
  const zeros = fim ? Array(8 - inicio.length - fim.length).fill('0') : [];
  return [...inicio, ...zeros, ...(fim ?? [])].slice(0, 4).map((grupo) => parseInt(grupo, 16)).join(':');
}

export function criarWeb({
  salas, chaveDono, instancia, obterIce, situacao, reiniciarTunel, pastaPublica,
  prazoParaEntrar = PRAZO_PARA_ENTRAR, avisar = contar,
}) {
  const publicos = listarPublicos(pastaPublica);
  const semEntrar = new Map(); // quantas conexões de cada endereço ainda não entraram em uma sala
  // A chave só vale neste PC: ela aparece na janela do programa e poderia vazar em uma transmissão.
  const ehDono = (pedido, chave) => vemDestePc(pedido) && iguais(chave, chaveDono);

  const voltas = new WeakMap();
  /** Voltar à vaga troca a conexão e renova os limites dela. Sem um limite próprio, daria para fazer isso sem parar. */
  function podeVoltar(participante) {
    if (!voltas.has(participante)) voltas.set(participante, criarLimitador(10, 0.2));
    return voltas.get(participante)();
  }

  function cabecalhosDeSeguranca(pedido) {
    const host = /^[a-z0-9.-]+(:\d+)?$/i.test(pedido.headers.host ?? '') ? pedido.headers.host : '';
    return {
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; "
        + `img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ${host && `ws://${host} wss://${host}`}; `
        + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'permissions-policy': 'display-capture=(self)',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-cache',
    };
  }

  async function atender(pedido, resposta) {
    const [pathname] = pedido.url.split('?');
    const cabecalhos = cabecalhosDeSeguranca(pedido);
    const json = (status, corpo) => {
      resposta.writeHead(status, { ...cabecalhos, 'content-type': 'application/json; charset=utf-8' });
      resposta.end(JSON.stringify(corpo));
    };

    if (pathname.startsWith('/api/')) {
      const rota = `${pedido.method} ${pathname}`;
      if (rota === 'GET /api/saude') return json(200, { instancia });

      const consulta = rota.match(/^GET \/api\/salas\/([a-z0-9]+)$/);
      if (consulta) {
        const sala = salas.consultar(consulta[1]);
        return sala ? json(200, sala) : json(404, { codigo: 'sala-inexistente' });
      }

      if (!ehDono(pedido, pedido.headers['x-chave-dono'])) {
        return json(403, { codigo: 'so-o-dono', mensagem: 'O Airwave foi aberto de novo. Recarregue esta página para continuar.' });
      }
      if (rota === 'GET /api/dono') return json(200, { salas: salas.listarParaDono(), ...situacao() });
      if (rota === 'POST /api/salas') return json(201, salas.criar(await lerJson(pedido)));
      if (rota === 'POST /api/tunel/reiniciar') {
        reiniciarTunel();
        return json(202, {});
      }
      return json(404, { codigo: 'rota-inexistente' });
    }

    const ehPagina = pathname === '/' || /^\/sala\/[a-z0-9]+\/?$/.test(pathname);
    const arquivo = publicos.get(ehPagina ? '/index.html' : pathname);
    if (!arquivo || !['GET', 'HEAD'].includes(pedido.method)) {
      resposta.writeHead(404, { ...cabecalhos, 'content-type': 'text/plain; charset=utf-8' });
      return resposta.end('Página não encontrada.');
    }
    const conteudo = await readFile(arquivo.completo);
    resposta.writeHead(200, { ...cabecalhos, 'content-type': arquivo.tipo });
    return resposta.end(pedido.method === 'HEAD' ? undefined : conteudo);
  }

  const servidor = http.createServer((pedido, resposta) => {
    atender(pedido, resposta).catch((erro) => {
      if (resposta.headersSent) return resposta.destroy();
      const conhecido = erro instanceof ErroSala;
      if (!conhecido) avisar(`  Erro ao atender um pedido: ${erro.stack}`);
      resposta.writeHead(conhecido ? 400 : 500, { 'content-type': 'application/json; charset=utf-8' });
      return resposta.end(JSON.stringify({
        codigo: conhecido ? erro.codigo : 'erro-interno',
        mensagem: conhecido ? erro.message : 'Algo deu errado no servidor.',
      }));
    });
  });

  const wss = new WebSocketServer({
    noServer: true, maxPayload: MAX_MENSAGEM, perMessageDeflate: false, closeTimeout: PRAZO_PARA_FECHAR,
  });

  servidor.on('upgrade', (pedido, soquete, cabeca) => {
    soquete.on('error', () => {});
    const caminhoCerto = pedido.url.split('?')[0] === '/ws';
    // O servidor só escuta neste PC; quem vem de fora chega pelo túnel, que informa o endereço real.
    const origem = origemDe(pedido.headers['cf-connecting-ip'] ?? pedido.socket.remoteAddress);
    const lotado = (semEntrar.get(origem) ?? 0) >= MAX_SEM_ENTRAR
      || (wss.clients.size >= MAX_CONEXOES && !vemDestePc(pedido));
    if (!caminhoCerto || !mesmaOrigem(pedido) || lotado) {
      soquete.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(pedido, soquete, cabeca, (ws) => atenderConexao(ws, pedido, origem));
  });

  function atenderConexao(ws, pedido, origem) {
    const dentroDoLimite = criarLimitador(400, 100);
    const dentroDoRitmo = criarLimitador(30, 2); // cada mudança é contada a todos na sala
    const enviar = (texto) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_SEM_LER) ws.terminate();
      else ws.send(texto);
    };
    // Corta sem negociar o fechamento, que alguém de má-fé poderia ignorar para segurar a conexão.
    const prazo = setTimeout(() => ws.terminate(), prazoParaEntrar);
    let participante = null;
    let entrando = false;
    let esperando = true;
    semEntrar.set(origem, (semEntrar.get(origem) ?? 0) + 1);

    function pararDeEsperar() {
      if (!esperando) return;
      esperando = false;
      clearTimeout(prazo);
      const restantes = semEntrar.get(origem) - 1;
      if (restantes) semEntrar.set(origem, restantes);
      else semEntrar.delete(origem);
    }

    async function entrar(mensagem) {
      const ice = await obterIce();
      if (ws.readyState !== ws.OPEN) return;
      const { sala: codigo } = mensagem;
      if (mensagem.t === 'entrar') {
        const { nome, senha } = mensagem;
        participante = salas.entrar({ codigo, nome, senha, dono: ehDono(pedido, mensagem.chaveDono), origem });
      } else if (mensagem.t === 'retomar') {
        const { id, chave, recarregou } = mensagem;
        participante = salas.retomar({ codigo, id, chave, recarregou: recarregou === true });
      } else {
        throw new ErroSala('mensagem-invalida', 'É preciso entrar na sala primeiro.');
      }
      pararDeEsperar();
      if (!podeVoltar(participante)) {
        ws.terminate();
        return;
      }
      const { id, chave, nome, sala } = participante;
      enviar(JSON.stringify({
        t: 'entrou', voce: { id, chave, nome }, sala: { codigo: sala.codigo, nome: sala.nome }, ice,
      }));
      salas.conectar(participante, enviar, () => ws.close(4009, 'aberta em outra conexão'));
    }

    ws.vivo = true;
    ws.on('pong', () => { ws.vivo = true; });
    ws.on('error', () => {}); // o fechamento que vem em seguida já cuida da limpeza

    async function tratar(dados, binario) {
      if (ws.readyState !== ws.OPEN) return undefined;
      if (binario || !dentroDoLimite()) return ws.close(4008, 'mensagens demais');
      let mensagem;
      try {
        mensagem = JSON.parse(dados);
      } catch {
        return ws.close(4002, 'mensagem ilegível');
      }
      if (mensagem?.t === 'ping') return enviar('{"t":"pong"}');
      if (participante && mensagem?.t !== 'sinal' && !dentroDoRitmo()) return ws.close(4008, 'mudanças demais');
      try {
        if (!participante) {
          if (entrando) return undefined;
          entrando = true;
          await entrar(mensagem ?? {});
        } else if (mensagem?.t === 'sair') {
          salas.sair(participante);
          ws.close(1000);
        } else {
          salas.receber(participante, mensagem);
        }
      } catch (erro) {
        const conhecido = erro instanceof ErroSala;
        if (!conhecido) avisar(`  Erro ao tratar uma mensagem: ${erro.stack}`);
        enviar(JSON.stringify({
          t: 'erro',
          codigo: conhecido ? erro.codigo : 'erro-interno',
          mensagem: conhecido ? erro.message : 'Algo deu errado no servidor.',
          de: typeof mensagem?.de === 'string' ? mensagem.de : undefined,
        }));
        if (!participante) ws.close(4001, 'entrada recusada');
      }
      return undefined;
    }

    ws.on('message', (dados, binario) => {
      // Um erro imprevisto fecha só esta conexão. Sem isto, o Node encerraria o app inteiro.
      tratar(dados, binario).catch((erro) => {
        avisar(`  Erro imprevisto em uma conexão: ${erro.stack}`);
        ws.close(1011, 'erro interno');
      });
    });

    ws.on('close', (codigo) => {
      pararDeEsperar();
      // 1001 = a página foi fechada ou recarregada; os outros códigos indicam queda da internet.
      if (participante) salas.cair(participante, enviar, { recarga: codigo === 1001 });
    });
  }

  const pulso = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.vivo) { ws.terminate(); continue; }
      ws.vivo = false;
      ws.ping();
    }
  }, INTERVALO_PULSO);
  pulso.unref();

  return {
    /** Abre na porta pedida ou, se ocupada, em uma das nove seguintes. Devolve a porta usada. */
    async ouvir(porta) {
      for (let tentativa = porta; tentativa < porta + 10; tentativa++) {
        try {
          servidor.listen(tentativa, '127.0.0.1');
          await once(servidor, 'listening');
          return servidor.address().port;
        } catch (erro) {
          // EACCES: o Windows reservou a porta, ou outro programa a abriu só para si.
          if (!['EADDRINUSE', 'EACCES'].includes(erro.code)) throw erro;
        }
      }
      throw new Error(`As portas de ${porta} a ${porta + 9} estão ocupadas. Mude "porta" no config.json.`);
    },
    encerrar() {
      clearInterval(pulso);
      for (const ws of wss.clients) ws.terminate();
      servidor.closeAllConnections();
      return new Promise((resolver) => { servidor.close(resolver); });
    },
  };
}
