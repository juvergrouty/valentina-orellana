import type { APIRoute } from 'astro';
import { secreto } from '../../../lib/secretos';
import { logError } from '../../../lib/logger';
import { firmaKapsoValida } from '../../../lib/kapso';
import { procesarAvisoWhatsapp } from '../../../lib/avisoWhatsapp';

export const prerender = false;

// Aviso (webhook) de WhatsApp reenviado por Kapso (29 nov 2026; ver src/lib/kapso.ts).
// En Kapso: el número → Editar → «Webhook destination URL» = https://www.valentinaorellana.cl/api/webhooks/kapso,
// tipo «meta» (formato original de Meta) y una clave secreta que se copia también en Vercel como
// KAPSO_WEBHOOK_SECRET. Falla cerrado: sin secreto o con firma inválida, 503/401.
// Privacidad: igual que /api/webhooks/whatsapp (los seguimientos no guardan textos; el asistente
// guarda solo lo de las consultas nuevas y lo borra a los 7 días).

export const POST: APIRoute = async ({ request }) => {
  const clave = secreto('KAPSO_WEBHOOK_SECRET');
  if (!clave) {
    await logError('kapso/webhook', 'Falta KAPSO_WEBHOOK_SECRET en Vercel: no se pueden recibir avisos de WhatsApp por Kapso');
    return new Response('No configurado', { status: 503 });
  }
  const cuerpo = await request.text();
  if (!firmaKapsoValida(cuerpo, request.headers.get('x-webhook-signature'), clave)) {
    return new Response('Firma inválida', { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(cuerpo); } catch { return new Response('JSON inválido', { status: 400 }); }
  // El botón de prueba de Kapso manda { test: true, ... }: se acepta sin procesar nada.
  if (payload && typeof payload === 'object' && (payload as { test?: unknown }).test === true) return new Response('ok');
  return procesarAvisoWhatsapp(payload, 'kapso');
};
