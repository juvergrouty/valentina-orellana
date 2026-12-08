// Asistente de WhatsApp: lectura del aviso (webhook) de WhatsApp Cloud API con el TEXTO de cada
// mensaje (el de seguimientos, src/lib/seguimientos/webhookWhatsapp.ts, lo descarta a propósito).
// PURO, probado en webhook.test.ts. Formatos según la documentación de Meta:
//  - field "messages": value.contacts[{ profile.name, wa_id }], value.messages[{ from, id, timestamp,
//    type, text.body, button.text, interactive.*, referral{ source_url, source_id, source_type,
//    headline, body, ctwa_clid } }]
//  - field "smb_message_echoes": value.message_echoes[{ from, to, id, timestamp, type, text.body }]
//    (lo que Vale escribe desde la app WhatsApp Business en coexistencia)
import { normalizarTelefono } from '../seguimientos/reglas';
import type { Referral } from './reglas';

export type EntranteAsistente = {
  tipo: 'entrante'; wamid: string | null; telefono: string; nombre: string | null; at: string;
  clase: string; texto: string | null; referral: Referral | null;
};
export type EcoVale = { tipo: 'eco'; wamid: string | null; telefono: string; at: string; texto: string | null };
export type EventoAsistente = EntranteAsistente | EcoVale;

const fecha = (ts: unknown) => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
};
const id = (v: unknown) => (typeof v === 'string' && v.length <= 200 ? v : null);

type Msg = {
  from?: string; id?: string; timestamp?: string; type?: string;
  text?: { body?: string }; button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  referral?: Referral;
};

function textoDe(m: Msg): string | null {
  const t = m.type === 'text' ? m.text?.body
    : m.type === 'button' ? m.button?.text
    : m.type === 'interactive' ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title)
    : null;
  const s = String(t ?? '').trim();
  return s ? s.slice(0, 4000) : null;
}

export function leerEventosAsistente(payload: unknown): EventoAsistente[] {
  const out: EventoAsistente[] = [];
  const p = payload as { object?: string; entry?: { changes?: { field?: string; value?: Record<string, unknown> }[] }[] };
  if (!p || p.object !== 'whatsapp_business_account' || !Array.isArray(p.entry)) return out;
  for (const entry of p.entry) {
    for (const ch of entry?.changes ?? []) {
      const v = (ch?.value ?? {}) as { contacts?: { wa_id?: string; profile?: { name?: string } }[]; messages?: Msg[]; message_echoes?: Msg[] & { to?: string }[] };
      if (ch?.field === 'messages') {
        for (const m of v.messages ?? []) {
          const telefono = normalizarTelefono(m.from);
          if (!telefono) continue;
          const c = (v.contacts ?? []).find((x) => normalizarTelefono(x.wa_id) === telefono) ?? (v.contacts ?? [])[0];
          const nombre = String(c?.profile?.name ?? '').trim().slice(0, 120) || null;
          const referral = m.referral && typeof m.referral === 'object' ? m.referral : null;
          out.push({ tipo: 'entrante', wamid: id(m.id), telefono, nombre, at: fecha(m.timestamp), clase: String(m.type ?? 'desconocido').slice(0, 30), texto: textoDe(m), referral });
        }
      } else if (ch?.field === 'smb_message_echoes') {
        for (const e of (v.message_echoes ?? []) as (Msg & { to?: string })[]) {
          if (e.type === 'revoke' || e.type === 'edit' || e.type === 'reaction') continue;
          const telefono = normalizarTelefono(e.to);
          if (telefono) out.push({ tipo: 'eco', wamid: id(e.id), telefono, at: fecha(e.timestamp), texto: textoDe(e) });
        }
      }
    }
  }
  return out;
}
