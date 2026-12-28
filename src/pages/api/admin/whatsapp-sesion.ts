import type { APIRoute } from 'astro';
import { anotarEnviadoWhatsapp, opcionesWhatsapp } from '../../../lib/whatsappSesion';
import { logError } from '../../../lib/logger';

export const prerender = false;
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Botón «WhatsApp» de una sesión (28 dic 2026, src/lib/whatsappSesion.ts). No envía nada: entrega los textos
// ('opciones') y anota lo que Valentina ya abrió en WhatsApp ('enviado').
export const POST: APIRoute = async ({ request }) => {
  const body = await request.json().catch(() => null) as { accion?: string; id?: string; claves?: unknown } | null;
  const id = String(body?.id ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: 'Falta la sesión.' }, 400);
  try {
    if (body?.accion === 'enviado') return json({ ok: await anotarEnviadoWhatsapp(id, Array.isArray(body.claves) ? body.claves.map(String) : []) });
    const r = await opcionesWhatsapp(id);
    return r ? json({ ok: true, ...r }) : json({ ok: false, error: 'No se encontró la sesión.' }, 404);
  } catch (e) {
    await logError('whatsapp-sesion', 'No se pudo preparar el mensaje de WhatsApp', { bookingId: id, accion: body?.accion, error: e instanceof Error ? e.message : String(e) });
    return json({ ok: false, error: 'No se pudo preparar. Intenta de nuevo.' }, 500);
  }
};
