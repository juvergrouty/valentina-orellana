// GET /api/cron/respaldo — respaldo semanal cifrado de pacientes (7 dic 2026; diseño en src/lib/respaldo.ts).
// Lo llama pg_cron los domingos con la clave interna (src/lib/cronAuth.ts). Falla cerrado.
// La respuesta no lleva datos de pacientes: solo totales.
import type { APIRoute } from 'astro';
import { cronAutorizado } from '../../../lib/cronAuth';
import { ejecutarRespaldo } from '../../../lib/respaldoEjecutar';

export const prerender = false;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ request }) => {
  if (!(await cronAutorizado(request))) return new Response('Unauthorized', { status: 401 });
  const r = await ejecutarRespaldo('semanal');
  return r.ok ? json({ ok: true, estado: r.estado }) : json({ ok: false, error: r.error }, r.ocupado ? 409 : 500);
};
