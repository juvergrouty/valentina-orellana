import type { APIRoute } from 'astro';
import { ideaValida } from '../../../lib/orden';
import { cambiarEstado, guardarIdea } from '../../../lib/ordenDb';

export const prerender = false;

// Botones de "Mi orden" (/admin/orden): guardar una idea, marcar algo como listo y deshacer.
// Solo mueve ítems de esa lista: no toca sesiones, pagos ni publicaciones.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const accion = String(form.get('accion') ?? '');
  const id = String(form.get('id') ?? '');
  const volver = (p: string) => redirect(`/admin/orden?${p}`, 303);
  try {
    if (accion === 'idea') {
      const idea = ideaValida(form.get('texto'), form.get('carpeta'));
      if (!idea) return volver('error=texto');
      await guardarIdea(idea);
      return volver('ok=idea#ideas');
    }
    if ((accion === 'hecho' || accion === 'deshacer') && UUID.test(id)) {
      await cambiarEstado(id, accion === 'hecho' ? 'hecho' : 'abierto');
      return volver(accion === 'hecho' ? `ok=hecho&id=${id}` : 'ok=deshecho');
    }
  } catch {
    return volver('error=guardar');
  }
  return volver('error=guardar');
};
