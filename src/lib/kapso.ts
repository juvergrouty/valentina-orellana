// WhatsApp por Kapso (29 nov 2026). Kapso es un proveedor oficial de Meta con coexistencia: Vale
// conecta su número con un código QR desde su cuenta de Kapso, sin publicar una app propia en Meta
// (la suya, «psicologa», no se puede publicar porque Meta rechazó la verificación del negocio).
//
// Cómo encaja (documentación de Kapso, docs.kapso.ai, leída el 29 nov 2026):
//  - RECIBIR: en Kapso, el número tiene un aviso (webhook) de tipo «meta» que reenvía el aviso
//    ORIGINAL de Meta (object whatsapp_business_account, entry[].changes[]) a
//    https://www.valentinaorellana.cl/api/webhooks/kapso. Es el mismo formato que ya leen los
//    seguimientos y el asistente, así que se procesa igual que /api/webhooks/whatsapp.
//    Firma: cabecera X-Webhook-Signature = HMAC-SHA256 del cuerpo crudo con el secreto del aviso,
//    en hexadecimal y SIN prefijo «sha256=». El secreto lo inventa Vale al crear el aviso y va en
//    KAPSO_WEBHOOK_SECRET (Vercel). Puede llegar más de una vez: el asistente ya ignora wamid repetidos.
//  - ENVIAR: el mismo formato de la API de WhatsApp de Meta, pero a la API de Kapso con la cabecera
//    X-API-Key (KAPSO_API_KEY, Vercel). El id del número (phone_number_id) se guarda en el panel.
// PURO (sin base ni red): probado en kapso.test.ts.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const KAPSO_GRAPH = 'https://api.kapso.ai/meta/whatsapp/v24.0';
export const URL_WEBHOOK_KAPSO = 'https://www.valentinaorellana.cl/api/webhooks/kapso';

/** Ajustes del panel (tabla settings). */
export const CLAVE_KAPSO_NUMERO = 'kapso_phone_number_id';
export const CLAVE_KAPSO_WABA = 'kapso_waba_id';

export function firmaKapsoValida(cuerpo: string, cabecera: string | null, secreto: string | undefined): boolean {
  if (!secreto || !cabecera) return false;
  const dada = Buffer.from(cabecera.trim().toLowerCase());
  const esperada = Buffer.from(createHmac('sha256', secreto).update(cuerpo, 'utf8').digest('hex'));
  return dada.length === esperada.length && timingSafeEqual(dada, esperada);
}

/** Id de Meta (solo dígitos, como los da Kapso y WhatsApp Manager). null = no válido. */
export function idMetaValido(v: unknown): string | null {
  const s = String(v ?? '').replace(/\s/g, '');
  return /^\d{6,25}$/.test(s) ? s : null;
}
