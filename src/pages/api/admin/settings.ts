import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { rutaInterna } from '../../../lib/rutaInterna';
import { esAjusteReservado } from '../../../lib/transcriptor/acceso';

export const prerender = false;

// Claves boolean: si no vienen en el form → desmarcado → 'false'
const BOOLEAN_KEYS = ['meta_conversiones_activo', 'hora_link_liberar_auto', 'manual_payment_enabled', 'flow_enabled', 'transfer_payment_enabled', 'review_auto_enabled', 'email_confirmation_enabled', 'email_reminder_enabled'];

// GET — obtener todas las settings
export const GET: APIRoute = async () => {
  const { data, error } = await supabase.from('settings').select('key, value');
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  const settings: Record<string, string> = {};
  // Sin claves secretas (tokens de Google, claves de API, contraseñas): nada
  // de la página las necesita y no deben viajar al navegador.
  (data ?? []).forEach(({ key, value }) => { if (!/token|secret|clave|password|api_key/i.test(key)) settings[key] = value; });
  return new Response(JSON.stringify(settings), { headers: { 'Content-Type': 'application/json' } });
};

// POST — guardar settings usando UPDATE o INSERT explícitos
export const POST: APIRoute = async ({ request }) => {
  const form     = await request.formData();
  const redirect = rutaInterna(form.get('redirect'), '/admin/configuracion');

  const updates: Record<string, string> = {};

  for (const [key, value] of form.entries()) {
    if (key === 'redirect' || key === '_bool_form') continue;
    // Claves reservadas (revisión de seguridad 16 oct, B2): passkey_* solo en
    // /api/admin/passkey/gestion (exige sesión con passkey); transcriptor_* solo
    // en /api/admin/transcriptor/ajustes (lista blanca + bitácora + passkey
    // obligatoria); cron_interno_secret y admin_tokens_revocados, nunca.
    if (esAjusteReservado(key)) continue;
    // Aviso a Meta (23 nov 2026): la clave nunca se muestra en la página, así que el campo llega
    // vacío; vacío = no cambiar. Una clave nueva quita el bloqueo que dejó una clave rechazada.
    if (key === 'meta_capi_token') {
      const v = String(value).trim();
      if (!v) continue;
      updates[key] = v;
      updates['meta_capi_bloqueo'] = '';
      continue;
    }
    if (key === 'meta_dataset_id' || key === 'meta_waba_id') { updates[key] = String(value).replace(/\D/g, ''); continue; }
    updates[key] = String(value);
  }

  // Checkboxes desmarcados no se envían — guardar 'false' explícitamente.
  // SOLO si el envío viene del formulario que contiene esas casillas
  // (Configuración, marca oculta _bool_form). Otros formularios que guardan
  // settings (ej. "Descanso entre citas" en Horarios) no traen las casillas, y
  // antes eso apagaba Flow, pago en consulta, transferencia y los correos.
  if (form.get('_bool_form') === '1') {
    for (const boolKey of BOOLEAN_KEYS) {
      if (!(boolKey in updates)) updates[boolKey] = 'false';
    }
  }

  // Obtener qué claves ya existen
  const { data: existing } = await supabase
    .from('settings')
    .select('key')
    .in('key', Object.keys(updates));

  const existingKeys = new Set((existing ?? []).map((r: { key: string }) => r.key));

  // Claves que no se pudieron guardar: se avisa en la página (8 oct 2026);
  // antes se volvía con "✓ guardada" aunque la base hubiera fallado.
  const fallidas: string[] = [];
  let primerError = '';
  for (const [key, value] of Object.entries(updates)) {
    if (existingKeys.has(key)) {
      // UPDATE
      const { error } = await supabase
        .from('settings')
        .update({ value, updated_at: new Date().toISOString() })
        .eq('key', key);
      if (error) { console.error(`[settings] UPDATE ${key}:`, error.message, error.code); fallidas.push(key); primerError ||= error.message; }
    } else {
      // INSERT
      const { error } = await supabase
        .from('settings')
        .insert({ key, value });
      if (error) { console.error(`[settings] INSERT ${key}:`, error.message, error.code); fallidas.push(key); primerError ||= error.message; }
    }
  }

  if (fallidas.length) {
    const u = new URL(redirect, 'http://local');
    u.searchParams.delete('saved');
    u.searchParams.set('error', 'settings_guardar');
    u.searchParams.set('detail', `${fallidas.length} de ${Object.keys(updates).length} ajustes: ${primerError}`.slice(0, 200));
    return new Response(null, { status: 302, headers: { Location: u.pathname + '?' + u.searchParams.toString() } });
  }

  return new Response(null, { status: 302, headers: { Location: redirect } });
};
