import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import { Salas } from '../servidor/salas.js';
import { criarWeb, origemDe } from '../servidor/web.js';

const DONO = 'chave-do-dono';
const ICE = [{ urls: 'stun:exemplo' }];
let base;
let pasta;
let web;
let reinicios = 0;
const avisos = [];

before(async () => {
  pasta = mkdtempSync(path.join(tmpdir(), 'airwave-'));
  mkdirSync(path.join(pasta, 'publico', 'js'), { recursive: true });
  writeFileSync(path.join(pasta, 'publico', 'index.html'), '<title>Página</title>');
  writeFileSync(path.join(pasta, 'publico', 'js', 'a.js'), 'export {};');
  writeFileSync(path.join(pasta, 'config.json'), '{"segredo":true}');
  web = criarWeb({
    salas: new Salas(),
    chaveDono: DONO,
    instancia: 'abc',
    obterIce: async () => ICE,
    situacao: () => ({ tunel: { situacao: 'pronto', url: 'https://x.trycloudflare.com' }, retransmissor: 'desligado' }),
    reiniciarTunel: () => { reinicios += 1; },
    pastaPublica: path.join(pasta, 'publico'),
    avisar: (texto) => avisos.push(texto),
  });
  base = `http://127.0.0.1:${await web.ouvir(0)}`;
});
after(async () => {
  await web.encerrar();
  rmSync(pasta, { recursive: true });
});

const criarSala = async (corpo = { nome: 'Jogo', senha: 'gol2026' }, chave = DONO) => {
  const resposta = await fetch(`${base}/api/salas`, {
    method: 'POST', headers: { 'x-chave-dono': chave }, body: JSON.stringify(corpo),
  });
  return { status: resposta.status, ...(await resposta.json()) };
};

/** Cabeçalhos de um pedido que chega pelo túnel. */
const deFora = (ip) => ({ 'cf-connecting-ip': ip });

/** Abre um WebSocket e permite esperar pela próxima mensagem de um tipo. */
function conectar(primeira, { origem = base, headers = {} } = {}) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { origin: origem, headers });
  const recebidas = [];
  const esperas = [];
  const fechou = new Promise((resolver) => { ws.on('close', resolver); });
  ws.on('error', () => {});
  if (primeira !== undefined) {
    ws.on('open', () => ws.send(typeof primeira === 'string' ? primeira : JSON.stringify(primeira)));
  }
  ws.on('message', (dados) => {
    recebidas.push(JSON.parse(dados));
    for (const verificar of esperas) verificar();
  });
  const esperar = (condicao) => new Promise((resolver, rejeitar) => {
    const prazo = setTimeout(() => rejeitar(new Error(`não chegou: ${condicao}`)), 3000);
    const verificar = () => {
      const achada = recebidas.find(condicao);
      if (achada) { clearTimeout(prazo); resolver(achada); }
    };
    esperas.push(verificar);
    verificar();
  });
  return { ws, fechou, esperar, diz: (m) => ws.send(JSON.stringify(m)) };
}

