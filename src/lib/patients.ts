import { esCorreoInterno } from './sinCorreo';
import { supabase } from './supabase';
import { logError } from './logger';
import { sendStepsEmail, sendConsentLinkEmail } from './email';
import { getOrCreatePendingConsent, consentUrl, vigente, type ConsentRow } from './consent';
import { limpiarRut, RUT_EXTRANJERO_SII } from './rut';
import { normalizarComuna } from '../data/comunas';

// Crea o actualiza la ficha del paciente en `patients` a partir de los datos
// de una reserva. Se llama cada vez que una reserva pasa a `confirmed` —
// así el paciente queda buscable de inmediato (ej. al reagendar desde el
// calendario) sin que haya que crearlo a mano después.
// Devuelve el id de la ficha (creada o existente) — algunos llamadores (ej. el
// link de pago combinado /pagar/[id]) necesitan el id de inmediato, no solo
// que la ficha quede creada en algún momento posterior.
export interface DatosFicha {
  patient_name?: string | null;
  patient_email?: string | null;
  patient_phone?: string | null;
  rut?: string | null;
  // Datos mínimos de la ficha (Valentina, 4 oct 2026). Opcionales aquí porque
  // no todos los caminos los traen (ej. un cobro); la reserva web y el panel sí.
  address?: string | null;
  comuna?: string | null;
  emergency_name?: string | null;
  emergency_phone?: string | null;
  birthdate?: string | null;
  sin_rut?: boolean | null;
  doc_tipo?: string | null;
  doc_numero?: string | null;
  doc_pais?: string | null;
}

const NUEVAS = ['comuna', 'sin_rut', 'doc_tipo', 'doc_numero', 'doc_pais'];

