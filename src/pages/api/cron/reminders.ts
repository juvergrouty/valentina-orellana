import { correoReal } from '../../../lib/sinCorreo';
import type { APIRoute } from 'astro';
import { cronAutorizado } from '../../../lib/cronAuth';
import { agregarLineaNotas } from '../../../lib/apigateway';
import { supabase } from '../../../lib/supabase';
import { sendReminderEmail, emailTypeEnabled, deDiaRelativo } from '../../../lib/email';
import { sendWhatsappText, sendWhatsappTemplate } from '../../../lib/whatsapp';
import { nowCL, hoursUntilSessionCL } from '../../../lib/dateUtils';
import { reservarEnvioUnico, terminarEnvioUnico } from '../../../lib/tareasEnvio';
import { limpiarEnlacePropioDelEvento } from '../../../lib/syncCalendar';
import { diaRecordatorioCorreo } from '../../../lib/recordatorioDia';
import { listaFeriados, FERIADOS_CONFIRMADOS } from '../../../lib/feriados';

export const prerender = false;

const MARKER = 'RecordatorioEnviado';
const WA_MARKER = 'RecordatorioWhatsAppEnviado';
const WA_WINDOW_HOURS = 4; // fijo, tal como se describe en el panel "Agendar hora"

// Horarios de envío (Valentina, 8 oct 2026), hora de Chile:
// - Correo: el DÍA ANTERIOR, a la misma hora de la sesión (24 h antes), pero
//   siempre entre las 8:00 y las 21:00 ("Tu sesión es mañana"). Si esa hora ya
//   pasó (agendó tarde), sale apenas se pueda, nunca después de las 21:00.
//   Si el día anterior es domingo o feriado, sale el día hábil anterior, a la
//   misma hora (Vale, 12 dic 2026: el sábado es hábil). Ver recordatorioDia.ts.
// - WhatsApp: el MISMO DÍA, 4 h antes; si eso cae antes de las 7:00, sale a las
//   7:00, siempre que quede al menos 1 h antes de la sesión. Si ni eso alcanza
//   (sesiones antes de las 8:00), sale la NOCHE ANTERIOR a las 21:00. El día va
//   como variable ("de hoy a las…" / "de mañana a las…"), así el texto calza.
const CORREO_DESDE = 8 * 60, CORREO_HASTA = 21 * 60;
const WA_DESDE = 7 * 60, WA_NOCHE_ANTERIOR = 21 * 60;
const minutosDe = (t: string) => { const [h, m] = t.slice(0, 5).split(':').map(Number); return (h || 0) * 60 + (m || 0); };

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

