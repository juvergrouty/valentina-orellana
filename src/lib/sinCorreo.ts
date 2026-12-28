// Pacientes que no usan correo (28 dic 2026, pedido de Vale: «necesito emitir su boleta y pasos a seguir y
// recordatorio, links de pago y etc por WhatsApp»).
//
// Todo el sitio une la reserva con la ficha por el CORREO. Para que un paciente sin correo tenga ficha,
// boleta, cobro y consentimiento como los demás, se le guarda un CORREO INTERNO único («sc-…@sin-correo.invalid»)
// que solo sirve de llave: el dominio .invalid no existe ni puede existir (RFC 2606), nunca se muestra y nunca
// se le escribe (email.ts, apigateway.ts, flow.ts y el calendario lo bloquean en su punto central).
// Al escribir su correo real en la ficha, sus sesiones lo siguen (pages/api/admin/patients.ts).
//
// Partes puras: sin base de datos, se prueban en sinCorreo.test.ts.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const DOMINIO_SIN_CORREO = 'sin-correo.invalid';

/** Correo interno nuevo (único) para la ficha de quien no usa correo. */
export function nuevoCorreoInterno(): string {
  return `sc-${randomUUID()}@${DOMINIO_SIN_CORREO}`;
}

/** ¿Es un correo interno (no se le puede escribir ni mostrar)? Acepta "Nombre <correo>". */
export function esCorreoInterno(c: unknown): boolean {
  return String(c ?? '').trim().toLowerCase().replace(/>$/, '').endsWith(`@${DOMINIO_SIN_CORREO}`);
}

/** El correo real o '' (sin correo o correo interno). Para mostrar y para decidir si se envía algo. */
export function correoReal(c: string | null | undefined): string {
  const s = String(c ?? '').trim();
  return s && !esCorreoInterno(s) ? s : '';
}

// ── Link a la boleta por WhatsApp ─────────────────────────────────────────────────────────────
// WhatsApp (wa.me) no adjunta archivos: se manda un link firmado con ADMIN_SECRET que vence.
// Lleva la sesión y el folio: si la boleta se anula y sale otra, el link antiguo deja de servir.
export const DIAS_LINK_BOLETA = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const firmaBoleta = (cuerpo: string, clave: string) =>
  createHmac('sha256', `boleta-link:${clave}`).update(cuerpo).digest('base64url').slice(0, 32);

export function tokenBoleta(bookingId: string, folio: number, clave: string | undefined, ahoraMs = Date.now()): string | null {
  if (!clave || !UUID.test(bookingId) || !Number.isInteger(folio) || folio <= 0) return null;
  const vence = Math.floor(ahoraMs / 86400_000) + DIAS_LINK_BOLETA; // en días
  const cuerpo = `${bookingId.toLowerCase()}.${folio}.${vence}`;
  return `${cuerpo}.${firmaBoleta(cuerpo, clave)}`;
}

export function leerTokenBoleta(token: unknown, clave: string | undefined, ahoraMs = Date.now()): { ok: true; bookingId: string; folio: number } | { ok: false; motivo: 'invalido' | 'vencido' } {
  if (typeof token !== 'string' || !clave) return { ok: false, motivo: 'invalido' };
  const m = /^([0-9a-f-]{36})\.(\d{1,9})\.(\d{1,6})\.([\w-]{32})$/.exec(token);
  if (!m || !UUID.test(m[1])) return { ok: false, motivo: 'invalido' };
  const a = Buffer.from(firmaBoleta(`${m[1]}.${m[2]}.${m[3]}`, clave));
  const b = Buffer.from(m[4]);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, motivo: 'invalido' };
  if (Number(m[3]) < Math.floor(ahoraMs / 86400_000)) return { ok: false, motivo: 'vencido' };
  return { ok: true, bookingId: m[1], folio: Number(m[2]) };
}

// Marcas en bookings.notes (una línea por marca, igual que el resto del sitio).
export const MARCA_BOLETA_WA_PENDIENTE = 'BoletaWhatsappPendiente'; // emitida y sin correo: la manda Vale por WhatsApp
export const MARCA_BOLETA_WA_ENVIADA = 'BoletaWhatsappEnviada';     // Vale abrió el mensaje o apretó «Ya se la mandé»
export const MARCA_RECORDATORIO_WA_HECHO = 'RecordatorioWhatsappHecho'; // RecordatorioWhatsappHecho <fecha de la sesión>

const saludo = (nombre: string | null | undefined) => {
  const p = String(nombre ?? '').trim().split(/\s+/)[0] || '';
  return p ? `Hola ${p.charAt(0).toUpperCase()}${p.slice(1)}` : 'Hola';
};

export function mensajeBoletaWhatsapp(o: { nombre: string | null; folio: number; url: string }): string {
  return `${saludo(o.nombre)}, aquí está tu boleta de honorarios N° ${o.folio}: ${o.url}\n`
    + 'La puedes descargar y usar para pedir el reembolso en tu Isapre o seguro. Cualquier duda, me escribes.';
}

/** Recordatorio de la sesión por WhatsApp (el día anterior): cuándo, dónde y una pregunta para responder. */
export function mensajeRecordatorioSesion(o: { nombre: string | null; cuando: string; hora: string; online: boolean; meet?: string | null; direccion?: string | null }): string {
  const donde = o.online
    ? (o.meet ? `Es online; entra a este link a las ${o.hora}: ${o.meet}` : 'Es online: te mando el link antes de empezar.')
    : (o.direccion ? `Te espero en ${o.direccion.replace(/\.+$/, '')}.` : 'Es presencial, en mi consulta.');
  return `${saludo(o.nombre)}, te recuerdo tu sesión de ${o.cuando} a las ${o.hora}. ${donde}\n¿Me confirmas que ${o.online ? 'te conectas' : 'vienes'}?`;
}

/** Folio de una boleta que espera salir por WhatsApp: pendiente y sin «enviada» para ese mismo folio. */
export function boletaPorWhatsapp(notes: string | null | undefined, folio: number | null | undefined): boolean {
  if (!folio) return false;
  const tiene = (m: string) => new RegExp(`^${m} \\S+ ${folio}\\s*$`, 'm').test(String(notes ?? ''));
  return tiene(MARCA_BOLETA_WA_PENDIENTE) && !tiene(MARCA_BOLETA_WA_ENVIADA);
}

/** ¿Ya se le mandó el recordatorio de ESTA fecha? (si la sesión se reagenda, vuelve a tocar). */
export function recordatorioWaHecho(notes: string | null | undefined, fecha: string): boolean {
  return new RegExp(`^${MARCA_RECORDATORIO_WA_HECHO} ${fecha}(\\s|$)`, 'm').test(String(notes ?? ''));
}
