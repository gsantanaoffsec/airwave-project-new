// Túnel, configuração e retransmissor, sem tocar na internet.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { criarFonteIce } from '../servidor/conexao-ice.js';
import { conferirConfig, lerConfig } from '../servidor/config.js';
import { criarBuscaDeEndereco, criarConferencia } from '../servidor/link-publico.js';
import { Tunel, acharEndereco } from '../servidor/tunel.js';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] }));
afterEach(() => mock.timers.reset());

const respirar = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
const passar = async (segundos) => {
  for (let i = 0; i < segundos; i++) { mock.timers.tick(1_000); await respirar(); }
};

function tunelDeTeste(conferir, { executavel = process.execPath } = {}) { // o arquivo só precisa existir
  const processos = [];
  const historico = [];
  const tunel = new Tunel({
    executavel,
    conferir,
    aoMudar: (estado) => historico.push(estado.situacao),
    criarProcesso(_, argumentos, opcoes) {
      const processo = Object.assign(new EventEmitter(), {
        stderr: new PassThrough(), argumentos, opcoes, morto: false, kill() { this.morto = true; },
      });
      processos.push(processo);
      return processo;
    },
  });
  return { tunel, processos, historico };
}
const registrar = async (processo, nome) => {
  processo.stderr.write(`INF |  https://${nome}.trycloudflare.com  |\n`);
  processo.stderr.write('INF Registered tunnel connection connIndex=0\n');
  await respirar();
  await passar(5);
};

test('acha o endereço público e ignora o da API', () => {
  assert.equal(acharEndereco('| https://duas-palavras-1a.trycloudflare.com |'), 'https://duas-palavras-1a.trycloudflare.com');
  assert.equal(acharEndereco('Post "https://api.trycloudflare.com/tunnel": no such host'), null);
});

test('o túnel fica pronto só depois de conferir o endereço', async () => {
  const { tunel, processos, historico } = tunelDeTeste(async (url) => url === 'https://um.trycloudflare.com');
  tunel.iniciar(4455);
  assert.deepEqual(processos[0].argumentos, ['tunnel', '--config', devNull, '--no-autoupdate', '--url', 'http://127.0.0.1:4455']);
  await registrar(processos[0], 'um');
  assert.deepEqual(historico, ['abrindo', 'pronto']);
  assert.equal(tunel.estado.url, 'https://um.trycloudflare.com');
});

// Na mesma janela, o Windows encerraria o túnel antes de avisar o app, e os amigos não receberiam o aviso.
test('o túnel roda fora da janela do app, mas preso a ele', () => {
  const { tunel, processos } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  assert.equal(processos[0].opcoes.windowsHide, true);
  assert.ok(!processos[0].opcoes.detached); // solto, ele sobraria aberto se o app fosse encerrado à força
});

test('o link só fica pronto depois de três conferências seguidas darem certo', async () => {
  const respostas = [false, true, true, false, true, true, true];
  const { tunel, processos } = tunelDeTeste(async () => respostas.shift());
  tunel.iniciar(4455);
  await registrar(processos[0], 'um');
  await passar(3);
  assert.equal(tunel.estado.situacao, 'abrindo');
  assert.equal(respostas.length, 1);
  await passar(1);
  assert.equal(tunel.estado.situacao, 'pronto');
});

test('link que não responde em um minuto e meio vira aviso e ainda pode voltar', async () => {
  let responde = false;
  const { tunel, processos } = tunelDeTeste(async () => { if (!responde) throw new Error('sem rede'); return true; });
  tunel.iniciar(4455);
  await registrar(processos[0], 'um');
  await passar(80);
  assert.equal(tunel.estado.situacao, 'abrindo');
  await passar(10);
  assert.deepEqual(tunel.estado, { situacao: 'instavel', url: 'https://um.trycloudflare.com', motivo: null });
  responde = true;
  await passar(30);
  assert.equal(tunel.estado.situacao, 'pronto');
});

test('em uma rede sem UDP, o túnel é reaberto por TCP', async () => {
  const { tunel, processos, historico } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  processos[0].stderr.write('INF |  https://um.trycloudflare.com  |\n');
  processos[0].stderr.write('INF precheck complete hard_fail=false suggested_protocol=http2\n');
  await respirar();
  assert.equal(processos[0].morto, true);
  assert.deepEqual(processos[1].argumentos.slice(-2), ['--protocol', 'http2']);

  processos[1].stderr.write('INF precheck complete hard_fail=false suggested_protocol=http2\n');
  await registrar(processos[1], 'dois');
  assert.equal(processos.length, 2, 'por TCP, a mesma sugestão não reabre de novo');
  assert.deepEqual(historico, ['abrindo', 'pronto']);
  assert.equal(tunel.estado.url, 'https://dois.trycloudflare.com');
});

