// Lê o config.json opcional e confere cada campo antes de o app começar.
import { existsSync, readFileSync } from 'node:fs';

export const PADRAO = {
  porta: 4470,
  maxEspectadores: 5,
  turnCloudflare: { idChave: '', token: '' },
  servidoresIce: [],
};

const ENDERECO_ICE = /^(stun|turn)s?:(?:[\w.-]+|\[[\da-f:]+\])(?::(\d+))?(\?transport=(?:udp|tcp))?$/i;

export class ErroConfig extends Error {}

function inteiroEntre(valor, minimo, maximo, campo) {
  if (!Number.isInteger(valor) || valor < minimo || valor > maximo) {
    throw new ErroConfig(`No config.json, "${campo}" precisa ser um número inteiro de ${minimo} a ${maximo}.`);
  }
  return valor;
}

/** Um endereço que o navegador recusa impede qualquer conexão, até a direta. */
function enderecoIceValido(url) {
  const partes = typeof url === 'string' && url.match(ENDERECO_ICE);
  if (!partes) return false;
  const [, tipo, porta = '3478', transporte] = partes;
  return Number(porta) >= 1 && Number(porta) <= 65_535 && (!transporte || tipo.toLowerCase() === 'turn');
}

function conferirServidorIce(servidor) {
  const urls = [servidor?.urls].flat();
  if (!urls.length || !urls.every(enderecoIceValido)) {
    throw new ErroConfig(
      'No config.json, cada item de "servidoresIce" precisa do campo "urls" com endereços como "turn:exemplo.com:3478".',
    );
  }
  const temSenha = [servidor.username, servidor.credential].every((valor) => typeof valor === 'string' && valor);
  if (!temSenha && urls.some((url) => /^turn/i.test(url))) {
    throw new ErroConfig('No config.json, os endereços "turn:" de "servidoresIce" precisam de "username" e "credential".');
  }
}

export function conferirConfig(bruto) {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) {
    throw new ErroConfig('O config.json precisa conter um objeto entre chaves { }.');
  }
  const { porta, maxEspectadores, turnCloudflare, servidoresIce } = { ...PADRAO, ...bruto };
  inteiroEntre(porta, 1024, 65535, 'porta');
  inteiroEntre(maxEspectadores, 1, 11, 'maxEspectadores');

  const idChave = String(turnCloudflare?.idChave ?? '').trim();
  const token = String(turnCloudflare?.token ?? '').trim();
  if (Boolean(idChave) !== Boolean(token)) {
    throw new ErroConfig('No config.json, preencha "idChave" e "token" de turnCloudflare, ou deixe os dois vazios.');
  }
  if (!Array.isArray(servidoresIce)) {
    throw new ErroConfig('No config.json, "servidoresIce" precisa ser uma lista entre colchetes [ ].');
  }
  servidoresIce.forEach(conferirServidorIce);
  return { porta, maxEspectadores, turnCloudflare: { idChave, token }, servidoresIce };
}

export function lerConfig(arquivo) {
  if (!existsSync(arquivo)) return conferirConfig({});
  let bruto;
  try {
    bruto = JSON.parse(readFileSync(arquivo, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    // A mensagem original do JSON.parse mostra um trecho do arquivo, que pode conter o token.
    throw new ErroConfig('O config.json não está em formato JSON válido. Confira vírgulas, aspas e chaves.');
  }
  return conferirConfig(bruto);
}
