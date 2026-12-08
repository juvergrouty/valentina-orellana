import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { createPaymentOrder, FLOW_URLS, FLOW_MEDIO_BILLETERAS, PUBLIC_PAY_TIMEOUT_SECONDS } from '../../../lib/flow';
import { tagBookingsWithPaymentToken } from '../../../lib/debt';
import { logError } from '../../../lib/logger';

export const prerender = false;

// POST /api/flow/billetera { bookingId }
// Botones «Apple Pay» y «Google Pay» del paso de pago de /agenda (8 dic 2026, pedido de Vale).
// La reserva ya tiene su orden de Flow con todos los medios (bookings.ts). Esta crea otra orden,
// solo con FlowPay (paymentMethod 147), que abre directo la página de Flow con Apple Pay y
// Google Pay arriba. Mismo patrón que los links de cobro: la reserva guarda el token nuevo en
// mp_preference_id y los dos quedan en el historial (PagoToken en notes), así flow/confirm.ts
// reconoce el pago venga de la orden que venga.
// Vence cuando vence la reserva: nunca deja pagar una hora que ya se liberó.
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const PLAZO_MS = PUBLIC_PAY_TIMEOUT_SECONDS * 1000;

export const POST: APIRoute = async ({ request }) => {
  let bookingId = '';
  try { bookingId = String((await request.json())?.bookingId ?? ''); } catch { /* abajo */ }
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) return json({ error: 'Reserva no encontrada.' }, 400);

  const { data: b, error } = await supabase.from('bookings')
    .select('id, status, paid_at, amount, patient_email, session_type, created_at, created_by_admin')
    .eq('id', bookingId).maybeSingle();
  if (error || !b) return json({ error: 'Reserva no encontrada.' }, 404);
  if (b.paid_at) return json({ pagada: true });
  if (b.status !== 'pending_payment') return json({ error: 'Esta hora ya no está guardada.', vencida: true }, 409);

  // Segundos que le quedan a la reserva (las que agendó Valentina no vencen solas).
  const restante = b.created_by_admin ? PUBLIC_PAY_TIMEOUT_SECONDS
    : Math.floor((PLAZO_MS - (Date.now() - new Date(b.created_at).getTime())) / 1000);
  if (restante < 60) return json({ error: 'Pasó el tiempo para pagar.', vencida: true }, 409);

  const monto = Number(b.amount);
  const correo = String(b.patient_email ?? '').trim().toLowerCase();
  if (!monto || monto < 100 || !correo) return json({ error: 'No se pudo preparar el pago.' }, 400);

  const { data: rows } = await supabase.from('settings').select('key, value').in('key', ['flow_env', 'flow_enabled']);
  const cfg = Object.fromEntries((rows ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
  if (cfg['flow_enabled'] === 'false') return json({ error: 'El pago online no está disponible ahora.' }, 400);
  const baseUrl = cfg['flow_env'] === 'production' ? FLOW_URLS.production : cfg['flow_env'] === 'sandbox' ? FLOW_URLS.sandbox : undefined;
  const site = new URL(request.url).origin;

  try {
    const order = await createPaymentOrder({
      subject: `Sesión ${String(b.session_type).startsWith('pareja') ? 'de pareja' : 'individual'} — Ps. Valentina Orellana`,
      amount: monto,
      email: correo,
      // Único y corto (Flow: máximo 45 caracteres). El pago se reconoce por el token.
      orderId: `bil-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      urlConfirmation: `${site}/api/flow/confirm`,
      urlReturn: `${site}/api/flow/return`,
      baseUrl,
      timeoutSeconds: restante,
      paymentMethod: FLOW_MEDIO_BILLETERAS,
    });
    const { error: tagErr } = await supabase.from('bookings')
      .update({ mp_preference_id: order.token }).eq('id', b.id).is('paid_at', null);
    if (tagErr) {
      await logError('flow/billetera', 'Se creó la orden de Apple Pay / Google Pay pero no se pudo asociar a la reserva', { bookingId: b.id, error: tagErr.message });
      return json({ error: 'No se pudo preparar el pago. Intenta de nuevo.' }, 500);
    }
    await tagBookingsWithPaymentToken([b.id], order.token).catch(() => {});
    return json({ ok: true, paymentUrl: `${order.url}?token=${order.token}` });
  } catch (e) {
    await logError('flow/billetera', 'No se pudo crear la orden de Apple Pay / Google Pay', { bookingId: b.id, error: e instanceof Error ? e.message : String(e) });
    return json({ error: 'No se pudo preparar el pago con Apple Pay o Google Pay. Usa «Otros medios de pago».' }, 502);
  }
};
