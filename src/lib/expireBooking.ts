import { correoReal } from './sinCorreo';
import { supabase } from './supabase';
import { sendPendingExpiredEmail, sendExpiredBookingAdminAlert, ADMIN_EMAIL_FALLBACK } from './email';
import { deleteBookingFromCalendar } from './syncCalendar';
import { logError } from './logger';
import { getPaymentStatus, FLOW_URLS } from './flow';
import { agregarLineaNotas } from './apigateway';

const EXPIRE_AFTER_MS = 30 * 60 * 1000;

// Único lugar que libera reservas `pending_payment` abandonadas (>30 min sin pagar).
// Antes había 3 versiones distintas: dos silenciosas (en availability.ts y en
// bookings.ts, que corren en cada carga del calendario y en cada intento de
// reserva — es decir, todo el tiempo) que borraban la fila sin avisarle a nadie,
// y una "amable" (este cron) que manda el correo con el link de recuperación
// (/recuperar) — pero como las silenciosas corren muchísimo más seguido, casi
// siempre borraban la fila antes de que esta alcanzara a avisarle al paciente.
// Ahora las 3 llaman a esta misma función: cualquiera que la encuentre primero
// hace el aviso completo.
export async function expireStaleBookings(siteUrl?: string): Promise<{ claimed: number }> {
  const cutoff = new Date(Date.now() - EXPIRE_AFTER_MS).toISOString();

  // IMPORTANTE: nunca tocar reservas creadas por la propia admin (created_by_admin=true)
  // — esas solo se liberan si ella misma las cancela.
  let stale: any[] | null = null;
  {
    const q = await supabase
      .from('bookings')
      .select('id, patient_name, patient_email, session_date, session_time, google_event_id, created_by_admin, notes, mp_preference_id, created_at')
      .eq('status', 'pending_payment')
      .neq('session_date', '2099-12-31') // no tocar cobros manuales sin fecha
      .lt('created_at', cutoff);
    if (q.error?.code === '42703') {
      const retry = await supabase
        .from('bookings')
        .select('id, patient_name, patient_email, session_date, session_time, google_event_id')
        .eq('status', 'pending_payment')
        .neq('session_date', '2099-12-31')
        .lt('created_at', cutoff);
      stale = retry.data;
    } else {
      stale = q.data;
    }
  }

  // Tampoco se libera una reserva con comprobante de transferencia por
  // confirmar: la paciente ya pagó, solo falta que Valentina lo confirme.
  // Tampoco las que Flow ya informó como pagadas (PagoSinAviso): esas esperan
  // a Valentina, y no se vuelve a consultar a Flow por ellas en cada carga.
  const candidates = (stale ?? []).filter((b: { created_by_admin?: boolean; notes?: string | null }) =>
    !b.created_by_admin && !(b.notes ?? '').includes('ComprobanteTransferencia') && !(b.notes ?? '').includes('PagoSinAviso'));
  if (!candidates.length) return { claimed: 0 };

  const { data: notifRow } = await supabase.from('settings').select('value').eq('key', 'notification_email').maybeSingle();
  const adminEmail = notifRow?.value || ADMIN_EMAIL_FALLBACK;
  // Preferir la URL de la petición real que gatilló esta limpieza (siempre correcta);
  // PUBLIC_SITE_URL solo queda como respaldo para el disparo desde el cron puro,
  // que en la práctica casi nunca llega primero (ver comentario en expire-pending.ts).
  // Esa misma variable de entorno está mal configurada en Vercel Production
  // (apunta a *.vercel.app) — ver el mismo bug corregido en /admin/deudas.
  const resolvedSiteUrl = (siteUrl ?? import.meta.env.PUBLIC_SITE_URL ?? 'https://www.valentinaorellana.cl').replace(/\/$/, '');

  let claimed = 0;
  // Entorno de Flow (mismo criterio que la reserva: setting flow_env o variable de entorno).
  const { data: envRow } = await supabase.from('settings').select('value').eq('key', 'flow_env').maybeSingle();
  const flowBase = envRow?.value === 'production' ? FLOW_URLS.production : envRow?.value === 'sandbox' ? FLOW_URLS.sandbox : undefined;

  // Si Flow no responde una vez, no se le vuelve a preguntar en esta pasada (no
  // sumar 4 s de espera por cada reserva pendiente al cargar la agenda).
  let flowSinRespuesta = false;
  for (const b of candidates) {
    // Antes de liberarla se le pregunta a Flow si alcanzó a pagar: si el aviso
    // de Flow se atrasa, antes le llegaba "tu hora se liberó" a alguien que ya
    // pagó (y podía terminar pagando dos veces desde /recuperar).
    if (b.mp_preference_id) {
      try {
        if (flowSinRespuesta) throw new Error('Flow sin respuesta en esta pasada');
        // Máximo 4 s por consulta: esta limpieza corre al cargar la agenda y no
        // debe dejarla esperando si Flow está lento.
        const st = await Promise.race([
          getPaymentStatus(b.mp_preference_id, flowBase),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Flow lento')), 4000)),
        ]);
        if (st.status === 2) {
          // Se avisa una sola vez (esta limpieza corre en cada carga de la agenda).
          if (!(b.notes ?? '').includes('PagoSinAviso')) {
            await logError('flow/pagado-sin-aviso', `Flow dice que ${b.patient_name} pagó su sesión del ${b.session_date}, pero el aviso de pago aún no llega: no se liberó la hora. Revisa el pago en Flow y márcala pagada si corresponde.`, { bookingId: b.id, token: b.mp_preference_id });
            await agregarLineaNotas(b.id, `PagoSinAviso ${new Date().toISOString()}`);
          }
          continue;
        }
      } catch {
        flowSinRespuesta = true;
        // Flow no respondió (auditoría 15 oct 2026): antes se liberaba igual, y
        // si la paciente sí había pagado perdía su hora y recibía "tu hora se
        // liberó". Ahora se espera a la próxima pasada; solo si la reserva ya
        // tiene más de 2 horas se libera igual (para que una caída larga de
        // Flow no deje horas bloqueadas para siempre).
        const creada = Date.parse(String(b.created_at ?? ''));
        if (!Number.isFinite(creada) || Date.now() - creada < 2 * 60 * 60 * 1000) continue;
      }
    }
    const token = crypto.randomUUID();
    // "Reclama" la fila de forma atómica con el propio WHERE status='pending_payment':
    // si otra de las 3 llamadas (u otra ejecución concurrente de esta misma) ya la
    // procesó, este update no afecta ninguna fila y no se manda un segundo aviso.
    const { data: updated, error: updErr } = await supabase
      .from('bookings')
      .update({ status: 'expired', recovery_token: token })
      .eq('id', b.id)
      .eq('status', 'pending_payment')
      .select('id');

    if (updErr?.code === '42703') {
      // Migración de 'expired'/recovery_token no aplicada aún — se degrada al
      // comportamiento anterior (borrar sin aviso), único caso sin recuperación posible.
      await supabase.from('bookings').delete().eq('id', b.id).eq('status', 'pending_payment');
      continue;
    }
    if (updErr || !updated?.length) continue; // ya la había tomado otra llamada

    claimed++;

    if (b.google_event_id) {
      try { await deleteBookingFromCalendar(b.id); }
      catch (e) { await logError('bookings/expirar', 'No se pudo borrar el evento de Google Calendar', { bookingId: b.id, error: e instanceof Error ? e.message : String(e) }); }
    }

    if (correoReal(b.patient_email)) {
      try {
        await sendPendingExpiredEmail({
          patient_name:  b.patient_name,
          patient_email: b.patient_email,
          session_date:  b.session_date,
          session_time:  (b.session_time ?? '00:00').slice(0, 5),
          recoverUrl:    `${resolvedSiteUrl}/recuperar?token=${token}`,
        });
      } catch (e) { await logError('bookings/expirar', 'No se pudo avisar al paciente que su hora se liberó', { bookingId: b.id, error: e instanceof Error ? e.message : String(e) }); }
    }

    try {
      await sendExpiredBookingAdminAlert({
        patient_name:  b.patient_name,
        patient_email: b.patient_email ?? '',
        session_date:  b.session_date,
        session_time:  (b.session_time ?? '00:00').slice(0, 5),
      }, adminEmail);
    } catch (e) { await logError('bookings/expirar', 'Falló el aviso a Valentina de hora liberada', { bookingId: b.id, error: e instanceof Error ? e.message : String(e) }); }
  }

  return { claimed };
}
