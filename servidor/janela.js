// Escreve na janela do programa sem parar o servidor.
//
// No console antigo do Windows, selecionar um texto na janela segura quem estiver escrevendo nela até a
// seleção acabar. O console.log escreve na linha principal do Node e pararia a sala inteira junto.
import { write } from 'node:fs';

const SAIDA = 1;
let anteriores = Promise.resolve();

export function contar(texto) {
  anteriores = anteriores.then(() => new Promise((pronto) => { write(SAIDA, `${texto}\n`, pronto); }));
}
