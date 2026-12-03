// Text rules for products created in Hybrid: uppercase, no accents, and only characters its fields accept.
// Description and reference keep letters, Ñ, digits, spaces and common hardware punctuation (6", 1/2, 4-32MM).
// Codes keep the same characters the invoice materializer accepts: letters, digits, dot, slash and dash.
const NO_PERMITIDO_TEXTO = /[^A-Z0-9Ñ .,\-/"'()#+%&*:]/g;
const NO_PERMITIDO_CODIGO = /[^A-Z0-9./-]/g;

function mayusculasSinAcentos(valor: string): string {
  return valor
    .toUpperCase()
    .normalize('NFD')
    .replace(/Ñ/g, 'Ñ')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Description or reference text. While typing (`final` false) spaces are kept as typed so words can be
 * entered; the final form also collapses repeated spaces and trims.
 */
export function textoHybrid(valor: string, final = false): string {
  const limpio = mayusculasSinAcentos(valor).replace(NO_PERMITIDO_TEXTO, '');
  return final ? limpio.replace(/ {2,}/g, ' ').trim() : limpio;
}

export function codigoHybrid(valor: string): string {
  return mayusculasSinAcentos(valor).replace(NO_PERMITIDO_CODIGO, '');
}
