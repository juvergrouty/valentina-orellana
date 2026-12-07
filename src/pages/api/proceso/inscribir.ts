import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { createPaymentOrder, PUBLIC_PAY_TIMEOUT_SECONDS } from '../../../lib/flow';
import { dominioRecibeCorreo } from '../../../lib/correoDominio';
import { limpiarOrigen } from '../../../lib/origen';
import { limpiarRut, rutValido } from '../../../lib/rut';
import { logInfo, logWarn, logError } from '../../../lib/logger';
import { configProceso, esAdmin, flowBaseDesdeSettings, expirarPendientesProceso, cuposProceso, correoAdminProceso } from '../../../lib/proceso';
import { sendProcesoTransferencia, sendProcesoAdminNotification } from '../../../lib/email';
import { ordenFlowProceso, TERMINOS_VERSION } from '../../../lib/procesoUtils';
import { validarNombre, validarCorreo, validarTelefono } from '../../../lib/vitrinaUtils';

export const prerender = false;

// ─── POST /api/proceso/inscribir ─────────────────────────────────────────────
// Toma uno de los cupos del Proceso con plan claro y crea la orden de Flow por
// el total (orden "PC-<id>", endpoints propios). El cupo se guarda 30 min.
// Exige aceptar las condiciones (versión TERMINOS_VERSION) antes de pagar.
// Mismas defensas que la vitrina: campo trampa, tiempo mínimo, límite por
// conexión y reCAPTCHA v3 si está configurado. Nunca emite boleta.

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export const POST: APIRoute = async ({ request, cookies }) => {
  try {
    return await inscribir(request, cookies);
  } catch (fatal) {
    await logError('proceso/fatal', 'Excepción no controlada al inscribir en el Proceso', { error: fatal instanceof Error ? fatal.message : String(fatal) });
    return json({ ok: false, error: 'No pudimos completar tu inscripción. Intenta de nuevo o escríbeme por WhatsApp.' }, 500);
  }
};

