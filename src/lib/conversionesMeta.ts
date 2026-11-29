// Aviso a Meta de "primera sesión pagada" por la API de conversiones (23 nov 2026).
// Las reglas (qué se manda, a quién, primer pago, el barrido) están en conversionesMetaUtil.ts y
// se prueban en conversionesMetaUtil.test.ts. Aquí solo se conectan la base de datos y Meta.
//
// Cómo funciona:
//  - Lo llama el cron de cada 5 minutos (cron/boletas-pendientes). No toca ningún flujo de pago:
//    lee las reservas pagadas (paid_at) de los últimos 7 días, sea cual sea el medio (Flow, SumUp,
//    transferencia, pago marcado en el panel, link a una hora o asistente de WhatsApp).
//  - Solo la PRIMERA sesión pagada de cada persona, y solo si su origen trae un clic de anuncio de
//    Meta (ctwa_clid del asistente de WhatsApp o fbclid de la visita al sitio).
//  - Una sola vez por reserva: registro "meta-compra" en tareas_envio (reservarEnvioUnico) y,
//    además, un event_id fijo ("pago-<reserva>") con el que Meta descarta un repetido.
//  - Apagado si falta cualquier cosa: el interruptor de Configuración, el id del conjunto de datos
//    o la clave. Si Meta responde que la clave o el permiso no sirven, se apaga solo
//    (meta_capi_bloqueo) hasta que Vale pegue una clave nueva. Nunca rompe el cron.
import { supabase } from './supabase';
import { logError, logWarn } from './logger';
import { reservarEnvioUnico, terminarEnvioUnico } from './tareasEnvio';
import { secreto } from './secretos';
import { createHash } from 'node:crypto';
import { barrido, errorDeAcceso, nueveDigitos, type ConfigBarrido, type EventoMeta, type Pagada, type RespuestaEnvio } from './conversionesMetaUtil';

// Registro en tareas_envio: "meta-compra:<persona>" (o "meta-prueba:<persona>" mientras haya código de
// prueba, para que esos avisos no cuenten como hechos y salgan de verdad al borrarlo). <persona> son los
// primeros 16 caracteres de un hash de la persona: así una persona tiene un solo aviso aunque su
// primera reserva se anule después. El prefijo "meta-" lo excluye del cron de envíos (tareasEnvio.ts).
export const TAREA_META = 'meta-compra';
export const TAREA_META_PRUEBA = 'meta-prueba';
const MAX_INTENTOS_META = 6; // menos que el tope general (12): el cron de envíos nunca la toca
// Directo a Meta, o por el puente de Kapso (el proveedor de WhatsApp que recomienda la rama del asistente):
// Kapso reenvía el cuerpo tal cual a Meta con su propia app, que ya tiene el permiso
// whatsapp_business_manage_events. https://docs.kapso.ai/api/meta/whatsapp/conversion-events/send-conversion-events
const GRAPH = 'https://graph.facebook.com/v24.0';
const KAPSO = 'https://api.kapso.ai/meta/whatsapp/v24.0';
const CLAVES = ['meta_conversiones_activo', 'meta_dataset_id', 'meta_capi_token', 'meta_capi_test_code', 'meta_waba_id', 'whatsapp_waba_id', 'meta_capi_bloqueo', 'meta_capi_via'] as const;
const SELECT = 'id, patient_email, patient_phone, amount, paid_at, origen, notes, created_by_admin';

type ConfigInterna = ConfigBarrido & { testCode: string | null; via: 'meta' | 'kapso' };

async function leerConfig(): Promise<ConfigInterna> {
  const { data } = await supabase.from('settings').select('key, value').in('key', [...CLAVES]);
  const m = new Map((data ?? []).map((r: { key: string; value: string }) => [r.key, String(r.value ?? '').trim()]));
  const datasetId = m.get('meta_dataset_id') ?? '';
  const waba = m.get('meta_waba_id') || m.get('whatsapp_waba_id') || '';
  return {
    activo: m.get('meta_conversiones_activo') === 'true',
    datasetId: /^\d{6,20}$/.test(datasetId) ? datasetId : null,
    token: m.get('meta_capi_token') || null,
    testCode: m.get('meta_capi_test_code') || null,
    wabaId: /^\d{6,20}$/.test(waba) ? waba : null,
    bloqueo: m.get('meta_capi_bloqueo') || null,
    // Sal del identificador con hash: una llave del servidor, nunca escrita en el código.
    sal: salMeta(),
    via: m.get('meta_capi_via') === 'kapso' ? 'kapso' : 'meta',
  };
}