test('o que sobra da saída de um processo trocado não vale mais', async () => {
  const { tunel, processos } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  processos[0].stderr.write('INF |  https://um.trycloudflare.com  |\n');
  await respirar();
  tunel.reiniciar();
  processos[0].stderr.write('INF Registered tunnel connection connIndex=0\n');
  await passar(91);
  assert.deepEqual(tunel.estado, { situacao: 'instavel', url: null, motivo: 'sem-conexao' });
});

test('rede que bloqueia o túnel vira aviso em um minuto e meio, e a conexão ainda pode chegar', async () => {
  const { tunel, processos } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  processos[0].stderr.write('INF |  https://um.trycloudflare.com  |\n');
  processos[0].stderr.write('ERR Unable to establish connection with Cloudflare edge\n');
  await passar(89);
  assert.equal(tunel.estado.situacao, 'abrindo');
  await passar(1);
  assert.deepEqual(tunel.estado, { situacao: 'instavel', url: 'https://um.trycloudflare.com', motivo: 'sem-conexao' });
  processos[0].stderr.write('INF Registered tunnel connection connIndex=0\n');
  await passar(5);
  assert.deepEqual(tunel.estado, { situacao: 'pronto', url: 'https://um.trycloudflare.com', motivo: null });
  await passar(120);
  assert.equal(tunel.estado.situacao, 'pronto', 'o prazo da abertura não volta a valer');
});

test('link pronto não vira aviso por perder uma conexão entre várias', async () => {
  let todas = true;
  const { tunel, processos } = tunelDeTeste(async (_, conexoes = 4) => todas || conexoes === 1);
  tunel.iniciar(4455);
  await registrar(processos[0], 'um');
  todas = false;
  await passar(90);
  assert.equal(tunel.estado.situacao, 'pronto');
});

test('quando a Cloudflare limita os pedidos, o túnel diz o motivo e espera mais', async () => {
  const { tunel, processos } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  processos[0].stderr.write('ERR quick tunnel provisioning failed with status 429\n');
  await respirar();
  processos[0].emit('close', 1);
  assert.equal(tunel.estado.motivo, 'limite');
  await passar(110);
  assert.equal(processos.length, 1);
  await passar(10);
  assert.equal(processos.length, 2);
});

test('sem internet, o aviso não fala em queda de um link que nunca existiu', async () => {
  const { tunel, processos } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  processos[0].stderr.write('failed to request quick Tunnel: dial tcp: lookup api.trycloudflare.com: no such host\n');
  await respirar();
  processos[0].emit('close', 1);
  assert.deepEqual(tunel.estado, { situacao: 'erro', url: null, motivo: 'sem-endereco' });
  await passar(2);
  assert.equal(processos.length, 2, 'e continua tentando');
});

test('cloudflared que o Windows não consegue abrir vira aviso, sem derrubar o app', async () => {
  let tentativas = 0;
  const tunel = new Tunel({
    executavel: process.execPath,
    conferir: async () => true,
    criarProcesso() { tentativas += 1; throw Object.assign(new Error('spawn EFTYPE'), { code: 'EFTYPE' }); },
  });
  tunel.iniciar(4455);
  assert.deepEqual(tunel.estado, { situacao: 'erro', url: null, motivo: 'nao-abre' });
  await passar(2);
  assert.equal(tentativas, 2, 'tenta de novo, porque o antivírus pode ter segurado o arquivo');
  tunel.parar();

  const { tunel: outro, processos } = tunelDeTeste(async () => true);
  outro.iniciar(4455);
  processos[0].emit('error', new Error('spawn EACCES'));
  assert.equal(outro.estado.motivo, 'nao-abre');
  outro.parar();
});

test('o túnel reabre depois de cair e avisa quando deixa de responder', async () => {
  let responde = true;
  const { tunel, processos } = tunelDeTeste(async () => responde);
  tunel.iniciar(4455);
  await registrar(processos[0], 'um');
  responde = false;
  for (let i = 0; i < 2; i++) { mock.timers.tick(30_000); await respirar(); }
  assert.equal(tunel.estado.situacao, 'instavel');
  responde = true;
  mock.timers.tick(30_000);
  await respirar();
  assert.equal(tunel.estado.situacao, 'pronto');

  processos[0].emit('close', 1);
  assert.deepEqual(tunel.estado, { situacao: 'erro', url: null, motivo: 'caiu' });
  mock.timers.tick(2_000);
  assert.equal(processos.length, 2);
  await registrar(processos[1], 'dois');
  assert.equal(tunel.estado.url, 'https://dois.trycloudflare.com');
});

