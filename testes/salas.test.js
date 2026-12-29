import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Salas } from '../servidor/salas.js';

const QUALIDADE = { altura: 1080, fps: 60, som: true, superficie: 'window' };
const MINIATURA = 'data:image/jpeg;base64,AAAA';
let relogio;
let salas;
let codigo;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  relogio = 1_000_000;
  salas = new Salas({ maxEspectadores: 2, maxParticipantes: 5, agora: () => relogio });
  ({ codigo } = salas.criar({ nome: 'Sexta do jogo', senha: 'gol2026' }));
});
afterEach(() => mock.timers.reset());

/** Entra na sala e guarda tudo o que a pessoa recebeu. */
function pessoa(nome) {
  const participante = salas.entrar({ codigo, nome, senha: 'gol2026' });
  const recebidas = [];
  const enviar = (texto) => recebidas.push(JSON.parse(texto));
  salas.conectar(participante, enviar);
  return {
    participante, enviar, recebidas, id: participante.id,
    diz: (mensagem) => salas.receber(participante, mensagem),
    retrato: () => recebidas.findLast((m) => m.t === 'sala'),
    sinais: () => recebidas.filter((m) => m.t === 'sinal'),
  };
}
const falha = (codigoErro) => (erro) => erro.codigo === codigoErro;

test('criar exige nome e senha de tamanho razoável', () => {
  assert.throws(() => salas.criar({ nome: '  ', senha: 'gol2026' }), falha('nome-invalido'));
  assert.throws(() => salas.criar({ nome: 'x', senha: '123' }), falha('senha-invalida'));
  assert.throws(() => salas.criar(), falha('nome-invalido'));
  assert.match(codigo, /^[a-z0-9]{10}$/);
});

test('quem consulta a sala pelo link não vê a senha', () => {
  assert.deepEqual(salas.consultar(codigo), { codigo, nome: 'Sexta do jogo' });
  assert.equal(salas.consultar('naoexiste1'), null);
});

test('entrar confere sala, nome e senha', () => {
  assert.throws(() => salas.entrar({ codigo: 'x', nome: 'Ana', senha: 'gol2026' }), falha('sala-inexistente'));
  assert.throws(() => salas.entrar({ codigo, nome: '\u202E ', senha: 'gol2026' }), falha('nome-invalido'));
  assert.throws(() => salas.entrar({ codigo, nome: 'Ana', senha: 'errada' }), falha('senha-incorreta'));
  assert.throws(() => salas.entrar({ codigo, nome: 'Ana' }), falha('senha-incorreta'));
  assert.equal(salas.entrar({ codigo, nome: '  Ana   Lima ', senha: 'gol2026' }).nome, 'Ana Lima');
  assert.equal(salas.entrar({ codigo, nome: 'Dono', dono: true }).nome, 'Dono');
});

test('oito senhas erradas bloqueiam só aquele endereço, e por cinco minutos', () => {
  const tentar = (senha, origem) => salas.entrar({ codigo, nome: 'Ana', senha, origem });
  for (let i = 0; i < 8; i++) assert.throws(() => tentar('errada', '1.1.1.1'), falha('senha-incorreta'));
  assert.throws(() => tentar('gol2026', '1.1.1.1'), falha('muitas-tentativas'));
  assert.ok(tentar('gol2026', '2.2.2.2'));
  relogio += 5 * 60_000 + 1;
  assert.ok(tentar('gol2026', '1.1.1.1'));
});

test('em uma sala cheia, quem está sem conexão cede a vaga, a não ser que esteja transmitindo', () => {
  const [ana, beto] = ['Ana', 'Beto', 'Caio', 'Davi', 'Edu'].map((nome) => pessoa(nome));
  assert.throws(() => pessoa('Fabi'), falha('sala-cheia'));
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  salas.cair(ana.participante, ana.enviar);
  assert.throws(() => pessoa('Fabi'), falha('sala-cheia'));
  salas.cair(beto.participante, beto.enviar);
  const nomes = pessoa('Fabi').retrato().participantes.map((p) => p.nome);
  assert.deepEqual(nomes, ['Ana', 'Caio', 'Davi', 'Edu', 'Fabi']);
});

