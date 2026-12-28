import type { APIRoute } from 'astro';
import { secreto } from '../../../lib/secretos';
import { leerTokenBoleta } from '../../../lib/sinCorreo';
import { pdfBoletaDeReserva } from '../../../lib/apigateway';

export const prerender = false;

const CABECERAS = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };
const aviso = (titulo: string, texto: string, status: number) => new Response(
  `<!doctype html><html lang="es-CL"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${titulo}</title></head>`
  + '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FAF7F4;color:#1A1A18;font:400 1.0625rem/1.55 system-ui,sans-serif">'
  + `<main style="max-width:26rem;padding:2rem 1.5rem;text-align:center"><h1 style="font:600 1.7rem/1.2 Georgia,serif;margin:0 0 .75rem">${titulo}</h1><p style="color:#6B6860;margin:0 0 1.5rem">${texto}</p>`
  + '<a href="https://wa.me/56972735696" style="display:block;padding:1rem;border-radius:.5rem;background:#576352;color:#fff;font-weight:600;text-decoration:none">Escribirle a Valentina por WhatsApp</a></main></body></html>',
  { status, headers: { ...CABECERAS, 'Content-Type': 'text/html; charset=utf-8' } });

// PDF de la boleta desde el link firmado de /boleta/<código> (28 dic 2026, ver sinCorreo.ts).
export const GET: APIRoute = async ({ params }) => {
  const r = leerTokenBoleta(params.token, secreto('ADMIN_SECRET'));
  if (!r.ok) return aviso(r.motivo === 'vencido' ? 'Este link ya venció' : 'Este link no es válido', 'Escríbeme y te mando tu boleta de nuevo.', r.motivo === 'vencido' ? 410 : 404);
  const pdf = await pdfBoletaDeReserva(r.bookingId, r.folio);
  if (!pdf.ok) {
    return pdf.error === 'no_vigente'
      ? aviso('Esta boleta ya no está vigente', 'Escríbeme y te mando la correcta.', 410)
      : aviso('Tu boleta no se pudo abrir ahora', 'El Servicio de Impuestos Internos no respondió. Prueba de nuevo en unos minutos; si sigue igual, escríbeme.', 503);
  }
  return new Response(new Uint8Array(Buffer.from(pdf.pdfBase64, 'base64')), {
    headers: { ...CABECERAS, 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boleta-${r.folio}.pdf"` },
  });
};
