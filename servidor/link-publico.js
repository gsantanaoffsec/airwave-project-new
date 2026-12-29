// Confere se o link público já chega neste app.
//
// Um link novo leva alguns segundos para existir no DNS. Quem pergunta antes da hora recebe "não existe",
// e o Windows, o roteador e os servidores públicos guardam essa resposta por até um minuto. Por isso a
// pergunta vai direto aos servidores oficiais do domínio, que não guardam nada.
import { once } from 'node:events';
import dns from 'node:dns/promises';
import https from 'node:https';
import { json } from 'node:stream/consumers';

const DOMINIO = 'trycloudflare.com';
const PRAZO = 6_000;
// Os servidores da Cloudflare conhecem o link novo em momentos diferentes: uma conexão só não prova nada.
const CONEXOES = 4;

/** `buscar(nome)` devolve os endereços IPv4 do nome, ou uma lista vazia enquanto ele não existe. */
export function criarBuscaDeEndereco(rede = dns) {
  let oficial = null;
  let semOficial = null; // nome em que a pergunta direta já ficou sem resposta

  async function acharOficial() {
    const nomes = await rede.resolveNs(DOMINIO);
    const enderecos = await Promise.all(nomes.map((nome) => rede.resolve4(nome)));
    const resolvedor = new rede.Resolver({ timeout: 1_500, tries: 1 });
    resolvedor.setServers(enderecos.flat().slice(0, 3));
    return resolvedor;
  }

  return async (nome) => {
    if (nome !== semOficial) {
      try {
        oficial ??= await acharOficial();
        return await oficial.resolve4(nome);
      } catch (erro) {
        if (oficial && ['ENOTFOUND', 'ENODATA'].includes(erro.code)) return [];
        semOficial = nome;
      }
    }
    // Algumas redes bloqueiam essa pergunta direta. Nelas, resta o DNS do computador.
    try {
      return (await rede.lookup(nome, { all: true, family: 4 })).map(({ address }) => address);
    } catch {
      return [];
    }
  };
}

/** Abre uma conexão nova com esse endereço e devolve a identificação do app que respondeu. */
async function pedirInstancia(nome, endereco) {
  const pedido = https.get({
    host: nome,
    path: '/api/saude',
    agent: false,
    // Alguns antivírus trocam o certificado de tudo o que passa por eles. A pergunta não leva nada secreto.
    rejectUnauthorized: false,
    lookup: (_, { all }, pronto) => (
      all ? pronto(null, [{ address: endereco, family: 4 }]) : pronto(null, endereco, 4)
    ),
    signal: AbortSignal.timeout(PRAZO),
  });
  pedido.on('error', () => {}); // um erro depois da resposta aparece na leitura dela, logo abaixo
  const [resposta] = await once(pedido, 'response');
  if (resposta.statusCode !== 200) {
    resposta.destroy();
    throw new Error(`resposta ${resposta.statusCode}`);
  }
  return (await json(resposta)).instancia;
}

/** `conferir(url, conexoes)` responde se todas as conexões, espalhadas pelos endereços, chegam neste app. */
export function criarConferencia(instancia, { enderecosDe = criarBuscaDeEndereco(), pedir = pedirInstancia } = {}) {
  return async (url, conexoes = CONEXOES) => {
    const nome = new URL(url).hostname;
    const enderecos = await enderecosDe(nome);
    if (!enderecos.length) return false;
    const respostas = await Promise.allSettled(
      Array.from({ length: conexoes }, (_, i) => pedir(nome, enderecos[i % enderecos.length])),
    );
    return respostas.every(({ value }) => value === instancia);
  };
}
