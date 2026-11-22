// Punto ÚNICO de conexión con la rama link-pago-hora (ver horaConLink.ts).
//
// Hoy no conecta nada (la función todavía no existe en main). Al unir esa rama, reemplazar el
// cuerpo por algo como:
//
//   import { crearHoraConLink as crearReal } from '../horaLink';
//   registrarCreadorHoraConLink(async (p) => {
//     const r = await crearReal({ ...p, serviceType: p.tipo, modality: p.modalidad, ... });
//     return r.ok ? { ok: true, bookingId: r.bookingId, url: r.url, venceIso: r.venceIso }
//                 : { ok: false, error: r.error === 'migracion' ? 'falta_migracion' : 'error', detalle: r.detalle };
//   });
//
// y correr `pnpm test` (asistente/*.test.ts prueba el flujo con un creador falso).
import { registrarCreadorHoraConLink } from './horaConLink';

export function conectarHoraLink() {
  registrarCreadorHoraConLink(null);
}
