import type { APIRoute, AstroCookies } from 'astro';
import { COOKIE_PAGO_PROCESO } from '../../../lib/proceso';

export const prerender = false;

/**
 * POST/GET /api/proceso/flow-return
 * Flow devuelve a la persona aquí después de pagar. El token viaja en una
 * cookie corta (solo para /proceso), no en la URL (igual que la vitrina).
 */
function guardarToken(cookies: AstroCookies, token: string) {
  cookies.set(COOKIE_PAGO_PROCESO, token, {
    path:     '/proceso',
    httpOnly: true,
    secure:   import.meta.env.PROD,
    sameSite: 'lax',
    maxAge:   60 * 60,
  });
}

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  let token = '';
  try { token = new URLSearchParams(await request.text()).get('token') ?? ''; } catch { /* estado genérico */ }
  if (token) guardarToken(cookies, token.slice(0, 200));
  return redirect('/proceso/confirmacion', 302);
};

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  const token = url.searchParams.get('token') ?? '';
  if (token) guardarToken(cookies, token.slice(0, 200));
  return redirect('/proceso/confirmacion', 302);
};