test('serve as páginas com cabeçalhos de segurança e nada além da pasta pública', async () => {
  for (const caminho of ['/', '/sala/abcde23456']) {
    const resposta = await fetch(base + caminho);
    assert.equal(resposta.status, 200);
    assert.match(resposta.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(await resposta.text(), /Página/);
  }
  assert.match((await fetch(`${base}/js/a.js`)).headers.get('content-type'), /javascript/);
  // fetch normaliza "..", então o caminho cru vai por http.request.
  const status = (caminho) => new Promise((resolver) => {
    http.get({ host: '127.0.0.1', port: new URL(base).port, path: caminho }, (r) => { r.resume(); resolver(r.statusCode); });
  });
  for (const caminho of ['/../config.json', '/js/../../config.json', '/%2e%2e/config.json', '/js', '/nada', '//', '/%']) {
    assert.equal(await status(caminho), 404, caminho);
  }
});

test('só o dono cria salas, vê senhas e reinicia o túnel', async () => {
  assert.equal((await criarSala(undefined, 'errada')).status, 403);
  assert.equal((await fetch(`${base}/api/dono`)).status, 403);
  assert.equal((await fetch(`${base}/api/tunel/reiniciar`, { method: 'POST' })).status, 403);
  assert.equal(reinicios, 0);

  const invalida = await criarSala({ nome: 'Jogo', senha: '1' });
  assert.equal(invalida.status, 400);
  assert.match(invalida.mensagem, /4 a 64/);

  const { status, codigo } = await criarSala();
  assert.equal(status, 201);
  const publico = await (await fetch(`${base}/api/salas/${codigo}`)).json();
  assert.deepEqual(publico, { codigo, nome: 'Jogo' });
  assert.equal((await fetch(`${base}/api/salas/naoexiste1`)).status, 404);

  const cabecalhos = { 'x-chave-dono': DONO };
  const dono = await (await fetch(`${base}/api/dono`, { headers: cabecalhos })).json();
  assert.equal(dono.salas.find((s) => s.codigo === codigo).senha, 'gol2026');
  assert.equal(dono.tunel.situacao, 'pronto');
  await fetch(`${base}/api/tunel/reiniciar`, { method: 'POST', headers: cabecalhos });
  assert.equal(reinicios, 1);
});

test('WebSocket de outra origem é recusado', async () => {
  const { codigo: sala } = await criarSala();
  const { fechou } = conectar({ t: 'entrar', sala, nome: 'Eva', senha: 'gol2026' }, { origem: 'https://outro.exemplo' });
  assert.equal(await fechou, 1006);
});

test('entrada recusada explica o motivo e fecha', async () => {
  const { codigo: sala } = await criarSala();
  const casos = [
    [{ t: 'entrar', sala, nome: 'Eva', senha: 'nada' }, 'senha-incorreta'],
    [{ t: 'entrar', sala, nome: 'Eva', chaveDono: 'nada' }, 'senha-incorreta'],
    [{ t: 'entrar', sala: 'naoexiste1', nome: 'Eva', senha: 'x' }, 'sala-inexistente'],
    [{ t: 'assistir', de: 'x' }, 'mensagem-invalida'],
    ['null', 'mensagem-invalida'],
  ];
  for (const [mensagem, codigo] of casos) {
    const { esperar, fechou } = conectar(mensagem);
    assert.equal((await esperar((m) => m.t === 'erro')).codigo, codigo);
    assert.equal(await fechou, 4001);
  }
  assert.equal(await conectar('isto não é json').fechou, 4002);
});

test('senha que não é texto conta como errada, sem encher a janela do programa', async () => {
  const { codigo: sala } = await criarSala();
  const tentar = async (senha) => {
    const { esperar } = conectar({ t: 'entrar', sala, nome: 'Eva', senha }, { headers: deFora('203.0.113.8') });
    return (await esperar((m) => m.t === 'erro')).codigo;
  };
  for (let i = 0; i < 8; i++) assert.equal(await tentar({ toString: 0 }), 'senha-incorreta');
  assert.equal(await tentar({ toString: 0 }), 'muitas-tentativas');
  assert.deepEqual(avisos, []);
});

test('duas pessoas entram, trocam sinais e a queda devolve a mesma vaga', async () => {
  const { codigo: sala } = await criarSala();
  const ana = conectar({ t: 'entrar', sala, nome: 'Ana', chaveDono: DONO });
  const beto = conectar({ t: 'entrar', sala, nome: 'Beto', senha: 'gol2026' });
  const entrouAna = await ana.esperar((m) => m.t === 'entrou');
  const entrouBeto = await beto.esperar((m) => m.t === 'entrou');
  assert.deepEqual(entrouAna.ice, ICE);
  assert.equal(entrouAna.sala.nome, 'Jogo');

  ana.diz({ t: 'transmitir', info: { altura: 720, fps: 30, som: false, superficie: 'browser' } });
  await beto.esperar((m) => m.t === 'sala' && m.participantes.some((p) => p.transmissao));
  beto.diz({ t: 'assistir', de: entrouAna.voce.id });
  await ana.esperar((m) => m.t === 'sala' && m.participantes.some((p) => p.espectadores.length));
  ana.diz({ t: 'sinal', para: entrouBeto.voce.id, sessao: 's', dados: { oi: 1 } });
  assert.deepEqual((await beto.esperar((m) => m.t === 'sinal')).dados, { oi: 1 });

  beto.diz({ t: 'assistir', de: 'ninguem' });
  assert.equal((await beto.esperar((m) => m.t === 'erro')).codigo, 'transmissao-encerrada');

  ana.ws.terminate();
  await beto.esperar((m) => m.t === 'sala' && m.participantes.some((p) => !p.conectado));
  const { id, chave } = entrouAna.voce;
  const volta = conectar({ t: 'retomar', sala, id, chave });
  assert.equal((await volta.esperar((m) => m.t === 'entrou')).voce.id, id);
  const retrato = await volta.esperar((m) => m.t === 'sala');
  assert.equal(retrato.participantes.find((p) => p.id === id).espectadores.length, 1);

  volta.diz({ t: 'sair' });
  assert.equal(await volta.fechou, 1000);
  await beto.esperar((m) => m.t === 'sala' && m.participantes.length === 1 && m.participantes[0].nome === 'Beto');
  beto.ws.close();
});

test('responde ao ping e corta quem manda mensagens demais', async () => {
  const { codigo: sala } = await criarSala();
  const ana = conectar({ t: 'entrar', sala, nome: 'Ana', senha: 'gol2026' });
  await ana.esperar((m) => m.t === 'entrou');
  ana.diz({ t: 'ping' });
  await ana.esperar((m) => m.t === 'pong');
  for (let i = 0; i < 600; i++) ana.diz({ t: 'ping' });
  assert.equal(await ana.fechou, 4008);
});

test('pelo link público, nem a chave do dono dá acesso de dono', async () => {
  const { codigo: sala } = await criarSala();
  const cabecalhos = { 'x-chave-dono': DONO };
  assert.equal((await fetch(`${base}/api/dono`, { headers: { ...cabecalhos, ...deFora('203.0.113.7') } })).status, 403);
  const pedido = http.get(`${base}/api/dono`, { headers: { ...cabecalhos, host: 'x.trycloudflare.com' } });
  const [resposta] = await once(pedido, 'response');
  resposta.resume();
  assert.equal(resposta.statusCode, 403);

  const eva = conectar({ t: 'entrar', sala, nome: 'Eva', chaveDono: DONO }, { headers: deFora('203.0.113.7') });
  assert.equal((await eva.esperar((m) => m.t === 'erro')).codigo, 'senha-incorreta');
});

test('uma mensagem feita para quebrar o servidor só recebe uma recusa', async () => {
  const fundo = 40_000;
  // O objeto com índice no fundo tira o JSON.stringify do caminho rápido, e aí ele estoura a pilha.
  const { esperar, fechou } = conectar(`{"t":"x","de":${'['.repeat(fundo)}{"0":0}${']'.repeat(fundo)}}`);
  assert.equal((await esperar((m) => m.t === 'erro')).codigo, 'mensagem-invalida');
  assert.equal(await fechou, 4001);
});

test('um endereço parado na porta não impede os outros de entrar', async () => {
  const { codigo: sala } = await criarSala();
  const parados = Array.from({ length: 8 }, () => conectar(undefined, { headers: deFora('203.0.113.7') }));
  await Promise.all(parados.map(({ ws }) => once(ws, 'open')));
  assert.equal(await conectar(undefined, { headers: deFora('203.0.113.7') }).fechou, 1006, 'o nono é recusado');

  const entrar = { t: 'entrar', sala, nome: 'Beto', senha: 'gol2026' };
  const beto = conectar(entrar, { headers: deFora('198.51.100.9') });
  await beto.esperar((m) => m.t === 'entrou');

  for (const { ws } of parados) ws.close();
  await Promise.all(parados.map(({ fechou }) => fechou));
  const depois = conectar(entrar, { headers: deFora('203.0.113.7') });
  await depois.esperar((m) => m.t === 'entrou');
  for (const { ws } of [beto, depois]) ws.close();
});

test('quem não entra em uma sala é cortado mesmo se ignorar o aviso', async () => {
  const rapida = criarWeb({
    salas: new Salas(), chaveDono: DONO, instancia: 'x', obterIce: async () => ICE, situacao: () => ({}),
    reiniciarTunel() {}, pastaPublica: path.join(pasta, 'publico'), prazoParaEntrar: 100,
  });
  const porta = await rapida.ouvir(0);
  const pedido = http.get({
    port: porta,
    host: '127.0.0.1',
    path: '/ws',
    headers: {
      origin: `http://127.0.0.1:${porta}`, connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-version': '13', 'sec-websocket-key': Buffer.alloc(16).toString('base64'),
    },
  });
  const [, soquete] = await once(pedido, 'upgrade');
  soquete.on('error', () => {});
  soquete.resume();
  await once(soquete, 'close', { signal: AbortSignal.timeout(2_000) });
  await rapida.encerrar();
});

test('porta que o Windows reservou não impede o app de abrir', async (t) => {
  const outro = criarWeb({
    salas: new Salas(), chaveDono: DONO, instancia: 'x', obterIce: async () => ICE, situacao: () => ({}),
    reiniciarTunel() {}, pastaPublica: path.join(pasta, 'publico'),
  });
  const reservada = Object.assign(new Error('listen EACCES: permission denied'), { code: 'EACCES' });
  const { listen } = net.Server.prototype;
  const pedidas = [];
  t.mock.method(net.Server.prototype, 'listen', function escutar(porta, ...resto) {
    pedidas.push(porta);
    if (pedidas.length > 1) return listen.call(this, 0, ...resto);
    process.nextTick(() => this.emit('error', reservada));
    return this;
  });
  await outro.ouvir(5000);
  assert.deepEqual(pedidas, [5000, 5001]);
  await outro.encerrar();
});

test('todos os endereços IPv6 de uma casa contam como um', () => {
  assert.equal(origemDe('2804:14c:5b1:8001::1'), origemDe('2804:14c:5b1:8001:9d2e:1:22:333'));
  assert.notEqual(origemDe('2804:14c:5b1:8001::1'), origemDe('2804:14c:5b1:8002::1'));
  assert.equal(origemDe('2804::1'), origemDe('2804:0:0:0:5::'));
  assert.equal(origemDe('203.0.113.7'), '203.0.113.7');
});

test('mudanças sem parar derrubam quem as faz, sinais de vídeo não', async () => {
  const { codigo: sala } = await criarSala();
  const ana = conectar({ t: 'entrar', sala, nome: 'Ana', senha: 'gol2026' });
  await ana.esperar((m) => m.t === 'entrou');
  for (let i = 0; i < 100; i++) ana.diz({ t: 'sinal', para: 'x', sessao: 's', dados: {} });
  ana.diz({ t: 'ping' });
  await ana.esperar((m) => m.t === 'pong');
  for (let i = 0; i < 40; i++) ana.diz({ t: 'deixar', de: 'x' });
  assert.equal(await ana.fechou, 4008);
});

test('quem para de ler perde a conexão, em vez de encher a memória do app', async () => {
  const { codigo: sala } = await criarSala();
  const ana = conectar({ t: 'entrar', sala, nome: 'Ana', senha: 'gol2026' });
  const beto = conectar({ t: 'entrar', sala, nome: 'Beto', senha: 'gol2026' });
  const { voce: { id: idAna } } = await ana.esperar((m) => m.t === 'entrou');
  const { voce: { id: idBeto } } = await beto.esperar((m) => m.t === 'entrou');
  ana.diz({ t: 'transmitir', info: { altura: 720, fps: 30, som: false, superficie: 'browser' } });
  await beto.esperar((m) => m.t === 'sala' && m.participantes.some((p) => p.transmissao));
  beto.diz({ t: 'assistir', de: idAna });
  await ana.esperar((m) => m.t === 'sala' && m.participantes.some((p) => p.espectadores.length));

  beto.ws.pause();
  const dados = { enchimento: 'x'.repeat(90_000) };
  for (let i = 0; i < 300; i++) ana.diz({ t: 'sinal', para: idBeto, sessao: 's', dados });
  await ana.esperar((m) => m.t === 'sala' && m.participantes.some((p) => p.id === idBeto && !p.conectado));
  beto.ws.terminate();
  ana.ws.close();
});

test('quem cai várias vezes seguidas e refaz a sua situação continua voltando', async () => {
  const { codigo: sala } = await criarSala();
  const ana = conectar({ t: 'entrar', sala, nome: 'Ana', senha: 'gol2026' });
  const { voce: { id, chave } } = await ana.esperar((m) => m.t === 'entrou');
  for (let queda = 1; queda <= 8; queda++) {
    const volta = conectar({ t: 'retomar', sala, id, chave });
    await volta.esperar((m) => m.t === 'entrou');
    for (let i = 0; i < 11; i++) volta.diz({ t: 'parar' }); // tanto quanto a página reenvia com cinco vídeos abertos
    volta.diz({ t: 'ping' });
    await volta.esperar((m) => m.t === 'pong');
    volta.ws.terminate();
  }
});

test('voltar à vaga sem parar tem limite', async () => {
  const { codigo: sala } = await criarSala();
  const ana = conectar({ t: 'entrar', sala, nome: 'Ana', senha: 'gol2026' });
  const { voce: { id, chave } } = await ana.esperar((m) => m.t === 'entrou');
  const voltas = [];
  for (let i = 0; i < 40; i++) {
    const volta = conectar({ t: 'retomar', sala, id, chave });
    voltas.push(volta);
    await Promise.race([volta.esperar((m) => m.t === 'entrou').catch(() => {}), volta.fechou]);
  }
  assert.equal(await voltas[0].fechou, 4009, 'a primeira volta valeu até a segunda');
  assert.equal(await voltas.at(-1).fechou, 1006, 'a última é cortada');
  for (const { ws } of voltas) ws.terminate();
});
