// Tira uma imagem pequena da transmissão para quem ainda não está assistindo.

const LARGURA = 384;
const MAX_BYTES = 42_000; // em base64 fica abaixo do limite de 60 mil caracteres do servidor
const PRAZO = 1_500;

const esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); });

/** Lê direto da trilha, o que funciona mesmo com a aba escondida atrás de um jogo. */
async function quadroDaTrilha(trilha) {
  const copia = trilha.clone();
  const leitor = new MediaStreamTrackProcessor({ track: copia }).readable.getReader();
  try {
    const { value } = await Promise.race([leitor.read(), esperar(PRAZO).then(() => ({}))]);
    return value ?? null;
  } finally {
    copia.stop();
    leitor.cancel().catch(() => {});
  }
}

async function quadroDeVideo(trilha) {
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = new MediaStream([trilha]);
  await Promise.race([video.play(), esperar(PRAZO)]);
  return video.videoWidth ? video : null;
}

const paraTexto = (blob) => new Promise((resolver, rejeitar) => {
  const leitor = new FileReader();
  leitor.onload = () => resolver(leitor.result);
  leitor.onerror = () => rejeitar(leitor.error);
  leitor.readAsDataURL(blob);
});

/** Devolve a imagem como endereço data:, ou null se a tela não entregou nenhum quadro a tempo. */
export async function tirarMiniatura(trilha) {
  const quadro = await ('MediaStreamTrackProcessor' in window ? quadroDaTrilha : quadroDeVideo)(trilha);
  if (!quadro) return null;
  const largura = quadro.displayWidth ?? quadro.videoWidth;
  const altura = quadro.displayHeight ?? quadro.videoHeight;
  const tela = document.createElement('canvas');
  tela.width = LARGURA;
  tela.height = Math.max(1, Math.round((LARGURA * altura) / largura));
  tela.getContext('2d').drawImage(quadro, 0, 0, tela.width, tela.height);
  quadro.close?.();
  if (quadro instanceof HTMLVideoElement) quadro.srcObject = null;

  for (const qualidade of [0.7, 0.45, 0.2]) {
    const blob = await new Promise((resolver) => { tela.toBlob(resolver, 'image/jpeg', qualidade); });
    if (blob && blob.size <= MAX_BYTES) return paraTexto(blob);
  }
  return null;
}
