// Punto ÚNICO de conexión con el link de una sola hora (src/lib/horaLink.ts, ya en main desde el
// 22 nov 2026). El asistente pide la hora con su propia interfaz (horaConLink.ts) y aquí se traduce a
// la firma real. Las pruebas (asistente/*.test.ts) registran un creador falso encima de este.
import { crearHoraConLink as crearReal, FALTA_MIGRACION } from '../horaLink';
import { registrarCreadorHoraConLink, type ResultadoHoraConLink } from './horaConLink';

export function conectarHoraLink() {
  registrarCreadorHoraConLink(async (p): Promise<ResultadoHoraConLink> => {
    const servicio = `${p.tipo === 'pareja' ? 'pareja-' : ''}${p.modalidad}`;
    const r = await crearReal({
      servicio, fecha: p.fecha, hora: p.hora, nombre: p.nombre, telefono: p.telefono, correo: p.correo,
      origen: p.origen, modalidad: p.modalidad,
      // El link va en la conversación de WhatsApp; el origen (con el clic del anuncio) lo guarda el motor.
      enviarCorreo: false,
    });
    if (r.ok) return { ok: true, bookingId: r.bookingId, url: r.url, venceIso: r.venceAt };
    const error = r.codigo === 'ocupada' || r.codigo === 'no_disponible' ? 'hora_tomada'
      : r.codigo === FALTA_MIGRACION ? 'falta_migracion'
      : r.codigo === 'datos' ? 'datos' : 'error';
    return { ok: false, error, detalle: r.error };
  });
}
