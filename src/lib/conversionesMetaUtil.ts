// Aviso a Meta de "primera sesión pagada" (23 nov 2026), parte PURA (probada en
// conversionesMetaUtil.test.ts). La parte que lee la base y llama a Meta está en conversionesMeta.ts.
//
// Qué se le manda a Meta, y nada más:
//   - nombre del evento: "Purchase" (estándar; Meta lo deja pasar en el modo de datos protegidos
//     del píxel de Vale. "Lead", "Contact" y "CompleteRegistration" están restringidos);
//   - valor y moneda (CLP);
//   - el identificador del clic del anuncio: ctwa_clid (anuncio que abre WhatsApp) o fbc
//     (anuncio que abre el sitio, desde el fbclid de la URL);
//   - un identificador con hash y sal (external_id), que no sirve para saber quién es la persona.
// Nunca: nombre, correo, teléfono, RUT, servicio, modalidad, motivo ni URL de la página.
// Sin clic de anuncio de Meta no se manda nada (Meta no podría unirlo a ningún anuncio).
import { createHmac } from 'node:crypto';

export const EVENTO_META = 'Purchase';
export const MONEDA = 'CLP';
/** Meta rechaza eventos con más de 7 días. Se deja un margen de 2 horas. */
export const VENTANA_MS = 7 * 86400e3 - 2 * 3600e3;

export type ToqueGuardado = {
  gclid?: string; gbraid?: string; wbraid?: string; fbclid?: string;
  utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; utm_term?: string;
  referrer_host?: string; landing_path?: string; ts?: number;
} | null | undefined;

export type OrigenGuardado = {
  canal?: string; first?: ToqueGuardado; last?: ToqueGuardado;
  manual?: boolean; via?: string; asistente?: boolean; ctwa_clid?: string; clic_de?: string;
  /** Clic desde Facebook o Instagram (fbclid de la URL), aparte de los toques: ver origen.ts. */
  fb?: { fbclid?: string; ts?: number } | null;
} | null | undefined;

// ── Identificadores de clic ───────────────────────────────────────────────────
// Un ctwa_clid / fbclid real es largo y solo trae letras, números, guion y guion bajo.
const CLIC = /^[A-Za-z0-9_-]{20,500}$/;
const PRUEBA = /^(test|prueba|ejemplo)/i;
const clicValido = (v: unknown): v is string => typeof v === 'string' && CLIC.test(v) && !PRUEBA.test(v);

/** ctwa_clid guardado por el asistente de WhatsApp (bookings.origen.ctwa_clid). */
export function ctwaDe(o: OrigenGuardado): string | null {
  return o && clicValido(o.ctwa_clid) ? o.ctwa_clid : null;
}

/** fbclid de la visita al sitio, con la hora del clic. */
export function fbclidDe(o: OrigenGuardado): { fbclid: string; ts?: number } | null {
  if (o?.fb && clicValido(o.fb.fbclid)) return { fbclid: o.fb.fbclid, ts: o.fb.ts };
  for (const t of [o?.last, o?.first]) if (t && clicValido(t.fbclid)) return { fbclid: t.fbclid, ts: t.ts };
  return null;
}

/** Formato de Meta para el clic web: fb.1.<milisegundos del clic>.<fbclid>. */
export function fbcDesde(fbclid: string, clicMs: number): string {
  return `fb.1.${Math.floor(clicMs)}.${fbclid}`;
}

/**
 * Identificador con sal secreta y hash (HMAC-SHA256): el mismo para la misma persona, sin revelar
 * quién es. La sal sale de una llave del servidor (ADMIN_SECRET), no del código: sin ella nadie
 * puede rehacer el identificador desde una lista de correos.
 */
export function idConHash(persona: string, sal: string): string {
  return createHmac('sha256', `meta-compra:${sal}`).update(persona.trim().toLowerCase(), 'utf8').digest('hex');
}

/** Llave de persona para "primer pago": correo en minúsculas o, si no hay, el teléfono en dígitos. */
export function llavePersona(email: string | null | undefined, telefono: string | null | undefined): string | null {
  const e = String(email ?? '').trim().toLowerCase();
  if (e.includes('@')) return `e:${e}`;
  let d = String(telefono ?? '').replace(/\D/g, '');
  if (d.length === 9 && d.startsWith('9')) d = `56${d}`;
  return d.length >= 8 ? `t:${d}` : null;
}