async function inscribir(request: Request, cookies: Parameters<APIRoute>[0]['cookies']) {
  let body: Record<string, unknown> = {};
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Solicitud inválida.' }, 400); }
  const str = (k: string, max = 300) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '').slice(0, max);

  const config = await configProceso();
  // Apagado: solo Valentina (sesión del panel) puede probarlo.
  if (!config.activo && !(await esAdmin(cookies))) return json({ ok: false, error: 'No encontrado.' }, 404);

  if (str('website')) return json({ ok: false, error: 'No pudimos completar tu inscripción.' }, 400);
  const t = Number(body.t);
  if (!Number.isFinite(t) || t < 3000) return json({ ok: false, error: 'No pudimos completar tu inscripción. Intenta de nuevo.' }, 400);

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'desconocida';
  {
    const desde = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await supabase.from('admin_logs').select('id', { count: 'exact', head: true })
      .eq('context', 'proceso/inscripcion').gt('created_at', desde).eq('data->>ip', ip);
    if ((count ?? 0) >= 5) {
      await logWarn('proceso/limite', 'Demasiados intentos de inscripción al Proceso desde la misma conexión en una hora', { ip });
      return json({ ok: false, error: 'Recibí varios intentos seguidos desde tu conexión. Escríbeme por WhatsApp y te ayudo, por favor.' }, 429);
    }
  }

  const nombre = str('name', 200);
  const correo = str('email', 250).toLowerCase();
  const telefono = str('phone', 40);
  const sinRut = body.sin_rut === true;
  const metodo = body.metodo === 'transferencia' ? 'transferencia' : 'flow';
  if (metodo === 'transferencia' && !config.datosTransferencia) {
    return json({ ok: false, error: 'El pago por transferencia no está disponible en este momento. Paga con tarjeta o escríbeme por WhatsApp.' }, 503);
  }
  const monto = metodo === 'transferencia' ? config.precioTransferencia : config.precio;
  const rut = sinRut ? '' : limpiarRut(str('rut', 20));
  if (!validarNombre(nombre)) return json({ ok: false, error: 'Revisa tu nombre.', campo: 'name' }, 400);
  if (!validarCorreo(correo)) return json({ ok: false, error: 'Revisa tu correo.', campo: 'email' }, 400);
  if (!validarTelefono(telefono)) return json({ ok: false, error: 'Revisa tu teléfono.', campo: 'phone' }, 400);
  if (!sinRut && !rutValido(rut)) return json({ ok: false, error: 'Revisa tu RUT (lo necesito para tu boleta).', campo: 'rut' }, 400);
  if (body.acepta !== true || str('terms_version', 20) !== TERMINOS_VERSION) {
    return json({ ok: false, error: 'Para continuar, lee y acepta las condiciones del proceso.', campo: 'acepta' }, 400);
  }
  if (!(await dominioRecibeCorreo(correo))) {
    return json({ ok: false, error: `Revisa tu correo: "@${correo.split('@').pop()}" no recibe correos.`, campo: 'email' }, 400);
  }

  const { data: secretRow } = await supabase.from('settings').select('value').eq('key', 'recaptcha_secret_key').maybeSingle();
  const recaptchaSecret = secretRow?.value;
  if (recaptchaSecret) {
    const token = str('recaptcha_token', 4000);
    if (!token) return json({ ok: false, error: 'No pude verificar que eres una persona: recarga la página e intenta de nuevo, o escríbeme por WhatsApp.' }, 400);
    let v: { success?: boolean; score?: number; action?: string; hostname?: string; 'error-codes'?: string[] } = {};
    try {
      const r = await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: recaptchaSecret, response: token }),
      });
      v = await r.json();
    } catch { v = { success: false }; }
    const host = String(v.hostname ?? '').toLowerCase();
    const hostOk = !host || host === 'valentinaorellana.cl' || host.endsWith('.valentinaorellana.cl') || host.endsWith('.vercel.app') || host === 'localhost' || host === '127.0.0.1';
    if (!v.success || (typeof v.score === 'number' && v.score < 0.5) || (v.action && v.action !== 'submit_proceso') || !hostOk) {
      await logWarn('proceso', 'reCAPTCHA rechazado', { score: v.score, action: v.action, hostname: v.hostname, errors: v['error-codes'] });
      return json({ ok: false, error: 'No pude verificar que eres una persona. Intenta de nuevo o escríbeme por WhatsApp.' }, 400);
    }
  }

  await expirarPendientesProceso();

  // ¿Ya tiene un proceso en curso? No se cobra dos veces.
  const { data: previas } = await supabase.from('proceso_inscripciones')
    .select('id, status').eq('email', correo).in('status', ['paid', 'pending_payment']);
  if ((previas ?? []).some((p: { status: string }) => p.status === 'paid')) {
    return json({ ok: false, error: 'Este correo ya tiene un proceso en curso. Si no te llegó la confirmación, escríbeme y te la reenvío.', errorType: 'ya_inscrita' }, 409);
  }
  const pendientes = (previas ?? []).filter((p: { status: string }) => p.status === 'pending_payment').map((p: { id: string }) => p.id);
  if (pendientes.length) {
    await supabase.from('proceso_inscripciones').update({ status: 'expired', updated_at: new Date().toISOString() }).in('id', pendientes).eq('status', 'pending_payment');
  }

  if ((await cuposProceso(config.cupos)).libres <= 0) {
    return json({ ok: false, error: 'Los cupos están tomados. Escríbeme por WhatsApp si quieres quedar en lista de espera.', errorType: 'agotado' }, 409);
  }

  const { data: flowOn } = metodo === 'flow' ? await supabase.from('settings').select('value').eq('key', 'flow_enabled').maybeSingle() : { data: null };
  if (flowOn?.value === 'false') {
    return json({ ok: false, error: 'El pago online está temporalmente deshabilitado. Escríbeme por WhatsApp.' }, 503);
  }

  const ahora = new Date().toISOString();
  const { data: nueva, error: insErr } = await supabase.from('proceso_inscripciones').insert({
    name: nombre,
    email: correo,
    phone: telefono,
    rut: sinRut ? null : rut,
    status: 'pending_payment',
    amount: monto,
    metodo,
    terms_version: TERMINOS_VERSION,
    terms_accepted_at: ahora,
    terms_ip: ip,
    origen: limpiarOrigen(body.origen),
  }).select('*').single();
  if (insErr || !nueva) {
    await logError('proceso', 'No se pudo crear la inscripción del Proceso', { error: insErr?.message, code: insErr?.code });
    return json({ ok: false, error: 'No pudimos guardar tu inscripción. Intenta de nuevo en un momento.' }, 500);
  }
  await logInfo('proceso/inscripcion', 'Inscripción al Proceso iniciada (esperando pago)', { ip, inscripcionId: nueva.id });

  // Dos personas tomando el último cupo a la vez: se revisa de nuevo y, si se
  // pasó, se retira esta (nunca se sobrevende).
  {
    const { ocupados, total } = await cuposProceso(config.cupos);
    if (ocupados > total) {
      await supabase.from('proceso_inscripciones').delete().eq('id', nueva.id);
      return json({ ok: false, error: 'Justo se tomó el último cupo. Escríbeme por WhatsApp si quieres quedar en lista de espera.', errorType: 'agotado' }, 409);
    }
  }

  if (metodo === 'transferencia') {
    // Sin Flow: el cupo queda reservado 48 h y Valentina lo confirma a mano al
    // recibir la transferencia (Proceso → Marcar pagado), lo que envía la confirmación.
    const datos = { inscripcion_id: nueva.id, name: nombre, email: correo, phone: telefono, rut: sinRut ? null : rut, amount: monto };
    const envio = await sendProcesoTransferencia({ ...datos, datos_transferencia: config.datosTransferencia }, { idempotencyKey: `proceso-transferencia-${nueva.id}` }).catch((e) => ({ sent: false, reason: String(e) }));
    if (!envio.sent) await logError('proceso/transferencia', `No se pudo enviar los datos de transferencia a ${nombre}. Envíaselos por WhatsApp.`, { inscripcionId: nueva.id, error: envio.reason });
    await sendProcesoAdminNotification({ ...datos, esperandoTransferencia: true }, await correoAdminProceso(), { idempotencyKey: `proceso-admin-transf-${nueva.id}` }).catch(() => {});
    return json({ ok: true, transferencia: true, monto, datos: config.datosTransferencia });
  }

  const reqUrl = new URL(request.url);
  const siteUrl = `${reqUrl.protocol}//${reqUrl.host}`;
  let orden;
  try {
    orden = await createPaymentOrder({
      subject:         'Proceso con plan claro (12 sesiones de psicoterapia individual) — Ps. Valentina Orellana',
      amount:          monto,
      email:           correo,
      orderId:         ordenFlowProceso(nueva.id),
      urlConfirmation: `${siteUrl}/api/proceso/flow-confirm`,
      urlReturn:       `${siteUrl}/api/proceso/flow-return`,
      baseUrl:         await flowBaseDesdeSettings(),
      timeoutSeconds:  PUBLIC_PAY_TIMEOUT_SECONDS,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await logError('proceso/flow', 'Error creando la orden de Flow del Proceso', { inscripcionId: nueva.id, amount: monto, error: msg });
    await supabase.from('proceso_inscripciones').delete().eq('id', nueva.id).eq('status', 'pending_payment');
    const esCorreo = msg.includes('1620') || /email/i.test(msg);
    return json({ ok: false, error: esCorreo
      ? 'El correo no es válido para el sistema de pago. Usa un correo real, por favor.'
      : 'Error al conectar con el sistema de pago. Intenta de nuevo en un momento o escríbeme por WhatsApp.', campo: esCorreo ? 'email' : undefined }, esCorreo ? 400 : 502);
  }

  const { error: tokErr } = await supabase.from('proceso_inscripciones').update({ flow_token: orden.token }).eq('id', nueva.id);
  if (tokErr) {
    await logError('proceso/token', 'No se pudo guardar el token de Flow; se cancela la inscripción', { inscripcionId: nueva.id, error: tokErr.message });
    await supabase.from('proceso_inscripciones').update({ status: 'cancelled' }).eq('id', nueva.id);
    return json({ ok: false, error: 'No pudimos preparar el pago. Intenta de nuevo en unos segundos; no se te cobró nada.' }, 500);
  }
  return json({ ok: true, checkoutUrl: `${orden.url}?token=${orden.token}` });
}
