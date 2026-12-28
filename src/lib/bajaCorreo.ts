import { createHmac, timingSafeEqual } from 'node:crypto';
import { supabase } from './supabase';
import { secreto } from './secretos';
import { logError, logInfo } from './logger';
import { leerRebotes } from './rebotes';
import { esCorreoInterno } from './sinCorreo';

// Baja del correo masivo a pacientes (decisión de Vale, 10 dic 2026, hallazgo H3).
//
// - Cada correo masivo lleva un enlace de baja y la cabecera List-Unsubscribe con baja en 1 clic
//   (RFC 8058: List-Unsubscribe-Post). El enlace lleva el id de la fila de preferencias_correo
//   firmado con ADMIN_SECRET; nunca el correo.
// - El envío masivo excluye a quien se dio de baja, a quien se quejó de spam y los correos que
//   rebotaron (tabla preferencias_correo, migración 0032, más la lista de rebotes del panel).
// - Solo afecta al correo masivo (Comunicaciones). Confirmación de reserva, pago, recordatorio y
//   boleta son de la atención: no llevan baja y siguen saliendo.
export const SITIO = 'https://www.valentinaorellana.cl';
export const TABLA = 'preferencias_correo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Error de "la tabla no existe" (migración 0032 sin aplicar). */
export const tablaFalta = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || (/preferencias_correo/.test(String(e.message ?? '')) && /does not exist|not find/i.test(String(e.message ?? ''))));

export const normalizarCorreo = (s: unknown) => String(s ?? '').replace(/^.*<([^>]+)>.*$/, '$1').trim().toLowerCase();

function firma(id: string, clave: string): string {
  return createHmac('sha256', `baja-correo:${clave}`).update(id).digest('base64url').slice(0, 32);
}

/** Token del enlace de baja: "<id>.<firma>". null si falta ADMIN_SECRET (entonces no se envía el masivo). */
export function tokenBaja(id: string, clave = secreto('ADMIN_SECRET')): string | null {
  if (!clave || !UUID.test(id)) return null;
  return `${id}.${firma(id, clave)}`;
}

