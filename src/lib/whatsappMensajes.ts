// Textos de los WhatsApp automáticos del sitio (12 dic 2026, pedido de Vale):
//  1. Link de pago apenas Vale agenda a alguien desde Agenda con «Enviar link de pago».
//  2. Recordatorio de la sesión el día anterior (24 h antes), a la misma hora que el correo.
// Meta exige que estos mensajes salgan como plantillas aprobadas (UTILITY). El texto de cada
// plantilla vive aquí, en un solo lugar: lo usa el panel para mandarla a revisión y el envío para
// armar las variables, así lo que aprobó Vale es exactamente lo que recibe el paciente.
// Puro (sin Supabase ni red): probado en whatsappMensajes.test.ts.

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** "jueves 17 de diciembre a las 18:00" (fecha YYYY-MM-DD y hora HH:MM de Chile, sin husos). */
export function fechaHoraEnPalabras(fecha: string, hora: string): string {
  const [y, m, d] = fecha.slice(0, 10).split('-').map(Number);
  const dia = DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${dia} ${d} de ${MESES[m - 1]} a las ${hora.slice(0, 5)}`;
}

/** "terapia individual online", "terapia de pareja presencial en Las Condes"… desde session_type. */
export function descripcionSesion(sessionType: string | null | undefined): string {
  const t = String(sessionType ?? '');
  const tipo = t.includes('pareja') ? 'terapia de pareja' : 'terapia individual';
  return t.includes('online') ? `${tipo} online` : `${tipo} presencial en Las Condes`;
}

/** Dónde es la sesión, para el recordatorio. */
export function lugarRecordatorio(sessionType: string | null | undefined, direccion: string | null | undefined): string {
  if (String(sessionType ?? '').includes('online')) return 'online por videollamada';
  const dir = String(direccion ?? '').trim();
  return dir ? `presencial en ${dir}` : 'presencial en Las Condes';
}

export const primerNombre = (nombre: string | null | undefined) => String(nombre ?? '').trim().split(/\s+/)[0] || 'hola';

// ── 1. Link de pago al agendar ─────────────────────────────────────────────
export const PLANTILLA_LINK_PAGO = {
  nombre: 'link_pago_reserva_v2',
  texto: 'Hola {{1}}, aquí está el link para pagar tu sesión del {{2}} ({{3}}). Valor: {{4}}. Tu hora queda confirmada apenas se registre el pago: {{5}} ¡Gracias! Ps. Valentina Orellana',
  ejemplo: ['Camila', 'jueves 17 de diciembre a las 18:00', 'terapia individual online', '$65.000', 'https://www.valentinaorellana.cl/pagar/ejemplo'],
};

export function variablesLinkPago(p: {
  nombre: string | null | undefined; fecha: string; hora: string; sessionType: string | null | undefined;
  valor: number; totalAPagar: number; link: string;
}): string[] {
  const clp = (n: number) => `$${n.toLocaleString('es-CL')}`;
  const valor = p.totalAPagar > p.valor ? `${clp(p.totalAPagar)} (incluye otras sesiones pendientes de pago)` : clp(p.valor);
  return [primerNombre(p.nombre), fechaHoraEnPalabras(p.fecha, p.hora), descripcionSesion(p.sessionType), valor, p.link];
}

// ── 2. Recordatorio 24 horas antes (o el día hábil anterior) ───────────────
// Sin "mañana": si el aviso sale el sábado para una sesión del lunes, el texto igual calza.
export const PLANTILLA_RECORDATORIO = {
  nombre: 'recordatorio_sesion_24h',
  texto: 'Hola {{1}}, te recuerdo tu sesión del {{2}}, {{3}}. Si necesitas cambiarla, respóndeme por aquí. Ps. Valentina Orellana',
  ejemplo: ['Camila', 'jueves 17 de diciembre a las 18:00', 'online por videollamada'],
};

export function variablesRecordatorio(p: {
  nombre: string | null | undefined; fecha: string; hora: string; sessionType: string | null | undefined; direccion: string | null | undefined;
}): string[] {
  return [primerNombre(p.nombre), fechaHoraEnPalabras(p.fecha, p.hora), lugarRecordatorio(p.sessionType, p.direccion)];
}

/** Lo que ve el paciente: la plantilla con sus variables puestas. */
export function textoFinal(plantilla: string, vars: string[]): string {
  return plantilla.replace(/\{\{(\d+)\}\}/g, (_, i) => vars[Number(i) - 1] ?? '');
}

const sumarDias = (iso: string, dias: number) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
};
const esDomingo = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
};

/**
 * Día en que sale el recordatorio (regla de Vale, 12 dic 2026): 24 horas antes, o sea el día
 * anterior a la sesión; si ese día es domingo o feriado, el día hábil anterior. El sábado es hábil.
 */
export function diaEnvioRecordatorio(sesionFecha: string, feriados: Set<string>): string {
  let dia = sumarDias(sesionFecha, -1);
  for (let i = 0; i < 10 && (esDomingo(dia) || feriados.has(dia)); i++) dia = sumarDias(dia, -1);
  return dia;
}

/**
 * ¿Toca mandar ahora el recordatorio? El día de envío, desde la hora de la sesión (acotada a
 * 8:00–21:00) hasta las 21:50 (margen por si la tarea automática falla un rato). Si se agendó
 * después de ese momento, no hay recordatorio (ya le llegó el link al agendar).
 */
export function tocaRecordatorio(p: { sesionFecha: string; sesionHora: string; hoy: string; ahoraMin: number; feriados: Set<string> }): boolean {
  if (diaEnvioRecordatorio(p.sesionFecha, p.feriados) !== p.hoy) return false;
  const [h, m] = p.sesionHora.slice(0, 5).split(':').map(Number);
  const objetivo = Math.min(Math.max((h || 0) * 60 + (m || 0), 8 * 60), 21 * 60);
  return p.ahoraMin >= objetivo && p.ahoraMin <= 21 * 60 + 50;
}
