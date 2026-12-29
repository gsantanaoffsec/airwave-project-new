// Endereços que os navegadores usam para achar um caminho direto entre si (STUN)
// e, se configurado, o retransmissor para quando o caminho direto é bloqueado (TURN).
import { contar } from './janela.js';

const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
const VALIDADE_EM_SEGUNDOS = 86_400;
const RENOVAR_APOS = 12 * 3_600_000; // toda credencial entregue ainda vale pelo menos 12 horas
const REPETIR_APOS_ERRO = 60_000;

export function criarFonteIce(
  { turnCloudflare, servidoresIce },
  { buscar = fetch, agora = Date.now, avisar = contar } = {},
) {
  const usaCloudflare = Boolean(turnCloudflare.idChave);
  let situacao = servidoresIce.length ? 'ativo' : 'desligado';
  let guardado = null;
  let pedido = null;

  async function pedirCredenciais() {
    const endereco = 'https://rtc.live.cloudflare.com/v1/turn/keys/'
      + `${encodeURIComponent(turnCloudflare.idChave)}/credentials/generate-ice-servers`;
    try {
      const resposta = await buscar(endereco, {
        method: 'POST',
        headers: { authorization: `Bearer ${turnCloudflare.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ttl: VALIDADE_EM_SEGUNDOS }),
        signal: AbortSignal.timeout(4_000),
      });
      if (!resposta.ok) throw new Error(`a Cloudflare respondeu ${resposta.status}`);
      const { iceServers } = await resposta.json();
      if (!Array.isArray(iceServers)) throw new Error('resposta sem a lista de servidores');
      situacao = 'ativo';
      return { servidores: iceServers, valeAte: agora() + RENOVAR_APOS };
    } catch (erro) {
      situacao = 'com-erro';
      avisar(`  Retransmissor indisponível: ${erro.message}. Seguindo só com conexão direta.`);
      return { servidores: STUN, valeAte: agora() + REPETIR_APOS_ERRO };
    }
  }

  return {
    situacao: () => situacao,
    async obter() {
      if (!usaCloudflare) return [...STUN, ...servidoresIce];
      if (!guardado || agora() >= guardado.valeAte) {
        pedido ??= pedirCredenciais().finally(() => { pedido = null; });
        guardado = await pedido;
      }
      return [...guardado.servidores, ...servidoresIce];
    },
  };
}
