import type { APIRoute } from 'astro';

export const prerender = false;

// Imagen invisible de los correos masivos antiguos (14 oct 2026). Desde el 10 dic 2026 (hallazgo H3,
// decisión de Vale) los correos nuevos ya no la llevan y ya no se registra ninguna apertura por persona.
// La ruta sigue respondiendo la imagen para que los correos ya enviados no muestren una imagen rota.
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (c) => c.charCodeAt(0));

export const GET: APIRoute = async () => new Response(GIF, {
  headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', 'Content-Length': String(GIF.length) },
});
