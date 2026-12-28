import { MARCA_BOLETA_WA_ENVIADA, MARCA_RECORDATORIO_WA_HECHO } from '../../../lib/sinCorreo';
import type { APIRoute } from 'astro';
import { agregarLineaNotas } from '../../../lib/apigateway';
import { rutaInterna } from '../../../lib/rutaInterna';
import { MARCA_HORA_VENCIDA_VISTA, MARCA_PASOS_WA_HECHO, MARCA_BOLETA_DATOS_OCULTA, MARCA_PLAZO_VISTO } from '../../../lib/horaLinkUtil';

export const prerender = false;

// Botones de «atendido» de los avisos del Inicio de las horas con link (22 nov 2026, horaLink.ts).
// Cada uno deja su propia marca en la sesión; nada se borra y nada más cambia.
const MARCAS: Record<string, string> = {
  vencida_vista: MARCA_HORA_VENCIDA_VISTA,   // «Ya lo vi»: la hora se liberó sin pago
  plazo_visto: MARCA_PLAZO_VISTO,            // «Ya lo vi»: venció el plazo, la hora sigue guardada
  pasos_hecho: MARCA_PASOS_WA_HECHO,         // «Ya se los mandé»: Pasos a seguir por WhatsApp
  boleta_ocultar: MARCA_BOLETA_DATOS_OCULTA, // «Ocultar»: boleta pendiente de datos (la sesión lo sigue mostrando)
};

export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const accion = String(form.get('accion') ?? '');
  // Paciente sin correo (28 dic 2026, avisosSinCorreo.ts): llevan la fecha de la sesión o el folio.
  const dato = String(form.get('dato') ?? '');
  if (/^[0-9a-f-]{36}$/i.test(id) && ((accion === 'recordatorio_hecho' && /^\d{4}-\d{2}-\d{2}$/.test(dato)) || (accion === 'boleta_hecha' && /^\d{1,9}$/.test(dato)))) {
    const linea = accion === 'boleta_hecha' ? `${MARCA_BOLETA_WA_ENVIADA} ${new Date().toISOString()} ${dato}` : `${MARCA_RECORDATORIO_WA_HECHO} ${dato}`;
    const quedo = await agregarLineaNotas(id, linea);
    const d = rutaInterna(form.get('redirect'), '/admin');
    return redirect(quedo ? d : d + (d.includes('?') ? '&' : '?') + 'error=aviso_guardar', 303);
  }
  const marca = MARCAS[accion];
  const destino = rutaInterna(form.get('redirect'), '/admin');
  if (!/^[0-9a-f-]{36}$/i.test(id) || !marca) return redirect(destino, 303);
  const ok = await agregarLineaNotas(id, `${marca} ${new Date().toISOString()}`);
  return redirect(ok ? destino : destino + (destino.includes('?') ? '&' : '?') + 'error=aviso_guardar', 303);
};
