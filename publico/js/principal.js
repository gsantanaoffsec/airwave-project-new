// Primeira tela: decide entre início (dono), entrada (link da sala) ou aviso.
import { Canal } from './canal.js';
import { $, definirTexto, el } from './dom.js';
import { Dono } from './dono.js';
import { abrirSala } from './sala.js';

const NOME = 'airwave.nome';
const SESSAO = 'airwave.sessao';
const ENTRAR_JA = 'airwave.entrar';
const codigo = location.pathname.match(/^\/sala\/([a-z0-9]+)/)?.[1] ?? null;

function guardarSessao(sessao) {
  if (sessao) sessionStorage.setItem(SESSAO, JSON.stringify(sessao));
  else sessionStorage.removeItem(SESSAO);
}

function lerSessao() {
  try {
    const sessao = JSON.parse(sessionStorage.getItem(SESSAO));
    return sessao?.sala === codigo ? sessao : null;
  } catch {
    return null;
  }
}

function mostrar(secao, textoNaTela = '') {
  for (const id of ['inicio', 'entrada', 'recado']) $(`#${id}`).hidden = id !== secao;
  definirTexto($('#nome-na-tela'), textoNaTela);
  $('#portal').hidden = false;
}

function mostrarRecado(titulo, texto) {
  definirTexto($('#recado-titulo'), titulo);
  definirTexto($('#recado-texto'), texto);
  mostrar('recado');
  $('#recado-titulo').focus(); // para o leitor de tela anunciar o aviso
}

/** O link público some junto com a sala, então não há para onde voltar. */
function mostrarEncerrada(mensagem, dono) {
  $('#sala').hidden = true;
  mostrarRecado('A sala foi encerrada', dono
    ? 'O Airwave foi fechado neste computador. Para criar outra sala, abra o Iniciar.bat de novo.'
    : mensagem);
}

/** Trava o formulário durante o envio e mostra o erro embaixo dos campos. */
function aoEnviar(form, tarefa) {
  const erro = $('.erro', form);
  const botao = $('button', form);
  form.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    definirTexto(erro, '');
    botao.disabled = true;
    try {
      await tarefa(Object.fromEntries(new FormData(form)));
    } catch (falha) {
      definirTexto(erro, falha.message);
    } finally {
      botao.disabled = false;
    }
  });
}

function mostrarSala(canal, entrou, dono) {
  abrirSala({ canal, entrou, dono, guardarSessao, aoEncerrar: (mensagem) => mostrarEncerrada(mensagem, dono) });
}

async function entrar(credenciais, dono) {
  const canal = new Canal();
  const entrou = await canal.entrar({ sala: codigo, ...credenciais });
  guardarSessao(canal.sessao);
  mostrarSala(canal, entrou, dono);
}

/** Depois de a página recarregar, volta à sala sem perguntar nada. Devolve se conseguiu. */
async function voltar(sessao, dono) {
  const canal = new Canal();
  const contar = () => mostrarRecado('Reconectando à sala…', 'A conexão está instável. Assim que ela responder, a sala aparece.');
  canal.addEventListener('reconectando', contar);
  let entrou;
  try {
    entrou = await canal.retomar(sessao);
  } catch (erro) {
    if (erro.codigo === 'sem-conexao') throw erro; // a sessão continua guardada: recarregar tenta de novo
    guardarSessao(null);
    return false;
  } finally {
    canal.removeEventListener('reconectando', contar);
  }
  guardarSessao(canal.sessao);
  mostrarSala(canal, entrou, dono);
  return true;
}

async function mostrarInicio(dono) {
  const form = $('#form-criar');
  form.elements.nome.value = localStorage.getItem(NOME) ?? '';
  form.elements.sala.addEventListener('input', ({ target }) => definirTexto($('#nome-na-tela'), target.value));

  const irParaSala = (destino) => {
    sessionStorage.setItem(ENTRAR_JA, destino);
    location.assign(`/sala/${destino}`);
  };
  aoEnviar(form, async ({ nome, sala, senha }) => {
    localStorage.setItem(NOME, nome.trim());
    irParaSala((await dono.criarSala({ nome: sala, senha })).codigo);
  });

  const { salas } = await dono.consultar();
  $('#abertas').hidden = !salas.length;
  $('#abertas ul').replaceChildren(...salas.map((sala) => el(
    'li', {},
    el('span', {}, sala.nome, el('small', {}, `${sala.pessoas} ${sala.pessoas === 1 ? 'pessoa' : 'pessoas'}`)),
    el('button.botao', { type: 'button', onclick: () => irParaSala(sala.codigo) }, 'Entrar'),
  )));
  mostrar('inicio');
  (form.elements.nome.value ? form.elements.sala : form.elements.nome).focus();
}

async function mostrarEntrada(sala, dono) {
  const form = $('#form-entrar');
  form.elements.nome.value = localStorage.getItem(NOME) ?? '';
  definirTexto($('#entrada-sala'), sala.nome);
  document.title = `${sala.nome} | Airwave`;
  $('#campo-senha').hidden = Boolean(dono);
  form.elements.senha.disabled = Boolean(dono);
  if (dono) definirTexto($('#entrada-apoio'), 'Você criou esta sala, então não precisa da senha.');

  aoEnviar(form, async ({ nome, senha }) => {
    localStorage.setItem(NOME, nome.trim());
    await entrar(dono ? { nome, chaveDono: dono.chave } : { nome, senha }, dono);
  });
  mostrar('entrada', sala.nome);
  (form.elements.nome.value && !dono ? form.elements.senha : form.elements.nome).focus();
}

async function principal() {
  const dono = await Dono.abrir();
  if (!codigo) {
    if (dono) await mostrarInicio(dono);
    else mostrarRecado('Falta o link da sala', 'Peça o link completo para quem está transmitindo. Para criar uma sala sua, abra o Airwave no seu computador.');
    return;
  }

  const entrarJa = sessionStorage.getItem(ENTRAR_JA) === codigo;
  sessionStorage.removeItem(ENTRAR_JA);
  const sessao = lerSessao();
  if (sessao && await voltar(sessao, dono)) return;

  const resposta = await fetch(`/api/salas/${codigo}`);
  if (resposta.status === 404) {
    mostrarRecado('Esta sala não existe mais', 'Quem criou a sala pode ter fechado o Airwave. Peça um link novo.');
    return;
  }
  if (!resposta.ok) throw new Error(`Resposta ${resposta.status} ao procurar a sala.`); // o link oscilou

  const nome = localStorage.getItem(NOME);
  if (dono && entrarJa && nome) await entrar({ nome, chaveDono: dono.chave }, dono);
  else await mostrarEntrada(await resposta.json(), dono);
}

// Ao usar o botão Voltar, o navegador pode mostrar a página como ela estava, com salas e pessoas de antes.
addEventListener('pageshow', ({ persisted }) => { if (persisted) location.reload(); });

principal().catch((erro) => {
  console.error(erro);
  const explicado = erro.codigo && erro.codigo !== 'sem-conexao';
  mostrarRecado('Não foi possível abrir', explicado ? erro.message : 'Confira sua internet e recarregue a página. Se não adiantar, peça um link novo a quem criou a sala.');
});
