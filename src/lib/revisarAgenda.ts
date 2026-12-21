import { supabase } from './supabase';
import { logError, logInfo } from './logger';
import type { EstadoGoogleConsulta } from './disponibilidad';

// Reserva por revisar: posible choque de agenda (decisión de Vale, 10 dic 2026, hallazgo H2).
//
// Si Google Calendar está desconectado o no responde, la agenda web no ve los
// bloques personales de Vale ni las sesiones de Encuadrado. La web SIGUE
// vendiendo (no se bloquea la venta), pero cada reserva tomada así queda marcada
// "revisar: posible choque de agenda" y sale en el Inicio del panel hasta que Vale
// aprieta "Ya lo revisé".
//
// La marca vive en settings ("revisar_agenda:<id de reserva>"), igual que
// "pago_devolver_ok:<id>": sin migración y sin tocar la reserva. Marcar nunca
// lanza ni bloquea: si falla, queda un error en /admin/logs.
export const PREFIJO_REVISAR = 'revisar_agenda:';
export const TEXTO_REVISAR = 'revisar: posible choque de agenda';

export type MotivoRevisar = Exclude<EstadoGoogleConsulta, 'ok'> | 'sin_dato';
type Marca = { motivo: MotivoRevisar; via: string; marcada_at: string; revisada_at?: string | null };

export type AvisoRevisarAgenda = {
  id: string; paciente: string; fecha: string; hora: string; motivo: MotivoRevisar; via: string; pagada: boolean; href: string;
};

/** ¿Hay que marcar? Solo cuando Google no se pudo leer en esa misma consulta. */
export function hayQueMarcar(google: EstadoGoogleConsulta | null | undefined): boolean {
  return google !== 'ok';
}

/** Marca la reserva. Nunca lanza (la reserva y el cobro siguen igual). */
export async function marcarRevisarAgenda(bookingId: string, google: EstadoGoogleConsulta | null | undefined, via: string): Promise<void> {
  if (!hayQueMarcar(google)) return;
  const motivo: MotivoRevisar = google === 'desconectado' || google === 'fallando' ? google : 'sin_dato';
  const ahora = new Date().toISOString();
  const marca: Marca = { motivo, via, marcada_at: ahora, revisada_at: null };
  try {
    // Una reserva reagendada otra vez con Google caído vuelve a quedar por revisar.
    const { error } = await supabase.from('settings').upsert(
      { key: PREFIJO_REVISAR + bookingId, value: JSON.stringify(marca), updated_at: ahora }, { onConflict: 'key' });
    if (error) throw new Error(error.message);
    await logInfo('agenda/revisar', `Reserva tomada sin poder leer Google Calendar (${motivo}): ${TEXTO_REVISAR}`, { bookingId, via });
  } catch (e) {
    await logError('agenda/revisar', 'No se pudo marcar la reserva para revisar (Google Calendar caído)', { bookingId, via, error: e instanceof Error ? e.message : String(e) }).catch(() => undefined);
  }
}

function leerMarca(v: unknown): Marca | null {
  try { const m = JSON.parse(String(v)); return m && typeof m === 'object' ? m as Marca : null; } catch { return null; }
}

const hoyCL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** Reservas activas (hoy o futuras, no anuladas ni vencidas) marcadas y sin revisar. Lanza si la base falla. */
export async function avisosRevisarAgenda(): Promise<AvisoRevisarAgenda[]> {
  const { data: filas, error } = await supabase.from('settings').select('key, value').like('key', PREFIJO_REVISAR + '%').limit(500);
  if (error) throw new Error(error.message);
  const marcas = new Map<string, Marca>();
  for (const f of (filas ?? []) as { key: string; value: string }[]) {
    const m = leerMarca(f.value);
    if (m && !m.revisada_at) marcas.set(f.key.slice(PREFIJO_REVISAR.length), m);
  }
  if (!marcas.size) return [];
  const { data: reservas, error: e2 } = await supabase.from('bookings')
    .select('id, patient_name, session_date, session_time, status, paid_at')
    .in('id', [...marcas.keys()].slice(0, 300))
    .not('status', 'in', '(cancelled,expired)')
    .gte('session_date', hoyCL());
  if (e2) throw new Error(e2.message);
  return ((reservas ?? []) as { id: string; patient_name: string | null; session_date: string; session_time: string; status: string; paid_at: string | null }[])
    .map((b) => {
      const m = marcas.get(b.id)!;
      const fecha = String(b.session_date);
      const hora = String(b.session_time ?? '').slice(0, 5);
      return {
        id: b.id, paciente: String(b.patient_name ?? '').trim() || 'Paciente sin nombre', fecha, hora,
        motivo: m.motivo, via: m.via, pagada: !!b.paid_at || b.status === 'confirmed',
        href: `/admin/agenda?booking=${encodeURIComponent(b.id)}`,
      };
    })
    .sort((a, b) => `${a.fecha}${a.hora}`.localeCompare(`${b.fecha}${b.hora}`));
}

/** Detalle para el aviso: por qué quedó marcada y qué revisar. */
export function detalleRevisarAgenda(a: Pick<AvisoRevisarAgenda, 'motivo' | 'pagada'>): string {
  const por = a.motivo === 'desconectado' ? 'Google Calendar estaba desconectado'
    : a.motivo === 'fallando' ? 'Google Calendar no respondió' : 'no se pudo leer Google Calendar';
  return `Se reservó cuando ${por}: revisa que no choque con Encuadrado ni con un bloque tuyo${a.pagada ? '' : ' (aún sin pagar)'}`;
}

/** Botón "Ya lo revisé": deja la fecha en la marca (no la borra, queda el registro). */
export async function marcarAgendaRevisada(bookingId: string): Promise<{ ok: boolean }> {
  if (!/^[0-9a-zA-Z-]{1,64}$/.test(bookingId)) return { ok: false };
  const key = PREFIJO_REVISAR + bookingId;
  const { data, error } = await supabase.from('settings').select('value').eq('key', key).maybeSingle();
  if (error || !data) return { ok: false };
  const m = leerMarca(data.value) ?? { motivo: 'sin_dato' as const, via: '?', marcada_at: '' };
  const ahora = new Date().toISOString();
  const { error: e2 } = await supabase.from('settings').update({ value: JSON.stringify({ ...m, revisada_at: ahora }), updated_at: ahora }).eq('key', key);
  if (e2) return { ok: false };
  await logInfo('agenda/revisar', 'Reserva revisada (posible choque de agenda)', { bookingId });
  return { ok: true };
}