// ── Evento ────────────────────────────────────────────────────────────────────
export type EventoMeta = {
  event_name: string; event_time: number; event_id: string; action_source: string;
  messaging_channel?: 'whatsapp';
  user_data: { external_id: string[]; ctwa_clid?: string; whatsapp_business_account_id?: string; fbc?: string };
  custom_data: { value: number; currency: string };
};

export type MotivoSinEnvio = 'sin_clic_meta' | 'sin_waba' | 'sin_valor' | 'fuera_de_plazo' | 'sin_persona';

export const MOTIVO_TEXTO: Record<MotivoSinEnvio, string> = {
  sin_clic_meta: 'Sin clic de anuncio de Meta guardado',
  sin_waba: 'Falta la cuenta de WhatsApp Business (WABA) para el clic de WhatsApp',
  sin_valor: 'Pago sin monto',
  fuera_de_plazo: 'Más de 7 días: Meta ya no lo acepta',
  sin_persona: 'Sin correo ni teléfono para saber si es primera sesión',
};

export function armarEvento(p: {
  bookingId: string; pagoMs: number; valor: number; origen: OrigenGuardado; persona: string | null;
  wabaId: string | null; ahoraMs: number; sal: string;
}): { ok: true; tipo: 'whatsapp' | 'web'; evento: EventoMeta } | { ok: false; motivo: MotivoSinEnvio } {
  if (!p.persona) return { ok: false, motivo: 'sin_persona' };
  if (!(p.valor > 0)) return { ok: false, motivo: 'sin_valor' };
  if (!Number.isFinite(p.pagoMs) || p.pagoMs < p.ahoraMs - VENTANA_MS) return { ok: false, motivo: 'fuera_de_plazo' };
  // Hora del evento: la del pago, nunca en el futuro (Meta lo rechaza).
  const event_time = Math.floor(Math.min(p.pagoMs, p.ahoraMs) / 1000);
  const base = {
    event_name: EVENTO_META, event_time, event_id: `pago-${p.bookingId}`,
    custom_data: { value: Math.round(p.valor), currency: MONEDA },
  };
  const external_id = [idConHash(p.persona, p.sal)];

  const ctwa = ctwaDe(p.origen);
  if (ctwa) {
    if (!p.wabaId) return { ok: false, motivo: 'sin_waba' };
    return {
      ok: true, tipo: 'whatsapp',
      evento: { ...base, action_source: 'business_messaging', messaging_channel: 'whatsapp',
        user_data: { external_id, ctwa_clid: ctwa, whatsapp_business_account_id: p.wabaId } },
    };
  }
  const fb = fbclidDe(p.origen);
  if (fb) {
    // El clic tiene que ser anterior al pago; si la hora no está, se usa la del pago.
    const clicMs = fb.ts && fb.ts > 0 && fb.ts <= p.pagoMs ? fb.ts : p.pagoMs;
    // "system_generated": el pago no ocurre en una página del sitio con el píxel (Flow, SumUp,
    // transferencia o el panel), así que no hay navegador ni URL que mandar.
    return {
      ok: true, tipo: 'web',
      evento: { ...base, action_source: 'system_generated', user_data: { external_id, fbc: fbcDesde(fb.fbclid, clicMs) } },
    };
  }
  return { ok: false, motivo: 'sin_clic_meta' };
}

// ── Primer pago de cada persona ───────────────────────────────────────────────
export type Pagada = {
  id: string; patient_email: string | null; patient_phone: string | null;
  amount: number | null; paid_at: string; origen?: OrigenGuardado; notes?: string | null; created_by_admin?: boolean | null;
};

/**
 * De las reservas pagadas recientes, la PRIMERA sesión pagada de cada persona (mirando su historial
 * completo). Si ese primer pago cubrió varias sesiones (mismo paid_at), el valor es la suma, el
 * evento va con la reserva más antigua y el origen es el primero que traiga un clic de Meta.
 */
export type PrimeraSesion = { bookingId: string; persona: string; pagoMs: number; valor: number; origen: OrigenGuardado; ids: string[]; telefono: string | null };

