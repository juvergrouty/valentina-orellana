// Historial de decisiones por contacto (7 dic 2026, pedido por Vale): en el Embudo, cada consulta
// muestra las últimas decisiones de su chat, para saber en qué quedó sin abrir WhatsApp.
// Parte PURA (probada en decisiones.test.ts). La base guarda en contacto_decisiones (migración 0031).
//
// Privacidad (Ley 21.719 y ética clínica): se guardan SOLO decisiones administrativas con frases
// fijas («Le diste el precio», «Busca Fonasa», «Eligió el martes 9 dic, 8:00»). Nunca el texto del
// mensaje ni lo que la persona contó. La nota manual del panel tiene tope de 200 caracteres y avisa
// que no se escriba nada clínico.
import { leerCodigoHora, etiquetaHora } from './linkHora';

export const TIPOS_DECISION = [
  'horas_ofrecidas', 'link_enviado', 'agenda_enviada', 'precio', 'eligio_hora', 'pidio_otras',
  'dijo', 'descartada', 'retomar', 'no_escribir', 'reactivada', 'respondio', 'pasa_a_vale', 'seguimiento', 'nota',
] as const;
export type TipoDecision = typeof TIPOS_DECISION[number];
export type AutorDecision = 'vale' | 'persona' | 'asistente' | 'claude' | 'sistema';
export type Decision = { tipo: TipoDecision; detalle: string };
export type DecisionGuardada = Decision & { autor: AutorDecision; creado_at: string };

/** Botones rápidos del panel. La «Otra decisión» pide el texto. */
export const OPCIONES_RAPIDAS: { clave: string; tipo: TipoDecision; texto: string }[] = [
  { clave: 'ofreci', tipo: 'horas_ofrecidas', texto: 'Le ofrecí horas' },
  { clave: 'eligio', tipo: 'eligio_hora', texto: 'Eligió hora' },
  { clave: 'caro', tipo: 'descartada', texto: 'Le parece caro' },
  { clave: 'fonasa', tipo: 'descartada', texto: 'Busca Fonasa' },
  { clave: 'por_ahora_no', tipo: 'descartada', texto: 'Dijo que por ahora no' },
  { clave: 'retomar', tipo: 'retomar', texto: 'Quiere retomar más adelante' },
  { clave: 'otra', tipo: 'nota', texto: 'Otra decisión' },
];

export const MAX_DETALLE = 200;

/** Limpia una nota: una línea, sin teléfonos ni correos, con tope. Devuelve '' si no queda nada. */
export function limpiarDetalle(texto: string | null | undefined): string {
  return String(texto ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[correo]')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '[teléfono]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DETALLE);
}

const sinTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const RE_LINK_HORA = /valentinaorellana\.cl\/r\/([a-z0-9-]+)/gi;

function horaLegible(codigo: string, hoy: string): string | null {
  const h = leerCodigoHora(codigo, hoy);
  return h ? `${etiquetaHora(h.fecha, h.hora)} ${h.modalidad}` : null;
}

/**
 * Decisiones que se leen de un mensaje de WhatsApp (en memoria; el texto no se guarda).
 *  - deVale = true: lo que Vale escribió desde la app (horas, link, agenda, precio).
 *  - deVale = false: lo que escribió la consulta (solo Fonasa, precio caro, «por ahora no»).
 */
export function decisionesDeMensaje(texto: string | null | undefined, deVale: boolean, hoy: string): Decision[] {
  const t = String(texto ?? '');
  if (!t.trim()) return [];
  const out: Decision[] = [];
  if (deVale) {
    const codigos = [...new Set([...t.matchAll(RE_LINK_HORA)].map((m) => m[1].toLowerCase()))];
    const horas = codigos.map((c) => horaLegible(c, hoy)).filter((x): x is string => !!x);
    if (horas.length === 1) out.push({ tipo: 'link_enviado', detalle: `Le mandaste el link para reservar: ${horas[0]}` });
    else if (horas.length > 1) out.push({ tipo: 'horas_ofrecidas', detalle: `Le ofreciste ${horas.length} horas: ${horas.join('; ')}` });
    else if (/valentinaorellana\.cl\/agenda/i.test(t)) out.push({ tipo: 'agenda_enviada', detalle: 'Le mandaste el link de tu agenda' });
    if (/\$\s?(65|75)\.000/.test(t)) out.push({ tipo: 'precio', detalle: 'Le diste el precio' });
  } else {
    const s = sinTildes(t);
    if (/\bfonasa\b/.test(s)) out.push({ tipo: 'dijo', detalle: 'Preguntó por Fonasa' });
    if (/\b(muy caro|es caro|un poco caro|bastante caro|caro para mi|no me alcanza|fuera de mi presupuesto)\b/.test(s)) out.push({ tipo: 'dijo', detalle: 'Dijo que le parece caro' });
    if (/\b(por ahora no|mas adelante|lo voy a pensar|lo pienso|ahora no puedo)\b/.test(s)) out.push({ tipo: 'dijo', detalle: 'Dijo que por ahora no o que lo pensará' });
  }
  return out.map((d) => ({ ...d, detalle: limpiarDetalle(d.detalle) }));
}

/** ¿Ya está la misma decisión en las últimas 24 horas? (para no repetirla en el historial). */
export function esRepetida(d: Decision, previas: DecisionGuardada[], ahoraMs: number): boolean {
  return previas.some((p) => p.tipo === d.tipo && p.detalle === d.detalle && ahoraMs - Date.parse(p.creado_at) < 24 * 3600e3);
}

const NOMBRE_PASO_SEGUIMIENTO: Record<string, string> = {
  '1A': 'Seguimiento automático 1 (3 días después)',
  '1B': 'Seguimiento automático 2 (7 días después)',
};

/** Historial para mostrar: decisiones guardadas + seguimientos automáticos enviados, del más nuevo al más viejo. */
export function historialContacto(
  decisiones: DecisionGuardada[],
  envios: { paso: string; estado: string; enviado_at: string | null }[],
  max = 6,
): DecisionGuardada[] {
  const deEnvios: DecisionGuardada[] = envios
    .filter((e) => e.estado === 'enviado' && e.enviado_at && NOMBRE_PASO_SEGUIMIENTO[e.paso])
    .map((e) => ({ tipo: 'seguimiento', detalle: NOMBRE_PASO_SEGUIMIENTO[e.paso], autor: 'sistema', creado_at: e.enviado_at! }));
  return [...decisiones, ...deEnvios]
    .sort((a, b) => Date.parse(b.creado_at) - Date.parse(a.creado_at))
    .slice(0, max);
}

export const NOMBRE_AUTOR: Record<AutorDecision, string> = {
  vale: 'Tú', persona: 'Consulta', asistente: 'Asistente', claude: 'Claude', sistema: 'Automático',
};