/** Lo que muestran Configuración y la página de origen de los pagos (nunca la clave). */
export async function configMeta(): Promise<{ via: 'meta' | 'kapso'; activo: boolean; datasetId: string | null; hayToken: boolean; testCode: string | null; wabaId: string | null; bloqueo: string | null; listo: boolean; motivo: string | null }> {
  const { token, sal: _sal, ...c } = await leerConfig();
  const motivo = !c.activo ? 'Apagado en Configuración'
    : !c.datasetId ? 'Falta el id del conjunto de datos de Meta'
    : !token ? 'Falta la clave de la API de conversiones'
    : c.bloqueo ? `Meta rechazó la clave: ${c.bloqueo}` : null;
  return { ...c, hayToken: !!token, listo: !motivo, motivo };
}

async function guardarSetting(key: string, value: string) {
  const { data } = await supabase.from('settings').update({ value, updated_at: new Date().toISOString() }).eq('key', key).select('key');
  if (!data?.length) await supabase.from('settings').insert({ key, value });
}

async function enviarAMeta(cfg: ConfigInterna, evento: EventoMeta): Promise<RespuestaEnvio> {
  try {
    const kapso = cfg.via === 'kapso';
    const res = await fetch(`${kapso ? KAPSO : GRAPH}/${encodeURIComponent(cfg.datasetId!)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(kapso ? { 'X-API-Key': cfg.token! } : { Authorization: `Bearer ${cfg.token}` }) },
      body: JSON.stringify({ data: [evento], ...(cfg.testCode ? { test_event_code: cfg.testCode } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = await res.json().catch(() => ({})) as { events_received?: number; error?: { message?: string; code?: number; error_subcode?: number } };
    // Graph responde { events_received, fbtrace_id }; el puente de Kapso reenvía la respuesta de Meta.
    if (res.ok && !json.error && (json.events_received === undefined || Number(json.events_received) >= 1)) return { ok: true };
    const e = json.error ?? {};
    // El texto de error de Meta no trae la clave; igual se recorta.
    return { ok: false, acceso: errorDeAcceso(e.code, e.error_subcode) || res.status === 401 || res.status === 403, error: `${res.status} ${e.code ?? ''}/${e.error_subcode ?? ''} ${String(e.message ?? 'respuesta sin events_received').slice(0, 200)}` };
  } catch (e) {
    return { ok: false, acceso: false, error: e instanceof Error ? e.message.slice(0, 200) : 'error de red' };
  }
}

/** Barrido del cron. Devuelve un resumen corto para la respuesta del cron. */
export async function enviarConversionesMeta(hastaMs: number) {
  let cfg: ConfigInterna | null = null;
  const tareas = new Map<string, string>();
  return barrido({
    config: async () => (cfg = await leerConfig()),
    recientes: async (desde) => {
      // Mismos filtros que las conversiones de Google: con monto y sin vencidas (ese pago se devuelve).
      const { data, error } = await supabase.from('bookings').select(SELECT)
        .not('paid_at', 'is', null).gt('amount', 0).neq('status', 'expired').gte('paid_at', desde)
        .order('paid_at', { ascending: true }).limit(500);
      if (error) { await logError('meta/conversiones', 'No se pudieron leer las reservas pagadas', { error: error.message }); return null; }
      return (data ?? []) as Pagada[];
    },
    historial: async (_recientes, antes) => {
      const h = await historialPagosAntes(antes);
      if (!h) await logError('meta/conversiones', 'No se pudo leer el historial de pagos', {});
      return h;
    },
    reservar: async (id, persona) => {
      // Nombre del registro: hash SIN la sal (vive solo en la base del sitio), para que cambiar
      // ADMIN_SECRET no haga reenviar los avisos ya hechos.
      const tarea = `${cfg!.testCode ? TAREA_META_PRUEBA : TAREA_META}:${createHash('sha256').update(persona, 'utf8').digest('hex').slice(0, 16)}`;
      tareas.set(id, tarea);
      // ¿Esa persona ya tuvo su aviso con otra reserva? Ante la duda (error al leer), no se manda.
      const { data, error } = await supabase.from('tareas_envio').select('booking_id').eq('tarea', tarea).eq('estado', 'hecha').neq('booking_id', id).limit(1);
      if (error || (data ?? []).length) return false;
      return reservarEnvioUnico(id, tarea, MAX_INTENTOS_META);
    },
    terminar: (id, ok, error) => terminarEnvioUnico(id, tareas.get(id)!, ok, error),
    enviar: (evento) => enviarAMeta(cfg!, evento),
    bloquear: (error) => guardarSetting('meta_capi_bloqueo', error.slice(0, 300)),
    aviso: (msg, data) => logWarn('meta/conversiones', msg, data),
    ahora: () => Date.now(),
    conversaciones: clicsDeConversaciones,
  }, hastaMs);
}

/**
 * ctwa_clid guardado por el asistente de WhatsApp en cada conversación que empezó en un anuncio
 * (tabla asistente_conversaciones, migración 0029 de la rama del asistente). Si la tabla todavía no
 * existe, o falla la lectura, devuelve vacío: el aviso sigue con lo que trae cada reserva.
 */
export async function clicsDeConversaciones(telefonos9: string[]): Promise<Map<string, { ctwa_clid: string; desdeMs: number }>> {
  const m = new Map<string, { ctwa_clid: string; desdeMs: number }>();
  if (!telefonos9.length) return m;
  // telefono se guarda en dígitos con código de país (56 + 9 dígitos en Chile).
  const candidatos = [...new Set(telefonos9.flatMap(t => [t, `56${t}`]))];
  for (let i = 0; i < candidatos.length; i += 200) {
    const { data, error } = await supabase.from('asistente_conversaciones').select('telefono, origen, creado_at')
      .in('telefono', candidatos.slice(i, i + 200));
    if (error) return m;
    for (const c of (data ?? []) as { telefono: string; origen: { tipo?: string; ctwa_clid?: string } | null; creado_at: string }[]) {
      const k = nueveDigitos(c.telefono);
      if (k && c.origen?.tipo === 'anuncio' && c.origen.ctwa_clid) m.set(k, { ctwa_clid: c.origen.ctwa_clid, desdeMs: Date.parse(c.creado_at) });
    }
  }
  return m;
}



/**
 * Todos los pagos anteriores a `antes` (solo correo, teléfono y fecha), por páginas, para saber si una
 * persona ya había pagado: se compara en el código por correo O teléfono en cualquier formato
 * (primerasSesiones). null si falla alguna página (ante la duda no se manda nada).
 */
export async function historialPagosAntes(antes: string): Promise<Pagada[] | null> {
  const out: Pagada[] = [];
  const PAGINA = 1000;
  for (let i = 0, desde = 0; i < 60; i++) {
    const { data, error } = await supabase.from('bookings').select('id, patient_email, patient_phone, amount, paid_at')
      .not('paid_at', 'is', null).gt('amount', 0).neq('status', 'expired').lt('paid_at', antes)
      .order('paid_at', { ascending: true }).order('id', { ascending: true }).range(desde, desde + PAGINA - 1);
    desde += (data ?? []).length;
    if (error) return null;
    // Se termina con una página vacía (no con una corta: el servidor puede devolver menos filas por página).
    if (!(data ?? []).length) return out;
    out.push(...((data ?? []) as Pagada[]));
  }
  return null; // más de 60 páginas de pagos: no se puede asegurar quién es nuevo
}

/** Estado del aviso a Meta por reserva (para la página de origen de los pagos). */
export async function estadoEnviosMeta(ids: string[]): Promise<Map<string, { estado: string; prueba: boolean; error: string | null; hecha_en: string | null }>> {
  const m = new Map<string, { estado: string; prueba: boolean; error: string | null; hecha_en: string | null }>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('tareas_envio').select('booking_id, tarea, estado, ultimo_error, hecha_en')
      .like('tarea', 'meta-%').in('booking_id', ids.slice(i, i + 200));
    for (const f of (data ?? []) as { booking_id: string; tarea: string; estado: string; ultimo_error: string | null; hecha_en: string | null }[]) {
      const prueba = f.tarea.startsWith(TAREA_META_PRUEBA);
      if (m.has(f.booking_id) && prueba) continue; // el aviso real manda sobre el de prueba
      m.set(f.booking_id, { estado: f.estado, prueba, error: f.ultimo_error, hecha_en: f.hecha_en });
    }
  }
  return m;
}

/** Identificador con hash de una persona (para el estado en la página). */
export const salMeta = () => secreto('ADMIN_SECRET') || secreto('CRON_SECRET') || 'sin-llave';