// Se llama cada 5 min desde Supabase (pg_cron + pg_net, ver src/lib/cronAuth.ts).
// Antes lo hacía GitHub Actions, que en la práctica corría cada 4-6 horas: el
// recordatorio de WhatsApp (4 h antes) podía no salir nunca. Envía el recordatorio por correo a los pacientes cuya
// sesión empieza dentro de la ventana configurada (reminder_window_hours, default 24h).
export const GET: APIRoute = async ({ request }) => {
  // Falla cerrado: CRON_SECRET o la clave interna de Supabase (ver cronAuth.ts).
  if (!(await cronAutorizado(request))) return new Response('Unauthorized', { status: 401 });

  // Interruptor global de correo (Configuración). Es independiente del de
  // WhatsApp: si ella apaga los recordatorios por correo, los de WhatsApp
  // igual se siguen evaluando más abajo.
  const emailRemindersOn = await emailTypeEnabled('reminder');

  // Ventana de antelación en horas antes de la sesión (por defecto 24h antes).
  const { data: winRow } = await supabase.from('settings').select('value').eq('key', 'reminder_window_hours').maybeSingle();
  const windowHours = parseInt(winRow?.value ?? '24') || 24;

  // Plantilla aprobada para el recordatorio de WhatsApp (Meta exige una para
  // mensajes que el sitio envía primero). Si aún no se creó una, se intenta
  // igual con texto libre — solo funciona si el paciente le escribió a este
  // número en las últimas 24h, así que casi nunca en este caso de uso.
  const { data: tplRows } = await supabase.from('settings').select('key, value')
    .in('key', ['whatsapp_reminder_template_name', 'whatsapp_reminder_template_lang']);
  const tplCfg: Record<string, string> = {};
  (tplRows ?? []).forEach((r: { key: string; value: string }) => { tplCfg[r.key] = r.value; });
  const templateName = tplCfg['whatsapp_reminder_template_name'];
  const templateLang  = tplCfg['whatsapp_reminder_template_lang'] || 'es';

  const now      = Date.now();
  // "hoy"/"mañana" en la fecha calendario de Chile (no UTC — ver src/lib/dateUtils.ts)
  const today    = nowCL(new Date(now)).toISOString().slice(0, 10);
  // Hasta 6 días adelante: un fin de semana largo adelanta el recordatorio por correo varios días.
  const tomorrow = nowCL(new Date(now + 6 * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10);
  let feriados: Set<string>;
  try { feriados = new Set((await listaFeriados()).map((f) => f.fecha)); } catch { feriados = new Set(FERIADOS_CONFIRMADOS.map((f) => f.fecha)); }
  // Mañana (día siguiente exacto) y la hora actual de Chile en minutos.
  const [ty, tm, td] = today.split('-').map(Number);
  const manana   = new Date(Date.UTC(ty, tm - 1, td + 1)).toISOString().slice(0, 10);
  const ahoraCL  = nowCL(new Date(now));
  const ahoraMin = ahoraCL.getHours() * 60 + ahoraCL.getMinutes(); // nowCL arma la fecha con la hora de Chile en campos locales

  // Sesiones confirmadas de hoy/mañana, aún sin recordatorio enviado. Se piden
  // aunque no tengan correo (para poder mandar el recordatorio de WhatsApp igual).
  // reminder_email_enabled/whatsapp_reminder_enabled pueden no existir aún
  // (columnas nuevas) — si falla, reintenta sin ellas.
  let bookings: any[] | null = null;
  {
    const q = await supabase
      .from('bookings')
      .select('id, patient_name, patient_email, patient_phone, session_type, session_date, session_time, amount, payment_method, service_id, notes, google_event_id, reminder_email_enabled, whatsapp_reminder_enabled')
      .or('status.eq.confirmed,and(status.eq.pending_payment,created_by_admin.eq.true)')
      .gte('session_date', today)
      .lte('session_date', tomorrow);
    if (q.error?.code === '42703') {
      const retry = await supabase
        .from('bookings')
        .select('id, patient_name, patient_email, patient_phone, session_type, session_date, session_time, amount, payment_method, service_id, notes, google_event_id')
        .or('status.eq.confirmed,and(status.eq.pending_payment,created_by_admin.eq.true)')
        .gte('session_date', today)
        .lte('session_date', tomorrow);
      bookings = retry.data;
    } else {
      bookings = q.data;
    }
  }

  let sent = 0, failed = 0, skipped = 0;
  let waSent = 0, waFailed = 0, waSkipped = 0;

  for (const b of bookings ?? []) {
    if (b.session_date === '2099-12-31') { skipped++; waSkipped++; continue; } // cobro manual sin fecha
    const time = (b.session_time ?? '00:00').slice(0, 5);
    // Horas hasta el inicio de la sesión, en hora real de Chile (considera el
    // horario de verano automáticamente — el offset fijo anterior asumía
    // siempre UTC-4 y se desfasaba 1 hora mientras rige horario de verano).
    const hoursUntil = hoursUntilSessionCL(b.session_date, time);
    // Notas "vivas" de esta vuelta — si el correo y el WhatsApp se marcan en la
    // misma ejecución, la segunda escritura no debe pisar la marca que dejó la primera.
    let liveNotes = b.notes ?? '';

    // Online: el evento de Calendar (que la paciente ve) queda solo con el Meet directo si era de los que
    // llevaron el enlace propio /sesion/ (18–19 oct 2026). Una sola vez por reserva (registro único, se
    // reintenta si falló), haya o no recordatorio por correo. Mejor esfuerzo: nunca frena los recordatorios.
    if (String(b.session_type ?? '').includes('online') && b.google_event_id) {
      const tareaLimpiar = 'recordatorio-limpiar-enlace-propio';
      if (await reservarEnvioUnico(b.id, tareaLimpiar)) {
        const ok = await limpiarEnlacePropioDelEvento(b.id, b.google_event_id);
        await terminarEnvioUnico(b.id, tareaLimpiar, ok);
      }
    }

    // ── Recordatorio por correo (ventana configurable, default 24h) ──────────
    doEmail: {
      if (!emailRemindersOn) { skipped++; break doEmail; }
      if (!correoReal(b.patient_email)) { skipped++; break doEmail; }
      if (b.reminder_email_enabled === false) { skipped++; break doEmail; }
      if (liveNotes.includes(MARKER)) { skipped++; break doEmail; }
      // Solo el día anterior (o el día hábil anterior si ese es domingo o feriado), desde la hora de
      // la sesión (acotada a 8:00–21:00) hasta las 21:00.
      if (today !== diaRecordatorioCorreo(b.session_date, feriados)) { skipped++; break doEmail; }
      const objetivoCorreo = Math.min(Math.max(minutosDe(time), CORREO_DESDE), CORREO_HASTA);
      // Hasta las 21:50: si la tarea automática falla un rato, el recordatorio igual alcanza a salir (28 oct 2026).
      if (ahoraMin < objetivoCorreo || ahoraMin > CORREO_HASTA + 50) { skipped++; break doEmail; }

      // Registro "una sola vez" por sesión y hora (si se reagenda, la hora
      // nueva tiene su propio recordatorio). Si la marca en notas no se pudo
      // guardar, este registro igual impide reenviarlo cada 5 min (8 oct 2026).
      const tareaCorreo = `recordatorio-correo-${b.session_date}-${time.replace(':', '')}`;
      if (!(await reservarEnvioUnico(b.id, tareaCorreo))) { skipped++; break doEmail; }

      let serviceName: string | undefined;
      if (b.service_id) {
        const { data: svc } = await supabase.from('services_catalog').select('name').eq('id', b.service_id).maybeSingle();
        serviceName = svc?.name;
      }

      const res = await sendReminderEmail({
        patient_name:   b.patient_name,
        patient_email:  b.patient_email,
        patient_phone:  b.patient_phone ?? '',
        session_type:   b.session_type,
        session_date:   b.session_date,
        session_time:   time,
        amount:         b.amount ?? 0,
        payment_method: b.payment_method ?? 'manual',
        service_name:   serviceName,
        sesion_id:      b.id, // de aquí sale el Meet directo de la sesión online
      }, { idempotencyKey: `${b.id}:${tareaCorreo}` });
      await terminarEnvioUnico(b.id, tareaCorreo, res.sent, res.reason);

      if (res.sent) {
        sent++;
        liveNotes = `${liveNotes ? liveNotes + '\n' : ''}${MARKER} ${today}`;
        await agregarLineaNotas(b.id, `${MARKER} ${today}`);
      } else {
        failed++;
      }
    }

    // ── Recordatorio por WhatsApp (ventana fija de 4h, opt-in) ───────────────
    // No falla si WhatsApp no está conectado — sendWhatsappText devuelve
    // sent:false con el motivo, y acá simplemente se cuenta como "failed" sin
    // reintentar en el próximo ciclo (para no bombardear el log cada 5 min).
    doWhatsapp: {
      if (b.whatsapp_reminder_enabled !== true) { waSkipped++; break doWhatsapp; }
      if (!b.patient_phone) { waSkipped++; break doWhatsapp; }
      if (liveNotes.includes(WA_MARKER)) { waSkipped++; break doWhatsapp; }
      if (isNaN(hoursUntil) || hoursUntil <= 0) { waSkipped++; break doWhatsapp; }
      const objetivoWa = Math.max(minutosDe(time) - WA_WINDOW_HOURS * 60, WA_DESDE);
      const nocheAnterior = objetivoWa > minutosDe(time) - 60; // ni 1 h antes alcanza desde las 7:00
      if (nocheAnterior) {
        // Sesión muy temprano: la noche anterior a las 21:00 ("de mañana a las…").
        if (b.session_date !== manana || ahoraMin < WA_NOCHE_ANTERIOR || ahoraMin > WA_NOCHE_ANTERIOR + 50) { waSkipped++; break doWhatsapp; }
      } else {
        // Mismo día: 4 h antes, nunca antes de las 7:00.
        if (b.session_date !== today || ahoraMin < objetivoWa) { waSkipped++; break doWhatsapp; }
      }

      const tareaWa = `recordatorio-whatsapp-${b.session_date}-${time.replace(':', '')}`;
      // Hasta 60 intentos (≈5 h, toda la ventana del recordatorio): si WhatsApp se
      // conecta o Meta aprueba la plantilla durante el día, igual alcanza a salir.
      if (!(await reservarEnvioUnico(b.id, tareaWa, 60))) { waSkipped++; break doWhatsapp; }

      const firstName = (b.patient_name ?? '').split(' ')[0] || 'hola';

      const res = templateName
        ? await sendWhatsappTemplate(b.patient_phone, templateName, templateLang, [firstName, `${deDiaRelativo(b.session_date)} a las ${time} hrs`])
        : await sendWhatsappText(b.patient_phone, `Hola ${firstName}, te recuerdo tu hora ${deDiaRelativo(b.session_date)} a las ${time} hrs. — Ps. Valentina Orellana`);
      await terminarEnvioUnico(b.id, tareaWa, res.sent, res.reason);
      if (res.sent) {
        waSent++;
        liveNotes = `${liveNotes ? liveNotes + '\n' : ''}${WA_MARKER} ${today}`;
        await agregarLineaNotas(b.id, `${WA_MARKER} ${today}`);
      } else {
        // No se marca como enviado: reintenta en el próximo ciclo (cada 5 min)
        // hasta que se cumpla la ventana o el envío funcione (p.ej. una vez
        // conectado WhatsApp o aprobada la plantilla en Meta).
        waFailed++;
        console.error('[cron reminders] whatsapp no enviado:', b.id, res.reason);
      }
    }
  }

  return json({
    ok: true,
    email: { sent, failed, skipped, windowHours },
    whatsapp: { sent: waSent, failed: waFailed, skipped: waSkipped, windowHours: WA_WINDOW_HOURS },
  });
};

function formatDateShort(iso: string) {
  const [, m, d] = iso.split('-');
  return `${parseInt(d)}/${m}`;
}
