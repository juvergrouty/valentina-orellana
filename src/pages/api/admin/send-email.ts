import { correoReal } from '../../../lib/sinCorreo';
import { textoPasosWhatsapp } from '../../../lib/horaLink';
import { MARCA_PASOS_WA_HECHO } from '../../../lib/horaLinkUtil';
import { agregarLineaNotas } from '../../../lib/apigateway';
import { todayCL } from '../../../lib/dateUtils';
import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { sendReviewRequestEmail, sendStepsEmail, sendConfirmationToClient, sendReminderEmail, stepsWhatsappText } from '../../../lib/email';
import { reviewRequestUrl } from '../../../lib/googleReviews';
import { stepsPageUrl } from '../../../lib/stepsPage';

export const prerender = false;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

// Correo para .ilike() sin comodines: calza solo con ese mismo correo, sin
// distinguir mayúsculas (8 oct 2026). Antes un "_" calzaba con cualquier letra.
const emailExacto = (e: string) => e.trim().replace(/[\\%_]/g, (c) => `\\${c}`);

// POST /api/admin/send-email
// Acciones: 'review_request' (reseña), 'steps' (pasos a seguir),
//           'confirmation' y 'reminder' (por sesión, vía booking_id).
export const POST: APIRoute = async ({ request, url }) => {
  let body: Record<string, string>;
  try { body = await request.json(); }
  catch { return json({ ok: false, error: 'Body inválido.' }, 400); }

  const action    = (body.action ?? '').trim();
  const patientId  = (body.patient_id ?? '').trim();
  const bookingId  = (body.booking_id ?? '').trim();
  let   name       = (body.name ?? '').trim();
  let   email      = (body.email ?? '').trim().toLowerCase();

  // ── Reenviar confirmación o recordatorio de una sesión concreta ───────────
  if (action === 'confirmation' || action === 'reminder') {
    if (!bookingId) return json({ ok: false, error: 'Falta la sesión (booking_id).' }, 400);
    const { data: b } = await supabase.from('bookings')
      .select('patient_name, patient_email, patient_phone, session_type, session_date, session_time, amount, payment_method, service_id, paid_at, payment_note, status')
      .eq('id', bookingId).maybeSingle();
    if (!b) return json({ ok: false, error: 'Sesión no encontrada.' }, 404);
    // Nunca confirmar ni recordar una hora anulada o vencida (auditoría 19 oct 2026): la hora ya se liberó.
    if (b.status === 'cancelled' || b.status === 'expired') return json({ ok: false, error: b.status === 'cancelled' ? 'Esta sesión está anulada: no se envía.' : 'Esta reserva venció sin pagarse: no se envía.' }, 400);
    if (!correoReal(b.patient_email)) return json({ ok: false, error: 'Este paciente no usa correo: mándaselo por WhatsApp.' }, 400);

    let serviceName: string | undefined;
    if (b.service_id) {
      const { data: svc } = await supabase.from('services_catalog').select('name').eq('id', b.service_id).maybeSingle();
      serviceName = svc?.name;
    }
    const emailData = {
      patient_name:   b.patient_name,
      patient_email:  b.patient_email,
      patient_phone:  b.patient_phone ?? '',
      session_type:   b.session_type,
      session_date:   b.session_date,
      session_time:   String(b.session_time ?? '').slice(0, 5),
      amount:         b.amount ?? 0,
      // Cómo se pagó DE VERDAD (payment_note de "Marcar como pagado"), no cómo
      // se reservó: antes un reenvío decía "Pagado con Flow" aunque hubiera
      // pagado por transferencia, o aunque no hubiera pagado todavía.
      payment_method: !b.paid_at ? 'pendiente'
        : /transfer/i.test(b.payment_note ?? '') ? 'transferencia'
        : /sumup/i.test(b.payment_note ?? '') ? 'Tarjeta'
        : /flow|webpay/i.test(b.payment_note ?? '') || (!b.payment_note && b.payment_method === 'flow') ? 'flow'
        : (b.payment_note || b.payment_method || 'manual'),
      service_name:   serviceName,
      booking_id:     bookingId,
    };
    try {
      // skipToggle / reenvío manual: se envía aunque el automático esté desactivado
      if (action === 'reminder') {
        const res = await sendReminderEmail(emailData);
        if (!res.sent) return json({ ok: false, error: res.reason ?? 'No se pudo enviar.' }, 500);
      } else {
        // Antes respondía "ok" aunque Resend rechazara el correo (auditoría 8 oct 2026).
        const res = await sendConfirmationToClient(emailData, { skipToggle: true });
        if (!res.sent) return json({ ok: false, error: res.reason ?? 'No se pudo enviar.' }, 500);
      }
      return json({ ok: true });
    } catch (e) {
      return json({ ok: false, error: e instanceof Error ? e.message : 'No se pudo enviar.' }, 500);
    }
  }

  // Si viene patient_id, tomar nombre/email desde la ficha
  if (patientId) {
    const { data: p } = await supabase
      .from('patients').select('name, email').eq('id', patientId).maybeSingle();
    if (p) { name = p.name ?? name; email = (p.email ?? email).toLowerCase(); }
  }

  // Si viene booking_id (reenvío por sesión de 'steps'/'review'), resolver correo/nombre de la reserva
  if (bookingId && !email) {
    const { data: b } = await supabase
      .from('bookings').select('patient_name, patient_email').eq('id', bookingId).maybeSingle();
    if (b) { name = b.patient_name ?? name; email = (b.patient_email ?? '').toLowerCase(); }
  }

  // ── Pasos a seguir por WhatsApp (panel del calendario): devuelve el link de
  // wa.me con el texto listo y lo deja registrado como enviado en la ficha.
  if (action === 'steps_whatsapp') {
    if (!bookingId) return json({ ok: false, error: 'Falta la sesión (booking_id).' }, 400);
    const { data: b } = await supabase.from('bookings')
      .select('patient_name, patient_email, patient_phone, session_type, session_date, session_time, status, notes').eq('id', bookingId).maybeSingle();
    if (!b) return json({ ok: false, error: 'Sesión no encontrada.' }, 404);
    const digits = (b.patient_phone ?? '').replace(/\D/g, '');
    const phone  = digits.length === 9 ? '56' + digits : digits;
    if (phone.length < 10) return json({ ok: false, error: 'El paciente no tiene un teléfono válido.' }, 400);
    let text = stepsWhatsappText(b.patient_name ?? '', await stepsPageUrl(url.origin));
    // Sin correo y con la hora ya confirmada: el mensaje lleva también el día, la hora y cómo llegar o
    // conectarse (lo que a los demás les llega en el correo de confirmación), y el aviso del Inicio se va.
    if (!correoReal(b.patient_email) && b.status === 'confirmed' && b.session_date !== '2099-12-31' && b.session_date >= todayCL()) {
      text = await textoPasosWhatsapp(b);
      await agregarLineaNotas(bookingId, `${MARCA_PASOS_WA_HECHO} ${new Date().toISOString()}`);
    }
    if (b.patient_email) {
      // Igual exacto sin distinguir mayúsculas: "_" y "%" escapados para que no
      // calcen con el correo de otra paciente (8 oct 2026; mismo patrón que patients.ts).
      await supabase.from('patients').update({ steps_sent_at: new Date().toISOString() }).ilike('email', emailExacto(b.patient_email));
    }
    return json({ ok: true, waUrl: `https://wa.me/${phone}?text=${encodeURIComponent(text)}` });
  }

  if (!correoReal(email)) return json({ ok: false, error: 'Este paciente no usa correo: mándaselo por WhatsApp.' }, 400);

  // Leer settings necesarios
  const { data: rows } = await supabase.from('settings').select('key, value')
    .in('key', ['google_review_url', 'clinic_address']);
  const cfg: Record<string, string> = {};
  (rows ?? []).forEach((r: { key: string; value: string }) => { cfg[r.key] = r.value; });

  if (action === 'review_request') {
    const reviewUrl = reviewRequestUrl(cfg);
    const res = await sendReviewRequestEmail({ patientName: name || 'hola', patientEmail: email, reviewUrl });
    if (!res.sent) return json({ ok: false, error: res.reason ?? 'No se pudo enviar el correo.' }, 500);
    return json({ ok: true });
  }

  if (action === 'steps') {
    const res = await sendStepsEmail({
      patientName: name || 'hola',
      patientEmail: email,
      clinicAddress: cfg['clinic_address'] ?? '',
    });
    if (!res.sent) return json({ ok: false, error: res.reason ?? 'No se pudo enviar el correo.' }, 500);
    // Queda registrado como enviado: si aún no pagó su primera sesión, ya no sale el automático.
    await supabase.from('patients').update({ steps_sent_at: new Date().toISOString() }).ilike('email', emailExacto(email));
    return json({ ok: true });
  }

  return json({ ok: false, error: 'Acción no reconocida.' }, 400);
};
