// Ajustes no texto que descreve a conexão (SDP) e que a API do navegador não oferece de outra forma.

function acrescentar(sdp, codec, parametros) {
  const tipos = [...sdp.matchAll(new RegExp(`^a=rtpmap:(\\d+) ${codec}/`, 'gim'))].map((achado) => achado[1]);
  return tipos.reduce((texto, tipo) => {
    const linha = new RegExp(`^a=fmtp:${tipo} .*$`, 'm');
    if (linha.test(texto)) return texto.replace(linha, (atual) => `${atual};${parametros}`);
    return texto.replace(
      new RegExp(`^a=rtpmap:${tipo} .*$`, 'm'),
      (atual) => `${atual}\r\na=fmtp:${tipo} ${parametros}`,
    );
  }, sdp);
}

/** Sem isto o Chrome manda o som em mono e com taxa de voz. */
export function comSomEstereo(sdp) {
  return acrescentar(sdp, 'opus', 'stereo=1;sprop-stereo=1;maxaveragebitrate=160000');
}

/** Sem isto o vídeo começa em 300 kbps e leva vários segundos para ficar nítido. */
export function comInicioRapido(sdp, kbps) {
  return ['H264', 'H265', 'VP8', 'VP9', 'AV1'].reduce(
    (texto, codec) => acrescentar(texto, codec, `x-google-start-bitrate=${kbps}`),
    sdp,
  );
}