test('quem volta por outro link não aparece duas vezes na sala', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  const xara = pessoa('Beto');
  beto.diz({ t: 'transmitir', info: QUALIDADE });
  salas.cair(beto.participante, beto.enviar);
  const deVolta = pessoa(' beto ');
  assert.deepEqual(ana.retrato().participantes.map((p) => p.id), [ana.id, xara.id, deVolta.id]);
  const { id, participante: { chave } } = beto;
  assert.throws(() => salas.retomar({ codigo, id, chave }), falha('sessao-expirada'));
});

test('todos recebem o retrato da sala quando alguém entra, transmite, assiste e sai', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  assert.deepEqual(ana.retrato().participantes.map((p) => p.nome), ['Ana', 'Beto']);
  assert.notEqual(ana.participante.cor, beto.participante.cor);

  ana.diz({ t: 'transmitir', info: QUALIDADE });
  const { id, ...transmissao } = beto.retrato().participantes[0].transmissao;
  assert.deepEqual(transmissao, QUALIDADE);

  beto.diz({ t: 'assistir', de: ana.id });
  assert.deepEqual(ana.retrato().participantes[0].espectadores, [beto.id]);

  ana.diz({ t: 'transmitir', info: { ...QUALIDADE, altura: 720 } });
  assert.equal(beto.retrato().participantes[0].transmissao.id, id, 'mudar a qualidade não é outra transmissão');
  assert.deepEqual(beto.retrato().participantes[0].espectadores, [beto.id]);

  salas.sair(ana.participante);
  assert.deepEqual(beto.retrato().participantes.map((p) => p.nome), ['Beto']);
  assert.equal(beto.participante.assistindo.size, 0);
});

test('parar a transmissão libera quem assistia', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  beto.diz({ t: 'assistir', de: ana.id });
  ana.diz({ t: 'parar' });
  assert.equal(beto.retrato().participantes[0].transmissao, null);
  assert.deepEqual(beto.retrato().participantes[0].espectadores, []);
  assert.throws(() => beto.diz({ t: 'assistir', de: ana.id }), falha('transmissao-encerrada'));
});

test('a transmissão respeita o máximo de espectadores', () => {
  const [ana, beto, caio, davi] = ['Ana', 'Beto', 'Caio', 'Davi'].map(pessoa);
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  beto.diz({ t: 'assistir', de: ana.id });
  caio.diz({ t: 'assistir', de: ana.id });
  assert.throws(() => davi.diz({ t: 'assistir', de: ana.id }), falha('transmissao-cheia'));
  beto.diz({ t: 'deixar', de: ana.id });
  davi.diz({ t: 'assistir', de: ana.id });
  assert.throws(() => ana.diz({ t: 'assistir', de: ana.id }), falha('transmissao-encerrada'));
});

test('sinal só passa entre transmissor e espectador, nos dois sentidos', () => {
  const [ana, beto, caio] = ['Ana', 'Beto', 'Caio'].map(pessoa);
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  beto.diz({ t: 'assistir', de: ana.id });
  ana.diz({ t: 'sinal', para: beto.id, sessao: 's1', dados: { a: 1 } });
  beto.diz({ t: 'sinal', para: ana.id, sessao: 's1', dados: { b: 2 } });
  caio.diz({ t: 'sinal', para: ana.id, sessao: 's1', dados: { c: 3 } });
  caio.diz({ t: 'sinal', para: 'ninguem', sessao: 's1', dados: {} });
  assert.deepEqual(beto.sinais(), [{ t: 'sinal', de: ana.id, sessao: 's1', dados: { a: 1 } }]);
  assert.deepEqual(ana.sinais(), [{ t: 'sinal', de: beto.id, sessao: 's1', dados: { b: 2 } }]);
});

