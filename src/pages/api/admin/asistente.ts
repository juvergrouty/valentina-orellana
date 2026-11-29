import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { rutaInterna } from '../../../lib/rutaInterna';
import { logInfo } from '../../../lib/logger';
import { modoValido, motorValido } from '../../../lib/asistente/reglas';
import { normalizarTelefono } from '../../../lib/seguimientos/reglas';
import { idMetaValido, CLAVE_KAPSO_NUMERO, CLAVE_KAPSO_WABA } from '../../../lib/kapso';
import { clearWhatsappCache } from '../../../lib/whatsapp';

export const prerender = false;

// Botones de /admin/asistente y del aviso del panel (22 nov 2026).
// Protegido por la sesión del panel y el control de origen del middleware (/api/admin/*).
const UUID = /^[0-9a-f-]{36}$/i;
const NOMBRE_MODO = { apagado: 'Asistente apagado: no responde nada.', prueba: 'Modo prueba: solo responde a tu teléfono de prueba.', encendido: 'Asistente encendido: responde solo a las consultas nuevas.' };

export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const accion = String(form.get('accion') ?? '');
  const destino = rutaInterna(form.get('redirect'), '/admin/asistente');
  const sep = destino.includes('?') ? '&' : '?';
  const volver = (msg: string, ok = true) => redirect(`${destino}${sep}${ok ? 'ok' : 'error'}=${encodeURIComponent(msg)}`, 303);
  const ahora = new Date().toISOString();
  const id = String(form.get('id') ?? '');
  const guardar = (key: string, value: string) => supabase.from('settings').upsert({ key, value, updated_at: ahora }, { onConflict: 'key' });

  switch (accion) {
    case 'modo': {
      const modo = modoValido(String(form.get('modo') ?? ''));
      if (modo === 'prueba') {
        const { data } = await supabase.from('settings').select('value').eq('key', 'asistente_telefono_prueba').maybeSingle();
        if (!String(data?.value ?? '').trim()) return volver('Primero guarda el teléfono de prueba.', false);
      }
      const { error } = await guardar('asistente_modo', modo);
      if (error) return volver('No se pudo guardar. ¿Falta aplicar la actualización 0029?', false);
      await logInfo('asistente/interruptor', NOMBRE_MODO[modo]);
      return volver(NOMBRE_MODO[modo]);
    }
    case 'telefono_prueba': {
      const t = normalizarTelefono(String(form.get('telefono') ?? ''));
      if (!t) return volver('Ese teléfono no parece válido. Escríbelo con el +56.', false);
      const { error } = await guardar('asistente_telefono_prueba', t);
      if (error) return volver('No se pudo guardar.', false);
      return volver('Teléfono de prueba guardado.');
    }
    case 'modelo': {
      const m = motorValido(String(form.get('modelo') ?? ''));
      const { error } = await guardar('asistente_modelo', m);
      if (error) return volver('No se pudo guardar.', false);
      await logInfo('asistente/modelo', `Modelo del asistente: ${m}`);
      return volver('Modelo guardado.');
    }
    case 'sin_anuncio': {
      const v = form.get('valor') === 'true' ? 'true' : 'false';
      const { error } = await guardar('asistente_responder_sin_anuncio', v);
      if (error) return volver('No se pudo guardar.', false);
      return volver(v === 'true' ? 'Ahora también responde a números nuevos que preguntan por terapia.' : 'Ahora solo responde a quienes llegan desde un anuncio o el sitio.');
    }
    case 'kapso': {
      // Ids del número conectado en Kapso (29 nov 2026): no son claves, se ven en Kapso y en WhatsApp Manager.
      const numero = idMetaValido(form.get('numero'));
      const wabaTxt = String(form.get('waba') ?? '').trim();
      const waba = wabaTxt ? idMetaValido(wabaTxt) : '';
      if (!numero) return volver('El id del número son solo números (Kapso → tu número → «Phone number ID»).', false);
      if (waba === null) return volver('El id de la cuenta de WhatsApp son solo números, o déjalo vacío.', false);
      const r1 = await guardar(CLAVE_KAPSO_NUMERO, numero);
      const r2 = await guardar(CLAVE_KAPSO_WABA, waba);
      if (r1.error || r2.error) return volver('No se pudo guardar.', false);
      clearWhatsappCache();
      await logInfo('asistente/kapso', 'Se guardaron los ids del número de WhatsApp conectado en Kapso');
      return volver('Número de Kapso guardado.');
    }
    case 'visto': {
      if (!UUID.test(id)) return volver('Chat no encontrado.', false);
      await supabase.from('asistente_conversaciones').update({ aviso_visto: true }).eq('id', id);
      return volver('Listo.');
    }
    case 'tomar': {
      if (!UUID.test(id)) return volver('Chat no encontrado.', false);
      await supabase.from('asistente_conversaciones').update({ estado: 'vale', motivo: 'La tomaste desde el panel', aviso_visto: true, vale_at: ahora, actualizado_at: ahora }).eq('id', id);
      return volver('El asistente ya no responde en ese chat.');
    }
    case 'devolver': {
      if (!UUID.test(id)) return volver('Chat no encontrado.', false);
      const { data } = await supabase.from('asistente_conversaciones').select('estado').eq('id', id).maybeSingle();
      if (data?.estado === 'riesgo') return volver('Un chat con palabras de riesgo no vuelve al asistente: síguelo tú.', false);
      await supabase.from('asistente_conversaciones').update({ estado: 'activa', motivo: null, aviso_visto: true, respuestas_dia: 0, actualizado_at: ahora }).eq('id', id);
      // Lo que llegó mientras lo tenías tú no se responde de golpe.
      await supabase.from('asistente_mensajes').update({ respondido: true }).eq('conversacion_id', id).eq('respondido', false);
      return volver('El asistente vuelve a responder en ese chat desde el próximo mensaje.');
    }
    case 'borrar': {
      if (!UUID.test(id)) return volver('Chat no encontrado.', false);
      // Se borran los textos, no la conversación: si se borrara, el asistente la trataría como nueva.
      await supabase.from('asistente_mensajes').update({ texto: null }).eq('conversacion_id', id);
      await logInfo('asistente/borrar', 'Vale borró los textos de una conversación del asistente');
      return volver('Textos borrados.');
    }
    default:
      return volver('Acción desconocida.', false);
  }
};