test('reiniciar troca o endereço e parar não deixa nada reabrindo', async () => {
  const { tunel, processos } = tunelDeTeste(async () => true);
  tunel.iniciar(4455);
  await registrar(processos[0], 'um');
  tunel.reiniciar();
  assert.equal(processos[0].morto, true);
  processos[0].emit('close', 0); // o aviso atrasado do processo antigo não conta como queda
  assert.equal(tunel.estado.situacao, 'abrindo');
  await registrar(processos[1], 'dois');
  tunel.parar();
  processos[1].emit('close', 0);
  mock.timers.tick(120_000);
  assert.equal(processos.length, 2);
  assert.equal(tunel.estado.situacao, 'desligado');
});

/** Rede de mentira: `oficial` responde pelos servidores do domínio e `comum` pelo DNS do computador. */
const redeDeTeste = ({ oficial, comum = () => assert.fail('não deveria usar o DNS comum'), semOficial = false }) => ({
  async resolveNs() { if (semOficial) throw Object.assign(new Error(), { code: 'ETIMEOUT' }); return ['ns.exemplo']; },
  resolve4: async () => ['192.0.2.53'],
  Resolver: class {
    setServers(lista) { assert.deepEqual(lista, ['192.0.2.53']); }

    async resolve4(nome) { return oficial(nome); }
  },
  lookup: async (nome) => comum(nome),
});
const falhaDeDns = (code) => () => { throw Object.assign(new Error(code), { code }); };

test('o endereço novo é procurado só nos servidores oficiais, que não guardam "não existe"', async () => {
  assert.deepEqual(await criarBuscaDeEndereco(redeDeTeste({ oficial: falhaDeDns('ENOTFOUND') }))('a.b'), []);
  assert.deepEqual(await criarBuscaDeEndereco(redeDeTeste({ oficial: () => ['192.0.2.1'] }))('a.b'), ['192.0.2.1']);

  const comum = () => [{ address: '192.0.2.2', family: 4 }];
  for (const rede of [{ semOficial: true }, { oficial: falhaDeDns('ETIMEOUT') }]) {
    assert.deepEqual(await criarBuscaDeEndereco(redeDeTeste({ ...rede, comum }))('a.b'), ['192.0.2.2'], 'rede que bloqueia');
  }
  const nada = criarBuscaDeEndereco(redeDeTeste({ semOficial: true, comum: falhaDeDns('ENOTFOUND') }));
  assert.deepEqual(await nada('a.b'), []);
});

test('rede que bloqueia os servidores oficiais só faz esperar uma vez por link', async () => {
  const perguntas = [];
  const oficial = (nome) => { perguntas.push(nome); throw Object.assign(new Error(), { code: 'ETIMEOUT' }); };
  const buscar = criarBuscaDeEndereco(redeDeTeste({ oficial, comum: () => [{ address: '192.0.2.2', family: 4 }] }));
  for (const nome of ['um', 'um', 'um', 'dois', 'dois']) assert.deepEqual(await buscar(nome), ['192.0.2.2']);
  assert.deepEqual(perguntas, ['um', 'dois'], 'um link novo merece outra tentativa');
});

test('o link só confere quando todas as conexões chegam neste app', async () => {
  const conferirCom = (enderecos, pedir) => (
    criarConferencia('eu', { enderecosDe: async () => enderecos, pedir })('https://a.trycloudflare.com')
  );
  assert.equal(await conferirCom([], () => assert.fail('o nome ainda não existe')), false);

  const usados = [];
  assert.equal(await conferirCom(['1', '2'], async (nome, endereco) => { usados.push(`${nome} ${endereco}`); return 'eu'; }), true);
  assert.deepEqual(new Set(usados), new Set(['a.trycloudflare.com 1', 'a.trycloudflare.com 2']));
  assert.equal(usados.length, 4);
  await criarConferencia('eu', { enderecosDe: async () => ['3'], pedir: async (_, endereco) => { usados.push(endereco); return 'eu'; } })('https://a.b', 1);
  assert.deepEqual(usados.slice(4), ['3'], 'com uma conexão pedida, abre só uma');

  let vez = 0;
  assert.equal(await conferirCom(['1'], async () => { vez += 1; if (vez === 3) throw new Error('530'); return 'eu'; }), false);
  assert.equal(await conferirCom(['1'], async () => 'outro app'), false);
});

