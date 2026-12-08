// POST /api/admin/respaldo — panel "Respaldo de pacientes" (7 dic 2026; diseño en src/lib/respaldo.ts).
// Body JSON:
//   { accion: 'guardar_llave', llave: 'age1…', confirmo: true, reemplazar?: true }
//   { accion: 'enviar_ahora' }
// Exige panel propio (X-Panel: 1, mismo origen) y sesión con passkey: cambiar la llave decide quién puede
// abrir los respaldos. Solo llega la llave PÚBLICA; la privada nunca sale del navegador de Valentina.
import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { exigirAccesoClinico } from '../../../lib/transcriptor/acceso';
import { guardiaPanel, json, leerJson, safeAddr } from '../../../lib/transcriptor/peticion';
import { auditar } from '../../../lib/transcriptor/auditoria';
import { CLAVE_LLAVE, esLlavePublicaAge, huellaLlave } from '../../../lib/respaldo';
import { ejecutarRespaldo } from '../../../lib/respaldoEjecutar';

export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const rechazo = (await guardiaPanel(ctx, 'exportar')) ?? (await exigirAccesoClinico(ctx, 'exportar'));
  if (rechazo) return rechazo;
  const body = await leerJson(ctx.request);
  const accion = String(body?.accion ?? '');

  if (accion === 'guardar_llave') {
    const llave = String(body?.llave ?? '').trim();
    if (!esLlavePublicaAge(llave)) return json({ ok: false, error: 'La llave no tiene el formato correcto. Genera una nueva.' }, 400);
    if (body?.confirmo !== true) return json({ ok: false, error: 'Primero confirma que guardaste tu llave privada.' }, 400);
    const { data: previa, error: el } = await supabase.from('settings').select('value').eq('key', CLAVE_LLAVE).maybeSingle();
    if (el) return json({ ok: false, error: 'No se pudo leer la llave actual. Intenta de nuevo.' }, 503);
    const anterior = String(previa?.value ?? '').trim();
    if (anterior && anterior !== llave && body?.reemplazar !== true) {
      return json({ ok: false, error: 'Ya tienes una llave. Para cambiarla confirma el reemplazo.', reemplazar: true }, 409);
    }
    const { error } = await supabase.from('settings').upsert({ key: CLAVE_LLAVE, value: llave }, { onConflict: 'key' });
    if (error) return json({ ok: false, error: 'No se pudo guardar la llave. Intenta de nuevo.' }, 503);
    await auditar('vale', 'rotar_llave', { request: ctx.request, clientAddress: safeAddr(ctx), detalle: { respaldo: true, huella: huellaLlave(llave), anterior: anterior ? huellaLlave(anterior) : null } });
    return json({ ok: true, huella: huellaLlave(llave) });
  }

  if (accion === 'enviar_ahora') {
    const r = await ejecutarRespaldo('manual');
    return r.ok ? json({ ok: true, estado: r.estado }) : json({ ok: false, error: r.error }, r.ocupado ? 409 : 500);
  }

  return json({ ok: false, error: 'Acción no válida.' }, 400);
};
