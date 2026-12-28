// Avisos del Inicio para pacientes que no usan correo (28 dic 2026, ver sinCorreo.ts): lo que al resto le llega
// solo por correo aparece aquí con el mensaje de WhatsApp listo; Valentina lo manda con un toque.
// Los «Pasos a seguir» de las horas con link ya los muestra avisosHoraLink (horaLink.ts).
import { supabase } from './supabase';
import { secreto } from './secretos';
import { todayCL, hoursUntilSessionCL } from './dateUtils';
import { folioVigente } from './apigateway';
import { meetDeNotas, normalizarMeet } from './enlaceSesion';
import { SITIO, datosPasos, textoPasosWhatsapp } from './horaLink';
import { enlaceWhatsapp, esHoraLink, tieneMarca, MARCA_PASOS_WA_PENDIENTE, MARCA_PASOS_WA_HECHO, MARCA_PASOS_WA_ENVIADOS } from './horaLinkUtil';
import { DOMINIO_SIN_CORREO, boletaPorWhatsapp, mensajeBoletaWhatsapp, mensajeRecordatorioSesion, recordatorioWaHecho, tokenBoleta } from './sinCorreo';

/** Link firmado a la página de la boleta (/boleta/<código>). null si falta la clave del sitio. */
export function urlBoleta(bookingId: string, folio: number): string | null {
  const t = tokenBoleta(bookingId, folio, secreto('ADMIN_SECRET'));
  return t ? `${SITIO}/boleta/${t}` : null;
}

export type AvisoSinCorreo = {
  tipo: 'pasos' | 'recordatorio' | 'boleta';
  bookingId: string; paciente: string; fecha: string; hora: string; folio?: number; esHoy?: boolean;
  waUrl: string;
};

export async function avisosSinCorreo(): Promise<AvisoSinCorreo[]> {
  const hoy = todayCL();
  const mas = (n: number) => { const d = new Date(`${hoy}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const manana = mas(1);
  const { data, error } = await supabase.from('bookings')
    .select('id, patient_name, patient_phone, session_type, session_date, session_time, status, notes')
    .ilike('patient_email', `%@${DOMINIO_SIN_CORREO}`).gte('session_date', mas(-60)).neq('status', 'expired').limit(300);
  if (error) throw new Error(error.message);
  const avisos: AvisoSinCorreo[] = [];
  let datos: Awaited<ReturnType<typeof datosPasos>> | null = null;
  for (const b of data ?? []) {
    const hora = String(b.session_time ?? '').slice(0, 5);
    const base = { bookingId: b.id, paciente: b.patient_name, fecha: b.session_date, hora };
    const conFecha = b.session_date !== '2099-12-31';

    const folio = folioVigente(b.notes)?.folio;
    if (folio && boletaPorWhatsapp(b.notes, folio)) {
      const url = urlBoleta(b.id, folio);
      if (url) avisos.push({ ...base, tipo: 'boleta', folio, waUrl: enlaceWhatsapp(b.patient_phone, mensajeBoletaWhatsapp({ nombre: b.patient_name, folio, url })) });
    }
    // Sin pagar no: el Inicio ya ofrece «Cobrar por WhatsApp», y ese mensaje lleva el día y la hora.
    if (!conFecha || b.status !== 'confirmed' || hoursUntilSessionCL(b.session_date, hora) <= 0) continue;

    const faltanPasos = tieneMarca(b.notes, MARCA_PASOS_WA_PENDIENTE) && !tieneMarca(b.notes, MARCA_PASOS_WA_HECHO) && !tieneMarca(b.notes, MARCA_PASOS_WA_ENVIADOS);
    if (faltanPasos) {
      // El mensaje de pasos ya lleva día, hora y lugar: ese día no hace falta además el recordatorio.
      if (!esHoraLink(b.notes)) {
        datos ??= await datosPasos();
        avisos.push({ ...base, tipo: 'pasos', waUrl: enlaceWhatsapp(b.patient_phone, await textoPasosWhatsapp(b, datos)) });
      }
      continue;
    }
    // Si los pasos se mandaron hace menos de un día, ya sabe cuándo y dónde: no se le escribe de nuevo.
    const pasosEl = Date.parse(new RegExp(`^${MARCA_PASOS_WA_HECHO} (\\S+)`, 'm').exec(b.notes ?? '')?.[1] ?? '');
    if (Date.now() - pasosEl < 86400_000) continue;
    if ((b.session_date === hoy || b.session_date === manana) && !recordatorioWaHecho(b.notes, b.session_date)) {
      datos ??= await datosPasos();
      const esHoy = b.session_date === hoy;
      avisos.push({ ...base, tipo: 'recordatorio', esHoy, waUrl: enlaceWhatsapp(b.patient_phone, mensajeRecordatorioSesion({
        nombre: b.patient_name, cuando: esHoy ? 'hoy' : 'mañana', hora, online: String(b.session_type).includes('online'),
        meet: normalizarMeet(meetDeNotas(b.notes)), direccion: datos.direccion,
      })) });
    }
  }
  return avisos;
}
