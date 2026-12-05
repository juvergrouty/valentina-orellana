import type { APIRoute } from 'astro';
import { cronAutorizado } from '../../../lib/cronAuth';
import { tareaAsistente } from '../../../lib/asistente/motor';
import { logError } from '../../../lib/logger';

export const prerender = false;

// Asistente de WhatsApp (22 nov 2026; ver src/lib/asistente/). Cada 5 min desde Supabase (pg_cron,
// ver supabase/migrations/0029): responde los mensajes que quedaron sin respuesta si una función se
// cortó, y borra los textos vencidos (privacidad, Ley 21.719). Idempotente: el candado por chat y
// la marca "respondido" de cada mensaje impiden responder dos veces.
export const GET: APIRoute = async ({ request }) => {
  if (!(await cronAutorizado(request))) return new Response('Unauthorized', { status: 401 });
  try {
    const r = await tareaAsistente();
    return new Response(JSON.stringify(r), { headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    const motivo = e instanceof Error ? e.message : String(e);
    await logError('asistente/cron', 'Falló la tarea del asistente', { motivo });
    return new Response(JSON.stringify({ ok: false, error: motivo }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};
