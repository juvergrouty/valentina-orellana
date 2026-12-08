// Primer mensaje con 3 horas reales en una lista de WhatsApp (5 dic 2026, pedido de Vale).
//
// Motor «horas» del asistente: SIN inteligencia artificial y sin conversar. A quien escribe por
// primera vez desde un anuncio o el sitio le manda:
//   1. la respuesta a la pregunta de un toque que tocó en el saludo del anuncio (textos de Vale);
//   2. una lista interactiva con 3 horas reales de la agenda (cada una con su modalidad real) y
//      «Ver otras horas».
// Al tocar una hora, se revisa de nuevo que siga libre y se manda el link corto de ESA hora
// (/r/<código>, src/lib/linkHora.ts), que abre la agenda en «Tus datos» para pagar y reservar.
// Cualquier otra cosa que escriba la persona la sigue Vale desde su teléfono.
//
// Por qué una lista y no botones: WhatsApp admite como máximo 3 botones de respuesta, y se
// necesitan 3 horas + «Ver otras horas». La lista admite hasta 10 filas (título de 24
// caracteres, descripción de 72, botón de 20, pie de 60). Auditado en ChatGPT el 5 dic.
// PURO (sin base ni red): probado en horasLista.test.ts.
import { codigoHora, etiquetaHora, type HoraLink } from '../linkHora';
import type { Candidata, Referral } from './reglas';
import type { OpcionHora } from './textos';

export const SITIO_CORTO = 'valentinaorellana.cl';
export const ID_OTRAS = 'otras';
export const TITULO_OTRAS = 'Ver otras horas';

const sinTildes = (s: string | null | undefined) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** ¿Busca terapia de pareja? Por el mensaje precargado del anuncio, lo que escribió o el titular del anuncio. */
export function tipoDesde(textos: (string | null)[], referral?: Referral | null): 'individual' | 'pareja' {
  const p = preguntaDe(textos);
  if (p) return p.startsWith('b') ? 'pareja' : 'individual';
  const t = sinTildes([...textos, referral?.headline, referral?.body].join(' '));
  return /\bpareja\b|\bmi (pololo|polola|esposo|esposa|marido|senora)\b|\bsomos (dos|una pareja)\b/.test(t) ? 'pareja' : 'individual';
}

/**
 * Elige hasta 3 horas: la presencial más próxima (atiende presencial en las mañanas) y las online
 * más próximas (en las tardes), en días distintos cuando se puede, ordenadas por fecha.
 * Si no hay de una modalidad, completa con la otra.
 */
export function elegirTresHoras(c: Candidata[], tipo: 'individual' | 'pareja', max = 3): OpcionHora[] {
  const orden = [...c].sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  const elegidas: Candidata[] = [];
  const tomar = (x: Candidata | undefined) => { if (x && elegidas.length < max && !elegidas.includes(x)) elegidas.push(x); };
  const dias = () => new Set(elegidas.map((x) => x.fecha));
  tomar(orden.find((x) => x.modalidad === 'presencial'));
  for (const x of orden) if (x.modalidad === 'online' && !dias().has(x.fecha) && elegidas.filter((e) => e.modalidad === 'online').length < 2) tomar(x);
  for (const x of orden) if (!dias().has(x.fecha)) tomar(x);
  for (const x of orden) tomar(x);
  elegidas.sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  return elegidas.map((x, i) => ({ n: i + 1, ...x, tipo, texto: `${etiquetaHora(x.fecha, x.hora)} (${x.modalidad})` }));
}

const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** Título de la fila (máx. 24): «Mié 9 dic · 9:00». */
export function tituloFila(o: Pick<OpcionHora, 'fecha' | 'hora'>): string {
  const [y, m, d] = o.fecha.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const [hh, mm] = o.hora.split(':');
  return `${DIAS_CORTOS[dow]} ${d} ${MESES[m - 1]} · ${Number(hh)}:${mm}`;
}

const lugar = (m: 'presencial' | 'online') => (m === 'online' ? 'Online por videollamada' : 'Presencial en Las Condes');