test('enquanto a página ainda tenta voltar, a sala mantém a vaga, a transmissão e os sinais que chegaram', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  beto.diz({ t: 'assistir', de: ana.id });
  salas.cair(ana.participante, ana.enviar);
  assert.equal(beto.retrato().participantes[0].conectado, false);
  beto.diz({ t: 'sinal', para: ana.id, sessao: 's1', dados: { b: 2 } });
  mock.timers.tick(110_000);

  const { chave } = ana.participante;
  assert.throws(() => salas.retomar({ codigo, id: ana.id, chave: 'outra' }), falha('sessao-expirada'));
  const novas = [];
  salas.conectar(salas.retomar({ codigo, id: ana.id, chave }), (t) => novas.push(JSON.parse(t)));
  assert.deepEqual(novas.map((m) => m.t), ['sala', 'sinal']);
  assert.deepEqual(novas[0].participantes[0].espectadores, [beto.id]);
  mock.timers.tick(120_000);
  assert.equal(beto.retrato().participantes.length, 2, 'o prazo antigo foi cancelado');
});

test('em uma transmissão cheia, quem está sem conexão cede o lugar', () => {
  const [ana, beto, caio, davi] = ['Ana', 'Beto', 'Caio', 'Davi'].map((nome) => pessoa(nome));
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  for (const p of [beto, caio]) p.diz({ t: 'assistir', de: ana.id });
  salas.cair(beto.participante, beto.enviar);
  davi.diz({ t: 'assistir', de: ana.id });
  assert.deepEqual(ana.retrato().participantes[0].espectadores, [caio.id, davi.id]);
});

test('queda longa tira a pessoa da sala', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  salas.cair(ana.participante, ana.enviar);
  mock.timers.tick(120_000);
  assert.deepEqual(beto.retrato().participantes.map((p) => p.nome), ['Beto']);
  const { id, participante: { chave } } = ana;
  assert.throws(() => salas.retomar({ codigo, id, chave }), falha('sessao-expirada'));
});

test('recarregar a página devolve a vaga sem a transmissão antiga', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  beto.diz({ t: 'transmitir', info: QUALIDADE });
  beto.diz({ t: 'assistir', de: ana.id });
  ana.diz({ t: 'assistir', de: beto.id });
  salas.cair(ana.participante, ana.enviar, { recarga: true });
  const { id, participante: { chave } } = ana;
  salas.conectar(salas.retomar({ codigo, id, chave, recarregou: true }), () => {});
  const [a, b] = beto.retrato().participantes;
  assert.equal(a.transmissao, null);
  assert.deepEqual([a.espectadores, b.espectadores], [[], []]);
});

test('o fim de uma conexão substituída não derruba a nova', () => {
  const ana = pessoa('Ana');
  let antigaDesligada = false;
  const primeira = () => {};
  salas.conectar(ana.participante, primeira, () => { antigaDesligada = true; });
  const segunda = () => {};
  salas.conectar(ana.participante, segunda);
  assert.equal(antigaDesligada, true);
  salas.cair(ana.participante, primeira);
  assert.equal(ana.participante.enviar, segunda);
});

test('miniatura vai para os outros, chega a quem entra depois e tem limites', () => {
  const ana = pessoa('Ana');
  const beto = pessoa('Beto');
  const miniaturas = (p) => p.recebidas.filter((m) => m.t === 'miniatura').length;
  ana.diz({ t: 'miniatura', img: MINIATURA });
  assert.equal(miniaturas(beto), 0, 'sem transmissão não há miniatura');
  ana.diz({ t: 'transmitir', info: QUALIDADE });
  ana.diz({ t: 'miniatura', img: MINIATURA });
  ana.diz({ t: 'miniatura', img: MINIATURA });
  assert.equal(miniaturas(beto), 1, 'a segunda veio cedo demais');
  assert.equal(miniaturas(ana), 0);
  assert.equal(miniaturas(pessoa('Caio')), 1);
  for (const img of ['javascript:alert(1)', 'data:text/html;base64,AAAA', `${MINIATURA}${'A'.repeat(60_000)}`, 5]) {
    assert.throws(() => ana.diz({ t: 'miniatura', img }), falha('mensagem-invalida'));
  }
});

test('mensagens fora do combinado são recusadas', () => {
  const ana = pessoa('Ana');
  for (const mensagem of [null, 5, {}, { t: 'apagar' }, { t: 'transmitir' }, { t: 'transmitir', info: { altura: 1, fps: 60 } }]) {
    assert.throws(() => ana.diz(mensagem), falha('mensagem-invalida'));
  }
});
