// Lo que se hace con un aviso (webhook) de WhatsApp ya verificado, venga directo de Meta
// (/api/webhooks/whatsapp) o reenviado por Kapso (/api/webhooks/kapso, mismo formato de Meta).
// Extraído del webhook de WhatsApp el 29 nov 2026, sin cambiar lo que hace.
import { logError } from './logger';
import { leerEventosWhatsapp } from './seguimientos/webhookWhatsapp';
import { registrarEventosWhatsapp } from './seguimientos/motor';
import { leerEventosAsistente } from './asistente/webhook';
import { registrarEventosAsistente, procesarConversacion } from './asistente/motor';
import { despuesDeResponder } from './transcriptor/despuesDeResponder';

/** Devuelve la respuesta para el que avisa (500 = que reintente). */
export async function procesarAvisoWhatsapp(payload: unknown, origen: 'meta' | 'kapso'): Promise<Response> {
  try {
    await registrarEventosWhatsapp(leerEventosWhatsapp(payload));
  } catch (e) {
    await logError('whatsapp/webhook', 'No se pudo guardar un aviso de WhatsApp', { origen, motivo: e instanceof Error ? e.message : String(e) });
    return new Response('Error', { status: 500 }); // Meta / Kapso reintentan
  }
  // Asistente de WhatsApp (22 nov 2026, src/lib/asistente): guarda cada mensaje una vez y responde
  // DESPUÉS de contestar 200 (waitUntil de Vercel), para no hacer esperar a Meta ni a Kapso (que corta
  // a los 5 a 10 segundos). Si algo falla aquí, los seguimientos ya quedaron guardados y
  // /api/cron/asistente responde lo pendiente.
  try {
    const { porProcesar } = await registrarEventosAsistente(leerEventosAsistente(payload));
    if (porProcesar.length) {
      const trabajo = () => Promise.all(porProcesar.map((id) => procesarConversacion(id)));
      if (!despuesDeResponder(trabajo)) await trabajo();
    }
  } catch (e) {
    await logError('asistente/webhook', 'El asistente no pudo guardar un aviso de WhatsApp', { origen, motivo: e instanceof Error ? e.message.slice(0, 300) : String(e) });
  }
  return new Response('ok');
}