test('sem o cloudflared o motivo fica claro, e o link abre assim que o arquivo aparece', async () => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'airwave-'));
  const executavel = path.join(pasta, 'cloudflared.exe');
  const { tunel, processos, historico } = tunelDeTeste(async () => true, { executavel });
  tunel.iniciar(4455);
  assert.deepEqual(tunel.estado, { situacao: 'erro', url: null, motivo: 'falta-cloudflared' });
  await passar(120);
  assert.deepEqual(historico, ['erro'], 'esperar não repete o aviso');
  writeFileSync(executavel, '');
  await passar(30);
  assert.equal(processos.length, 1);
  assert.deepEqual(tunel.estado, { situacao: 'abrindo', url: null, motivo: null });
  tunel.parar();
  rmSync(pasta, { recursive: true });
});

test('config aceita ausência, confere campos e não mostra o conteúdo quando está ilegível', () => {
  assert.equal(conferirConfig({}).porta, 4470);
  assert.equal(conferirConfig({ maxEspectadores: 8 }).maxEspectadores, 8);
  assert.throws(() => conferirConfig({ porta: 80 }), /porta/);
  assert.throws(() => conferirConfig({ turnCloudflare: { idChave: 'a' } }), /idChave/);
  assert.throws(() => conferirConfig({ servidoresIce: [{}] }), /servidoresIce/);
  const senha = { username: 'u', credential: 'c' };
  const servidoresIce = [
    { urls: ['stun:a.exemplo', 'stun:[2001:db8::1]:3478'] }, { urls: 'turns:b.exemplo:5349?transport=tcp', ...senha },
  ];
  assert.deepEqual(conferirConfig({ servidoresIce }).servidoresIce, servidoresIce);
  const recusados = [
    'b.exemplo:3478', 'turn://b.exemplo', 'http://b.exemplo', 'turn:b.exemplo:99999', 'turn:b.exemplo:0',
    'stun:a.exemplo?transport=udp', 'turn:', '', [], [''], 7,
  ];
  for (const urls of recusados) {
    assert.throws(() => conferirConfig({ servidoresIce: [{ urls, ...senha }] }), /servidoresIce/, JSON.stringify(urls));
  }
  assert.throws(() => conferirConfig({ servidoresIce: [{ urls: 'turn:b.exemplo' }] }), /username/);
  assert.throws(() => conferirConfig([]), /objeto/);

  const pasta = mkdtempSync(path.join(tmpdir(), 'airwave-'));
  const arquivo = path.join(pasta, 'config.json');
  assert.equal(lerConfig(arquivo).porta, 4470);
  writeFileSync(arquivo, '{"turnCloudflare":{"token":"SEGREDO" "idChave":"x"}}');
  assert.throws(() => lerConfig(arquivo), (erro) => /JSON/.test(erro.message) && !erro.message.includes('SEGREDO'));
  writeFileSync(arquivo, '\uFEFF{"porta":5000}'); // o Bloco de Notas pode gravar essa marca invisível
  assert.equal(lerConfig(arquivo).porta, 5000);
  rmSync(pasta, { recursive: true });
});

test('retransmissor: guarda a credencial, renova e segue sem ele se falhar', async () => {
  let agora = 0;
  let pedidos = 0;
  let falhar = false;
  const avisos = [];
  const servidores = [{ urls: ['turn:t'], username: 'u', credential: 'c' }];
  const buscar = async (endereco, opcoes) => {
    pedidos += 1;
    assert.match(endereco, /\/keys\/minha\/credentials\/generate-ice-servers$/);
    assert.equal(opcoes.headers.authorization, 'Bearer segredo');
    return falhar ? { ok: false, status: 401 } : { ok: true, json: async () => ({ iceServers: servidores }) };
  };
  const config = conferirConfig({ turnCloudflare: { idChave: 'minha', token: 'segredo' } });
  const fonte = criarFonteIce(config, { buscar, agora: () => agora, avisar: (t) => avisos.push(t) });

  assert.deepEqual(await Promise.all([fonte.obter(), fonte.obter()]), [servidores, servidores]);
  assert.equal(pedidos, 1);
  assert.equal(fonte.situacao(), 'ativo');

  agora += 13 * 3_600_000;
  falhar = true;
  assert.match(JSON.stringify(await fonte.obter()), /stun:/);
  assert.equal(fonte.situacao(), 'com-erro');
  assert.ok(avisos.length === 1 && !avisos[0].includes('segredo'));

  const semTurn = criarFonteIce(conferirConfig({}), { buscar: () => assert.fail('não deveria chamar') });
  assert.equal((await semTurn.obter()).length, 1);
  assert.equal(semTurn.situacao(), 'desligado');
});
