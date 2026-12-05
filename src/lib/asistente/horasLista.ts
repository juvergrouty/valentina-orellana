// Primer mensaje con 3 horas reales en una lista de WhatsApp (5 dic 2026, pedido de Vale).
//
// Motor «horas» del asistente: SIN inteligencia artificial y sin conversar. A quien escribe por
// primera vez desde un anuncio o el sitio le manda:
//   1. un saludo corto con lo práctico (duración, modalidades, valores, no Fonasa, boleta Isapre);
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
import { DATOS } from './textos';
import type { Candidata, Referral } from './reglas';
import type { OpcionHora } from './textos';

export const SITIO_CORTO = 'valentinaorellana.cl';
export const ID_OTRAS = 'otras';
export const TITULO_OTRAS = 'Ver otras horas';

const sinTildes = (s: string | null | undefined) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** ¿Busca terapia de pareja? Por el mensaje precargado del anuncio, lo que escribió o el titular del anuncio. */
export function tipoDesde(textos: (string | null)[], referral?: Referral | null): 'individual' | 'pareja' {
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
const clp = (n: number) => '$' + Math.round(n).toLocaleString('es-CL').replace(/,/g, '.');

/** Saludo corto (texto). Termina invitando a elegir de la lista que llega justo después. */
export function textoSaludoHoras(nombre: string, tipo: 'individual' | 'pareja'): string {
  const hola = nombre ? `¡Hola, ${nombre}! Qué bueno que me escribes.` : '¡Hola! Qué bueno que me escribes.';
  const precio = tipo === 'pareja' ? `La sesión de pareja cuesta ${clp(DATOS.precioPareja)}` : `La sesión cuesta ${clp(DATOS.precioIndividual)}`;
  return [
    hola,
    `Las sesiones duran ${DATOS.duracionMin} minutos, presenciales en Las Condes (al lado de la Clínica Las Condes) u online. ${precio}. Es atención particular (no Fonasa) y con tu boleta puedes pedir el reembolso en tu Isapre.`,
    'Te dejo mis próximas horas libres aquí abajo 👇',
  ].join('\n\n');
}

/** Mensaje interactivo de lista (formato de la API de WhatsApp Cloud). */
export function listaHoras(opciones: OpcionHora[], o: { intro?: string } = {}) {
  return {
    type: 'list',
    body: { text: (o.intro ?? 'Toca «Ver horas» y elige la que te acomode. ¿Cuál te sirve?').slice(0, 1024) },
    footer: { text: 'La hora queda tuya al pagar' },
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
  return [
    `Perfecto. Aquí reservas y pagas tu hora del ${etiquetaHora(op.fecha, op.hora)}, ${op.modalidad === 'online' ? 'online' : 'presencial en Las Condes'}:`,
    `${SITIO_CORTO}/r/${codigoHora(h)}`,
    'La hora queda tuya al pagar. ¿Te queda alguna duda?',
  ].join('\n\n');
}

/** «Ver otras horas»: la agenda completa del tipo de sesión, medida como WhatsApp. */
export function textoOtrasHoras(tipo: 'individual' | 'pareja'): string {
  const url = `${SITIO_CORTO}/agenda?grupo=${tipo}&utm_source=whatsapp&utm_medium=lista&utm_campaign=otras-horas`;
  return `Aquí están todas mis horas disponibles, puedes elegir y reservar directo:\n\n${url}\n\n¿O prefieres decirme qué día te acomoda y te busco yo?`;
}

export const TEXTO_HORA_TOMADA = 'Esa hora se acaba de tomar. Te dejo las más cercanas que siguen libres 👇';
export const TEXTO_SIN_HORAS = 'Ahora mismo no veo horas libres en los próximos días. Cuéntame qué días te acomodan y te escribo yo. ¿Te parece?';
