import type { APIRoute } from 'astro';
import { marcarAgendaRevisada } from '../../../lib/revisarAgenda';
import { rutaInterna } from '../../../lib/rutaInterna';

export const prerender = false;

// Botón "Ya lo revisé" del aviso "revisar: posible choque de agenda" (ver src/lib/revisarAgenda.ts).
// No cambia la reserva: solo deja la fecha de revisión en la marca. El panel ya exige sesión (middleware).
export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const destino = rutaInterna(form.get('redirect'), '/admin');
  const r = await marcarAgendaRevisada(id).catch(() => ({ ok: false }));
  if (!r.ok) return redirect(destino + (destino.includes('?') ? '&' : '?') + 'error=agenda_revisada', 303);
  return redirect(destino, 303);
};
