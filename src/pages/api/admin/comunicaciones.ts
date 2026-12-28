import { correoReal } from '../../../lib/sinCorreo';
import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { sendBulkEmail, sendBulkTestEmail } from '../../../lib/email';
import { textoMasivoAHtml } from '../../../lib/correoMasivo';
import { prepararDestinatarios } from '../../../lib/bajaCorreo';
import { rutaInterna } from '../../../lib/rutaInterna';
import { guardiaPanel, json, leerJson } from '../../../lib/transcriptor/peticion';

export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const { request, redirect } = ctx;

  // "Enviarme una prueba" (19 oct 2026): fetch JSON desde el compositor. Va SOLO al correo de avisos
  // de Vale (sendBulkTestEmail no acepta destinatario), no se registra como envío masivo.
  // Guardia del panel: POST + Origin propio + X-Panel + sesión estricta (como las acciones sensibles).
  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    const rechazo = await guardiaPanel(ctx, 'correo_masivo_prueba');
    if (rechazo) return rechazo;
    const body = await leerJson(request);
    if (!body || body.action !== 'send-test') return json({ ok: false, error: 'Acción no válida.' }, 400);
    const subject = String(body.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    const texto  = String(body.body ?? '').trim();
    const nombre  = String(body.nombre ?? '').trim().slice(0, 120) || 'Camila';
    if (!subject || !texto) return json({ ok: false, error: 'Faltan el asunto o el contenido del correo.' }, 400);
    const r = await sendBulkTestEmail({ nombre, subject, bodyHtml: textoMasivoAHtml(texto) });
    if (!r.sent) return json({ ok: false, error: 'No se pudo enviar la prueba. Intenta de nuevo en un rato.' }, 502);
    return json({ ok: true, to: r.to });
  }

  const form    = await request.formData();
  const action  = form.get('action')?.toString();
  const dest    = rutaInterna(form.get('redirect'), '/admin/comunicaciones');

  if (action === 'send-bulk') {
    const subject = form.get('subject')?.toString().trim() ?? '';
    const body    = form.get('body')?.toString().trim() ?? '';
    const target  = form.get('target')?.toString() ?? 'activos'; // activos | todos | seleccion
    const selRaw  = form.get('selected')?.toString() ?? '';

    if (!subject || !body) return redirect(dest + '?error=missing');

    // Solo dos destinos válidos. Antes, "Selección manual" sin marcar a nadie
    // (o cualquier otro valor) mandaba el correo a TODA la base de pacientes,
    // incluidos archivados y de prueba.
    if (target !== 'activos' && target !== 'seleccion') return redirect(dest + '?error=target');
    const elegidos = new Set(selRaw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
    if (target === 'seleccion' && !elegidos.size) return redirect(dest + '?error=none_selected');

    // Resolver destinatarios: siempre entre pacientes activos con correo.
    const { data: patients } = await supabase.from('patients').select('name, email').eq('active', true);
    let recipients = (patients ?? []).filter(p => correoReal(p.email));
    if (target === 'seleccion') recipients = recipients.filter(p => elegidos.has((p.email ?? '').toLowerCase()));
    if (!recipients.length) return redirect(dest + '?error=none_selected');

    // El texto se escapa (un "<" ya no rompe el correo) y los saltos de línea pasan a <br>
    // (mismo armado que la vista previa y la prueba: src/lib/correoMasivo.ts).
    const bodyHtml = textoMasivoAHtml(body);

    // Baja (10 dic 2026, hallazgo H3): fuera quien se dio de baja, se quejó de spam o rebota. Cada
    // correo lleva su enlace de baja firmado y la cabecera de baja en 1 clic (src/lib/bajaCorreo.ts).
    // Falla cerrado: sin la migración 0032 o sin ADMIN_SECRET no sale nada.
    const prep = await prepararDestinatarios(recipients.map(r => ({ name: String(r.name ?? ''), email: String(r.email) })));
    if (!prep.ok) return redirect(dest + '?error=' + (prep.error === 'falta_migracion' ? 'falta_0032' : 'preferencias'));
    const excluidos = prep.excluidos.baja + prep.excluidos.rebote;
    if (!prep.enviar.length) return redirect(`${dest}?sent=0&failed=0&excluidos=${excluidos}`);

    // Se registra el envío y cada destinatario ANTES de mandar (quién lo recibió). Ya sin imagen
    // de apertura: no se mide quién abre (10 dic 2026). Si el registro falla, el correo sale igual.
    const { data: envio, error: envErr } = await supabase.from('bulk_emails' as never)
      .insert({ subject, body, target, sent_count: 0, failed_count: 0 } as never)
      .select('id').single();
    if (envErr && envErr.code !== '42P01') console.error('[comunicaciones] log:', envErr.message);
    const envioId = (envio as { id?: string } | null)?.id ?? null;
    let filas: { id: string; email: string }[] = [];
    if (envioId) {
      const { data: rs, error: rErr } = await supabase.from('bulk_email_recipients' as never)
        .insert(prep.enviar.map(r => ({ bulk_id: envioId, name: r.name, email: r.email })) as never)
        .select('id, email');
      if (rErr) console.error('[comunicaciones] destinatarios:', rErr.message);
      filas = (rs ?? []) as { id: string; email: string }[];
    }
    const idPorCorreo = new Map(filas.map(f => [String(f.email).toLowerCase(), f.id]));

    const result = await sendBulkEmail(
      prep.enviar.map(r => ({ name: r.name, email: r.email, token: r.token, id: idPorCorreo.get(r.email) })),
      subject,
      bodyHtml,
    );

    if (!envioId) {
      // Sin registro previo: se guarda el envío al final, como antes.
      await supabase.from('bulk_emails' as never)
        .insert({ subject, body, target, sent_count: result.sent, failed_count: result.failed } as never)
        .then(({ error }) => { if (error && error.code !== '42P01') console.error('[comunicaciones] log:', error.message); });
    }
    if (envioId) {
      await supabase.from('bulk_emails' as never)
        .update({ sent_count: result.sent, failed_count: result.failed } as never).eq('id', envioId);
      if (result.enviados?.length) {
        await supabase.from('bulk_email_recipients' as never).update({ sent: true } as never).in('id', result.enviados);
      }
    }

    return redirect(`${dest}?sent=${result.sent}&failed=${result.failed}&excluidos=${excluidos}`);
  }

  return redirect(dest);
};
