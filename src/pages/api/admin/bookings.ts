import { correoReal, nuevoCorreoInterno } from '../../../lib/sinCorreo';
import { fichaPorTelefono } from '../../../lib/adoptarCorreo';
import type { APIRoute } from 'astro';
import { dejarPasosWhatsapp, crearHoraConLink, recalcularRetencionHora, FALTA_MIGRACION as FALTA_MIGRACION_HORA } from '../../../lib/horaLink';
import { origenManual } from '../../../lib/origen';
import { MARCA_SIN_BOLETA_A_PROPOSITO } from '../../../lib/rutFaltanteUtil';
import { normalizarTelefono } from '../../../lib/contacto';
import { supabase } from '../../../lib/supabase';
import { pricingPlans } from '../../../data/services';
import { syncBookingToCalendar, markBookingPaidInCalendar, deleteBookingFromCalendar, rescheduleBookingInCalendar, retitleBookingInCalendar, markBookingDebtVoidedInCalendar, getValidAccessToken, actualizarModalidadEnCalendario } from '../../../lib/syncCalendar';
import { agregarMeetAEvento } from '../../../lib/googleCalendar';
import { emitBoletaParaReserva } from '../../../lib/apigateway';
import { sendConfirmationToClient, sendNotificationToAdmin, sendPaymentLinkEmail, sendDebtReminderEmail, sendSessionUpdatedEmail, ADMIN_EMAIL_FALLBACK } from '../../../lib/email';
import { getTotalOwedByEmail, tagBookingsWithPaymentToken, totalACobrarPorEmail, tomarCobroReservaWeb, tomarCobrosWebPorEmail } from '../../../lib/debt';
import { createPaymentOrder, FLOW_URLS } from '../../../lib/flow';
import { quitarLineasNotas, agregarLineaNotas, cambiarNotas, MARCA_PROGRAMADA } from '../../../lib/apigateway';
import { upsertPatientFromBooking, sendStepsOnFirstPayment } from '../../../lib/patients';
import { sendWhatsappTemplate } from '../../../lib/whatsapp';
import { logWarn, logInfo, logError } from '../../../lib/logger';
import { encolarTareas, encolarYEjecutar, pagoDelPanel } from '../../../lib/tareasEnvio';
import { normalizarHora, debeEmitirBoleta, avisoBoletaPanel } from '../../../lib/horaLibre';
import { folioVigente } from '../../../lib/apigateway';
import { todayCL } from '../../../lib/dateUtils';
import { chocaConOtraSesion } from '../../../lib/disponibilidad';
import { limpiarRut, rutValido, RUT_EXTRANJERO_SII } from '../../../lib/rut';

import { rutaInterna } from '../../../lib/rutaInterna';
import { anularReserva, quiereAvisar } from '../../../lib/anularReserva';
import { MARCA_PAGO_EN_CONSULTA } from '../../../lib/pagoEnConsulta';
import { cambiarConsultaALink } from '../../../lib/consultaALink';
import { anularPagoSumUp, marcarManualSumUp, sinBoletaDeSesion, soltarSinBoleta } from '../../../lib/sumup';
import { MARCA_COMPROBANTE, MARCA_TRANSFERENCIA_POR_REVISAR, MARCA_TRANSFERENCIA_REVISADA } from '../../../lib/comprobantes';
import { MARCA_ESPERA_BANCO, MARCA_BANCO_OK, MARCA_BANCO_DUDOSO, MARCA_BANCO_NO, MARCA_TITULAR } from '../../../lib/gmailBancoUtil';
import { MARCA_BOLETA_DATOS } from '../../../lib/horaLinkUtil';

export const prerender = false;

// payment_note de una sesión que no se cobra (obra social). La usan "Agendar
// hora" con pago "Sin costo" y el botón "Pasar a sin costo" de la sesión.
const SIN_COSTO = 'Sin costo';
// Línea en notes con el monto que tenía la sesión antes de pasar a sin costo,
// para que "Anular pago" la devuelva a su precio real (en un pack el precio del
// servicio es el total, no el de cada sesión).
const MARCA_MONTO_SIN_COSTO = 'MontoAntesDeSinCosto';

// Pasos a seguir + consentimiento de una sesión sin costo. Si el envío falla,
// queda en la cola de envíos (cron cada 5 min) para reintentarse, igual que
// tras un pago con Flow.
async function pasosSinCosto(p: { patient_name?: string | null; patient_email?: string | null; patient_phone?: string | null; rut?: string | null }, bookingIds: string[]) {
  let ok = false;
  try { ok = await sendStepsOnFirstPayment(p, bookingIds); } catch (e) { console.error('[sin costo] pasos:', e); }
  // Nombre único por intento: si la misma sesión vuelve a pasar a sin costo,
  // su reintento no choca con uno anterior ya descartado.
  if (!ok && bookingIds[0]) await encolarTareas(bookingIds[0], ['pasos'], `sincosto-${Date.now()}`);
}

// Sesiones que se cruzan agendadas a propósito por Valentina (aviso + "agendar
// igual"). La columna la agrega la migración 0026; sin ella la base de datos
// sigue rechazando cualquier cruce y el panel lo explica (20 oct 2026).
const CRUCE_PERMITIDO = 'cruce_permitido';