export function primerasSesiones(recientes: Pagada[], historial: Pagada[]): PrimeraSesion[] {
  // Una persona = todos los correos y teléfonos (en cualquier formato) que aparecen juntos en alguna
  // reserva. Así, quien antes reservó con correo y ahora con solo teléfono no es nueva, y un pago que
  // cubrió una reserva con correo y otra con solo teléfono es UN aviso, no dos.
  const padre = new Map<string, string>();
  const raiz = (k: string): string => { let r = k; while (padre.get(r) !== r) r = padre.get(r)!; padre.set(k, r); return r; };
  const nodo = (k: string) => { if (!padre.has(k)) padre.set(k, k); return k; };
  const unir = (a: string, b: string) => { const x = raiz(a), y = raiz(b); if (x !== y) padre.set(y, x); };
  const correo = (e: string | null | undefined) => { const v = String(e ?? '').trim().toLowerCase(); return v.includes('@') ? v : null; };
  const llaves = (b: Pagada) => [correo(b.patient_email) && `e:${correo(b.patient_email)}`, nueveDigitos(b.patient_phone) && `t:${nueveDigitos(b.patient_phone)}`].filter(Boolean) as string[];
  const todas = [...historial, ...recientes];
  for (const b of todas) { const ks = llaves(b).map(nodo); for (let i = 1; i < ks.length; i++) unir(ks[0], ks[i]); }
  const quien = (b: Pagada) => { const ks = llaves(b); return ks.length ? raiz(ks[0]) : null; };
  const primer = new Map<string, number>();
  for (const b of todas) {
    const q = quien(b), ms = Date.parse(b.paid_at);
    if (q && Number.isFinite(ms) && (!primer.has(q) || ms < primer.get(q)!)) primer.set(q, ms);
  }
  const grupos = new Map<string, PrimeraSesion>();
  const orden = [...recientes].sort((a, b) => Date.parse(a.paid_at) - Date.parse(b.paid_at) || a.id.localeCompare(b.id));
  for (const b of orden) {
    const q = quien(b);
    const ms = Date.parse(b.paid_at);
    if (!q || ms !== primer.get(q)) continue; // paciente que ya había pagado antes
    const g = grupos.get(q);
    // persona: la llave de la primera reserva del grupo (estable entre una vuelta del cron y otra).
    if (!g) grupos.set(q, { bookingId: b.id, persona: llavePersona(b.patient_email, b.patient_phone)!, pagoMs: ms, valor: Number(b.amount) || 0, origen: b.origen, ids: [b.id], telefono: b.patient_phone || null });
    else {
      g.valor += Number(b.amount) || 0;
      g.ids.push(b.id);
      g.telefono ||= b.patient_phone || null;
      // Con correo manda el correo (misma llave que tendría si hubiera una sola reserva con correo).
      if (g.persona.startsWith('t:') && correo(b.patient_email)) g.persona = `e:${correo(b.patient_email)}`;
      if (!ctwaDe(g.origen) && !fbclidDe(g.origen) && (ctwaDe(b.origen) || fbclidDe(b.origen))) g.origen = b.origen;
    }
  }
  return [...grupos.values()];
}