// ── Respuesta a la pregunta de un toque del anuncio (5 dic 2026, textos aprobados por Vale) ──
// Meta manda el saludo de bienvenida con 3 preguntas de un toque; la persona toca una y llega como
// texto. El bot NO saluda de nuevo: responde esa pregunta y manda la lista con 3 horas reales.
// Si el texto no es ninguna de las preguntas (escribió «Hola» o llegó desde el sitio), va la de la
// primera sesión, con saludo. Textos exactos de Meta: hilo «Respuestas WhatsApp» del proyecto.
export const PREGUNTAS = {
  a1: '¿Cómo es la primera sesión y qué horas tienes?',
  a2: '¿Atiendes online o presencial?',
  a3: '¿Puedo reembolsar en mi Isapre?',
  b1: '¿Cómo es la primera sesión de pareja y qué horas tienes?',
  b2: '¿Tenemos que ir los dos a la primera sesión?',
  b3: '¿Podemos reembolsar en la Isapre?',
} as const;
export type ClavePregunta = keyof typeof PREGUNTAS;

const limpio = (s: string | null | undefined) => sinTildes(s).replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();

/** Cuál de las preguntas de un toque llegó (comparación sin tildes, signos ni mayúsculas). */
export function preguntaDe(textos: (string | null)[]): ClavePregunta | null {
  for (const t of textos) {
    const x = limpio(t);
    for (const [k, v] of Object.entries(PREGUNTAS)) if (x === limpio(v)) return k as ClavePregunta;
  }
  return null;
}

const PRIMERA_INDIVIDUAL = [
  'Te cuento cómo funciona la primera sesión:',
  '• Dura 50 minutos, presencial en Las Condes (al lado de la Clínica Las Condes) u online.\n• Te cuento de qué se trata y las condiciones para que la terapia funcione.\n• Me cuentas lo que te está pasando.\n• Te hago preguntas para clarificar mis dudas.\n• Definimos cómo vamos a trabajar y cada cuánto nos vemos.',
  'Recuerda que con tu boleta puedes reembolsar el servicio en tu Isapre sin tope. Si tienes dudas, pregúntame.',
];
const PRIMERA_PAREJA = [
  'Les cuento cómo funciona la primera sesión:',
  '• Dura 50 minutos, presencial en Las Condes (al lado de la Clínica Las Condes) u online.\n• Les cuento de qué se trata y las condiciones para que la terapia funcione.\n• Me cuentan lo que les está pasando.\n• Les hago preguntas para clarificar mis dudas.\n• Definimos cómo vamos a trabajar y cada cuánto nos vemos.',
  'Recuerden que con su boleta pueden reembolsar el servicio en su Isapre sin tope. Si tienen dudas, pregúntenme.',
];

/**
 * Texto que va antes de la lista de horas. `pregunta` null = no tocó ninguna pregunta: primera
 * sesión con saludo. Siempre termina presentando las horas (la pregunta para elegir va en la lista).
 */
export function textoRespuesta(pregunta: ClavePregunta | null, tipo: 'individual' | 'pareja'): string {
  const pareja = tipo === 'pareja';
  switch (pregunta) {
    case 'a2':
      return 'Atiendo online y presencial, al lado de la Clínica Las Condes. Estas son las horas que tengo:';
    case 'a3':
      return 'Sí, con tu boleta puedes reembolsar en tu Isapre sin tope. No trabajo con Fonasa directamente, pero si tienes seguro complementario también puedes reembolsar ahí. Estas son las horas que tengo:';
    case 'b2':
      return 'Sí, es necesario que vengan ambos. En formato online se pueden conectar desde computadores separados si no están en el mismo lugar. Estas son las horas que tengo:';
    case 'b3':
      return 'Sí, con su boleta pueden reembolsar en su Isapre sin tope. No trabajo con Fonasa directamente, pero si tienen seguro complementario también pueden reembolsar ahí. Estas son las horas que tengo:';
    case 'a1':
    case 'b1':
      return [...(pareja ? PRIMERA_PAREJA : PRIMERA_INDIVIDUAL), 'Tengo estas 3 horas:'].join('\n\n');
    default:
      return [pareja ? '¡Hola! Qué bueno que me escriben.' : '¡Hola! Qué bueno que me escribes.', ...(pareja ? PRIMERA_PAREJA : PRIMERA_INDIVIDUAL), 'Tengo estas 3 horas:'].join('\n\n');
  }
}

