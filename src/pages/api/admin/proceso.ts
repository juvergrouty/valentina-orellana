import type { APIRoute } from 'astro';
import { supabase } from '../../../lib/supabase';
import { logInfo } from '../../../lib/logger';
import { todayCL } from '../../../lib/dateUtils';
import { limpiarRut, rutValido } from '../../../lib/rut';
import { enviarConfirmacionProceso, SETTING_ACTIVO, SETTING_CUPOS, SETTING_PRECIO, SETTING_PRECIO_TRANSFERENCIA, SETTING_DATOS_TRANSFERENCIA } from '../../../lib/proceso';
import { agregarSesion, quitarSesion, enteroSetting, fechaValida, HITOS_CERTIFICADO, PROCESO_PRECIO_DEFECTO } from '../../../lib/procesoUtils';
import { validarNombre, validarCorreo } from '../../../lib/vitrinaUtils';

export const prerender = false;

// POST /api/admin/proceso — todo lo del panel del Proceso con plan claro.
// Protegido por el middleware (/api/admin/*). Solo toca la tabla
// proceso_inscripciones y los settings proceso_*; nunca reservas ni boletas.
export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const s = (k: string, max = 300) => String(form.get(k) ?? '').trim().slice(0, max);
  const action = s('action', 40);
  const id = s('id', 60);
  const volver = (p: Record<string, string>) =>
    new Response(null, { status: 302, headers: { Location: `/admin/proceso?${new URLSearchParams({ ...(id ? { ver: id } : {}), ...p }).toString()}` } });
  const guardarSetting = (key: string, value: string) =>
    supabase.from('settings').upsert({ key, value }, { onConflict: 'key' });
  const ahora = () => new Date().toISOString();

  // ── Ajustes de la sección ────────────────────────────────────────────────
  if (action === 'activar' || action === 'desactivar') {
    const { error } = await guardarSetting(SETTING_ACTIVO, action === 'activar' ? 'true' : 'false');
    if (error) return volver({ error: `No se pudo guardar: ${error.message}` });
    await logInfo('proceso/admin', action === 'activar' ? 'Proceso con plan claro ACTIVADO (página pública)' : 'Proceso con plan claro desactivado');
    return volver({ ok: action });
  }
  if (action === 'ajustes') {
    const cupos = enteroSetting(s('cupos'), 0, 1, 20);
    const precio = enteroSetting(s('precio'), 0, 1000, 50_000_000);
    const precioTransf = enteroSetting(s('precio_transferencia'), 0, 1000, 50_000_000);
    const datosTransf = String(form.get('datos_transferencia') ?? '').trim().slice(0, 600);
    const video = s('video', 500);
    if (!cupos) return volver({ error: 'Cupos: escribe un número entre 1 y 20.' });
    if (!precio || !precioTransf) return volver({ error: 'Precio inválido.' });
    if (video && !/^https:\/\//i.test(video)) return volver({ error: 'El video debe ser un enlace https:// (YouTube, Vimeo o .mp4).' });
    for (const [k, v] of [[SETTING_CUPOS, String(cupos)], [SETTING_PRECIO, String(precio)], [SETTING_PRECIO_TRANSFERENCIA, String(precioTransf)], [SETTING_DATOS_TRANSFERENCIA, datosTransf], ['proceso_video_url', video]] as const) {
      const { error } = await guardarSetting(k, v);
      if (error) return volver({ error: `No se pudo guardar: ${error.message}` });
    }
    if (precio !== PROCESO_PRECIO_DEFECTO) await logInfo('proceso/admin', `Precio del Proceso cambiado a ${precio}`);
    return volver({ ok: 'ajustes' });
  }

  // ── Alta manual (pagó por transferencia u otro medio) ────────────────────
  if (action === 'crear_manual') {
    const nombre = s('name', 200), correo = s('email', 250).toLowerCase(), rut = limpiarRut(s('rut', 20));
    const monto = enteroSetting(s('amount'), 0, 1000, 50_000_000);
    if (!validarNombre(nombre) || !validarCorreo(correo)) return volver({ error: 'Revisa nombre y correo.' });
    if (rut && !rutValido(rut)) return volver({ error: 'RUT inválido.' });
    if (!monto) return volver({ error: 'Monto inválido.' });
    if (form.get('condiciones') !== 'on') return volver({ error: 'Antes de registrarla, la persona debe haber aceptado las condiciones por escrito (correo o documento firmado).' });
    const { data, error } = await supabase.from('proceso_inscripciones').insert({
      name: nombre, email: correo, phone: s('phone', 40) || null, rut: rut || null,
      status: 'paid', amount: monto, metodo: 'transferencia', paid_at: ahora(), payment_note: s('medio', 60) || 'Transferencia',
      terms_version: 'manual', terms_accepted_at: ahora(), terms_ip: 'panel',
    }).select('id').single();
    if (error || !data) return volver({ error: `No se pudo crear: ${error?.message ?? ''}` });
    await logInfo('proceso/admin', `Proceso registrado a mano: ${nombre}`, { inscripcionId: data.id });
    return new Response(null, { status: 302, headers: { Location: `/admin/proceso?ver=${data.id}&ok=creada` } });
  }

  // ── Acciones sobre una inscripción ───────────────────────────────────────
  if (!/^[0-9a-f-]{36}$/i.test(id)) return volver({ error: 'Falta la inscripción.' });
  const { data: insc } = await supabase.from('proceso_inscripciones').select('*').eq('id', id).maybeSingle();
  if (!insc) return volver({ error: 'La inscripción ya no existe.' });
  const actualizar = async (campos: Record<string, unknown>, ok: string, log?: string) => {
    const { error } = await supabase.from('proceso_inscripciones').update({ ...campos, updated_at: ahora() }).eq('id', id);
    if (error) return volver({ error: `No se pudo guardar: ${error.message}` });
    if (log) await logInfo('proceso/admin', log, { inscripcionId: id });
    return volver({ ok });
  };

  switch (action) {
    case 'marcar_pagado': {
      if (insc.paid_at) return volver({ error: 'Ya tenía un pago registrado.' });
      const medio = s('medio', 60) || 'Pago manual';
      const { data: upd, error } = await supabase.from('proceso_inscripciones')
        .update({ status: 'paid', paid_at: ahora(), payment_note: medio, updated_at: ahora() }).eq('id', id).is('paid_at', null).select('id');
      if (error) return volver({ error: `No se pudo marcar: ${error.message}` });
      if (!upd?.length) return volver({ error: 'Ya tenía un pago registrado.' });
      await logInfo('proceso/admin', `Proceso marcado pagado a mano (${medio}): ${insc.name}`, { inscripcionId: id });
      const r = await enviarConfirmacionProceso(id);
      return volver(r.sent ? { ok: 'pagada' } : { ok: 'pagada', aviso: `Quedó pagada, pero el correo no salió: ${r.reason ?? ''}` });
    }
    case 'boleta': {
      const folio = s('folio', 40);
      const fecha = s('fecha', 10);
      if (!folio) return volver({ error: 'Escribe el folio de la boleta.' });
      if (!fechaValida(fecha)) return volver({ error: 'Fecha de la boleta inválida.' });
      return actualizar({ boleta_folio: folio, boleta_fecha: fecha }, 'boleta', `Boleta del Proceso anotada (folio ${folio}): ${insc.name}`);
    }
    case 'sesion_agregar': {
      if (insc.status !== 'paid') return volver({ error: 'Solo se anotan sesiones en un proceso en curso.' });
      const r = agregarSesion(insc.sesiones, s('fecha', 10), todayCL(), insc.faltas);
      if (!r.ok) return volver({ error: r.error });
      return actualizar({ sesiones: r.sesiones }, 'sesion');
    }
    case 'falta_agregar': {
      if (insc.status !== 'paid') return volver({ error: 'Solo se anotan inasistencias en un proceso en curso.' });
      const r = agregarSesion(insc.faltas, s('fecha', 10), todayCL(), insc.sesiones);
      if (!r.ok) return volver({ error: r.error });
      return actualizar({ faltas: r.sesiones }, 'falta', `Inasistencia anotada en el Proceso: ${insc.name}`);
    }
    case 'falta_quitar':
      return actualizar({ faltas: quitarSesion(insc.faltas, s('fecha', 10)) }, 'falta_quitada');
    case 'sesion_quitar':
      return actualizar({ sesiones: quitarSesion(insc.sesiones, s('fecha', 10)) }, 'sesion_quitada');
    case 'certificado': {
      const hito = Number(s('hito', 3));
      if (!(HITOS_CERTIFICADO as readonly number[]).includes(hito)) return volver({ error: 'Certificado inválido.' });
      const certs = { ...(insc.certificados && typeof insc.certificados === 'object' ? insc.certificados : {}), [String(hito)]: todayCL() };
      return actualizar({ certificados: certs }, 'certificado');
    }
    case 'nota':
      return actualizar({ admin_note: s('nota', 1000) || null }, 'nota');
    case 'terminar':
      if (insc.status !== 'paid') return volver({ error: 'Solo se termina un proceso en curso.' });
      return actualizar({ status: 'finished' }, 'terminado', `Proceso terminado: ${insc.name}`);
    case 'cancelar':
      if (insc.status === 'cancelled') return volver({ error: 'Ya estaba cancelado.' });
      // Sin devolución (decisión de Valentina, 7 dic 2026): el cupo se libera y el pago queda.
      return actualizar({ status: 'cancelled' }, 'cancelada', `Proceso cancelado / la persona lo dejó: ${insc.name} (${insc.paid_at ? 'estaba pagado' : 'sin pago'})`);
    case 'reenviar': {
      const r = await enviarConfirmacionProceso(id, { forzar: true });
      return r.sent ? volver({ ok: 'reenviada' }) : volver({ error: `No se pudo reenviar: ${r.reason ?? ''}` });
    }
    default:
      return volver({ error: 'Acción desconocida.' });
  }
};
