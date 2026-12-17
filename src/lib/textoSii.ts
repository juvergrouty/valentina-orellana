// Texto para el SII (17 dic 2026). El SII imprime mal las letras con tilde que
// llegan por API Gateway: «Sesión de terapia de pareja» salió en la boleta
// N° 323 como «SESIA N DE TERAPIA DE PAREJA». El SII igual pasa todo a
// mayúsculas, así que se manda sin tildes ni diéresis (ñ queda como n) y así
// sale legible. Solo se usa en el detalle que va al SII: la glosa guardada en
// el catálogo y los correos a la paciente siguen con sus tildes.
export function textoSii(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
