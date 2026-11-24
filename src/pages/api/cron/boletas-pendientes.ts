import type { APIRoute } from 'astro';
import { cronAutorizado } from '../../../lib/cronAuth';
import { supabase } from '../../../lib/supabase';
import { procesarTareas } from '../../../lib/tareasEnvio';
import { reintentarCalendarioPendiente } from '../../../lib/syncCalendar';
import { registrarLatido, revisarSaludSiToca } from '../../../lib/saludSitio';
import { enviarBoletaDeReserva, emitBoletaParaReserva, folioVigente, MARCA_PENDIENTE, MARCA_PENDIENTE_EMISION, MARCA_PROGRAMADA, quitarLineasNotas } from '../../../lib/apigateway';
import { logWarn } from '../../../lib/logger';
import { todayCL } from '../../../lib/dateUtils';
import { sincronizarSumUp, anotarRevisionSumUp } from '../../../lib/sumup';
import { vencerHorasLink } from '../../../lib/horaLink';
import { revisarTransferenciasEnBanco } from '../../../lib/gmailBanco';
import { emitirBoletasConfirmadas } from '../../../lib/tareasEnvio';
import { enviarConversionesMeta } from '../../../lib/conversionesMeta';

export const prerender = false;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

// Red de seguridad para que ninguna boleta emitida quede sin llegar al
// paciente: reintenta el envío de las reservas que enviarBoletaDeReserva dejó
// marcadas con `BoletaPendienteEnvio` (código SII que aún no aparecía, Resend
// caído, etc.). Solo toca reservas con esa marca — nunca reenvía boletas que
// ya salieron. Lo llama .github/workflows/frequent-cron.yml.
export const GET: APIRoute = async ({ request }) => {
  // Falla cerrado: CRON_SECRET o la clave interna de Supabase (ver cronAuth.ts).
  if (!(await cronAutorizado(request))) return new Response('Unauthorized', { status: 401 });
  const inicioCron = Date.now();

  // Primero, los envíos que siguen a un pago y quedaron pendientes o fallaron
  // (confirmación, aviso, calendario, boleta, pasos a seguir): se reintentan
  // aquí cada 5 min sin repetir los ya hechos (src/lib/tareasEnvio.ts).
  // Latido: si deja de llegar, el panel avisa que las tareas automáticas se
  // detuvieron. Y, cada 12 h, la revisión de lo que puede vencer (dominio,
  // correos, WhatsApp) para el aviso "Mantención de la página" (9 oct 2026).
  await registrarLatido();
  await revisarSaludSiToca();
  const envios = await procesarTareas({ hastaMs: Date.now() + 25_000 });
  // Eventos de Google Calendar que no se pudieron borrar o mover al anular/reagendar (28 oct 2026).
  await reintentarCalendarioPendiente({ hastaMs: Date.now() + 20_000 });
  // Horas con link (/hora/<token>, 22 nov 2026): libera las que vencieron sin pago y avisa a Vale.
  const horasVencidas = await vencerHorasLink(Date.now() + 15_000).catch((e) => { console.error('[boletas-pendientes] horas con link:', e); return null; });
  // Transferencias: busca en el Gmail de Vale (solo lectura) el aviso del banco; si calza, emite la boleta.
  const banco = await revisarTransferenciasEnBanco(emitirBoletasConfirmadas, Date.now() + 25_000).catch((e) => { console.error('[boletas-pendientes] banco:', e); return null; });

  const { data: rows, error } = await supabase
    .from('bookings').select('id, notes').ilike('notes', `%${MARCA_PENDIENTE}%`)
    .not('status', 'in', '(cancelled,expired)')
    .order('session_date', { ascending: false }).limit(20);
  if (error) return json({ ok: false, error: error.message }, 500);

  // Una marca de hace menos de 5 min puede ser una emisión que se está
  // enviando en este mismo momento — se deja para la próxima pasada.
  const marca = new RegExp(`${MARCA_PENDIENTE} (\\S+)`);
  const listas = (rows ?? []).filter(r => {
    const t = Date.parse(marca.exec(r.notes ?? '')?.[1] ?? '');
    return isNaN(t) || Date.now() - t > 5 * 60 * 1000;
  });

  const results: Array<{ id: string; sent: boolean; error?: string }> = [];
  for (const r of listas) {
    const res = await enviarBoletaDeReserva(r.id);
    results.push({ id: r.id, sent: res.sent, error: res.error });
  }
  // Boletas de sesiones PAGADAS que no se pudieron emitir porque el SII no
  // respondió (marca BoletaPendienteEmision): se reintenta la emisión, hasta 7
  // días. Pasado ese plazo queda solo el aviso rojo del panel para emitirla a
  // mano. emitBoletaParaReserva tiene candado, así que no se duplica.
  // Filtrado y ordenado en la consulta (las más recientes primero): antes
  // reservas viejas, canceladas o desmarcadas podían ocupar los 20 cupos y las
  // boletas nuevas en cola nunca se reintentaban. Máximo 5 emisiones por
  // pasada para no pasarse del tiempo de la función a mitad de una emisión.
  const { data: emRows } = await supabase
    .from('bookings').select('id, notes, status, paid_at').ilike('notes', `%${MARCA_PENDIENTE_EMISION}%`)
    .not('paid_at', 'is', null)
    .not('status', 'in', '(cancelled,expired)')
    .order('paid_at', { ascending: false }).limit(20);
  const marcaEm = new RegExp(`${MARCA_PENDIENTE_EMISION} (\\S+)`);
  const emisiones: Array<{ id: string; ok: boolean; folio?: number | null; error?: string }> = [];
  for (const r of emRows ?? []) {
    if (r.status === 'cancelled' || r.status === 'expired' || !r.paid_at) continue;
    if (folioVigente(r.notes)) continue;
    const t = Date.parse(marcaEm.exec(r.notes ?? '')?.[1] ?? '');
    if (!isNaN(t) && Date.now() - t > 7 * 24 * 60 * 60 * 1000) continue;
    if (emisiones.length >= 5) break;
    const res = await emitBoletaParaReserva(r.id, { enviarEmail: true });
    emisiones.push({ id: r.id, ok: res.ok, folio: res.folio, error: res.error });
  }

  // Boletas programadas (8 oct 2026): sesiones pagadas por adelantado cuya
  // boleta se emite EL DÍA de la sesión y con esa fecha (marca BoletaProgramada).
  // Se mira la fecha ACTUAL de la sesión: si se reagendó, espera a la nueva; si
  // se canceló o venció, nunca se emite. Las más antiguas primero (una que se
  // atrasó no queda detrás de las de hoy). Máximo 5 por pasada, como arriba.
  const { data: progRows, error: progErr } = await supabase
    .from('bookings').select('id, notes, status, paid_at, session_date, patient_rut').ilike('notes', `%${MARCA_PROGRAMADA}%`)
    .not('paid_at', 'is', null)
    .not('status', 'in', '(cancelled,expired)')
    .lte('session_date', todayCL())
    .order('session_date', { ascending: true }).limit(20);
  if (progErr) console.error('[boletas-pendientes] programadas:', progErr.message);
  const programadas: Array<{ id: string; ok: boolean; folio?: number | null; error?: string }> = [];
  for (const r of progRows ?? []) {
    if (r.status === 'cancelled' || r.status === 'expired' || !r.paid_at) continue;
    if (folioVigente(r.notes)) continue;
    if (programadas.length >= 5) break;
    // patient_rut como en la tarea 'boleta' de tareasEnvio (mismo orden de RUT).
    const res = await emitBoletaParaReserva(r.id, { rutOverride: r.patient_rut || undefined, enviarEmail: true });
    programadas.push({ id: r.id, ok: res.ok, folio: res.folio, error: res.error });
    if (!res.ok) {
      // Si falla, sale de esta cola (no se reintenta cada 5 min para siempre):
      // si fue el SII, emitBoletaParaReserva ya la dejó en la cola de reintento
      // (BoletaPendienteEmision, 7 días); si no, queda el aviso rojo del panel
      // para emitirla a mano.
      await quitarLineasNotas(r.id, [MARCA_PROGRAMADA]);
      await logWarn('boleta/emision', `Boleta programada del día de la sesión no emitida: ${res.error ?? 'error desconocido'}`, { bookingId: r.id, error: res.error });
    }
  }

  // Cobros con tarjeta de SumUp (18 nov 2026), al final para no atrasar las boletas de arriba: asocia
  // cada cobro a su sesión y dispara boleta y correos como un pago de Flow (src/lib/sumup.ts). Hasta
  // 60 s y nunca pasado el minuto 4 de la función (máximo 300 s). Si SumUp falla, el cron responde igual.
  let sumup: Awaited<ReturnType<typeof sincronizarSumUp>> | { error: string } = null;
  const hastaSumUp = Math.min(Date.now() + 60_000, inicioCron + 230_000);
  if (Date.now() < hastaSumUp) {
    try {
      sumup = await sincronizarSumUp({ hastaMs: hastaSumUp });
      if (sumup) await anotarRevisionSumUp(true).catch(() => {});
    } catch (e) {
      sumup = { error: (e as Error).message };
      console.error('[boletas-pendientes] sumup:', (e as Error).message);
      await anotarRevisionSumUp(false).catch(() => {});
    }
  }

  // Aviso a Meta de cada primera sesión pagada que vino de un anuncio (23 nov 2026, src/lib/conversionesMeta.ts).
  // Al final y con tiempo propio: apagado si falta la clave; si falla, el cron responde igual.
  let meta: Awaited<ReturnType<typeof enviarConversionesMeta>> | { error: string } | null = null;
  const hastaMeta = Math.min(Date.now() + 20_000, inicioCron + 270_000);
  if (Date.now() < hastaMeta) {
    meta = await enviarConversionesMeta(hastaMeta).catch((e) => { console.error('[boletas-pendientes] meta:', e); return { error: (e as Error).message }; });
  }

  return json({ ok: true, envios, horasVencidas, banco, sumup, meta, pending: results.length, sent: results.filter(r => r.sent).length, results, emisiones, programadas });
};
