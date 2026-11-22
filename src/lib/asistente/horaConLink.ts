// Asistente de WhatsApp → "hora retenida con link de pago de una sola hora".
//
// Esa función la construye otra sesión en la rama `link-pago-hora` (src/lib/horaLink.ts,
// migración 0028: columnas link_token / link_vence_at / link_canal en bookings, página
// /hora/<token>, origen 'asistente'). Cuando se escribió esto (22 nov 2026) esa rama aún no tenía
// commits, así que aquí queda la INTERFAZ que el asistente necesita y un adaptador:
//
//  - Mientras no exista crearHoraConLink, el asistente NO crea reservas: manda el link de la agenda
//    web (/agenda, la reserva normal con 30 minutos para pagar) con la hora elegida en el texto.
//  - Al unir las ramas, se conecta en UNA línea en src/lib/asistente/conectarHoraLink.ts
//    (registrarCreadorHoraConLink) mapeando la firma real a esta interfaz.

export type PedidoHoraConLink = {
  fecha: string;                       // YYYY-MM-DD
  hora: string;                        // HH:MM
  tipo: 'individual' | 'pareja';
  modalidad: 'presencial' | 'online';
  nombre: string;                      // nombre y apellido que dio la persona
  telefono: string;                    // dígitos con código de país (56…)
  correo: string | null;
  origen: 'asistente';
};

export type ResultadoHoraConLink =
  | { ok: true; bookingId: string; url: string; venceIso: string }
  | { ok: false; error: 'hora_tomada' | 'falta_migracion' | 'datos' | 'error'; detalle?: string };

export type CreadorHoraConLink = (p: PedidoHoraConLink) => Promise<ResultadoHoraConLink>;

let creador: CreadorHoraConLink | null = null;

/** Lo llama conectarHoraLink.ts cuando la rama link-pago-hora esté unida. */
export function registrarCreadorHoraConLink(f: CreadorHoraConLink | null) { creador = f; }
export const hayCreadorHoraConLink = () => creador !== null;

export async function crearHoraConLink(p: PedidoHoraConLink): Promise<ResultadoHoraConLink | { ok: false; error: 'sin_link_de_hora' }> {
  if (!creador) return { ok: false, error: 'sin_link_de_hora' };
  try {
    return await creador(p);
  } catch (e) {
    return { ok: false, error: 'error', detalle: e instanceof Error ? e.message.slice(0, 200) : 'desconocido' };
  }
}
