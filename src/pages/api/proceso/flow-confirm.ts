/**
 * POST /api/proceso/flow-confirm
 *
 * Aviso de pago de Flow para el PROCESO CON PLAN CLARO. Independiente del
 * webhook de reservas (/api/flow/confirm) y del de la vitrina: cada orden del
 * proceso se crea con este urlConfirmation. No emite boleta automática.
 * 500 si algo falla, para que Flow reintente (procesarPagoProceso es idempotente).
 */
import type { APIRoute } from 'astro';
import { procesarPagoProceso } from '../../../lib/proceso';
import { logError } from '../../../lib/logger';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let token: string | null = null;
  try {
    token = new URLSearchParams(await request.text()).get('token');
  } catch {
    return new Response('Error leyendo body', { status: 400 });
  }
  if (!token) return new Response('Token requerido', { status: 400 });

  try {
    const { resultado, status, correoFallido } = await procesarPagoProceso(token);
    console.log(`[Flow proceso] status=${status?.status} order=${status?.flowOrder} resultado=${resultado}`);
    if (correoFallido) return new Response('Correo pendiente', { status: 500 });
  } catch (err) {
    await logError('proceso/webhook', 'Excepción al consultar/procesar el pago del Proceso en Flow', { token, error: err instanceof Error ? err.message : String(err) });
    return new Response('Error interno', { status: 500 });
  }
  return new Response('OK', { status: 200 });
};
