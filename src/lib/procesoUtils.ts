// Ayudas puras del "Proceso con plan claro" (12 sesiones pagadas al inicio):
// sin base de datos ni variables de entorno, para probarlas solas. Lo que toca
// Supabase, Flow o correos está en src/lib/proceso.ts.

export const PROCESO_ESTADOS = ['pending_payment', 'paid', 'finished', 'cancelled', 'expired'] as const;
export type ProcesoEstado = typeof PROCESO_ESTADOS[number];

export const ESTADO_PROCESO_LABEL: Record<ProcesoEstado, string> = {
  pending_payment: 'Esperando pago',
  paid:            'En curso',
  finished:        'Terminado',
  cancelled:       'Dejó el proceso / cancelado',
  expired:         'Vencido (no pagó)',
};

export const PROCESO_SESIONES = 12;
/** Sesiones en que se entrega el certificado de atención (fin de cada etapa). */
export const HITOS_CERTIFICADO = [4, 8, 12] as const;
export const PROCESO_PRECIO_DEFECTO = 1_300_000;              // con tarjeta: al contado o hasta 6 cuotas sin interés
export const PROCESO_PRECIO_TRANSFERENCIA_DEFECTO = 1_200_000;
export const PROCESO_CUOTAS = 6;
export const PROCESO_CUPOS_DEFECTO = 2;
/** Versión de las condiciones que la persona acepta antes de pagar. Cambiarla
 *  cada vez que cambie el texto de las condiciones en /proceso. */
export const TERMINOS_VERSION = '2026-12-07';
/** Glosa de la boleta única (validada el 7 dic 2026; ver memoria del proyecto). */
export const GLOSA_BOLETA = 'Programa de 12 sesiones de psicoterapia individual';

// Un pago pendiente con tarjeta guarda el cupo 30 minutos (igual que reservas
// y vitrina); una transferencia, 48 horas (hay que hacerla y confirmarla a mano).
export const PROCESO_EXPIRA_MS = 30 * 60 * 1000;
export const PROCESO_EXPIRA_TRANSFERENCIA_MS = 48 * 60 * 60 * 1000;

export function plazoPendiente(metodo: string | null | undefined): number {
  return metodo === 'transferencia' ? PROCESO_EXPIRA_TRANSFERENCIA_MS : PROCESO_EXPIRA_MS;
}

/** ¿Ocupa uno de los cupos? En curso, o esperando pago dentro de su plazo.
 *  Terminado, cancelado y vencido liberan el cupo. */
export function ocupaCupoProceso(i: { status: string; created_at: string; metodo?: string | null }, ahora = Date.now()): boolean {
  if (i.status === 'paid') return true;
  if (i.status === 'pending_payment') return ahora - new Date(i.created_at).getTime() < plazoPendiente(i.metodo);
  return false;
}

/** Valor de cada cuota con tarjeta (redondeado hacia arriba al peso). */
export function valorCuota(precio: number, cuotas = PROCESO_CUOTAS): number {
  return Math.ceil(precio / cuotas);
}

export function cuposLibres(cupos: number, ocupados: number): number {
  return Math.max(0, cupos - ocupados);
}

/** Lee un número entero positivo de un setting de texto, con valor por defecto. */
export function enteroSetting(v: string | null | undefined, defecto: number, min = 1, max = 100_000_000): number {
  const n = Number(String(v ?? '').replace(/[.\s$]/g, ''));
  return Number.isInteger(n) && n >= min && n <= max ? n : defecto;
}

// ── Orden de Flow: "PC-<id>" (reservas usan el id solo; la vitrina "VT-") ────
export const PREFIJO_ORDEN_PROCESO = 'PC-';
export function ordenFlowProceso(id: string): string {
  return `${PREFIJO_ORDEN_PROCESO}${id}`;
}
export function idDesdeOrdenProceso(orden: string | null | undefined): string | null {
  const m = /^PC-([0-9a-f-]{36})$/i.exec(String(orden ?? ''));
  return m ? m[1].toLowerCase() : null;
}

// ── Sesiones y certificados ──────────────────────────────────────────────────
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

export function fechaValida(f: string): boolean {
  if (!FECHA_RE.test(f)) return false;
  const [y, m, d] = f.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Normaliza la lista guardada: solo fechas válidas, sin repetir, ordenadas, máx. 12. */
export function normalizarSesiones(raw: unknown): string[] {
  const lista = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && fechaValida(x)) : [];
  return [...new Set(lista)].sort().slice(0, PROCESO_SESIONES);
}

/** Agrega una fecha (sesión realizada o inasistencia). `otras` es la otra
 *  lista: entre las dos no pueden pasar de 12 ni repetir fecha. Nunca futuras. */
export function agregarSesion(actuales: unknown, fecha: string, hoy: string, otras: unknown = []): { ok: true; sesiones: string[] } | { ok: false; error: string } {
  const lista = normalizarSesiones(actuales);
  const otra = normalizarSesiones(otras);
  if (!fechaValida(fecha)) return { ok: false, error: 'Fecha inválida.' };
  if (fecha > hoy) return { ok: false, error: 'Solo se anotan fechas que ya pasaron (la fecha es futura).' };
  if (lista.includes(fecha) || otra.includes(fecha)) return { ok: false, error: 'Esa fecha ya está anotada.' };
  if (lista.length + otra.length >= PROCESO_SESIONES) return { ok: false, error: 'Ya están las 12 sesiones del proceso anotadas (realizadas más inasistencias).' };
  return { ok: true, sesiones: [...lista, fecha].sort() };
}

/** Sesiones usadas del proceso: realizadas + inasistencias (máx. 12). */
export function sesionesUsadas(sesiones: unknown, faltas: unknown): number {
  return Math.min(PROCESO_SESIONES, normalizarSesiones(sesiones).length + normalizarSesiones(faltas).length);
}

