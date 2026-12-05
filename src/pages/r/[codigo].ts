import type { APIRoute } from 'astro';
import { supabase } from '../../lib/supabase';
import { todayCL } from '../../lib/dateUtils';
import { leerCodigoHora, urlAgendaHora } from '../../lib/linkHora';

export const prerender = false;

// GET /r/9dic-09h-presencial — link corto por hora para WhatsApp (5 dic 2026, src/lib/linkHora.ts).
// Busca el servicio visible de ese tipo y modalidad y redirige a /agenda con la hora elegida.
// Código que no se entiende o servicio que no existe: a la agenda normal (nunca un error).
export const GET: APIRoute = async ({ params, redirect }) => {
  const h = leerCodigoHora(String(params.codigo ?? ''), todayCL());
  if (!h) return redirect('/agenda?utm_source=whatsapp&utm_medium=respuesta&utm_campaign=horas-directas', 302);
  const { data } = await supabase
    .from('services_catalog')
    .select('id, modality')
    .eq('visible', true)
    .eq('type', h.tipo)
    .in('modality', [h.modalidad, 'ambos'])
    .order('sort_order')
    .order('created_at');
  // Primero el servicio exacto de esa modalidad; si no hay, uno que tenga ambas.
  const svc = (data ?? []).find((s) => s.modality === h.modalidad) ?? (data ?? [])[0];
  if (!svc) return redirect(`/agenda?grupo=${h.tipo}&utm_source=whatsapp&utm_medium=respuesta&utm_campaign=horas-directas`, 302);
  return new Response(null, { status: 302, headers: { Location: urlAgendaHora(h, svc.id), 'Cache-Control': 'no-store' } });
};
