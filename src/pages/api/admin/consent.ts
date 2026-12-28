import { correoReal } from '../../../lib/sinCorreo';
import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { logInfo } from '../../../lib/logger';
import { sendConsentLinkEmail } from '../../../lib/email';
import { consentUrl, FaltaMigracion0021, getOrCreatePendingConsent, whatsappConsentMessage } from '../../../lib/consent';
import { correoParejaValido, enmascararCorreo, estadoPareja, resumenEstadoPareja, urlWhatsAppPareja } from '../../../lib/transcriptor/pareja';
import { fichaEsParejaEnBase } from '../../../lib/transcriptor/consentimiento';
import { guardiaPanel } from '../../../lib/transcriptor/peticion';
import { auditar } from '../../../lib/transcriptor/auditoria';
import type { AccionAuditoria } from '../../../lib/transcriptor/tipos';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Canales con que el paciente pidió retirar la grabación (consents.recording_revoked_via, 0019). */
const CANALES_RETIRO = ['correo', 'whatsapp', 'presencial', 'otro'];

export const prerender = false;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

// POST /api/admin/consent — botones del consentimiento en la ficha.
// Acciones: 'whatsapp' (devuelve link de wa.me y registra el envío),
//           'email' (manda el correo con el link), 'link' (solo el link),
//           'revoke' (el paciente retiró su consentimiento; exige consent_id),
//           'revoke_recording' (retiró SOLO la grabación; exige consent_id y via — H1 de 81-revision),
//           'pareja_link' / 'pareja_whatsapp' (consentimiento de la SEGUNDA persona de una pareja:
//           otro consentimiento, persona = 2, ligado a esta ficha; solo si la ficha tiene una reserva
//           de pareja — decisión D del 16 oct noche),
//           'pareja_email' (manda ese link al correo que escribe Vale; el correo NO se guarda),
//           'pareja_estado' (¿ya firmó la segunda persona? — lo consulta la ficha mientras muestra el QR).
export const POST: APIRoute = async (ctx) => {
  const { request, url } = ctx;
  let body: Record<string, string>;
  try { body = await request.json(); }
  catch { return json({ ok: false, error: 'Body inválido.' }, 400); }

  const action    = (body.action ?? '').trim();
  const patientId = (body.patient_id ?? '').trim();
  if (!patientId) return json({ ok: false, error: 'Falta el paciente.' }, 400);

  const { data: patient } = await supabase.from('patients')
    .select('id, name, email, phone').eq('id', patientId).maybeSingle();
  if (!patient) return json({ ok: false, error: 'Paciente no encontrado.' }, 404);

  // 'revoke' (retiro completo) y 'revoke_recording' (H1: retirar SOLO la autorización de grabación)
  // exigen consent_id: Vale elige a la persona en la ficha (en pareja, cada uno tiene su firma).
  if (action === 'revoke' || action === 'revoke_recording') {
    const consentId = (body.consent_id ?? '').trim();
    if (!UUID.test(consentId)) return json({ ok: false, error: 'Elige de quién es el retiro.' }, 400);
    const note = (body.note ?? '').trim().slice(0, 500) || null;
    const { data: firmado, error: ef } = await supabase.from('consents')
      .select('*') // '*' y no la lista: sin la migración 0019 (recording_revoked_at) el retiro completo sigue funcionando (revisión final N1)
      .eq('id', consentId).maybeSingle();
    if (ef) return json({ ok: false, error: 'No se pudo leer el consentimiento. Intenta de nuevo.' }, 500);
    if (!firmado || firmado.patient_id !== patientId || !firmado.signed_at) {
      return json({ ok: false, error: 'Ese consentimiento no es de esta ficha.' }, 404);
    }
    if (firmado.revoked_at) return json({ ok: false, error: 'Ese consentimiento ya estaba retirado.' }, 409);
    const ahora = new Date().toISOString();

    if (action === 'revoke') {
      const { error } = await supabase.from('consents').update({ revoked_at: ahora, revoked_note: note })
        .eq('id', firmado.id).is('revoked_at', null);
      if (error) return json({ ok: false, error: 'No se pudo registrar el retiro. Intenta de nuevo.' }, 500);
      await auditar('vale', 'retiro_consentimiento' as AccionAuditoria, { patientId, request, detalle: { consent_id: firmado.id, alcance: 'completo' } });
      return json({ ok: true });
    }

    const via = (body.via ?? '').trim();
    if (!CANALES_RETIRO.includes(via)) return json({ ok: false, error: 'Indica cómo lo pidió (correo, WhatsApp, en persona u otro).' }, 400);
    if (!firmado.accept_recording) return json({ ok: false, error: 'Esa persona no había autorizado la grabación.' }, 409);
    if (firmado.recording_revoked_at) return json({ ok: true, sin_cambios: true });
    const { error } = await supabase.from('consents')
      .update({ recording_revoked_at: ahora, recording_revoked_via: via, recording_revoked_note: note })
      .eq('id', firmado.id).is('recording_revoked_at', null);
    if (error) {
      console.warn('[admin/consent] retiro de grabación:', error.code);
      return json({ ok: false, error: error.code === '42703' ? 'Falta actualizar la base de datos (migración 0019) para registrar este retiro.' : 'No se pudo registrar el retiro. Intenta de nuevo.' }, 500);
    }
    await auditar('vale', 'retiro_grabacion' as AccionAuditoria, { patientId, request, detalle: { consent_id: firmado.id, canal: via } });
    return json({ ok: true });
  }

  // ¿Ya firmó la segunda persona? (la ficha lo consulta mientras muestra el QR en la consulta).
  // 'trasladar_firmas' (16 nov 2026): una pareja quedó repartida en dos fichas. Pasa las firmas
  // de la ficha `desde` a esta ficha, sin tocar el texto firmado ni su huella: solo cambia a qué
  // ficha pertenecen y quién es persona 1 (la del RUT de esta ficha) o 2 (la pareja).
  // Queda constancia en /admin/logs con el antes y el después.
  if (action === 'trasladar_firmas') {
    const rechazo = await guardiaPanel(ctx, action as AccionAuditoria); // Origin + X-Panel + sesión estricta + bitácora
    if (rechazo) return rechazo;
    const desde = (body.desde ?? '').trim();
    if (!UUID.test(desde) || desde === patientId) return json({ ok: false, error: 'Ficha de origen no válida.' }, 400);
    const { data: destinoRut } = await supabase.from('patients').select('rut').eq('id', patientId).maybeSingle();
    const rutDestino = String((destinoRut as { rut?: string | null } | null)?.rut ?? '').replace(/[^0-9kK]/g, '').toUpperCase();
    if (rutDestino.length < 7) return json({ ok: false, error: 'Esta ficha no tiene RUT: no se puede saber quién es quién.' }, 400);
    const { data: firmas, error: ef } = await supabase.from('consents')
      .select('id, signer_name, signer_rut, signed_at, persona').eq('patient_id', desde).not('signed_at', 'is', null);
    if (ef) return json({ ok: false, error: 'No se pudieron leer las firmas.' }, 500);
    if (!firmas?.length) return json({ ok: false, error: 'La ficha de origen no tiene firmas.' }, 404);
    const cambios = [];
    for (const f of firmas as { id: string; signer_name: string | null; signer_rut: string | null; signed_at: string; persona: number | null }[]) {
      const rut = String(f.signer_rut ?? '').replace(/[^0-9kK]/g, '').toUpperCase();
      // Sin RUT en la firma: se reconoce por el nombre de la ficha.
      const norm = (x: unknown) => String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
      const esDeEstaFicha = rut.length >= 7 ? rut === rutDestino : norm(f.signer_name) === norm(patient.name);
      const persona = esDeEstaFicha ? 1 : 2;
      const { error } = await supabase.from('consents').update({ patient_id: patientId, persona }).eq('id', f.id).eq('patient_id', desde);
      if (error) return json({ ok: false, error: `No se pudo trasladar una firma: ${error.message}`, trasladadas: cambios }, 500);
      cambios.push({ consent_id: f.id, firmante: f.signer_name, firmo: f.signed_at, persona_antes: f.persona ?? 1, persona_ahora: persona });
    }
    await logInfo('consentimiento/traslado', `Firmas trasladadas a la ficha de ${patient.name}`, { desde, hacia: patientId, cambios });
    return json({ ok: true, trasladadas: cambios });
  }

  if (action === 'pareja_estado') {
    const { data: filas, error: ec } = await supabase.from('consents').select('*').eq('patient_id', patientId).limit(200);
    if (ec) return json({ ok: false, error: 'No se pudo revisar la firma. Intenta de nuevo.' }, 500);
    const { data: pr } = await supabase.from('patients').select('rut').eq('id', patientId).maybeSingle();
    return json({ ok: true, ...resumenEstadoPareja(estadoPareja(filas ?? [], (pr as { rut?: string | null } | null)?.rut, patient.name)) });
  }

  if (action === 'pareja_link' || action === 'pareja_whatsapp' || action === 'pareja_email') {
    // 86-revisión B2: crean el consentimiento de la persona 2 y pueden mandar un correo a una dirección
    // libre → mismo estándar que los endpoints del transcriptor (Origin + X-Panel + sesión estricta) y bitácora.
    const rechazo = await guardiaPanel(ctx, action as AccionAuditoria);
    if (rechazo) return rechazo;
    // pareja_email: el correo SOLO se usa para este envío; no se guarda en la ficha ni en el consentimiento.
    const correoPareja = action === 'pareja_email' ? correoParejaValido(body.email) : null;
    if (action === 'pareja_email' && !correoPareja) return json({ ok: false, error: 'Revisa el correo: no parece válido.' }, 400);
    if (correoPareja && correoPareja === String(patient.email ?? '').trim().toLowerCase()) {
      return json({ ok: false, error: 'Ese es el correo de la persona agendada. Escribe el de la segunda persona.' }, 400);
    }
    // B1: la MISMA regla que exige 2 firmas para grabar (consentimiento.ts): si pide 2 firmas, hay link.
    let esPareja: boolean;
    try { esPareja = await fichaEsParejaEnBase(patientId, supabase); }
    catch { return json({ ok: false, error: 'No se pudieron revisar las reservas. Intenta de nuevo.' }, 500); }
    if (!esPareja) return json({ ok: false, error: 'Esta ficha no es de pareja (no tiene reservas de pareja ni dos personas).' }, 409);
    let p2: { id: string; token: string };
    try { p2 = await getOrCreatePendingConsent(patientId, 2); }
    catch (e) {
      if (!(e instanceof FaltaMigracion0021)) console.warn('[admin/consent] link de la pareja:', e instanceof Error ? e.message : e);
      return json({ ok: false, error: e instanceof FaltaMigracion0021 ? e.message : 'No se pudo crear el link de la pareja. Intenta de nuevo.' }, 500);
    }
    const linkP2 = consentUrl(url.origin, p2.token);
    // Bitácora (sin el token ni el correo completo).
    const bitacora = (detalle: Record<string, unknown>, resultado: 'ok' | 'error' = 'ok') =>
      auditar('vale', action as AccionAuditoria, { patientId, request, clientAddress: (() => { try { return ctx.clientAddress ?? null; } catch { return null; } })(), resultado, detalle: { consent_id: p2.id, ...detalle } });
    if (action === 'pareja_link') { await bitacora({ canal: 'link' }); return json({ ok: true, url: linkP2 }); }
    if (correoPareja) {
      // B3: el correo de la pareja no se guarda: en admin_logs y en la bitácora queda enmascarado.
      const res = await sendConsentLinkEmail({ patientName: '', patientEmail: correoPareja, url: linkP2, destinatarioEnLog: enmascararCorreo(correoPareja) });
      await bitacora({ canal: 'correo', destinatario: enmascararCorreo(correoPareja) }, res.sent ? 'ok' : 'error');
      if (!res.sent) return json({ ok: false, error: 'No se pudo enviar el correo. Intenta de nuevo o usa WhatsApp.' }, 500);
      await supabase.from('consents').update({ sent_at: new Date().toISOString(), sent_via: 'email' }).eq('id', p2.id).is('signed_at', null);
      return json({ ok: true, url: linkP2 });
    }
    await bitacora({ canal: 'whatsapp' });
    await supabase.from('consents').update({ sent_at: new Date().toISOString(), sent_via: 'whatsapp' }).eq('id', p2.id).is('signed_at', null);
    return json({ ok: true, url: linkP2, waUrl: urlWhatsAppPareja(String(patient.name ?? '').split(' ')[0], linkP2) });
  }

  if (!['whatsapp', 'email', 'link'].includes(action)) return json({ ok: false, error: 'Acción no válida.' }, 400);

  let c: { id: string; token: string };
  try { c = await getOrCreatePendingConsent(patientId); }
  catch (e) { return json({ ok: false, error: e instanceof Error ? e.message : 'Error' }, 500); }
  const link = consentUrl(url.origin, c.token);

  if (action === 'link') return json({ ok: true, url: link });

  if (action === 'whatsapp') {
    const phone = (patient.phone ?? '').replace(/\D/g, '');
    if (!phone) return json({ ok: false, error: 'El paciente no tiene teléfono en su ficha.' }, 400);
    const text = whatsappConsentMessage(patient.name.split(' ')[0], link);
    await supabase.from('consents').update({ sent_at: new Date().toISOString(), sent_via: 'whatsapp' }).eq('id', c.id);
    return json({ ok: true, url: link, waUrl: `https://wa.me/${phone}?text=${encodeURIComponent(text)}` });
  }

  // email
  if (!correoReal(patient.email)) return json({ ok: false, error: 'El paciente no tiene correo en su ficha.' }, 400);
  const res = await sendConsentLinkEmail({ patientName: patient.name, patientEmail: patient.email, url: link });
  if (!res.sent) return json({ ok: false, error: res.reason ?? 'No se pudo enviar.' }, 500);
  await supabase.from('consents').update({ sent_at: new Date().toISOString(), sent_via: 'email' }).eq('id', c.id);
  return json({ ok: true, url: link });
};