export function quitarSesion(actuales: unknown, fecha: string): string[] {
  return normalizarSesiones(actuales).filter((f) => f !== fecha);
}

/** Certificados que ya corresponde entregar y aún no se marcan como entregados. */
export function certificadosPendientes(sesiones: unknown, certificados: unknown, faltas: unknown = []): number[] {
  const hechos = certificados && typeof certificados === 'object' ? certificados as Record<string, unknown> : {};
  return HITOS_CERTIFICADO.filter((h) => certificadoListo(sesiones, faltas, h) && !hechos[String(h)]);
}

/** ¿Ya se puede emitir el certificado del hito? 4 y 8: con 4 u 8 sesiones
 *  REALIZADAS. El final (12): con 12 realizadas, o cuando el proceso ya usó
 *  sus 12 sesiones por inasistencias y hay al menos una realizada después de la 8. */
export function certificadoListo(sesiones: unknown, faltas: unknown, hito: number): boolean {
  const n = normalizarSesiones(sesiones).length;
  if (hito !== PROCESO_SESIONES) return n >= hito;
  return n >= PROCESO_SESIONES || (sesionesUsadas(sesiones, faltas) >= PROCESO_SESIONES && n > 8);
}

/** Etapa actual (1, 2 o 3) según sesiones realizadas; 3 al terminar. */
export function etapaActual(sesiones: unknown): 1 | 2 | 3 {
  const n = normalizarSesiones(sesiones).length;
  return n < 4 ? 1 : n < 8 ? 2 : 3;
}

/** Sesiones que cubre el certificado del hito (las primeras `hito` fechas). */
export function sesionesDelCertificado(sesiones: unknown, hito: number): string[] {
  return normalizarSesiones(sesiones).slice(0, hito);
}

/** "2027-01-10" → "10-01-2027" (como se escribe en la boleta y el certificado). */
export function fechaCL(f: string): string {
  return fechaValida(f) ? f.split('-').reverse().join('-') : f;
}

/** Condiciones que la persona acepta antes de pagar (versión TERMINOS_VERSION).
 *  Fuente única: se muestran en /proceso y van copiadas en el correo de
 *  confirmación (respaldo ante un contracargo). Si cambian, subir la versión. */
export function condicionesProceso(precioTarjeta: string, precioTransferencia: string): string[] {
  return [
    precioTarjeta === precioTransferencia
      ? `Valor: ${precioTarjeta}, por transferencia o con tarjeta a través de Flow (el mismo precio al contado o en hasta ${PROCESO_CUOTAS} cuotas sin interés con tarjeta de crédito).`
      : `Valor: ${precioTarjeta} con tarjeta a través de Flow, el mismo precio al contado o en hasta ${PROCESO_CUOTAS} cuotas sin interés con tarjeta de crédito. Si pagas por transferencia tienes un descuento: ${precioTransferencia}.`,
    `Si eliges transferencia, tu cupo queda reservado 48 horas; se confirma cuando recibo la transferencia.`,
    'Al pagar reservas tu horario semanal y mi tiempo por 12 semanas. Por eso el valor no se devuelve si decides dejar el proceso. Siempre puedes terminarlo cuando quieras: es tu derecho y lo conversamos.',
    'Si yo no puedo realizar una sesión, la reprogramamos sin costo y el plazo se extiende lo necesario.',
    'Las 12 sesiones se realizan en 12 semanas, una por semana, en tu horario fijo.',
    'Reagendar una sesión es excepcional y solo dentro de la misma semana, según mi disponibilidad. Si no puedes venir a la consulta, la sesión se hace online en tu mismo horario.',
    'Si no asistes a una sesión y no se pudo reagendar en esa semana, se descuenta de tus 12 sesiones. Una sesión a la que no asististe no aparece en el certificado de atención, porque el certificado solo acredita sesiones realizadas.',
    'La psicoterapia no garantiza un resultado: me comprometo con un trabajo serio, con método y con revisiones honestas de cómo vamos.',
    'El seguimiento por WhatsApp es en un día fijo de la semana, con un tiempo acotado de respuesta (10 a 15 minutos), para acompañar lo que estás practicando. No reemplaza las sesiones ni es un canal de urgencia: si estás en crisis, llama al *4141 (gratis, 24/7), al 131 o acude a un servicio de urgencia.',
    'Boleta: recibes una boleta de honorarios por el total el día del pago. Al cierre de cada etapa (sesiones 4, 8 y 12) te entrego un certificado de atención con la fecha de cada sesión realizada. El reembolso depende de tu Isapre o seguro (algunas piden orden médica): consulta tu plan antes de pagar.',
    'Usaré tus datos solo para gestionar tu proceso, tu boleta y tus certificados; nunca para publicidad. Lo que conversemos en sesión es confidencial.',
  ];
}

/** Datos para transferir que ya están en Configuración → Pagos (los mismos que
 *  ven los pacientes en /hora y /pagar). Vacío si falta el número de cuenta. */
export function datosTransferenciaDesdeSitio(tr: Record<string, string | null | undefined>): string {
  const v = (k: string) => String(tr[k] ?? '').trim();
  if (!v('transfer_account_number')) return '';
  return ([
    ['Titular', v('transfer_account_holder')],
    ['RUT', v('transfer_rut')],
    ['Banco', v('transfer_bank_name')],
    ['Tipo de cuenta', v('transfer_account_type')],
    ['N° de cuenta', v('transfer_account_number')],
    ['Correo', v('transfer_email')],
  ] as const).filter(([, x]) => x).map(([k, x]) => `${k}: ${x}`).join('\n');
}