// ── Clic del anuncio guardado en la conversación del asistente ───────────────────
/** Últimos 9 dígitos: el mismo teléfono escrito con o sin +56, espacios o guiones. */
export const nueveDigitos = (t: string | null | undefined): string | null => {
  const d = String(t ?? '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-9) : null;
};
/** Días máximos entre la conversación que empezó en el anuncio y el pago (Meta no atribuye más allá). */
export const DIAS_CONVERSACION = 28;

/**
 * Si la reserva no guardó el clic (la agendó Vale desde el panel, o la persona reservó en la web
 * después de escribir por WhatsApp), se usa el ctwa_clid de su conversación con el asistente, buscado
 * por teléfono, si esa conversación empezó en un anuncio hace 28 días o menos antes del pago.
 */
export function conClicDeConversacion(origen: OrigenGuardado, telefono: string | null, pagoMs: number,
  conversaciones: Map<string, { ctwa_clid: string; desdeMs: number }>): OrigenGuardado {
  if (ctwaDe(origen) || fbclidDe(origen)) return origen;
  const k = nueveDigitos(telefono);
  const c = k ? conversaciones.get(k) : undefined;
  if (!c || !clicValido(c.ctwa_clid) || !Number.isFinite(c.desdeMs) || c.desdeMs > pagoMs || c.desdeMs < pagoMs - DIAS_CONVERSACION * 86400e3) return origen;
  return { ...(origen ?? {}), ctwa_clid: c.ctwa_clid, canal: origen?.canal || 'WhatsApp (anuncio)', clic_de: 'conversación del asistente' } as OrigenGuardado;
}

// ── Origen de cada pago (revisión diaria de anuncios) ─────────────────────────
export type GrupoOrigen = 'Anuncio de Meta' | 'Anuncio de Google' | 'Orgánico' | 'Sin confirmar';
export type Agendo = 'Web' | 'Panel' | 'Asistente' | 'Link a una hora';
export type Evidencia = 'clic del anuncio' | 'UTM del anuncio' | 'mensaje del anuncio' | 'marcado por Vale' | '';

const PAGADO = /^(cpc|ppc|paid|paid_social|paidsocial|ads?|anuncio|ctwa|mensaje_anuncio|cpm)$/;
const META = /facebook|instagram|^fb$|^ig$|^meta$/;
const ORGANICOS = ['Instagram', 'Facebook', 'Instagram (sin anuncio)', 'Facebook (sin anuncio)', 'TikTok', 'Google orgánico',
  'Recomendación', 'Doctoralia', 'Psychology Today', 'LinkedIn', 'IA (ChatGPT u otra)', 'Inteligencia artificial (ChatGPT u otra)', 'Buscador (otro)', 'Paciente que vuelve'];

/**
 * De dónde llegó un pago, en 4 grupos fijos, y qué tan seguro es. Nunca inventa: si no hay
 * señal clara queda «Sin confirmar». «Meta confirmado» = clic del anuncio, UTM pagado o marcado por Vale.
 */
export function clasificarOrigen(o: OrigenGuardado): { grupo: GrupoOrigen; evidencia: Evidencia; detalle: string } {
  const t = o?.last ?? o?.first ?? null;
  const canal = String(o?.canal ?? '');
  const src = String(t?.utm_source ?? '').toLowerCase();
  const med = String(t?.utm_medium ?? '').toLowerCase();
  const detalle = [canal, t?.utm_campaign, t?.utm_content].filter(Boolean).join(' · ');

  // ctwa_clid solo existe si la persona tocó un anuncio que abre WhatsApp.
  if (ctwaDe(o)) return { grupo: 'Anuncio de Meta', evidencia: 'clic del anuncio', detalle: o?.clic_de ? `${detalle} (clic tomado de ${o.clic_de})` : detalle };
  if (t?.gclid || t?.gbraid || t?.wbraid) return { grupo: 'Anuncio de Google', evidencia: 'clic del anuncio', detalle };
  if (META.test(src) && PAGADO.test(med)) return { grupo: 'Anuncio de Meta', evidencia: 'UTM del anuncio', detalle };
  // fbclid lo pone Meta en todo link que sale de Facebook o Instagram (anuncio o publicación): no confirma anuncio.
  if (fbclidDe(o) && canal !== 'Anuncio de Instagram o Facebook') {
    return { grupo: 'Sin confirmar', evidencia: '', detalle: `${detalle || 'Facebook o Instagram'} (clic desde Meta: anuncio o publicación)` };
  }
  if (src === 'whatsapp' && med === 'anuncio') return { grupo: 'Anuncio de Meta', evidencia: 'mensaje del anuncio', detalle };
  if (src === 'google' && PAGADO.test(med)) return { grupo: 'Anuncio de Google', evidencia: 'UTM del anuncio', detalle };
  if (canal === 'Anuncio de Instagram o Facebook') return { grupo: 'Anuncio de Meta', evidencia: o?.manual ? 'marcado por Vale' : '', detalle };
  if (canal === 'Anuncio de Google' || canal === 'Google Ads') return { grupo: 'Anuncio de Google', evidencia: o?.manual ? 'marcado por Vale' : 'UTM del anuncio', detalle };
  // El mensaje precargado del anuncio sin el referral de Meta: probable, no confirmado.
  if (src === 'whatsapp' && med === 'mensaje_anuncio') return { grupo: 'Sin confirmar', evidencia: '', detalle: `${detalle} (mensaje parecido al del anuncio)` };
  if (ORGANICOS.includes(canal)) return { grupo: 'Orgánico', evidencia: o?.manual ? 'marcado por Vale' : '', detalle };
  return { grupo: 'Sin confirmar', evidencia: '', detalle: detalle || 'sin registro de origen' };
}

/** Cómo quedó agendada la sesión. */
export function comoAgendo(o: OrigenGuardado, b: { notes?: string | null; created_by_admin?: boolean | null }): Agendo {
  if (o?.asistente || o?.via === 'asistente') return 'Asistente';
  if (/^HoraLink /m.test(String(b.notes ?? ''))) return 'Link a una hora';
  if (o?.manual || b.created_by_admin) return 'Panel';
  return 'Web';
}

/** ¿La respuesta de Meta dice que la clave o el permiso no sirven? (entonces se apaga hasta corregirlo) */
// 190 clave vencida o inválida, 102 sesión, 10 y 200–299 permisos, 100/33 el conjunto de datos no
// existe o la clave no lo ve. Otro 100 (parámetro inválido) es problema de ESE evento: no apaga el resto.
export function errorDeAcceso(codigo: unknown, subcodigo?: unknown): boolean {
  const c = Number(codigo);
  return c === 190 || c === 102 || c === 10 || (c >= 200 && c <= 299) || (c === 100 && Number(subcodigo) === 33);
}

// ── Barrido (la lógica del cron, con la base y Meta inyectadas para poder probarla) ──────────────
export type ConfigBarrido = { activo: boolean; datasetId: string | null; token: string | null; wabaId: string | null; bloqueo: string | null; sal: string };
export type RespuestaEnvio = { ok: true } | { ok: false; acceso: boolean; error: string };
export type DepsBarrido = {
  config: () => Promise<ConfigBarrido>;
  /** Reservas pagadas desde `desdeIso` (con monto, sin vencidas). null = no se pudo leer. */
  recientes: (desdeIso: string) => Promise<Pagada[] | null>;
  /** Pagos anteriores a `antesIso` de esas personas. null = no se pudo leer (entonces no se manda nada). */
  historial: (r: Pagada[], antesIso: string) => Promise<Pagada[] | null>;
  /**
   * Toma el envío único de la reserva; false si ya se mandó, lo está mandando otro proceso o esa
   * persona ya tuvo su aviso con otra reserva (si su primera reserva se anuló después, no hay otro).
   */
  reservar: (bookingId: string, persona: string) => Promise<boolean>;
  terminar: (bookingId: string, ok: boolean, error?: string) => Promise<void>;
  enviar: (evento: EventoMeta) => Promise<RespuestaEnvio>;
  bloquear: (error: string) => Promise<void>;
  aviso: (msg: string, data: Record<string, unknown>) => Promise<void>;
  ahora: () => number;
  /** ctwa_clid de las conversaciones del asistente, por últimos 9 dígitos del teléfono (vacío si no hay tabla). */
  conversaciones?: (telefonos9: string[]) => Promise<Map<string, { ctwa_clid: string; desdeMs: number }>>;
};

export async function barrido(deps: DepsBarrido, hastaMs: number): Promise<{ estado: 'ok' | 'apagado' | 'bloqueado' | 'error'; enviados: number; fallidos: number; sinClic: number }> {
  const resumen = { estado: 'ok' as 'ok' | 'apagado' | 'bloqueado' | 'error', enviados: 0, fallidos: 0, sinClic: 0 };
  const cfg = await deps.config();
  if (!cfg.activo || !cfg.datasetId || !cfg.token) return { ...resumen, estado: 'apagado' };
  if (cfg.bloqueo) return { ...resumen, estado: 'bloqueado' };
  const ahora = deps.ahora();
  const desde = new Date(ahora - VENTANA_MS).toISOString();
  const recientes = await deps.recientes(desde);
  if (!recientes) return { ...resumen, estado: 'error' };
  if (!recientes.length) return resumen;
  const historial = await deps.historial(recientes, desde);
  if (!historial) return { ...resumen, estado: 'error' }; // ante la duda, un paciente antiguo no cuenta como nuevo

  const primeras = primerasSesiones(recientes, historial);
  const sinClic = primeras.filter(p => !ctwaDe(p.origen) && !fbclidDe(p.origen)).map(p => nueveDigitos(p.telefono)).filter(Boolean) as string[];
  const conv = sinClic.length && deps.conversaciones ? await deps.conversaciones([...new Set(sinClic)]).catch(() => new Map()) : new Map();
  for (const p of primeras) {
    if (deps.ahora() > hastaMs) break;
    const origen = conClicDeConversacion(p.origen, p.telefono, p.pagoMs, conv);
    const r = armarEvento({ ...p, origen, wabaId: cfg.wabaId, ahoraMs: ahora, sal: cfg.sal });
    if (!r.ok) { resumen.sinClic++; continue; }
    if (!(await deps.reservar(p.bookingId, p.persona))) continue;
    const res = await deps.enviar(r.evento);
    await deps.terminar(p.bookingId, res.ok, res.ok ? undefined : res.error);
    if (res.ok) { resumen.enviados++; continue; }
    resumen.fallidos++;
    if (res.acceso) {
      await deps.bloquear(res.error);
      await deps.aviso('Meta rechazó la clave de la API de conversiones: el aviso de pagos quedó apagado hasta pegar una clave nueva en Configuración', { error: res.error });
      return { ...resumen, estado: 'bloqueado' };
    }
    await deps.aviso('Meta no aceptó el aviso de una primera sesión pagada; se reintenta solo', { bookingId: p.bookingId, tipo: r.tipo, error: res.error });
  }
  return resumen;
}
