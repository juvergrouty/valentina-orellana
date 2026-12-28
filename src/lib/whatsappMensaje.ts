// Un solo mensaje de WhatsApp con lo que Valentina marque (28 dic 2026): recordatorio, link de pago, pasos a
// seguir, consentimiento y boleta. Puro (lo usan el servidor, el navegador y las pruebas).

export type ClaveWa = 'recordatorio' | 'pago' | 'pasos' | 'consentimiento' | 'boleta';
export const ORDEN_WA: ClaveWa[] = ['recordatorio', 'pago', 'pasos', 'consentimiento', 'boleta'];

export type OpcionWa = {
  clave: ClaveWa;
  etiqueta: string;
  /** Por qué todavía no se puede mandar. Sin motivo = disponible. */
  motivo?: string;
  /** Lo que dice esa parte del mensaje. */
  texto?: string;
  /** La misma parte cuando el recordatorio va en el mensaje (la fecha y el lugar ya están dichos). */
  conRecordatorio?: string;
  /** Solo boleta: la misma parte con link, si el PDF no se puede adjuntar. */
  conLink?: string;
  folio?: number;
};

/** Une lo marcado en un mensaje: un saludo, cada cosa con su título si van varias, y un cierre para responder. */
export function unirMensaje(nombre: string, opciones: OpcionWa[], marcadas: ClaveWa[], o: { boletaConLink?: boolean } = {}): string {
  const van = ORDEN_WA.map((c) => opciones.find((x) => x.clave === c))
    .filter((x): x is OpcionWa => !!x && !x.motivo && !!x.texto && marcadas.includes(x.clave));
  if (!van.length) return '';
  const recuerda = van.some((x) => x.clave === 'recordatorio');
  const partes = van.map((x) => {
    const texto = x.clave === 'boleta' && o.boletaConLink ? x.conLink ?? x.texto! : recuerda ? x.conRecordatorio ?? x.texto! : x.texto!;
    return van.length > 1 && x.clave !== 'recordatorio' ? `*${x.etiqueta}*\n${texto}` : texto;
  });
  const cierre = recuerda ? '¿Me confirmas que nos vemos?'
    : van.some((x) => x.clave === 'pago' || x.clave === 'consentimiento') ? '¿Me avisas cuando esté listo?'
    : 'Cualquier duda, me escribes.';
  return [nombre ? `Hola ${nombre}:` : 'Hola:', ...partes, cierre].join('\n\n');
}