export const POST: APIRoute = async ({ request, redirect }) => {
  const form   = await request.formData();
  const action = form.get('action')?.toString();
  // Solo rutas internas (no a otro sitio). conParam: agrega "?" o "&" según
  // corresponda — antes "/admin/deudas" + "&error=…" daba una página 404.
  const destRaw = form.get('redirect')?.toString() ?? '';
  const dest    = rutaInterna(destRaw, '/admin/agenda');
  const conParam = (d: string) => d + (d.includes('?') ? '&' : '?');

  // ── Guardar interruptor de recordatorio (WhatsApp 4h / email 24h) ────────────
  if (action === 'update-reminders') {
    const id    = form.get('id')?.toString();
    const field = form.get('field')?.toString();
    const value = form.get('value')?.toString() === 'true';
    const allowed = ['reminder_email_enabled', 'whatsapp_reminder_enabled', 'evaluation_email_enabled', 'review_email_enabled'];
    if (!id || !field || !allowed.includes(field)) {
      return new Response(JSON.stringify({ ok: false, error: 'Solicitud inválida.' }), { status: 400 });
    }
    const { error } = await supabase.from('bookings').update({ [field]: value }).eq('id', id);
    if (error) {
      const msg = error.code === '42703'
        ? 'Falta aplicar la migración de base de datos (columnas de recordatorio).'
        : error.message;
      return new Response(JSON.stringify({ ok: false, error: msg }), { status: 500 });
    }
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
  }

  // ── Confirmar reserva (link de pago pendiente → confirmada) ─────────────────
  // Esto es distinto de "marcar como pagado": una reserva puede confirmarse sin
  // que necesariamente se haya registrado el medio de pago (caso legacy). El
  // botón "Marcar como pagado" del panel es el que corresponde usar quere se
  // quiere dejar registro explícito del pago — ver action==='mark_paid'.
  if (action === 'confirm') {
    const id = form.get('id')?.toString();
    if (!id) return redirect(dest);
    // Si no se guardó, no se sincroniza ni se avisa a nadie (8 oct 2026): antes
    // el error se ignoraba y la paciente recibía "reserva confirmada" igual.
    const { error: confErr } = await supabase.from('bookings').update({ status: 'confirmed' }).eq('id', id);
    if (confErr?.code === '23505' || confErr?.code === '23P01') return redirect(conParam(dest) + 'error=conflict');
    if (confErr) return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent(confErr.message.slice(0, 200)));
    const { data: booking } = await supabase.from('bookings').select('*').eq('id', id).single();
    if (booking) {
      // AWAIT: en serverless (Vercel) la función se termina al responder, matando
      // promesas pendientes. Hay que esperar la sincronización antes del redirect.
      try { await syncBookingToCalendar(booking); } catch (e) { console.error('[confirm] sync:', e); }
      try { await upsertPatientFromBooking({ ...booking, rut: booking.patient_rut }); } catch (e) { console.error('[confirm] patient:', e); }
      // Emisión automática de boleta si el servicio lo tiene activado
      let svcName: string | undefined;
      if (booking.service_id) {
        try {
          const { data: svc } = await supabase.from('services_catalog').select('name, boleta_auto').eq('id', booking.service_id).maybeSingle();
          svcName = svc?.name;
          // CORREGIDO: el resultado de esto nunca se revisaba — si la emisión
          // fallaba (ej. apigateway.cl sin folio, ver el fix en apigateway.ts),
          // esta acción quedaba en silencio total, igual que el webhook de Flow
          // antes de su propio fix. Ahora, si falla, queda visible en /admin/logs.
          if (svc?.boleta_auto) {
            const boletaRes = await emitBoletaParaReserva(id, { enviarEmail: true });
            // Sesión futura: queda programada para su día (8 oct 2026) — no es un fallo.
            if (!boletaRes.ok && !boletaRes.programada) {
              await logWarn('boleta/confirmar-manual', `Boleta no emitida al confirmar manualmente: ${boletaRes.error}`, { bookingId: id, error: boletaRes.error });
            }
          }
        } catch (e) { console.error('[confirm] boleta:', e); }
      }
      // CORREGIDO: esta acción confirmaba la reserva pero nunca avisaba a nadie
      // — ni al paciente (correo de confirmación) ni a Valentina (aviso de
      // nueva reserva) — a diferencia de 'mark_paid' y 'create-admin', que sí
      // lo hacían. Se detectó en la auditoría de correos del 24-09-2026.
      if (booking.patient_email) {
        await dejarPasosWhatsapp(id); // solo si no usa correo: el mensaje queda listo en el Inicio
        const { data: settingsRows } = await supabase.from('settings').select('key, value').in('key', ['notification_email']);
        const notifEmail = settingsRows?.find((r: { key: string }) => r.key === 'notification_email')?.value || ADMIN_EMAIL_FALLBACK;
        const emailData = {
          patient_name:   booking.patient_name,
          patient_email:  booking.patient_email,
          patient_phone:  booking.patient_phone,
          session_type:   booking.session_type,
          session_date:   booking.session_date,
          session_time:   booking.session_time,
          amount:         booking.amount,
          payment_method: booking.payment_method ?? 'manual',
          service_name:   svcName,
          sesion_id:      booking.id ?? id, // Meet directo (paciente) y enlace propio (aviso a Vale); no activa el de reagendar
        };
        try { await sendConfirmationToClient(emailData); } catch (e) { console.error('[confirm] email cliente:', e); }
        try { await sendNotificationToAdmin(emailData, notifEmail); } catch (e) { console.error('[confirm] email admin:', e); }
      }
    }
    return redirect(dest);
  }

  // ── Marcar como pagado ───────────────────────────────────────────────────────
  // Registra explícitamente que el pago SÍ se recibió (con qué medio), separado
  // del estado de la reserva. Antes de esto, "Pago en consulta" dejaba la
  // reserva como 'confirmed' desde que se agendaba, sin que eso reflejara si la
  // psicóloga ya había recibido la plata — esto es lo que Valentina reportó
  // como "aparece confirmada pero no significa que esté pagada".
  if (action === 'mark_paid') {
    const id     = form.get('id')?.toString();
    const medio  = form.get('medio')?.toString()?.trim() || 'Manual';
    // "Pasar a sin costo" (17 oct 2026): misma ruta que un pago (confirmación,
    // calendario en verde, Pasos a seguir y consentimiento si es el primero),
    // con monto $0 y nunca boleta.
    const sinCosto = medio === SIN_COSTO;
    if (!id) return redirect(dest);

    // Estado antes de pagar: una reserva que esperaba pago (pending_payment)
    // recibe el correo de confirmación, igual que cuando pagan con Flow.
    const { data: previa } = await supabase.from('bookings').select('status, paid_at, session_date, amount').eq('id', id).maybeSingle();
    const esperabaPago = previa?.status === 'pending_payment' && !previa?.paid_at;
    // Sesión que ya pasó (deuda): sin correo de "reserva confirmada" ni
    // invitación de Google a una fecha pasada.
    const sesionFutura = !!previa?.session_date && previa.session_date !== '2099-12-31' && previa.session_date >= todayCL();
    // Una sesión ya pagada (ej. pagó por Flow con el panel abierto) nunca se
    // pasa a $0: se perdería ese ingreso y no cuadraría con su boleta.
    if (sinCosto && previa?.paid_at) return redirect(conParam(dest) + 'error=ya_pagada');
    // Boleta (20 oct 2026, "la agendé con Pago en consulta y al marcarla pagada
    // tiene que salir la boleta"): la casilla viene marcada por defecto en los
    // tres formularios; antes venía desmarcada y, sin marcarla, no salía nada.
    const emitir = debeEmitirBoleta({ medio, casillaMarcada: form.get('emitir_boleta') === 'on', monto: previa?.amount });

    let { error } = await supabase.from('bookings')
      // Si ya estaba pagada (ej. reintento tras un error de boleta), se conserva
      // la fecha de pago original para no moverla de mes en Finanzas.
      .update({ paid_at: previa?.paid_at ?? new Date().toISOString(), payment_note: medio, status: 'confirmed', ...(sinCosto ? { amount: 0 } : {}) })
      .eq('id', id);
    if (error?.code === '42703') {
      return redirect(conParam(dest) + 'error=missing_migration');
    }
    // Revivir una sesión vencida/cancelada cuya hora ya se cruza con otra.
    if (error?.code === '23505' || error?.code === '23P01') return redirect(conParam(dest) + 'error=conflict');
    if (error) {
      return redirect(conParam(dest) + 'error=insert_failed&detail=' + encodeURIComponent(error.message.slice(0, 200)));
    }
    // Pagada sin boleta a propósito (casilla desmarcada): el aviso obligatorio de RUT no la cuenta (23 nov 2026).
    if (!emitir && !sinCosto && (previa?.amount ?? 0) > 0) await agregarLineaNotas(id, `${MARCA_SIN_BOLETA_A_PROPOSITO} ${new Date().toISOString()}`);
    if (sinCosto && (previa?.amount ?? 0) > 0) {
      await quitarLineasNotas(id, [MARCA_MONTO_SIN_COSTO]);
      await agregarLineaNotas(id, `${MARCA_MONTO_SIN_COSTO} ${previa!.amount}`);
    }
    // El evento de Google Calendar deja de verse como "Por pagar". Si la sesión
    // no tenía evento (reserva con link de pago que nunca lo tuvo, o un sync
    // que falló), se crea primero; antes quedaba pagada y fuera del calendario.
    try {
      const { data: row } = await supabase.from('bookings').select('*').eq('id', id).maybeSingle();
      if (row && !row.google_event_id && row.session_date !== '2099-12-31') await syncBookingToCalendar(row, sesionFutura ? {} : { invite: false });
      await markBookingPaidInCalendar(id, true, { invitar: sesionFutura });
    } catch (e) { console.error('[mark_paid] calendar:', e); }

    // Correo "Tu reserva está confirmada" (con el link para reagendar) si la
    // reserva esperaba pago y tiene fecha. No para deudas de sesiones pasadas.
    const { data: pagada } = await supabase.from('bookings')
      .select('patient_name, patient_email, patient_phone, patient_rut, session_type, session_date, session_time, amount, payment_method, service_id').eq('id', id).maybeSingle();
    if (esperabaPago && sesionFutura && pagada && !correoReal(pagada.patient_email)) await dejarPasosWhatsapp(id);
    if (esperabaPago && sesionFutura && correoReal(pagada?.patient_email) && pagada) {
      let serviceName: string | undefined;
      if (pagada.service_id) {
        const { data: svc } = await supabase.from('services_catalog').select('name').eq('id', pagada.service_id).maybeSingle();
        serviceName = svc?.name;
      }
      try {
        await sendConfirmationToClient({
          patient_name: pagada.patient_name, patient_email: pagada.patient_email, patient_phone: pagada.patient_phone ?? '',
          session_type: pagada.session_type, session_date: pagada.session_date, session_time: String(pagada.session_time).slice(0, 5),
          amount: pagada.amount ?? 0, payment_method: sinCosto ? 'sin_costo' : /transfer/i.test(medio) ? 'transferencia' : /flow/i.test(medio) ? 'flow' : medio,
          service_name: serviceName, booking_id: id,
        });
      } catch (e) { console.error('[mark_paid] confirmación:', e); }
    }

    // Boleta y "Pasos a seguir" + consentimiento (si es su primer pago) por la
    // MISMA cola de envíos que un pago con Flow (tareasEnvio.ts): se intentan
    // ya y, si algo falla (SII lento, correo), el cron los reintenta cada 5 min
    // sin duplicar nunca. Antes la boleta se emitía directo (y solo si se
    // marcaba la casilla) y "Pasos" se perdía si el correo fallaba.
    const { data: tras } = await supabase.from('bookings').select('paid_at').eq('id', id).maybeSingle();
    const pago = pagoDelPanel(tras?.paid_at);
    let avisoBoleta = '';
    if (emitir) {
      let r: Awaited<ReturnType<typeof encolarYEjecutar>> = null;
      try { r = await encolarYEjecutar(id, 'boleta', pago); } catch (e) { console.error('[mark_paid] boleta:', e); }
      const { data: conBoleta } = await supabase.from('bookings').select('notes').eq('id', id).maybeSingle();
      // Si no salió, el envío de la cola ya lo deja en los avisos de boletas del panel (sin duplicarlo aquí).
      avisoBoleta = avisoBoletaPanel(r, folioVigente(conBoleta?.notes ?? null)?.folio ?? null);
    }
    if (pagada && sinCosto) await pasosSinCosto({ ...pagada, rut: pagada.patient_rut }, [id]);
    else if (pagada) {
      try { await encolarYEjecutar(id, 'pasos', pago); } catch (e) { console.error('[mark_paid] pasos:', e); }
    }
    return redirect(avisoBoleta ? conParam(dest) + avisoBoleta : dest);
  }

  // ── Enviar el link de "Cobrar todo" al paciente por correo ───────────────────
  // Respaldo de "Cobrar todo" en /admin/deudas cuando el paciente no tiene
  // teléfono para WhatsApp. Antes ese botón simplemente abría /pagar/[id] en la
  // pestaña de la propia admin — el link nunca llegaba al paciente.
  // ── "Cobrar" sobre una reserva web sin pagar (ver tomarCobroReservaWeb en debt.ts) ──
  // La llaman la agenda al apretar "💳 Cobrar" y los botones de WhatsApp con data-tomar-cobro
  // (Por cobrar, Inicio). Responde JSON.
  if (action === 'tomar_cobro') {
    const id = form.get('id')?.toString() ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response(JSON.stringify({ ok: false }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    try {
      const tomada = await tomarCobroReservaWeb(id);
      if (tomada) await logInfo('bookings/tomar-cobro', 'Reserva web sin pagar pasada a cobro con link desde "Cobrar"', { bookingId: id });
      // Reserva web que ya pasó sus 30 min sin pagar: su hora ya se ofrece a otras y el link no la cobraría.
      let vencida = false;
      if (!tomada) {
        const { data: r } = await supabase.from('bookings').select('status, paid_at, created_by_admin, notes').eq('id', id).maybeSingle();
        vencida = !!r && r.status === 'pending_payment' && !r.paid_at && !r.created_by_admin && !/ComprobanteTransferencia|PagoSinAviso/.test(r.notes ?? '');
      }
      return new Response(JSON.stringify({ ok: true, vencida }), { headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      await logError('bookings/tomar-cobro', 'No se pudo preparar el cobro de la reserva web', { bookingId: id, error: e instanceof Error ? e.message : String(e) });
      return new Response(JSON.stringify({ ok: false }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }

  if (action === 'send_debt_email') {
    // dest puede venir sin "?" propio (ej. "/admin/deudas") — a diferencia de
    // otras acciones de este archivo, cuyo redirect siempre trae uno (ej.
    // "/admin/agenda?w=0"). Se arma el separador según corresponda para no
    // dejar una URL mal formada ("/admin/deudas&error=...").
    const sep = (extra: string) => dest + (dest.includes('?') ? '&' : '?') + extra;
    const patientId = form.get('patient_id')?.toString();
    if (!patientId) return redirect(sep('error=missing_fields'));

    const { data: patient } = await supabase.from('patients').select('id, name, email').eq('id', patientId).maybeSingle();
    if (!patient || !correoReal(patient.email)) return redirect(sep('error=patient_no_email'));

    // Sus reservas web sin pagar quedan aseguradas: no se liberan mientras paga este link.
    try { await tomarCobrosWebPorEmail(patient.email); }
    catch (e) { await logError('bookings/tomar-cobro', 'No se pudieron asegurar las reservas web antes del correo de cobro', { patientId, error: e instanceof Error ? e.message : String(e) }); }
    const debt = await getTotalOwedByEmail(patient.email);
    if (!debt.length) return redirect(sep('error=no_debt'));

    const total = debt.reduce((s, b) => s + (b.amount ?? 0), 0);
    const reqUrl  = new URL(request.url);
    const siteUrl = `${reqUrl.protocol}//${reqUrl.host}`;
    const payUrl  = `${siteUrl}/pagar/${patient.id}`;

    const res = await sendDebtReminderEmail({
      patientName: patient.name, patientEmail: patient.email,
      amount: total, sessionsCount: debt.length, payUrl,
    });
    if (!res.sent) return redirect(sep('error=email_failed&detail=' + encodeURIComponent(res.reason ?? '')));
    return redirect(sep('debt_email_sent=1'));
  }

  // ── Cambiar "Paga en consulta" a link de pago (20 oct 2026, ver consultaALink.ts) ──
  // Solo quita la marca: fecha, hora y monto quedan igual. Vuelve a la agenda con la sesión abierta y
  // el menú "💳 Cobrar" desplegado, para mandarle enseguida el link por WhatsApp o correo.
  if (action === 'consulta_a_link') {
    const id = form.get('id')?.toString();
    if (!id) return redirect(conParam(dest) + 'error=a_link_no_encontrada');
    // Con la sesión en la dirección, la agenda vuelve a abrir su panel (también si hubo error).
    const conSesion = /[?&]booking=/.test(dest) ? dest : conParam(dest) + 'booking=' + encodeURIComponent(id);
    const r = await cambiarConsultaALink(id);
    if (!r.ok) {
      return redirect(conParam(conSesion) + 'error=' + (r.error === 'guardar' ? 'guardar_reserva&detail=' + encodeURIComponent((r.detalle ?? '').slice(0, 200)) : 'a_link_' + r.error));
    }
    return redirect(conParam(conSesion) + 'saved=a-link&accion=cobrar');
  }

  // ── Anular deuda ─────────────────────────────────────────────────────────────
  // Para cuando la sesión no se va a cobrar (cortesía, error, acuerdo con el
  // paciente) — no la marca como pagada, solo deja de aparecer como pendiente.
  if (action === 'void_debt') {
    const id = form.get('id')?.toString();
    if (!id) return redirect(dest);
    const { error } = await supabase.from('bookings').update({ debt_voided: true }).eq('id', id);
    if (error?.code === '42703') return redirect(conParam(dest) + 'error=missing_migration');
    if (error) return redirect(conParam(dest) + 'error=anular_deuda&detail=' + encodeURIComponent(error.message.slice(0, 200)));
    // El evento de Google deja de verse rojo "Por pagar" (8 oct 2026): antes
    // seguía como deuda en el calendario. Queda gris (ni deuda ni pagada) y no
    // se avisa a la paciente.
    await markBookingDebtVoidedInCalendar(id);
    return redirect(dest);
  }

  // ── Anular pago (deshacer "Marcar como pagado") ──────────────────────────────
  // Para corregir un error al marcar una sesión como pagada. Vuelve a "Por
  // pagar"; no toca el status de la reserva ni la boleta si ya se emitió.
  if (action === 'unmark_paid') {
    const id = form.get('id')?.toString();
    if (!id) return redirect(dest);
    // Deshacer un "Sin costo" (17 oct 2026): la sesión vuelve al monto que tenía
    // antes (guardado en notes); si quedara en $0 no aparecería nunca como deuda.
    const cambios: Record<string, unknown> = { paid_at: null, payment_note: null };
    const { data: antes } = await supabase.from('bookings').select('payment_note, amount, notes, mp_payment_id').eq('id', id).maybeSingle();
    // Transferencia que no llegó (28 oct 2026): sin el número de pago "transferencia-…" la tarea
    // "Revisar en tu banco" no vuelve si después se confirma a mano.
    if (String(antes?.mp_payment_id ?? '').startsWith('transferencia-')) cambios.mp_payment_id = null;
    // Cobro de SumUp asociado por error (18 nov 2026): el cobro vuelve a quedar libre para asociarlo bien.
    const codigoSumUp = String(antes?.mp_payment_id ?? '').startsWith('sumup-') ? String(antes!.mp_payment_id).slice(6) : null;
    if (codigoSumUp) {
      // Antes de quitar el pago: que la revisión de cada 5 min ya no lo vuelva a asociar solo.
      try { await marcarManualSumUp(codigoSumUp); }
      catch (e) {
        console.error('[unmark_paid] sumup manual:', (e as Error).message);
        return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent('el pago con tarjeta sigue registrado'));
      }
      cambios.mp_payment_id = null;
    }
    // Cobros de SumUp asociados a esta sesión sin boleta (20 nov 2026): vuelven a "por asociar".
    let sinBoletaSueltos: string[] = [];
    try { sinBoletaSueltos = await sinBoletaDeSesion(id); }
    catch (e) {
      console.error('[unmark_paid] sumup sin boleta:', (e as Error).message);
      return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent('el cobro con tarjeta sigue asociado'));
    }
    const montoAntes = new RegExp(`^${MARCA_MONTO_SIN_COSTO} (\\d+)$`, 'm').exec(antes?.notes ?? '');
    const restaurarMonto = antes?.payment_note === SIN_COSTO && !(antes.amount > 0) && !!montoAntes;
    if (restaurarMonto) cambios.amount = parseInt(montoAntes![1]);
    const { error } = await supabase.from('bookings')
      .update(cambios)
      .eq('id', id);
    if (error?.code === '42703') return redirect(conParam(dest) + 'error=missing_migration');
    // Si no se guardó, el calendario no se pone rojo (8 oct 2026): antes quedaba
    // "Por pagar" en Google mientras la base la seguía teniendo pagada.
    if (error) return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent(error.message.slice(0, 200)));
    if (restaurarMonto) await quitarLineasNotas(id, [MARCA_MONTO_SIN_COSTO]);
    try { await markBookingPaidInCalendar(id, false); } catch (e) { console.error('[unmark_paid] calendar:', e); }
    // Sin pago no hay boleta programada (8 oct 2026): si se vuelve a marcar
    // pagada, se decide de nuevo con "Emitir boleta".
    await quitarLineasNotas(id, [MARCA_PROGRAMADA]);
    // Comprobante de transferencia (28 oct 2026): si no llegó el dinero y se anula el pago, la paciente
    // tiene que poder pagar de nuevo; con la marca, /pagar le decía para siempre "lo estoy revisando".
    await quitarLineasNotas(id, [MARCA_COMPROBANTE, MARCA_TRANSFERENCIA_POR_REVISAR, MARCA_TRANSFERENCIA_REVISADA,
      // Revisión del correo del banco (22 nov 2026, gmailBanco.ts) y avisos de la hora con link pagada.
      MARCA_ESPERA_BANCO, MARCA_BANCO_OK, MARCA_BANCO_DUDOSO, MARCA_BANCO_NO, MARCA_TITULAR, MARCA_BOLETA_DATOS, MARCA_SIN_BOLETA_A_PROPOSITO]);
    if (codigoSumUp) await anularPagoSumUp(codigoSumUp).catch((e) => console.error('[unmark_paid] sumup:', e));
    for (const c of sinBoletaSueltos) await soltarSinBoleta(c).catch((e) => console.error('[unmark_paid] sumup sin boleta:', e));
    return redirect(dest);
  }

  // ── Marcar / quitar inasistencia ──────────────────────────────────────────────
  // Independiente del pago y del estado de la reserva: el paciente no llegó.
  if (action === 'mark_no_show' || action === 'unmark_no_show') {
    const id = form.get('id')?.toString();
    if (!id) return redirect(dest);
    const { error } = await supabase.from('bookings')
      .update({ no_show: action === 'mark_no_show' })
      .eq('id', id);
    if (error?.code === '42703') return redirect(conParam(dest) + 'error=missing_migration');
    // Error visible (8 oct 2026): antes volvía igual que si se hubiera guardado.
    if (error) return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent(error.message.slice(0, 200)));
    return redirect(dest);
  }

  // ── Cancelar reserva ────────────────────────────────────────────────────────
  // "Avisar a la paciente por correo" (notify_patient) viene DESMARCADA por defecto: solo si Vale la
  // marca sale el correo de anulación (decisión del 19 oct 2026, ver src/lib/anularReserva.ts).
  if (action === 'cancel') {
    const id = form.get('id')?.toString();
    if (!id) return redirect(dest);
    const r = await anularReserva(id, { avisar: quiereAvisar(form.get('notify_patient')) });
    if (!r.ok) return redirect(conParam(dest) + 'error=cancelar&detail=' + encodeURIComponent(r.error.slice(0, 200)));
    return redirect(conParam(dest) + 'saved=anulada&correo=' + r.correo);
  }

  // ── Reagendar reserva ───────────────────────────────────────────────────────
  // notify_patient (opcional): si viene marcado, le avisa por correo la nueva
  // fecha/hora — pedido explícito de Valentina para poder elegir caso a caso
  // (no siempre corresponde avisar, ej. si ya se coordinó por WhatsApp).
  if (action === 'reschedule') {
    const id            = form.get('id')?.toString();
    const session_date  = form.get('session_date')?.toString() ?? '';
    // Cualquier minuto (20 oct 2026): "07:53" vale igual que "07:50".
    const session_time  = normalizarHora(form.get('session_time')?.toString()) ?? '';
    const notifyPatient = form.get('notify_patient') === 'on';
    // Valentina ya vio el aviso "se cruza con…" y eligió reagendar igual.
    const forzarCruce   = form.get('forzar_cruce') === '1';

    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(session_date) || !session_time) return redirect(conParam(dest) + 'error=hora_invalida');

    const { data: booking } = await supabase.from('bookings').select('*').eq('id', id).single();
    // ¿La hora nueva se cruza con otra sesión? (con su duración, sin contar esta misma)
    // Fuera de su horario no se revisa: desde el panel ella puede agendar a cualquier hora.
    const conflict = await chocaConOtraSesion(session_date, session_time, booking?.duration_min ?? 50, id);
    // error=cruce (no "conflict"): el banner invita a reintentar y agendar igual con el aviso.
    if (conflict && !forzarCruce) return redirect(conParam(dest) + 'error=cruce');

    // Cruce aceptado → fuera de la regla "sin cruces" de la base; si una sesión que
    // estaba cruzada se mueve a una hora libre, vuelve a quedar protegida.
    const marcaCruce = conflict ? { [CRUCE_PERMITIDO]: true } : booking?.[CRUCE_PERMITIDO] === true ? { [CRUCE_PERMITIDO]: false } : {};
    const { error: updErr } = await supabase.from('bookings')
      .update({ session_date, session_time, ...marcaCruce }).eq('id', id);
    // Si no se guardó, no se toca el calendario ni se avisa a la paciente.
    if (conflict && (updErr?.code === '42703' || updErr?.code === '23505' || updErr?.code === '23P01')) return redirect(conParam(dest) + 'error=cruce_bloqueado');
    if (updErr?.code === '23505' || updErr?.code === '23P01') return redirect(conParam(dest) + 'error=conflict');
    if (updErr) return redirect(conParam(dest) + 'error=insert_failed&detail=' + encodeURIComponent(updErr.message.slice(0, 200)));
    // Nueva fecha: se borran las marcas de recordatorio para que le llegue uno para la fecha nueva.
    await quitarLineasNotas(id, ['RecordatorioEnviado', 'RecordatorioWhatsAppEnviado']);
    // Hora con link sin pagar (22 nov 2026): el plazo de retención se recalcula para la hora nueva.
    await recalcularRetencionHora(id, session_date, session_time).catch((e) => console.error('[reschedule] retención:', e));
    // notifyPatient también decide si Google le manda la invitación actualizada.
    try { await rescheduleBookingInCalendar(id, session_date, session_time, booking?.duration_min ?? undefined, notifyPatient); } catch (e) { console.error('[reschedule] gcal:', e); }

    if (notifyPatient && booking?.patient_email) {
      let svcName: string | undefined;
      if (booking.service_id) {
        const { data: svc } = await supabase.from('services_catalog').select('name').eq('id', booking.service_id).maybeSingle();
        svcName = svc?.name;
      }
      try {
        await sendSessionUpdatedEmail({
          patient_name: booking.patient_name, patient_email: booking.patient_email,
          reason: 'Tu sesión fue reagendada', session_type: booking.session_type,
          session_date, session_time, amount: booking.amount, service_name: svcName,
          sesion_id: booking.id ?? undefined,
        });
      } catch (e) { console.error('[reschedule] email:', e); }
    }
    return redirect(dest);
  }

  // ── Renombrar sesión (nombre personalizado, igual que Encuadrado) ───────────
  if (action === 'rename_session') {
    const id    = form.get('id')?.toString();
    const title = form.get('title')?.toString()?.trim() ?? '';
    if (!id) return redirect(dest);
    const { data: booking } = await supabase.from('bookings').select('patient_name, google_event_id').eq('id', id).maybeSingle();
    const { error } = await supabase.from('bookings').update({ custom_title: title || null }).eq('id', id);
    if (error?.code === '42703') return redirect(conParam(dest) + 'error=missing_migration');
    // Si no se guardó, no se cambia el título en Google (8 oct 2026).
    if (error) return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent(error.message.slice(0, 200)));
    // Si el evento ya existe en Google Calendar, refleja el nombre nuevo ahí
    // también — antes esto solo quedaba guardado en la base de datos.
    if (title && booking?.google_event_id) {
      try { await retitleBookingInCalendar(id, `${title} — ${booking.patient_name}`); } catch (e) { console.error('[rename_session] calendar:', e); }
    }
    return redirect(dest);
  }

  // ── Editar monto de una sesión ya agendada ──────────────────────────────────
  if (action === 'update_amount') {
    const id     = form.get('id')?.toString();
    const amount = parseInt(form.get('amount')?.toString() ?? '');
    if (!id || isNaN(amount) || amount <= 0) return redirect(conParam(dest) + 'error=invalid_amount');
    // Error visible (8 oct 2026): antes volvía como si el monto se hubiera guardado.
    const { error: amtErr } = await supabase.from('bookings').update({ amount }).eq('id', id);
    if (amtErr) return redirect(conParam(dest) + 'error=guardar_reserva&detail=' + encodeURIComponent(amtErr.message.slice(0, 200)));
    return redirect(dest);
  }

  // ── Cambiar el servicio agendado de una sesión ya creada ────────────────────
  // Recalcula el monto al precio del nuevo servicio (se puede ajustar después
  // con "Editar monto" si corresponde un valor distinto) y avisa al paciente
  // por correo del cambio — pedido explícito de Valentina.
  if (action === 'change_service') {
    const id        = form.get('id')?.toString();
    const serviceId = form.get('service_id')?.toString();
    if (!id || !serviceId) return redirect(dest);

    const { data: booking } = await supabase.from('bookings').select('*').eq('id', id).single();
    if (!booking) return redirect(dest);
    const { data: svc } = await supabase.from('services_catalog').select('*').eq('id', serviceId).single();
    if (!svc) return redirect(conParam(dest) + 'error=service_not_found');

    // Mantiene la modalidad actual (online/presencial) si el nuevo servicio
    // admite ambas; si el servicio es de una sola modalidad, usa esa.
    const wasOnline   = booking.session_type.includes('online');
    const svcModality = svc.modality === 'ambos' ? (wasOnline ? 'online' : 'presencial') : svc.modality;
    const sessionType = svc.type === 'pareja' ? `pareja-${svcModality}` : svcModality;
    // Si ya se pagó o ya hay un link de pago enviado, el monto queda como
    // estaba: es lo que la paciente pagó (o va a pagar) y lo que va en la boleta.
    const montoComprometido = !!booking.paid_at || !!booking.mp_preference_id;
    // Pack (8 oct 2026): el precio del servicio es el total del pack y antes
    // quedaba entero en esta única sesión. Se usa la parte por sesión, igual
    // que create-admin (total / N, redondeado hacia abajo).
    const packRaw  = parseInt(form.get('pack_sessions')?.toString() ?? '1');
    const packN    = Math.min(Math.max(isNaN(packRaw) ? 1 : packRaw, 1), 52);
    // "||" y no "??" (8 oct 2026): un servicio "ambos" con un precio en blanco
    // guarda 0 (no null) y la sesión quedaba en $0. Igual que create-admin.
    const precioSvc = svc.modality === 'ambos'
      ? (svcModality === 'online' ? (svc.price_online || svc.price) : (svc.price_presencial || svc.price))
      : svc.price;
    const amount = montoComprometido ? booking.amount : (precioSvc == null ? precioSvc : Math.floor(Number(precioSvc) / packN));

    // Duración según la modalidad, igual que el precio (servicio "ambos" puede durar distinto online/presencial).
    const durNueva = (svc.modality === 'ambos' ? (svcModality === 'online' ? svc.duration_min_online : svc.duration_min_presencial) : null) ?? svc.duration_min;
    const cambiaDuracion = !!durNueva && Number(durNueva) !== Number(booking.duration_min ?? 50);
    // Más larga, la sesión puede quedar encima de la siguiente (8 oct 2026):
    // mismo control que "reagendar". No aplica a cobros sin fecha (2099) ni a
    // sesiones canceladas/vencidas, que no ocupan horario.
    const ocupaHorario = booking.session_date !== '2099-12-31' && !['cancelled', 'expired'].includes(booking.status);
    // Una sesión que Valentina ya agendó cruzada a propósito (cruce_permitido) no se frena aquí.
    if (cambiaDuracion && ocupaHorario && booking[CRUCE_PERMITIDO] !== true) {
      const conflict = await chocaConOtraSesion(booking.session_date, String(booking.session_time).slice(0, 5), Number(durNueva), id);
      if (conflict) return redirect(conParam(dest) + 'error=conflict');
    }
    const { error } = await supabase.from('bookings')
      .update({ service_id: serviceId, session_type: sessionType, amount, ...(durNueva ? { duration_min: durNueva } : {}) })
      .eq('id', id);
    if (error?.code === '42703') return redirect(conParam(dest) + 'error=missing_migration');
    if (error) {
      await logWarn('admin/cambiar-servicio', 'No se pudo cambiar el servicio de la sesión', { bookingId: id, error: error.message });
      return redirect(conParam(dest) + 'error=cambio_servicio');
    }

    // Si el evento ya existe en Google Calendar, refleja el servicio nuevo ahí
    // también. Si la sesión tenía un nombre personalizado (custom_title), se
    // respeta ese en vez de pisarlo con el nombre del servicio.
    if (booking.google_event_id) {
      const calendarLabel = booking.custom_title || svc.name;
      try { await retitleBookingInCalendar(id, `${calendarLabel} — ${booking.patient_name}`); } catch (e) { console.error('[change_service] calendar:', e); }
      // Duración nueva: el evento termina a la hora correcta (8 oct 2026);
      // antes quedaba con el largo del servicio anterior. Misma función que "reagendar".
      if (cambiaDuracion && booking.session_date !== '2099-12-31') {
        // Mismo criterio que el correo de abajo: solo se avisa si la sesión sigue vigente y es de hoy en adelante.
        const avisarCal = !['cancelled', 'expired'].includes(booking.status) && booking.session_date >= todayCL();
        try { await rescheduleBookingInCalendar(id, booking.session_date, String(booking.session_time).slice(0, 5), Number(durNueva), avisarCal); } catch (e) { console.error('[change_service] calendar duración:', e); }
      }
      // Cambió la modalidad (30 oct 2026, caso Werner: sesión online con la dirección de la consulta en la
      // invitación): ubicación y descripción de la modalidad nueva; Google le avisa si la sesión sigue vigente.
      const nowOnline = sessionType.includes('online');
      if (nowOnline !== wasOnline && booking.session_date !== '2099-12-31') {
        const avisarCal = !['cancelled', 'expired'].includes(booking.status) && booking.session_date >= todayCL();
        try { await actualizarModalidadEnCalendario(id, avisarCal); }
        catch (e) { await logError('admin/cambiar-servicio', 'Cambió la modalidad pero no se pudo actualizar la ubicación del evento en Google Calendar', { bookingId: id, error: e instanceof Error ? e.message : String(e) }); }
      }
      // Pasó de presencial a online (auditoría 28 oct 2026): el evento no tenía Meet y el correo de abajo
      // dice que el link está en la invitación. Se agrega igual que "Ingresar a Google Meet" (generate-meet.ts).
      const tieneMeet = /(?:^|\n)\s*Meet: https:\/\/meet\.google\.com\//.test(booking.notes ?? '');
      if (!wasOnline && sessionType.includes('online') && !tieneMeet && booking.session_date !== '2099-12-31') {
        try {
          const auth = await getValidAccessToken();
          const link = auth ? await agregarMeetAEvento(auth.token, auth.calendarId, booking.google_event_id) : null;
          if (link) await cambiarNotas(id, (n) => {
            const sinMeet = n.split('\n').filter(l => !/^\s*Meet:/.test(l)).join('\n').trim();
            return `${sinMeet ? sinMeet + '\n' : ''}Meet: ${link}`;
          });
        } catch (e) {
          await logWarn('admin/cambiar-servicio', 'La sesión pasó a online pero no se pudo agregar el Meet; usa «Ingresar a Google Meet» en la sesión', { bookingId: id, error: e instanceof Error ? e.message : String(e) });
        }
      }
    }

    // Aviso a la paciente solo si la sesión sigue vigente y es de hoy en adelante.
    const vigente = !['cancelled', 'expired'].includes(booking.status)
      && booking.session_date !== '2099-12-31' && booking.session_date >= todayCL();
    if (booking.patient_email && vigente) {
      try {
        await sendSessionUpdatedEmail({
          patient_name: booking.patient_name, patient_email: booking.patient_email,
          // Las indicaciones (Meet o dirección) van en el correo; si cambió la modalidad, el asunto lo dice.
          reason: sessionType.includes('online') !== wasOnline
            ? (sessionType.includes('online') ? 'Tu sesión ahora es online' : 'Tu sesión ahora es presencial')
            : 'Se actualizó el servicio de tu sesión',
          session_type: sessionType,
          session_date: booking.session_date, session_time: booking.session_time,
          amount, service_name: svc.name,
          sesion_id: booking.id ?? undefined,
        });
      } catch (e) { console.error('[change_service] email:', e); }
    }
    return redirect(dest);
  }

  // ── Crear reserva manual (modal simple, tipo legacy) ─────────────────────
  if (action === 'create') {
    const session_type  = form.get('session_type')?.toString() ?? '';
    const session_date  = form.get('session_date')?.toString() ?? '';
    const rawTime       = form.get('session_time')?.toString() ?? '';
    const custom_time   = form.get('custom_time')?.toString() ?? '';
    const session_time  = rawTime === 'custom' ? custom_time : rawTime;
    const patient_name  = form.get('patient_name')?.toString()?.trim() ?? '';
    const patient_email = form.get('patient_email')?.toString()?.trim().toLowerCase() ?? '';
    const patient_phone = form.get('patient_phone')?.toString()?.trim() ?? '';
    const notes         = form.get('notes')?.toString()?.trim() ?? '';
    // Precio manual opcional: si la admin lo especifica, tiene prioridad sobre el
    // precio por defecto del servicio (que sigue calculándose y mostrándose como base).
    const overrideRaw   = form.get('amount_override')?.toString()?.trim() ?? '';
    const overrideAmount = overrideRaw && !isNaN(parseInt(overrideRaw)) && parseInt(overrideRaw) > 0
      ? parseInt(overrideRaw) : null;

    if (!session_type || !session_date || !session_time || !patient_name || !patient_email || !patient_phone) {
      return redirect(conParam(dest) + 'error=missing_fields');
    }
    if (!normalizarTelefono(patient_phone)) return redirect(conParam(dest) + 'error=telefono_invalido');

    // Precio por defecto: SIEMPRE desde services_catalog (fuente autoritativa y
    // actualizada desde /admin/servicios). Antes se leía de una fila vieja en
    // `settings` o de un array hardcodeado en el código (`pricingPlans`), ambos
    // desactualizados — eso causaba que se agendara a un precio antiguo/incorrecto.
    const svcType     = session_type.startsWith('pareja') ? 'pareja' : 'individual';
    const svcModality = session_type.includes('online') ? 'online' : 'presencial';
    const { data: matchedSvc } = await supabase
      .from('services_catalog')
      .select('*')
      .eq('type', svcType)
      .in('modality', [svcModality, 'ambos'])
      .eq('visible', true)
      .order('sort_order', { ascending: true })
      .limit(1)
      .maybeSingle();

    let defaultAmount = 0;
    if (matchedSvc) {
      defaultAmount = matchedSvc.modality === 'ambos'
        // "||": un precio en blanco de un servicio "ambos" se guarda como 0 (8 oct 2026).
        ? (svcModality === 'online' ? (matchedSvc.price_online || matchedSvc.price) : (matchedSvc.price_presencial || matchedSvc.price))
        : matchedSvc.price;
    } else {
      // Fallback legacy, solo si no hay ningún servicio visible que calce (no debería pasar en operación normal).
      const { data: priceRows } = await supabase.from('settings').select('key, value')
        .eq('key', `price_${session_type.replace(/-/g, '_')}`);
      const settingsPrice = priceRows?.[0]?.value ? parseInt(priceRows[0].value) : null;
      const plan = pricingPlans.find(p => p.id === session_type);
      defaultAmount = (settingsPrice && !isNaN(settingsPrice)) ? settingsPrice : (plan?.price ?? 0);
    }

    const amount = overrideAmount ?? defaultAmount;

    const basePayload: Record<string, unknown> = {
      session_type, session_date, session_time,
      patient_name, patient_email, patient_phone: normalizarTelefono(patient_phone) ?? patient_phone,
      notes: notes || null,
      status: 'confirmed', payment_method: 'manual', amount,
      created_by_admin: true, // creada desde el panel admin: nunca debe auto-eliminarse por falta de pago
    };
    if (matchedSvc) basePayload.service_id = matchedSvc.id;

    let { data: booking, error } = await supabase.from('bookings').insert(basePayload).select().single();
    if (error?.code === '42703') {
      // Columna(s) nueva(s) todavía no existen en la base de datos — reintenta sin ellas
      // para no romper el agendamiento (degradación igual que en el resto del archivo).
      const { created_by_admin: _c, service_id: _s, ...retryPayload } = basePayload;
      const retry = await supabase.from('bookings').insert(retryPayload).select().single();
      booking = retry.data; error = retry.error;
    }

    if (error || !booking) return redirect(conParam(dest) + 'error=conflict');
    try { await syncBookingToCalendar(booking); } catch (e) { console.error('[create] sync:', e); }
    try { await upsertPatientFromBooking({ ...booking, rut: booking.patient_rut }); } catch (e) { console.error('[create] patient:', e); }
    return redirect(dest);
  }

  // ── Crear desde panel admin (booking panel, con packs y servicio) ──────────
  if (action === 'create-admin') {
    const service_id      = form.get('service_id')?.toString() ?? '';
    const patient_id      = form.get('patient_id')?.toString() ?? '';
    const session_date    = form.get('session_date')?.toString() ?? '';
    // Cualquier minuto (20 oct 2026): "07:53" vale igual que "07:50".
    const session_time    = normalizarHora(form.get('session_time')?.toString()) ?? '';
    // Valentina ya vio el aviso "se cruza con…" y eligió agendar igual.
    const forzarCruce     = form.get('forzar_cruce') === '1';
    const sessions_raw    = parseInt(form.get('sessions_count')?.toString() ?? '1');
    const sessions_count  = Math.min(Math.max(isNaN(sessions_raw) ? 1 : sessions_raw, 1), 52);
    const modality_choice = form.get('modality_choice')?.toString() ?? 'presencial';
    const sendConf        = form.get('send_confirmation') !== null;
    // Comunicaciones al paciente (sección del panel "Agendar hora"): cada una se
    // guarda como columna propia de la reserva, independiente de las demás.
    const remEmailOn      = form.get('reminder_email_enabled') !== null;
    const remWhatsappOn   = form.get('whatsapp_reminder_enabled') !== null;
    const evalEmailOn     = form.get('evaluation_email_enabled') !== null;
    const reviewEmailOn   = form.get('review_email_enabled') !== null;
    // Modo de pago: 'manual' (pago en consulta, confirma de una), 'link' (envía
    // link de pago Flow) o 'free' (sin costo, ej. obra social: $0 y queda como
    // pagada, para que el paciente reciba igual Pasos a seguir y el consentimiento).
    const pmRaw           = form.get('payment_mode')?.toString();
    const payment_mode    = pmRaw === 'link' ? 'link' : pmRaw === 'free' ? 'free' : pmRaw === 'hora' ? 'hora' : 'manual';
    const notesText        = form.get('notes')?.toString()?.trim() ?? '';

    if (!service_id || !session_date || !session_time) {
      return redirect(conParam(dest) + 'error=missing_fields');
    }

    // Lookup service
    const { data: svc } = await supabase
      .from('services_catalog').select('*').eq('id', service_id).single();
    if (!svc) return redirect(conParam(dest) + 'error=service_not_found');

    // ── Link a ESTA hora (22 nov 2026, src/lib/horaLink.ts): solo nombre + correo o teléfono ──
    // Una sola sesión, retenida el plazo de Configuración; Vale manda el link (copiar o WhatsApp).
    if (payment_mode === 'hora') {
      let nombreH = form.get('patient_name')?.toString()?.trim() ?? '';
      let correoH = form.get('patient_email')?.toString()?.trim().toLowerCase() ?? '';
      let telH    = form.get('patient_phone')?.toString()?.trim() ?? '';
      if (patient_id && patient_id !== '_new') {
        const { data: p } = await supabase.from('patients').select('name, email, phone').eq('id', patient_id).maybeSingle();
        if (p) { nombreH = p.name ?? nombreH; correoH = (p.email ?? correoH).toLowerCase(); telH = p.phone ?? telH; }
      }
      // Datos opcionales de la paciente nueva (28 dic 2026): se guardan en su ficha; lo que falte queda en Pendientes.
      const nuevaH = !patient_id || patient_id === '_new';
      const gH = (k: string) => (nuevaH ? form.get(k)?.toString()?.trim() ?? '' : '');
      const sinRutH = gH('sin_rut') === '1';
      if (!sinRutH && gH('patient_rut') && !rutValido(gH('patient_rut'))) return redirect(conParam(dest) + 'error=rut_invalido');
      const emergH = gH('emergency_phone') ? normalizarTelefono(gH('emergency_phone')) : '';
      if (emergH === null) return redirect(conParam(dest) + 'error=telefono_invalido');
      const overrideH = parseInt(form.get('amount_override')?.toString() ?? '', 10);
      const reqUrlH = new URL(request.url);
      const r = await crearHoraConLink({
        canal: form.get('origen_canal')?.toString() || null,
        servicio: svc.id, fecha: session_date, hora: session_time, nombre: nombreH,
        telefono: telH || null, correo: correoH || null, origen: 'panel',
        modalidad: modality_choice === 'online' ? 'online' : 'presencial',
        monto: Number.isFinite(overrideH) && overrideH > 0 ? overrideH : null,
        ficha: nuevaH ? {
          rut: sinRutH ? RUT_EXTRANJERO_SII : (gH('patient_rut') ? limpiarRut(gH('patient_rut')) : null), sin_rut: sinRutH,
          address: gH('patient_address'), comuna: gH('patient_comuna'), emergency_name: gH('emergency_name'), emergency_phone: emergH,
          ...(sinRutH ? { doc_tipo: gH('doc_tipo'), doc_numero: gH('doc_numero'), doc_pais: gH('doc_pais') } : {}),
        } : undefined,
        permitirCruce: forzarCruce, siteUrl: `${reqUrlH.protocol}//${reqUrlH.host}`,
      });
      if (!r.ok) {
        const codigo = r.codigo === 'ocupada' ? 'slot_conflict' : r.codigo === FALTA_MIGRACION_HORA ? 'falta_0028' : 'hora_link';
        return redirect(conParam(dest) + `error=${codigo}&detail=${encodeURIComponent(r.error)}`);
      }
      // Solo el id en la URL (nada de nombre ni mensaje): la agenda arma el aviso con el link desde la base.
      return redirect(conParam(dest) + `hora_creada=${r.bookingId}&hl_correo=${r.correoEnviado ? '1' : '0'}`);
    }

    // Patient info: from patients table OR form fields
    let finalName  = form.get('patient_name')?.toString()?.trim()  ?? '';
    let finalEmail = form.get('patient_email')?.toString()?.trim().toLowerCase() ?? '';
    let finalPhone = form.get('patient_phone')?.toString()?.trim() ?? '';
    // RUT: necesario para poder emitir la boleta de honorarios sola cuando el
    // paciente pague el link. Si es un paciente ya existente, se usa el RUT de
    // su ficha; si es nuevo, el que se haya escrito en el formulario (opcional).
    let finalRut   = form.get('patient_rut')?.toString()?.trim() ?? '';

    if (patient_id && patient_id !== '_new') {
      const { data: p } = await supabase
        .from('patients').select('name, email, phone, rut').eq('id', patient_id).single();
      if (p) { finalName = p.name; finalEmail = p.email ?? finalEmail; finalPhone = p.phone ?? finalPhone; finalRut = p.rut ?? finalRut; }
      // Ficha sin ningún correo: pasa a tener su correo interno (sinCorreo.ts), para que sus sesiones queden en ella.
      if (p && !p.email && !finalEmail) {
        const interno = nuevoCorreoInterno();
        const { error: eInt } = await supabase.from('patients').update({ email: interno }).eq('id', patient_id).is('email', null);
        if (!eInt) finalEmail = interno;
      }
    }

    if (!finalName) return redirect(conParam(dest) + 'error=missing_fields');

    // Paciente NUEVA creada desde aquí: basta el nombre y el teléfono o el correo (Valentina, 28 dic 2026;
    // antes todo era obligatorio). Lo que falte queda en los Pendientes de su ficha. Sin RUT (extranjera/o): documento de su país, y
    // la boleta sale con el RUT genérico del SII para extranjeros.
    const nuevaFicha = !patient_id || patient_id === '_new';
    // Sin correo (28 dic 2026): todo se le manda por WhatsApp. Si ya tenía ficha (mismo teléfono y
    // mismo nombre) se usa esa; si no, una nueva con su correo interno (sinCorreo.ts).
    if (nuevaFicha && !finalEmail) {
      const telSC = normalizarTelefono(finalPhone);
      if (!telSC) return redirect(conParam(dest) + 'error=telefono_invalido');
      finalEmail = (await fichaPorTelefono(telSC, finalName))?.email || nuevoCorreoInterno();
    }
    const fv = (k: string) => form.get(k)?.toString()?.trim() ?? '';
    const sinRutNueva = nuevaFicha && form.get('sin_rut') === '1';
    const fichaExtra = {
      address: fv('patient_address'), comuna: fv('patient_comuna'),
      emergency_name: fv('emergency_name'), emergency_phone: fv('emergency_phone'),
      sin_rut: sinRutNueva,
      doc_tipo: sinRutNueva ? fv('doc_tipo') : null, doc_numero: sinRutNueva ? fv('doc_numero') : null, doc_pais: sinRutNueva ? fv('doc_pais') : null,
    };
    if (nuevaFicha) {
      if (sinRutNueva) finalRut = RUT_EXTRANJERO_SII;
      // El RUT se valida solo si viene escrito: hace falta recién para la boleta.
      if (!sinRutNueva && finalRut && !rutValido(finalRut)) return redirect(conParam(dest) + 'error=rut_invalido');
      // Contacto de emergencia opcional (11 oct 2026): el teléfono se valida solo si viene.
      const telOk = finalPhone ? normalizarTelefono(finalPhone) : '';
      const emergOk = fichaExtra.emergency_phone ? normalizarTelefono(fichaExtra.emergency_phone) : '';
      if (telOk === null || emergOk === null) return redirect(conParam(dest) + 'error=telefono_invalido');
      finalPhone = telOk; fichaExtra.emergency_phone = emergOk;
      finalRut = sinRutNueva || !finalRut ? finalRut : limpiarRut(finalRut);
    }

    // Determine session_type from service modality
    const svcModality = svc.modality === 'ambos' ? modality_choice : svc.modality;
    const sessionType = svc.type === 'pareja' ? `pareja-${svcModality}` : svcModality;

    // Precio manual opcional: si la admin lo especifica, reemplaza el precio del
    // servicio como total del pack (se sigue repartiendo entre las sesiones igual).
    const overrideRaw    = form.get('amount_override')?.toString()?.trim() ?? '';
    const overrideAmount = overrideRaw && !isNaN(parseInt(overrideRaw)) && parseInt(overrideRaw) > 0
      ? parseInt(overrideRaw) : null;

    // Precio por sesión: se reparte el total del pack entre las N sesiones para
    // que CADA sesión tenga su propio monto y pueda emitirse una boleta por sesión
    // (necesario para el reembolso en la isapre). El resto de la división lo
    // absorbe la primera sesión, así la suma cuadra exactamente con el total.
    // Precio y duración según la modalidad elegida (igual que la agenda web y
    // "cambiar servicio"); antes se usaba siempre el precio base del servicio.
    const precioModalidad = svc.modality === 'ambos'
      ? (svcModality === 'online' ? (svc.price_online || svc.price) : (svc.price_presencial || svc.price))
      : svc.price;
    const totalPrice     = payment_mode === 'free' ? 0 : (overrideAmount ?? precioModalidad);
    if (payment_mode !== 'free' && (!Number.isFinite(totalPrice) || totalPrice < 100)) return redirect(conParam(dest) + 'error=precio_invalido');
    const durMin         = (svc.modality === 'ambos'
      ? (svcModality === 'online' ? svc.duration_min_online : svc.duration_min_presencial)
      : null) ?? svc.duration_min ?? 50;
    const perSessionBase = Math.floor(totalPrice / sessions_count);
    const remainder      = totalPrice - perSessionBase * sessions_count;
    // Sin costo: lo que costaría cada sesión normalmente (se guarda en notes para
    // que "Anular pago" la devuelva a su precio real).
    const precioNormal = overrideAmount ?? precioModalidad;
    const montoNormalSesion = (creadasAntes: number) => {
      if (!Number.isFinite(precioNormal) || !(precioNormal > 0)) return 0;
      const base = Math.floor(precioNormal / sessions_count);
      return base + (creadasAntes === 0 ? precioNormal - base * sessions_count : 0);
    };

    // Notification email — si el setting no está configurado, se usa el correo
    // real de Valentina (nunca se manda a un tercero al azar ni se pierde el aviso).
    const { data: settingsRows } = await supabase.from('settings').select('key, value').in('key', ['notification_email']);
    const notifEmail = settingsRows?.find((r: { key: string }) => r.key === 'notification_email')?.value || ADMIN_EMAIL_FALLBACK;

    // Validar el link de pago ANTES de crear las reservas: antes se creaban y
    // después se avisaba "necesita un correo", y quedaba una reserva fantasma
    // (esperando pago, que nunca vence) bloqueando esa hora.
    if (payment_mode === 'link') {
      if (!finalEmail) return redirect(conParam(dest) + 'error=need_email');
      const { data: fe } = await supabase.from('settings').select('value').eq('key', 'flow_enabled').maybeSingle();
      if (fe?.value === 'false') return redirect(conParam(dest) + 'error=flow_disabled');
    }

    const bookingIds: string[] = [];
    let conflictCount = 0;
    let cruceBloqueado = false;
    let lastInsertError: string | null = null;

    // Fechas del pack y cuáles chocan con otra sesión (considera la duración).
    // Las que chocan se saltan y se AVISA (antes se saltaban en silencio). Cada
    // sesión creada lleva su parte del precio; el link cobra solo las creadas.
    let creadas = 0;           // sesiones insertadas con éxito
    // Fecha de la primera sesión que SÍ se creó (si la primera chocaba y se
    // saltó, los correos no deben anunciar esa fecha).
    let primeraFecha = '';
    let totalCobrado = 0;      // suma real de lo insertado (lo que se cobra)
    for (let i = 0; i < sessions_count; i++) {
      const d = new Date(`${session_date}T00:00:00`);
      d.setDate(d.getDate() + i * 7);
      const bDate = d.toISOString().split('T')[0];

      // Si no se puede comprobar, el índice único de la base igual impide dos
      // reservas a la misma hora.
      const conflict = await chocaConOtraSesion(bDate, session_time, durMin);

      // Sin "agendar igual": la que choca se salta (el pack sigue) y se avisa.
      if (conflict && !forzarCruce) { conflictCount++; continue; }
      // El resto de la división va en la primera sesión que SÍ se crea.
      const montoSesion = perSessionBase + (creadas === 0 ? remainder : 0);

      const payload: Record<string, unknown> = {
        session_type:   sessionType,
        service_id:     svc.id,
        session_date:   bDate,
        session_time,
        patient_name:   finalName,
        patient_email:  finalEmail,
        patient_phone:  finalPhone,
        patient_rut:    finalRut || null,
        // Pago en consulta: marca para que no se trate como hora por pagar con link (19 oct 2026, ver pagoEnConsulta.ts).
        notes:          (payment_mode === 'free' && montoNormalSesion(creadas) > 0
                          ? [notesText, `${MARCA_MONTO_SIN_COSTO} ${montoNormalSesion(creadas)}`].filter(Boolean).join('\n')
                          : payment_mode === 'manual'
                          ? [notesText, MARCA_PAGO_EN_CONSULTA].filter(Boolean).join('\n')
                          : notesText) || null,
        status:         payment_mode === 'link' ? 'pending_payment' : 'confirmed',
        payment_method: payment_mode === 'link' ? 'flow' : 'manual',
        amount:         montoSesion,
        ...(payment_mode === 'free' ? { paid_at: new Date().toISOString(), payment_note: SIN_COSTO } : {}),
        duration_min:   durMin,
        created_by_admin: true, // creada desde el panel admin: nunca debe auto-eliminarse por falta de pago,
                                 // ni siquiera cuando payment_mode==='link' (queda en pending_payment esperando el pago)
        reminder_email_enabled:   remEmailOn,
        whatsapp_reminder_enabled: remWhatsappOn,
        evaluation_email_enabled: evalEmailOn,
        review_email_enabled:     reviewEmailOn,
        // Cruce aceptado por Valentina: queda fuera de la regla "sin cruces" de la base (migración 0026).
        ...(conflict ? { [CRUCE_PERMITIDO]: true } : {}),
      };

      // Try to insert, degrade gracefully if optional columns missing
      let { data: booking, error: insErr } = await supabase.from('bookings').insert(payload).select().single();
      // Cruce aceptado pero la base aún no lo permite (falta la migración 0026): se salta y se explica.
      if (conflict && (insErr?.code === '42703' || insErr?.code === '23505' || insErr?.code === '23P01')) {
        cruceBloqueado = true; conflictCount++; continue;
      }
      if (insErr?.code === '42703') {
        const { service_id: _s, duration_min: _d, created_by_admin: _c,
                whatsapp_reminder_enabled: _w, evaluation_email_enabled: _e,
                review_email_enabled: _rv, ...base } = payload;
        let retry = await supabase.from('bookings').insert(base).select().single();
        // Si tampoco existe reminder_email_enabled (migración muy vieja / aún no corrida), reintenta sin ella también.
        if (retry.error?.code === '42703') {
          const { reminder_email_enabled: _r, ...base2 } = base;
          retry = await supabase.from('bookings').insert(base2).select().single();
        }
        booking = retry.data;
        insErr  = retry.error;
      }
      if (booking) {
        if (creadas === 0) primeraFecha = bDate;
        bookingIds.push(booking.id);
        creadas++;
        totalCobrado += montoSesion;
      } else if (insErr?.code === '23505' || insErr?.code === '23P01') {
        conflictCount++; // alguien tomó esa hora (o una que se cruza) justo ahora: se salta como las demás
      } else if (insErr) {
        // No silenciar el error: antes esto se perdía por completo y la admin
        // no tenía forma de saber por qué "no pasó nada" al agendar.
        console.error('[create-admin] insert failed:', insErr.code, insErr.message, { bDate, session_time });
        lastInsertError = insErr.message ?? insErr.code ?? 'unknown';
      }
    }

    // Origen elegido por Vale (22 nov 2026, plan aprobado Línea 1): queda en cada sesión creada.
    {
      const origenSel = origenManual({ canal: form.get('origen_canal')?.toString(), via: 'panel' });
      if (origenSel && bookingIds.length) {
        const { error: oErr } = await supabase.from('bookings').update({ origen: origenSel }).in('id', bookingIds).is('origen', null);
        if (oErr) console.error('[create-admin] origen:', oErr.message);
      }
    }
    // Lo que realmente se cobra: la suma de las sesiones creadas.
    const avisoPack = (conflictCount > 0 && bookingIds.length > 0 ? `&pack_creadas=${bookingIds.length}&pack_saltadas=${conflictCount}` : '')
      + (cruceBloqueado && bookingIds.length > 0 ? '&cruce_bloqueado=1' : '');
    if (bookingIds.length === 0) {
      if (lastInsertError) {
        return redirect(conParam(dest) + 'error=insert_failed&detail=' + encodeURIComponent(lastInsertError.slice(0, 200)));
      }
      if (cruceBloqueado) return redirect(conParam(dest) + 'error=cruce_bloqueado');
      if (conflictCount > 0) {
        return redirect(conParam(dest) + 'error=slot_conflict');
      }
      return redirect(conParam(dest) + 'error=unknown_no_booking');
    }

    // ── Modo LINK DE PAGO: página intermedia /pagar/[id] (misma que "Cobrar") ──
    // Antes esta rama creaba su PROPIA orden de Flow y mandaba el link crudo de
    // Flow (flow.cl/app/web/pay.php?token=...) directo al paciente — sin pasar
    // por la página de la clínica que muestra el detalle antes de pagar, e
    // inconsistente con "Cobrar"/"por cobrar", que sí usan /pagar/[id]. Esa
    // orden además quedaba huérfana en Flow para siempre si el paciente
    // terminaba pagando por el link que se genera al entrar a /pagar/[id]
    // (pagar-deuda.ts crea su propia orden ahí) — de ahí las órdenes
    // "Pendiente" duplicadas que se ven en el dashboard de Flow. Ahora no se
    // crea ninguna orden acá: solo se asegura la ficha del paciente (para
    // tener su id) y se manda el link a /pagar/[id], que crea la orden de
    // Flow recién cuando el paciente aprieta "Ir a pagar".
    if (payment_mode === 'link') {
      // Si algo falla antes de mandar el link (ficha, Flow), las reservas recién
      // creadas se cancelan (8 oct 2026): antes quedaban "esperando pago" para
      // siempre (created_by_admin no vence) y bloqueaban esa hora al reintentar.
      let linkEnviado = false;
      // Devuelve true si quedaron canceladas (para decirlo en el aviso).
      const deshacerReservas = async (motivo: string): Promise<boolean> => {
        if (linkEnviado) return false; // la paciente ya tiene el link: no se le anula
        const { error: undoErr } = await supabase.from('bookings').update({ status: 'cancelled' }).in('id', bookingIds);
        if (undoErr) {
          await logWarn('bookings/create-admin', 'No se pudieron cancelar las reservas de un link de pago fallido', { bookingIds, motivo, error: undoErr.message });
          return false;
        }
        // Eventos de Google: solo existen si se alcanzó a sincronizar (borrar no hace nada si no hay).
        for (const bid of bookingIds) { try { await deleteBookingFromCalendar(bid); } catch (e) { console.error('[create-admin] undo gcal:', e); } }
        return true;
      };
      if (!finalEmail) { await deshacerReservas('sin correo'); return redirect(conParam(dest) + 'error=need_email'); }
      try {
        // Config de Flow desde settings
        const { data: flowRows } = await supabase.from('settings').select('key, value').in('key', ['flow_env', 'flow_enabled']);
        const fcfg: Record<string, string> = {};
        (flowRows ?? []).forEach((r: { key: string; value: string }) => { fcfg[r.key] = r.value; });
        if (fcfg['flow_enabled'] === 'false') { await deshacerReservas('flow deshabilitado'); return redirect(conParam(dest) + 'error=flow_disabled'); }

        const reqUrl  = new URL(request.url);
        const siteUrl = `${reqUrl.protocol}//${reqUrl.host}`;

        const patientId = await upsertPatientFromBooking({
          patient_name: finalName, patient_email: finalEmail, patient_phone: finalPhone, rut: finalRut,
          ...(nuevaFicha ? fichaExtra : {}),
        });

        let paymentUrl: string;
        // Lo que la paciente va a pagar al abrir el link. /pagar/[id] cobra TODO
        // lo que debe, no solo estas sesiones: el correo y el WhatsApp dicen ese
        // total (8 oct 2026). Con la orden de Flow de respaldo se cobra solo esto.
        let totalAPagar = totalCobrado;
        if (patientId) {
          paymentUrl = `${siteUrl}/pagar/${patientId}`;
          try { totalAPagar = Math.max(await totalACobrarPorEmail(finalEmail), totalCobrado); }
          catch (e) { console.error('[create-admin] total a pagar:', e); }
        } else {
          // Respaldo si por algún motivo no se pudo crear/encontrar la ficha del
          // paciente: genera una orden de Flow puntual para esta reserva, como
          // se hacía antes, para no dejar al paciente sin ninguna forma de pagar.
          await logWarn('bookings/create-admin', 'No se pudo resolver la ficha del paciente para el link de pago — se usa una orden de Flow directa como respaldo', { email: finalEmail });
          const baseUrl = fcfg['flow_env'] === 'production' ? FLOW_URLS.production : FLOW_URLS.sandbox;
          const order = await createPaymentOrder({
            subject:         svc.name,
            amount:          totalCobrado,
            email:           finalEmail,
            orderId:         bookingIds[0],
            urlConfirmation: `${siteUrl}/api/flow/confirm`,
            urlReturn:       `${siteUrl}/api/flow/return`,
            baseUrl,
          });
          paymentUrl = `${order.url}?token=${order.token}`;
          // Todas las sesiones del pack comparten el mismo token de Flow (no solo
          // la primera) — el webhook busca reservas por mp_preference_id, así que
          // si el pack tiene 2+ sesiones, dejar el token solo en la primera hacía
          // que el resto se quedara "pendiente de pago" para siempre tras un pago
          // real.
          await supabase.from('bookings').update({ mp_preference_id: order.token }).in('id', bookingIds);
          try { await tagBookingsWithPaymentToken(bookingIds, order.token); } catch (e) {
            await logWarn('bookings/token-historial', 'No se pudo guardar el historial de token de pago (no bloquea el link)', { bookingIds, error: e instanceof Error ? e.message : String(e) });
          }
        }

        // Desde aquí el link puede llegarle a la paciente: ya no se deshace.
        linkEnviado = true;
        // Enviar el link por correo al paciente
        try {
          await sendPaymentLinkEmail({
            patientName:  finalName,
            patientEmail: finalEmail,
            serviceName:  svc.name,
            amount:       totalCobrado,
            totalAPagar,
            sessionDate:  primeraFecha || session_date,
            sessionTime:  session_time,
            paymentUrl,
          });
        } catch (e) { console.error('[create-admin] payment-link email:', e); }

        // Enviar el link también por WhatsApp automáticamente, si hay teléfono y
        // la plantilla ya está aprobada por Meta (si no, se degrada solo — el
        // banner manual de abajo sigue disponible como respaldo).
        let waSent = false;
        if (finalPhone) {
          try {
            const { data: tplRows } = await supabase.from('settings').select('key, value')
              .in('key', ['whatsapp_payment_template_name', 'whatsapp_payment_template_lang']);
            const tplCfg: Record<string, string> = {};
            (tplRows ?? []).forEach((r: { key: string; value: string }) => { tplCfg[r.key] = r.value; });
            const templateName = tplCfg['whatsapp_payment_template_name'];
            if (templateName) {
              const { data: addrRow } = await supabase.from('settings').select('value').eq('key', 'clinic_address').maybeSingle();
              const isOnline = sessionType.includes('online');
              const modalidad = isOnline ? 'Online (por videollamada)' : (addrRow?.value?.trim() || 'Presencial en consulta');
              const fechaHora = `${primeraFecha || session_date} a las ${session_time}`;
              // La plantilla de Meta es fija (una sola línea por dato): si el
              // total incluye otras sesiones, se dice ahí mismo (8 oct 2026).
              const valorTxt  = totalAPagar > totalCobrado
                ? `$${totalAPagar.toLocaleString('es-CL')} (incluye otras sesiones pendientes de pago)`
                : `$${totalCobrado.toLocaleString('es-CL')}`;
              const res = await sendWhatsappTemplate(
                finalPhone,
                templateName,
                tplCfg['whatsapp_payment_template_lang'] || 'es',
                [finalName.split(' ')[0] || 'hola', svc.name, fechaHora, modalidad, valorTxt, paymentUrl],
              );
              waSent = res.sent;
              if (!res.sent) console.error('[create-admin] payment-link whatsapp:', res.reason);
            }
          } catch (e) { console.error('[create-admin] payment-link whatsapp:', e); }
        }

        // Aviso a Valentina de que se agendó/generó un link de pago — antes esta
        // rama terminaba (return) sin notificarla nunca, a diferencia del modo
        // manual; por eso el aviso de "nueva reserva" no llegaba para reservas
        // con link de pago (el caso más común al agendar desde el panel).
        {
          const emailData = {
            patient_name:   finalName,
            patient_email:  finalEmail,
            patient_phone:  finalPhone,
            session_type:   sessionType,
            session_date:   primeraFecha || session_date,
            session_time,
            amount:         totalCobrado,
            payment_method: 'link',
            service_name:   svc.name,
            sesion_id:      bookingIds[0], // la primera sesión (la de primeraFecha)
          };
          try { await sendNotificationToAdmin(emailData, notifEmail, true); } catch (e) { console.error('[create-admin] notif (link):', e); }
        }

        // Evento en Google Calendar desde ya (sin invitar al paciente hasta que pague).
        // Si la reserva expira sin pago, expireBooking lo borra.
        for (const bid of bookingIds) {
          try {
            const { data: b } = await supabase.from('bookings').select('*').eq('id', bid).single();
            if (b) await syncBookingToCalendar(b, { unpaid: true, invite: false });
          } catch (e) { console.error('[create-admin] sync (link):', e); }
        }

        // Redirigir mostrando el link (el banner de "compartir por WhatsApp" solo
        // se muestra si el envío automático no se hizo, para no duplicar el mensaje)
        return redirect(conParam(dest) + `payment_link=${encodeURIComponent(paymentUrl)}&pl_phone=${encodeURIComponent(finalPhone)}&pl_nombre=${encodeURIComponent(finalName.split(' ')[0] ?? '')}&pl_fecha=${encodeURIComponent(primeraFecha || session_date)}&pl_hora=${encodeURIComponent(session_time)}&pl_wa_sent=${waSent ? '1' : '0'}${correoReal(finalEmail) ? '' : '&pl_sin_correo=1'}${avisoPack}`);
      } catch (e) {
        console.error('[create-admin] flow order:', e);
        const msg = e instanceof Error ? e.message : String(e);
        const canceladas = await deshacerReservas(msg);
        return redirect(conParam(dest) + 'error=flow_error&detail=' + encodeURIComponent(msg.slice(0, 200)) + (canceladas ? '&canceladas=1' : ''));
      }
    }

    // ── Modo MANUAL / SIN COSTO: confirmar de una (calendario + correos) ───────
    // Sin costo: paid_at ya viene puesto, así que el evento sale en verde y con
    // invitación, como una sesión pagada.
    for (const bid of bookingIds) {
      const { data: b } = await supabase.from('bookings').select('*').eq('id', bid).single();
      if (b) { try { await syncBookingToCalendar(b); } catch (e) { console.error('[create-admin] sync:', e); } }
    }
    try { await upsertPatientFromBooking({ patient_name: finalName, patient_email: finalEmail, patient_phone: finalPhone, rut: finalRut, ...(nuevaFicha ? fichaExtra : {}) }); } catch (e) { console.error('[create-admin] patient:', e); }

    if (sendConf && finalEmail) {
      const emailData = {
        patient_name:   finalName,
        patient_email:  finalEmail,
        patient_phone:  finalPhone,
        session_type:   sessionType,
        session_date:   primeraFecha || session_date,
        session_time,
        amount:         totalCobrado,
        payment_method: payment_mode === 'free' ? 'sin_costo' : 'manual',
        service_name:   svc.name,
        sesion_id:      bookingIds[0], // la primera sesión (la de primeraFecha)
      };
      if (correoReal(finalEmail)) { try { await sendConfirmationToClient(emailData); } catch (e) { console.error('[create-admin] email:', e); } }
      else if (bookingIds[0]) await dejarPasosWhatsapp(bookingIds[0]);
      try { await sendNotificationToAdmin(emailData, notifEmail); } catch (e) { console.error('[create-admin] notif:', e); }
    }

    // Sin costo cuenta como "primer pago": Pasos a seguir + consentimiento si es
    // la primera sesión del paciente (Valentina, 17 oct 2026: obra social).
    if (payment_mode === 'free' && finalEmail && bookingIds.length) {
      await pasosSinCosto({ patient_name: finalName, patient_email: finalEmail, patient_phone: finalPhone, rut: finalRut }, bookingIds);
    }

    // «agendada»: la agenda del celular sugiere enviar el link de pago por WhatsApp (22 nov 2026; solo la ruta de vuelta).
    const agendadaQ = bookingIds.length ? (payment_mode !== 'free' ? `agendada=${bookingIds[0]}&` : '') + `fecha_ag=${primeraFecha || session_date}` : '';
    const conAvisos = [avisoPack ? avisoPack.slice(1) : '', agendadaQ].filter(Boolean).join('&');
    return redirect(conAvisos ? conParam(dest) + conAvisos : dest);
  }

  return redirect(dest);
};