/** Mensaje interactivo de lista (formato de la API de WhatsApp Cloud). */
export function listaHoras(opciones: OpcionHora[], o: { intro?: string } = {}) {
  const pareja = opciones[0]?.tipo === 'pareja';
  const elegir = pareja ? 'Toquen «Ver horas» y elijan la que les acomode. ¿Cuál les sirve?' : 'Toca «Ver horas» y elige la que te acomode. ¿Cuál te sirve?';
  return {
    type: 'list',
    body: { text: (o.intro ? `${o.intro}\n\n${elegir}` : elegir).slice(0, 1024) },
    footer: { text: 'La hora queda reservada al pagar' },
    action: {
      button: 'Ver horas',
      sections: [{
        title: 'Horas disponibles',
        rows: [
          ...opciones.map((op) => ({ id: `h${op.n}`, title: tituloFila(op).slice(0, 24), description: `${lugar(op.modalidad)} · ${op.tipo === 'pareja' ? 'pareja' : 'individual'}`.slice(0, 72) })),
          { id: ID_OTRAS, title: TITULO_OTRAS, description: 'Te mando mi agenda completa' },
        ],
      }],
    },
  };
}

export type Eleccion = { tipo: 'hora'; opcion: OpcionHora } | { tipo: 'otras' } | null;

/**
 * Qué eligió en la lista. La respuesta de la lista llega con el título de la fila (es lo que se
 * guarda como texto), así que se compara con los títulos ofrecidos. Texto libre = null (lo sigue Vale).
 */
export function leerEleccion(textos: (string | null)[], opciones: OpcionHora[] | null): Eleccion {
  for (const t of textos.map((x) => String(x ?? '').trim()).reverse()) {
    if (t === TITULO_OTRAS) return { tipo: 'otras' };
    const op = (opciones ?? []).find((o) => tituloFila(o) === t);
    if (op) return { tipo: 'hora', opcion: op };
  }
  return null;
}

/** Link corto de la hora elegida, con su texto. Termina con una pregunta (regla de Vale, 5 dic). */
export function textoLinkElegida(op: OpcionHora): string {
  const h: HoraLink = { tipo: op.tipo, modalidad: op.modalidad, fecha: op.fecha, hora: op.hora };
  const pareja = op.tipo === 'pareja';
  return [
    `Perfecto. Aquí ${pareja ? 'reservan y pagan su' : 'reservas y pagas tu'} hora del ${etiquetaHora(op.fecha, op.hora)}, ${op.modalidad === 'online' ? 'online' : 'presencial en Las Condes'}:`,
    `${SITIO_CORTO}/r/${codigoHora(h)}`,
    `La hora queda reservada al pagar. ¿${pareja ? 'Les queda' : 'Te queda'} alguna duda?`,
  ].join('\n\n');
}

/** «Ver otras horas»: la agenda completa del tipo de sesión, medida como WhatsApp. */
export function textoOtrasHoras(tipo: 'individual' | 'pareja'): string {
  const url = `${SITIO_CORTO}/agenda?grupo=${tipo}&utm_source=whatsapp&utm_medium=lista&utm_campaign=otras-horas`;
  return tipo === 'pareja'
    ? `Aquí están todas mis horas disponibles, pueden elegir y reservar directo:\n\n${url}\n\n¿O prefieren decirme qué día les acomoda y les busco yo?`
    : `Aquí están todas mis horas disponibles, puedes elegir y reservar directo:\n\n${url}\n\n¿O prefieres decirme qué día te acomoda y te busco yo?`;
}

export const TEXTO_HORA_TOMADA = 'Esa hora se acaba de tomar. Te dejo las más cercanas que siguen libres 👇';
export const TEXTO_SIN_HORAS = 'Ahora mismo no veo horas libres en los próximos días. ¿Qué días te acomodan? Con eso te escribo yo.';
