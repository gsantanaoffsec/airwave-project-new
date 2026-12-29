// Ponto de partida: junta configuração, servidor e túnel, e abre o navegador do dono.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarFonteIce } from './conexao-ice.js';
import { ErroConfig, lerConfig } from './config.js';
import { contar } from './janela.js';
import { criarConferencia } from './link-publico.js';
import { Salas } from './salas.js';
import { Tunel } from './tunel.js';
import { criarWeb } from './web.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const semNavegador = process.argv.includes('--sem-navegador');
const semTunel = process.argv.includes('--sem-tunel');

function abrirNavegador(endereco) {
  const [programa, ...argumentos] = {
    win32: ['rundll32', 'url.dll,FileProtocolHandler', endereco],
    darwin: ['open', endereco],
  }[process.platform] ?? ['xdg-open', endereco];
  spawn(programa, argumentos, { stdio: 'ignore', detached: true })
    .on('error', () => contar('  Não consegui abrir o navegador. Copie o endereço acima.'))
    .unref();
}

const TEXTOS_DO_LINK = {
  abrindo: 'abrindo, pode levar até um minuto...',
  instavel: 'sem resposta no momento.',
  'sem-conexao': 'o túnel não se conectou. A rede pode estar bloqueando (veja o LEIA-ME.md).',
  'falta-cloudflared': 'indisponível, falta o arquivo bin/cloudflared.exe (veja o LEIA-ME.md).',
  'nao-abre': 'o Windows não conseguiu abrir o bin/cloudflared.exe (veja o LEIA-ME.md).',
  limite: 'bloqueado pela Cloudflare por até 1 hora, por excesso de links. Tentando de novo...',
  'sem-endereco': 'não foi possível criar. Confira sua internet. Tentando de novo...',
  caiu: 'caiu. Tentando abrir outro...',
};

function contarTunel({ situacao, url, motivo }) {
  const texto = situacao === 'pronto' ? `pronto (${url})` : TEXTOS_DO_LINK[motivo ?? situacao];
  if (texto) contar(`  Link público:  ${texto}`);
}

async function principal() {
  const config = lerConfig(path.join(raiz, 'config.json'));
  const chaveDono = randomBytes(24).toString('base64url');
  const instancia = randomBytes(9).toString('base64url');
  const salas = new Salas({ maxEspectadores: config.maxEspectadores });
  const ice = criarFonteIce(config);

  const tunel = new Tunel({
    executavel: path.join(raiz, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'),
    aoMudar: contarTunel,
    conferir: criarConferencia(instancia),
  });

  const web = criarWeb({
    salas,
    chaveDono,
    instancia,
    obterIce: ice.obter,
    situacao: () => ({ tunel: tunel.estado, retransmissor: ice.situacao() }),
    reiniciarTunel: () => tunel.reiniciar(),
    pastaPublica: path.join(raiz, 'publico'),
  });

  const porta = await web.ouvir(config.porta);
  const endereco = `http://127.0.0.1:${porta}/#dono=${chaveDono}`;
  contar(`\n  AIRWAVE\n\n  Sua página:    ${endereco}`);

  let encerrando = false;
  function encerrar() {
    if (encerrando) return;
    encerrando = true;
    salas.avisarTodos({ t: 'encerrada' });
    // O aviso ainda precisa atravessar o túnel, que só fecha na saída do programa, logo abaixo.
    setTimeout(async () => { await web.encerrar(); process.exit(0); }, 1_000);
  }
  // SIGHUP é o que o Windows envia quando a janela do programa é fechada.
  for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sinal, encerrar);
  process.on('exit', () => tunel.parar());

  if (!semTunel) tunel.iniciar(porta);
  ice.obter(); // já confere as credenciais do retransmissor, se houver
  contar('\n  Deixe esta janela aberta enquanto usam o app. Para encerrar, feche-a.\n');
  if (!semNavegador) abrirNavegador(endereco);
}

principal().catch((erro) => {
  console.error(`\n  ${erro instanceof ErroConfig ? erro.message : `Não foi possível iniciar: ${erro.message}`}\n`);
  process.exit(1);
});
