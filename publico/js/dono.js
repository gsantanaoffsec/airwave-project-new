// Acesso de quem abriu o Airwave no próprio PC. A chave vem no endereço aberto pelo programa.

const GUARDADA = 'airwave.dono';
const INTERVALO_LINK = 5_000;

export class Dono {
  #chave;

  constructor(chave) { this.#chave = chave; }

  get chave() { return this.#chave; }

  /** Devolve null para visitantes e para chaves de uma execução anterior. */
  static async abrir() {
    const nova = new URLSearchParams(location.hash.slice(1)).get('dono');
    if (nova) {
      localStorage.setItem(GUARDADA, nova);
      history.replaceState(null, '', location.pathname); // tira a chave da barra de endereço
    }
    const chave = localStorage.getItem(GUARDADA);
    if (!chave) return null;
    const dono = new Dono(chave);
    try {
      await dono.consultar();
      return dono;
    } catch {
      return null; // a chave antiga fica: apagá-la poderia levar junto a nova, que outra aba acabou de guardar
    }
  }

  /** { salas: [{ codigo, nome, senha, pessoas }], tunel: { situacao, url, motivo }, retransmissor } */
  consultar() { return this.#pedir('GET', '/api/dono'); }
  criarSala(dados) { return this.#pedir('POST', '/api/salas', dados); }
  reiniciarTunel() { return this.#pedir('POST', '/api/tunel/reiniciar', {}); }

  async #pedir(metodo, rota, corpo) {
    let resposta;
    try {
      resposta = await fetch(rota, {
        method: metodo,
        headers: { 'x-chave-dono': this.#chave },
        body: corpo && JSON.stringify(corpo),
      });
    } catch {
      throw new Error('O Airwave não respondeu. Confira se a janela do programa continua aberta.');
    }
    const dados = await resposta.json();
    if (!resposta.ok) throw Object.assign(new Error(dados.mensagem ?? 'Algo deu errado.'), { codigo: dados.codigo });
    return dados;
  }
}

/**
 * Chama `aoMudar(texto)` quando o link público cai ou muda de endereço, porque os amigos que
 * perderem a conexão só voltam com o link certo. `marcarVisto(url)` diz qual link o dono já viu no convite.
 * A aba guarda esse link, para o aviso não se perder quando a página é recarregada.
 */
export function vigiarLink(dono, codigo, aoMudar) {
  const guardado = `airwave.link.${codigo}`;
  let conhecido = sessionStorage.getItem(guardado);
  let texto = '';

  function conhecer(url) {
    conhecido = url;
    sessionStorage.setItem(guardado, url);
  }

  function contar(novo) {
    if (novo === texto) return;
    texto = novo;
    aoMudar(texto);
  }

  async function conferir() {
    const { tunel } = await dono.consultar();
    if (!conhecido && tunel.url) conhecer(tunel.url);
    if (!conhecido) return;
    if (tunel.situacao !== 'pronto') contar('O link público está fora do ar.');
    else contar(tunel.url === conhecido ? '' : 'O link público mudou. Mande o novo para seus amigos.');
  }

  setInterval(() => conferir().catch(() => {}), INTERVALO_LINK);
  return {
    marcarVisto(url) {
      if (url === conhecido) return;
      conhecer(url);
      conferir().catch(() => {});
    },
  };
}