/** Id de la fila si el token es válido; null si no. */
export function leerTokenBaja(token: unknown, clave = secreto('ADMIN_SECRET')): string | null {
  if (typeof token !== 'string' || !clave) return null;
  const [id, f] = token.split('.');
  if (!id || !f || !UUID.test(id)) return null;
  const a = Buffer.from(firma(id, clave));
  const b = Buffer.from(f);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

export const urlPaginaBaja = (token: string) => `${SITIO}/baja?t=${encodeURIComponent(token)}`;
export const urlUnClic = (token: string) => `${SITIO}/api/baja?t=${encodeURIComponent(token)}`;

/** Cabeceras de baja en 1 clic (Gmail y Yahoo las exigen en envíos masivos). */
export function cabecerasBaja(token: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${urlUnClic(token)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

export type Destinatario = { name: string; email: string };
export type Preparado = Destinatario & { token: string };
export type ResultadoPreparar =
  | { ok: true; enviar: Preparado[]; excluidos: { baja: number; rebote: number } }
  | { ok: false; error: 'falta_migracion' | 'sin_secreto' | 'base_de_datos' };

/** Separa a quién se le puede mandar el masivo y deja una fila (con su token) para cada uno.
 *  Falla cerrado: sin la tabla o sin ADMIN_SECRET no se manda nada. */
export async function prepararDestinatarios(lista: Destinatario[]): Promise<ResultadoPreparar> {
  const clave = secreto('ADMIN_SECRET');
  if (!clave) return { ok: false, error: 'sin_secreto' };
  const porCorreo = new Map<string, Destinatario>();
  for (const d of lista) { const c = normalizarCorreo(d.email); if (c.includes('@') && !esCorreoInterno(c) && !porCorreo.has(c)) porCorreo.set(c, { name: d.name, email: c }); }
  const correos = [...porCorreo.keys()];
  if (!correos.length) return { ok: true, enviar: [], excluidos: { baja: 0, rebote: 0 } };

  // Filas que faltan (recibe_informativos = true por defecto). ignoreDuplicates: no pisa una baja.
  const { error: eIns } = await supabase.from(TABLA).upsert(correos.map((email) => ({ email })), { onConflict: 'email', ignoreDuplicates: true });
  if (eIns) return { ok: false, error: tablaFalta(eIns) ? 'falta_migracion' : 'base_de_datos' };
  const filas: { id: string; email: string; recibe_informativos: boolean; rebotado_at: string | null }[] = [];
  for (let i = 0; i < correos.length; i += 150) {
    const { data, error } = await supabase.from(TABLA).select('id, email, recibe_informativos, rebotado_at').in('email', correos.slice(i, i + 150));
    if (error) return { ok: false, error: tablaFalta(error) ? 'falta_migracion' : 'base_de_datos' };
    filas.push(...((data ?? []) as typeof filas));
  }
  // Rebotes que el panel todavía muestra (lista de settings): también fuera.
  const rebotesPanel = new Set((await leerRebotes().catch(() => [])).map((r) => normalizarCorreo(r.correo)));

  const enviar: Preparado[] = [];
  let baja = 0, rebote = 0;
  for (const f of filas) {
    const d = porCorreo.get(f.email);
    if (!d) continue;
    if (!f.recibe_informativos) { baja++; continue; }
    if (f.rebotado_at || rebotesPanel.has(f.email)) { rebote++; continue; }
    const token = tokenBaja(f.id, clave);
    if (token) enviar.push({ ...d, token });
  }
  return { ok: true, enviar, excluidos: { baja, rebote } };
}

export type ResultadoBaja = { ok: true; yaEstaba: boolean } | { ok: false; error: 'token' | 'no_existe' | 'falta_migracion' | 'base_de_datos' };

/** Da de baja (enlace, 1 clic o queja). Idempotente: una segunda baja no cambia la fecha de la primera. */
export async function darDeBaja(token: unknown, origen: 'enlace' | 'un_clic'): Promise<ResultadoBaja> {
  const id = leerTokenBaja(token);
  if (!id) return { ok: false, error: 'token' };
  const { data, error } = await supabase.from(TABLA).select('id, recibe_informativos').eq('id', id).maybeSingle();
  if (error) return { ok: false, error: tablaFalta(error) ? 'falta_migracion' : 'base_de_datos' };
  if (!data) return { ok: false, error: 'no_existe' };
  if (!data.recibe_informativos) return { ok: true, yaEstaba: true };
  const ahora = new Date().toISOString();
  const { error: e2 } = await supabase.from(TABLA)
    .update({ recibe_informativos: false, baja_at: ahora, baja_origen: origen, actualizado_at: ahora }).eq('id', id);
  if (e2) return { ok: false, error: 'base_de_datos' };
  // Sin el correo en el registro: solo el id de la fila.
  await logInfo('correo/baja', 'Una persona se dio de baja del correo masivo', { preferencia: id, origen });
  return { ok: true, yaEstaba: false };
}

/** "Volver a recibirlos" desde la misma página (por si fue un clic sin querer). */
export async function volverASuscribir(token: unknown): Promise<ResultadoBaja> {
  const id = leerTokenBaja(token);
  if (!id) return { ok: false, error: 'token' };
  const ahora = new Date().toISOString();
  const { data, error } = await supabase.from(TABLA)
    .update({ recibe_informativos: true, alta_at: ahora, actualizado_at: ahora }).eq('id', id)
    // Una queja de spam no se revierte desde el enlace: la decide Vale.
    .or('baja_origen.is.null,baja_origen.neq.queja')
    .select('id');
  if (error) return { ok: false, error: tablaFalta(error) ? 'falta_migracion' : 'base_de_datos' };
  if (!data?.length) return { ok: false, error: 'no_existe' };
  await logInfo('correo/baja', 'Una persona volvió a aceptar el correo masivo', { preferencia: id });
  return { ok: true, yaEstaba: false };
}

/** Aviso de Resend (rebote o queja de spam): queda excluida del masivo. Nunca lanza. */
export async function registrarEventoCorreo(correo: string, tipo: 'rebote' | 'queja'): Promise<void> {
  const email = normalizarCorreo(correo);
  if (!email.includes('@')) return;
  const ahora = new Date().toISOString();
  try {
    const { error: e1 } = await supabase.from(TABLA).upsert({ email }, { onConflict: 'email', ignoreDuplicates: true });
    if (e1) throw e1;
    const cambio = tipo === 'rebote'
      ? { rebotado_at: ahora, actualizado_at: ahora }
      : { recibe_informativos: false, baja_at: ahora, baja_origen: 'queja', actualizado_at: ahora };
    const { error: e2 } = await supabase.from(TABLA).update(cambio).eq('email', email);
    if (e2) throw e2;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (tablaFalta(err)) return; // sin la 0032: el rebote igual queda en la lista del panel
    await logError('correo/preferencias', `No se pudo registrar el ${tipo} en preferencias_correo`, { error: err?.message ?? String(e) });
  }
}
