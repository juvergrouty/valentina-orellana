// Cambios de «no usa correo» a un correo real, y al revés (28 dic 2026, ver sinCorreo.ts).
import { supabase } from './supabase';
import { logError } from './logger';
import { todayCL } from './dateUtils';
import { esCorreoInterno, nuevoCorreoInterno } from './sinCorreo';
import { upsertPatientFromBooking } from './patients';
import { normalizarTelefono } from './contacto';
import { mismaPersona } from './mismaPersona';

/** Reserva sin ningún correo (creada antes de este cambio): le da su correo interno y su ficha. Devuelve el correo que quedó. */
export async function asegurarCorreoInterno(b: { id: string; patient_name: string | null; patient_email: string | null; patient_phone: string | null; patient_rut?: string | null }): Promise<string | null> {
  const actual = String(b.patient_email ?? '').trim().toLowerCase();
  if (actual) return actual;
  const interno = nuevoCorreoInterno();
  const { data, error } = await supabase.from('bookings').update({ patient_email: interno, reminder_email_enabled: false })
    .eq('id', b.id).or('patient_email.is.null,patient_email.eq.').select('id');
  if (error || !data?.length) return null;
  await upsertPatientFromBooking({ patient_name: b.patient_name, patient_email: interno, patient_phone: b.patient_phone, rut: b.patient_rut });
  return interno;
}

/**
 * La persona dio su correo real: su ficha y sus sesiones pasan a ese correo. Si ese correo ya es de otra ficha
 * no se mezcla nada (no se puede saber si es la misma persona): sigue sin correo. Devuelve si quedó adoptado.
 */
export async function adoptarCorreoReal(interno: string, nuevo: string): Promise<boolean> {
  if (!esCorreoInterno(interno) || !nuevo || esCorreoInterno(nuevo)) return false;
  const { data: ya, error: e0 } = await supabase.from('patients').select('id').eq('email', nuevo).maybeSingle();
  if (e0 || ya) return false;
  // También puede haber reservas de otra persona con ese correo y sin ficha: tampoco se mezclan.
  const { count, error: e1 } = await supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('patient_email', nuevo);
  if (e1 || count) return false;
  const { error: e2 } = await supabase.from('patients').update({ email: nuevo }).eq('email', interno);
  if (e2) return false; // índice único: alguien más lo usó justo ahora
  const { error: e3 } = await supabase.from('bookings').update({ patient_email: nuevo }).eq('patient_email', interno);
  if (e3) {
    // Sin sus sesiones la ficha quedaría vacía: se deja todo como estaba.
    await supabase.from('patients').update({ email: interno }).eq('email', nuevo);
    await logError('ficha/adoptar-correo', 'No se pudieron pasar las sesiones al correo nuevo', { error: e3.message });
    return false;
  }
  await supabase.from('bookings').update({ reminder_email_enabled: true }).eq('patient_email', nuevo).gte('session_date', todayCL());
  return true;
}

/** Ficha de la misma persona (mismo teléfono Y mismo nombre). El teléfono solo no basta: una pareja puede compartirlo. */
export async function fichaPorTelefono(telefono: string, nombre: string): Promise<{ id: string; name: string; email: string | null } | null> {
  const tel = normalizarTelefono(telefono);
  if (!tel) return null;
  const ult8 = tel.replace(/\D/g, '').slice(-8);
  const { data } = await supabase.from('patients').select('id, name, email, phone').ilike('phone', `%${ult8.slice(0, 4)}%${ult8.slice(4)}%`).limit(20);
  return (data ?? []).find((p) => normalizarTelefono(p.phone) === tel && mismaPersona(p.name ?? '', nombre)) ?? null;
}
