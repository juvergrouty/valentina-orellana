import type { APIRoute } from 'astro';
import { darDeBaja } from '../../lib/bajaCorreo';

export const prerender = false;

// Baja en 1 clic desde el programa de correo (RFC 8058, cabecera List-Unsubscribe-Post): Gmail,
// Yahoo o Apple Mail hacen POST a esta dirección con "List-Unsubscribe=One-Click". El token firmado
// va en la dirección (?t=), nunca el correo. Ver src/lib/bajaCorreo.ts (10 dic 2026, hallazgo H3).
export const POST: APIRoute = async ({ url }) => {
  const r = await darDeBaja(url.searchParams.get('t'), 'un_clic');
  if (!r.ok) return new Response(r.error === 'token' || r.error === 'no_existe' ? 'Enlace no válido' : 'Error', { status: r.error === 'token' || r.error === 'no_existe' ? 400 : 500 });
  return new Response('ok', { status: 200, headers: { 'Cache-Control': 'no-store' } });
};

// Si alguien abre esta dirección en el navegador, va a la página de baja (que muestra el resultado).
export const GET: APIRoute = async ({ url, redirect }) => {
  const t = url.searchParams.get('t');
  return redirect(t ? `/baja?t=${encodeURIComponent(t)}` : '/baja', 303);
};