// sobrescribir (8 oct 2026): los datos que vienen reemplazan los de la ficha
// (los vacíos no borran nada). Solo para una ficha sin ninguna sesión pagada
// (ver fichaDesdePrimerPago y /api/bookings).
export async function upsertPatientFromBooking(b: DatosFicha, opts: { actualizarRut?: boolean; sobrescribir?: boolean } = {}): Promise<string | null> {
  const email = b.patient_email?.trim().toLowerCase();
  const name  = b.patient_name?.trim();
  if (!email || !name) return null;
  // El RUT genérico del SII para extranjeros (44.444.446-0) no es el RUT de
  // la persona: no se guarda como su RUT; se marca "sin RUT".
  const rutLimpio = limpiarRut(b.rut);
  const esGenerico = rutLimpio === RUT_EXTRANJERO_SII;
  const rut = esGenerico ? '' : (b.rut?.trim() ?? '');
  const sinRut = b.sin_rut === true || esGenerico;
  const t = (v: string | null | undefined) => v?.trim() || '';
  // Comuna con el nombre oficial si se reconoce ("Las Condes, Metropolitana…" → "Las Condes").
  const comuna = normalizarComuna(b.comuna) ?? t(b.comuna);

  try {
    const { data: existing } = await supabase
      .from('patients')
      .select('*')
      .eq('email', email)
      .maybeSingle();

    if (existing) {
      // Una ficha que ya existe NO se sobrescribe con lo que venga de una
      // reserva o un cobro (3 oct 2026): antes cada reserva pisaba nombre,
      // teléfono y RUT, así que otra persona que reservara con ese correo (ej.
      // la pareja) cambiaba el RUT con que salen las boletas, y se perdían las
      // correcciones hechas a mano en la ficha. Solo se completan datos vacíos.
      // Excepción: el RUT que Valentina escribe al emitir una boleta
      // (actualizarRut), que es una corrección explícita suya.
      const cambios: Record<string, string | boolean | null> = {};
      // Paciente dada de baja que vuelve a reservar: se reactiva (si no, no
      // aparecía en la agenda del panel ni en los avisos de consentimiento).
      if (existing.active === false) cambios.active = true;
      if (opts.sobrescribir) {
        // Ficha que nadie ha pagado todavía: la creó o la completó una reserva
        // SIN PAGAR, y cualquiera puede reservar con el correo de otra persona.
        // Se reemplaza con estos datos (8 oct 2026; antes quien reservaba
        // primero fijaba el RUT de la boleta, la dirección y el contacto de
        // emergencia para siempre).
        if (name !== existing.name) cambios.name = name;
        if (t(b.patient_phone)) cambios.phone = t(b.patient_phone);
        if (rut) {
          cambios.rut = rut;
          if ('comuna' in existing && existing.sin_rut) cambios.sin_rut = false;
        } else if (sinRut && 'comuna' in existing) {
          cambios.rut = null;
          cambios.sin_rut = true;
        }
        if (t(b.address)) cambios.address = t(b.address);
        if (t(b.emergency_name)) cambios.emergency_name = t(b.emergency_name);
        if (t(b.emergency_phone)) cambios.emergency_phone = t(b.emergency_phone);
        if (t(b.birthdate)) cambios.birthdate = t(b.birthdate);
        if ('comuna' in existing) {
          if (comuna) cambios.comuna = comuna;
          if (t(b.doc_numero)) {
            cambios.doc_numero = t(b.doc_numero);
            cambios.doc_tipo = t(b.doc_tipo) || null;
            cambios.doc_pais = t(b.doc_pais) || null;
          }
        }
        if (Object.keys(cambios).length) await supabase.from('patients').update(cambios).eq('id', existing.id);
        return existing.id;
      }
      if (!existing.name?.trim()) cambios.name = name;
      if (!existing.phone?.trim() && t(b.patient_phone)) cambios.phone = t(b.patient_phone);
      if (rut && (opts.actualizarRut || !existing.rut?.trim())) cambios.rut = rut;
      if (!existing.address?.trim() && t(b.address)) cambios.address = t(b.address);
      if (!existing.emergency_name?.trim() && t(b.emergency_name)) cambios.emergency_name = t(b.emergency_name);
      if (!existing.emergency_phone?.trim() && t(b.emergency_phone)) cambios.emergency_phone = t(b.emergency_phone);
      if (!existing.birthdate && t(b.birthdate)) cambios.birthdate = t(b.birthdate);
      if ('comuna' in existing) {
        if (!existing.comuna?.trim() && comuna) cambios.comuna = comuna;
        if (sinRut && !existing.rut?.trim() && !existing.sin_rut) cambios.sin_rut = true;
        if (!existing.doc_numero?.trim() && t(b.doc_numero)) {
          cambios.doc_numero = t(b.doc_numero);
          if (t(b.doc_tipo)) cambios.doc_tipo = t(b.doc_tipo);
          if (t(b.doc_pais)) cambios.doc_pais = t(b.doc_pais);
        }
      }
      if (Object.keys(cambios).length) await supabase.from('patients').update(cambios).eq('id', existing.id);
      return existing.id;
    } else {
      const fila: Record<string, string | boolean | null> = {
        name,
        email,
        phone:           t(b.patient_phone) || null,
        rut:             rut || null,
        address:         t(b.address) || null,
        emergency_name:  t(b.emergency_name) || null,
        emergency_phone: t(b.emergency_phone) || null,
        birthdate:       t(b.birthdate) || null,
        comuna:          comuna || null,
        sin_rut:         sinRut,
        doc_tipo:        sinRut ? (t(b.doc_tipo) || null) : null,
        doc_numero:      sinRut ? (t(b.doc_numero) || null) : null,
        doc_pais:        sinRut ? (t(b.doc_pais) || null) : null,
      };
      let { data: inserted, error } = await supabase.from('patients').insert(fila).select('id').single();
      if (error?.code === '42703') {
        // Migración 0006 aún no corrida: se guarda sin las columnas nuevas.
        for (const k of NUEVAS) delete fila[k];
        ({ data: inserted, error } = await supabase.from('patients').insert(fila).select('id').single());
      }
      if (error) throw new Error(error.message);
      return inserted?.id ?? null;
    }
  } catch (err) {
    console.error('[patients] upsertPatientFromBooking:', err);
    await logError('patients/upsert', 'No se pudo crear/actualizar la ficha del paciente tras su reserva', { email, name, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** ¿La paciente tiene alguna sesión pagada (no cancelada) fuera de `excluirIds`? null = no se pudo saber. */
export async function tieneSesionesPagadas(email: string, excluirIds: string[] = []): Promise<boolean | null> {
  const em = email.trim().toLowerCase();
  if (!em) return null;
  // ilike sin comodines: un "_" o "%" en el correo no debe calzar con otro.
  const { data, error } = await supabase.from('bookings').select('id')
    .ilike('patient_email', em.replace(/[\\%_]/g, (c) => `\\${c}`))
    .not('paid_at', 'is', null)
    // Ni cancelada ni vencida: un pago de una hora que ya estaba tomada (se
    // reembolsa, flow/confirm.ts) no es su primer pago real (15 oct 2026).
    .not('status', 'in', '(cancelled,expired)');
  if (error) return null;
  return (data ?? []).some((r: { id: string }) => !excluirIds.includes(r.id));
}

/**
 * Primer pago de la paciente (8 oct 2026): la ficha pudo haberla creado o
 * completado cualquiera que reservó (sin pagar) con su correo, y esos datos
 * después se usan en la boleta y en el consentimiento. En su PRIMERA sesión
 * pagada, nombre, teléfono y RUT se toman de la reserva pagada. Nunca se toca
 * la ficha de quien ya tenía sesiones pagadas, ni con reservas creadas por
 * Valentina desde el panel (sus datos de la ficha mandan).
 * `idsDeEstePago`: las reservas cubiertas por este mismo pago.
 */
export async function fichaDesdePrimerPago(b: {
  patient_name?: string | null;
  patient_email?: string | null;
  patient_phone?: string | null;
  patient_rut?: string | null;
  created_by_admin?: boolean | null;
  notes?: string | null;
}, idsDeEstePago: string[]): Promise<void> {
  // Una reserva web que Valentina tomó con "Cobrar" (CobroTomado, ver debt.ts) sigue siendo de la paciente.
  if (b.created_by_admin && !(b.notes ?? '').includes('CobroTomado')) return;
  const email = b.patient_email?.trim().toLowerCase();
  if (!email || !b.patient_name?.trim()) return;
  const otras = await tieneSesionesPagadas(email, idsDeEstePago);
  if (otras !== false) return; // ya pagó antes, o no se pudo comprobar: no se toca
  await upsertPatientFromBooking(
    { patient_name: b.patient_name, patient_email: email, patient_phone: b.patient_phone, rut: b.patient_rut },
    { sobrescribir: true });
}

// "Pasos a seguir": se envía solo una vez por paciente, automático cuando paga
// su primera sesión (pedido de Valentina, 3 oct 2026). Después solo sale si
// ella lo reenvía con el botón de la ficha. `paidBookingIds` son las reservas
// recién pagadas en este evento: si el paciente ya tenía otra pagada antes, no
// es su primer pago y no se envía.
export async function sendStepsOnFirstPayment(b: {
  patient_name?: string | null;
  patient_email?: string | null;
  patient_phone?: string | null;
  rut?: string | null;
}, paidBookingIds: string[], opts: { idempotencyKey?: string; pagadoEn?: string | null } = {}): Promise<boolean> {
  // Devuelve true si quedó resuelto (enviado, ya enviado antes o no corresponde)
  // y false si hay que reintentar (ver src/lib/tareasEnvio.ts).
  const email = b.patient_email?.trim().toLowerCase();
  if (!email) return true;
  try {
    // ilike sin comodines: un "_" o "%" en el correo no debe calzar con otro.
    let qPrevios = supabase.from('bookings').select('id')
      .ilike('patient_email', email.replace(/[\\%_]/g, (c) => `\\${c}`)).not('paid_at', 'is', null)
      .not('status', 'in', '(cancelled,expired)'); // un pago de una sesión cancelada o de una hora ya tomada no cuenta como primer pago
    // Desde la cola: solo cuentan los pagos ANTERIORES a este. Si el envío se
    // reintenta después de que la paciente pagó otra sesión, ese pago nuevo no
    // debe hacer creer que este no era el primero (8 oct 2026).
    if (opts.pagadoEn) qPrevios = qPrevios.lt('paid_at', opts.pagadoEn);
    const { data: previos } = await qPrevios;
    if ((previos ?? []).some(p => !paidBookingIds.includes(p.id))) return true;

    const patientId = await upsertPatientFromBooking(b);
    if (!patientId) return false;

    // Paciente sin correo (28 dic 2026, sinCorreo.ts): no hay nada que mandar por correo. Queda en el Inicio
    // el mensaje listo con cómo llegar y los pasos; el consentimiento ya tiene su aviso y su botón de WhatsApp.
    if (esCorreoInterno(email)) {
      const { dejarPasosWhatsapp } = await import('./horaLink'); // carga diferida: horaLink usa este archivo
      if (paidBookingIds[0]) await dejarPasosWhatsapp(paidBookingIds[0]);
      return true;
    }

    // Desde la cola de envíos (con llave de idempotencia): primero se envía y
    // después se marca. Así, si el proceso se corta entre medio, el reintento
    // lo vuelve a enviar con la MISMA llave (Resend no lo duplica) en vez de
    // perderlo para siempre. La cola ya impide dos envíos simultáneos (8 oct 2026).
    if (opts.idempotencyKey) {
      const { data: pac } = await supabase.from('patients').select('name, steps_sent_at').eq('id', patientId).maybeSingle();
      if (!pac) return false;
      if (!pac.steps_sent_at) {
        const { data: addrQ } = await supabase.from('settings').select('value').eq('key', 'clinic_address').maybeSingle();
        const resQ = await sendStepsEmail({ patientName: pac.name, patientEmail: email, clinicAddress: addrQ?.value ?? '', idempotencyKey: `${opts.idempotencyKey}:pasos` });
        if (!resQ.sent) {
          await logError('email/pasos-automatico', `No se pudo enviar "Pasos a seguir" a ${email} tras su primer pago`, { email, error: resQ.reason });
          return false;
        }
        await supabase.from('patients').update({ steps_sent_at: new Date().toISOString() }).eq('id', patientId).is('steps_sent_at', null);
      }
      return await enviarConsentimientoSiFalta(patientId, pac.name ?? b.patient_name ?? '', email, { idempotencyKey: `${opts.idempotencyKey}:consentimiento` });
    }

    // Marcar antes de enviar (con guardia `is null`) evita un doble envío si
    // Flow reintenta el webhook al mismo tiempo.
    const { data: marcado } = await supabase.from('patients')
      .update({ steps_sent_at: new Date().toISOString() })
      .eq('id', patientId).is('steps_sent_at', null).select('id, name').maybeSingle();
    if (!marcado) {
      // "Pasos a seguir" ya se había mandado a mano (botón de la ficha o
      // WhatsApp): igual corresponde el consentimiento en su primer pago.
      // Antes se saltaba y la paciente nunca lo recibía sola.
      const { data: p } = await supabase.from('patients').select('name').eq('id', patientId).maybeSingle();
      return await enviarConsentimientoSiFalta(patientId, p?.name ?? b.patient_name ?? '', email, { idempotencyKey: opts.idempotencyKey && `${opts.idempotencyKey}:consentimiento` });
    }

    const { data: addr } = await supabase.from('settings').select('value').eq('key', 'clinic_address').maybeSingle();
    const res = await sendStepsEmail({ patientName: marcado.name, patientEmail: email, clinicAddress: addr?.value ?? '', idempotencyKey: opts.idempotencyKey && `${opts.idempotencyKey}:pasos` });
    if (!res.sent) {
      await supabase.from('patients').update({ steps_sent_at: null }).eq('id', patientId);
      await logError('email/pasos-automatico', `No se pudo enviar "Pasos a seguir" a ${email} tras su primer pago`, { email, error: res.reason });
      return false;
    }
    // "Pasos a seguir" promete "te llegará un link para firmar el
    // consentimiento": se manda junto, en el primer pago (Valentina, 3 oct 2026).
    return await enviarConsentimientoSiFalta(patientId, marcado.name, email, { idempotencyKey: opts.idempotencyKey && `${opts.idempotencyKey}:consentimiento` });
  } catch (err) {
    await logError('email/pasos-automatico', 'Error al enviar "Pasos a seguir" tras el primer pago', { email, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

// Manda por correo el link del consentimiento informado si el paciente no
// tiene uno vigente firmado ni uno ya enviado esperando firma. Mismo link y
// mismo registro (sent_at/sent_via) que el botón "Enviar por correo" de la ficha.
export async function enviarConsentimientoSiFalta(patientId: string, name: string, email: string, opts: { idempotencyKey?: string } = {}): Promise<boolean> {
  if (esCorreoInterno(email)) return true; // sin correo: se firma desde el link por WhatsApp
  try {
    const { data: rows, error: errC } = await supabase.from('consents').select('*').eq('patient_id', patientId);
    if (errC) return false;
    const lista = (rows ?? []) as ConsentRow[];
    if (vigente(lista)) return true;                                  // ya firmó
    if (lista.some(r => !r.signed_at && r.sent_at)) return true;      // ya se le mandó y está pendiente
    const c = await getOrCreatePendingConsent(patientId);
    const url = consentUrl('https://www.valentinaorellana.cl', c.token);
    const res = await sendConsentLinkEmail({ patientName: name, patientEmail: email, url, idempotencyKey: opts.idempotencyKey });
    if (!res.sent) {
      await logError('consentimiento/automatico', `No se pudo enviar el consentimiento a ${email} tras su primer pago`, { patientId, error: res.reason });
      return false;
    }
    await supabase.from('consents').update({ sent_at: new Date().toISOString(), sent_via: 'email' }).eq('id', c.id);
    return true;
  } catch (e) {
    await logError('consentimiento/automatico', 'Error al enviar el consentimiento tras el primer pago', { patientId, error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}
