// Resume as estatísticas de uma conexão no que interessa a quem usa o app.

const LINHAS_NO_PROCESSADOR = 360; // até aqui o Chrome pode codificar no processador, mesmo com a placa livre

/** `memoria` guarda a leitura anterior, necessária para calcular a taxa por segundo. */
export async function medir(pc, memoria) {
  const relatorio = await pc.getStats();
  let video = null;
  let caminho = null;
  for (const item of relatorio.values()) {
    if ((item.type === 'outbound-rtp' || item.type === 'inbound-rtp') && item.kind === 'video') video = item;
    if (item.type === 'transport' && item.selectedCandidatePairId) {
      caminho = relatorio.get(item.selectedCandidatePairId);
    }
    // O Firefox não informa o par escolhido no transporte.
    if (item.type === 'candidate-pair' && item.selected) caminho ??= item;
  }
  if (!video) return null;

  const agora = performance.now();
  const bytes = video.bytesSent ?? video.bytesReceived ?? 0;
  const pacotes = video.packetsReceived ?? 0;
  const perdidos = Math.max(0, video.packetsLost ?? 0);
  const antes = memoria.leitura ?? { agora, bytes, pacotes, perdidos };
  memoria.leitura = { agora, bytes, pacotes, perdidos };

  const chegaram = pacotes - antes.pacotes;
  const faltaram = Math.max(0, perdidos - antes.perdidos);
  const pontas = [caminho?.localCandidateId, caminho?.remoteCandidateId].map((id) => relatorio.get(id)?.candidateType);
  return {
    largura: video.frameWidth ?? 0,
    altura: video.frameHeight ?? 0,
    fps: Math.round(video.framesPerSecond ?? 0),
    kbps: agora > antes.agora ? Math.max(0, ((bytes - antes.bytes) * 8) / (agora - antes.agora)) : 0,
    perda: chegaram + faltaram ? faltaram / (chegaram + faltaram) : 0,
    atrasoMs: caminho?.currentRoundTripTime == null ? null : Math.round(caminho.currentRoundTripTime * 1000),
    retransmitida: pontas.includes('relay'),
    limite: video.qualityLimitationReason ?? 'none',
    codec: relatorio.get(video.codecId)?.mimeType ?? null,
    naPlaca: video.powerEfficientEncoder ?? null,
  };
}

/**
 * Diz se a placa de vídeo ficou de fora de todas as conexões em que poderia trabalhar: as de H.264 com imagem
 * de tamanho normal. Só algumas no processador pode ser o limite de sessões dela.
 */
export function semPlacaDeVideo(medidas) {
  const possiveis = medidas.filter(({ codec, altura }) => codec === 'video/H264' && altura > LINHAS_NO_PROCESSADOR);
  return possiveis.length > 0 && possiveis.every(({ naPlaca }) => naPlaca === false);
}
