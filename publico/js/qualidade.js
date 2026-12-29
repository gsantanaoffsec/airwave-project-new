// Opções de qualidade e quanto cada uma pede de internet. Funções puras, testadas fora do navegador.

/** Taxa máxima de vídeo por espectador, em kbps, por altura e quadros por segundo. */
const KBPS = {
  720: { 15: 1_500, 30: 3_000, 60: 4_500 },
  1080: { 15: 3_000, 30: 5_000, 60: 8_000 },
  1440: { 15: 5_000, 30: 8_000, 60: 12_000 },
  2160: { 15: 8_000, 30: 14_000, 60: 20_000 },
};

export const PREFERENCIA_INICIAL = { altura: 1080, fps: 30, prioridade: 'fluidez', som: 'fonte' };

/** `altura` 0 é a resolução original; `alturaReal` é a da tela capturada, quando já se sabe. */
export function kbpsMaximo({ altura, fps }, alturaReal = 0) {
  const referencia = altura && alturaReal ? Math.min(altura, alturaReal) : altura || alturaReal || 2160;
  const linha = [720, 1080, 1440].find((limite) => referencia <= limite) ?? 2160;
  return KBPS[linha][fps];
}

export function limitesDeVideo({ altura, fps }) {
  const maxima = altura || 2160; // acima de 4K as placas de vídeo não codificam H.264
  return {
    width: { max: Math.round((maxima * 16) / 9) },
    height: { max: maxima },
    frameRate: { ideal: fps, max: fps },
  };
}

export function rotuloDeQualidade({ altura, fps }) {
  return `${altura ? `${altura}p` : 'Original'} ${fps} fps`;
}

const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
export const emMbps = (kbps) => `${numero.format(kbps / 1000)} Mbps`;

/** Colunas e largura que deixam `total` quadros 16:9 o maior possível dentro do espaço. */
export function melhorGrade(total, largura, altura, vao = 12) {
  let melhor = { colunas: 1, largura: 0 };
  for (let colunas = 1; colunas <= total; colunas++) {
    const linhas = Math.ceil(total / colunas);
    const porLargura = (largura - vao * (colunas - 1)) / colunas;
    const porAltura = (((altura - vao * (linhas - 1)) / linhas) * 16) / 9;
    const cabe = Math.floor(Math.min(porLargura, porAltura));
    if (cabe > melhor.largura) melhor = { colunas, largura: cabe };
  }
  return melhor;
}

const LARGURA_NA_FAIXA = 176;

/** Largura de cada quadro na grade ou com um em destaque e os outros numa faixa embaixo dele. */
export function larguras(total, largura, altura, vao = 12) {
  const naGrade = melhorGrade(total, largura, altura, vao).largura;
  if (total < 2) return { naGrade, emDestaque: 0, naFaixa: 0, podeDestacar: false };
  const naFaixa = Math.min(LARGURA_NA_FAIXA, Math.floor((largura - vao * (total - 2)) / (total - 1)));
  const emDestaque = melhorGrade(1, largura, altura - (naFaixa * 9) / 16 - vao).largura;
  // Num palco baixo, como o do celular deitado, a faixa tira tanto espaço que a imagem em destaque ficaria menor.
  return { naGrade, emDestaque, naFaixa, podeDestacar: emDestaque > naGrade };
}
