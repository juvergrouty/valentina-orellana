// Proceso con plan claro (7 dic 2026): 12 sesiones de psicoterapia individual
// pagadas completas al inicio. Todo lo que toca la base, Flow o correos.
// Las ayudas puras (cupos, orden, sesiones, certificados) están en procesoUtils.ts.
//
// SECCIÓN APARTE, a propósito:
//   * Tabla propia (proceso_inscripciones). No crea ni modifica reservas
//     (bookings) ni servicios, así que nada de la agenda, los recordatorios,
//     los cobros o la emisión automática de boletas (tareasEnvio/apigateway)
//     ve estos pagos.
//   * Pagos con las MISMAS funciones de Flow que las reservas, pero con orden
//     "PC-<id>" y endpoints propios (/api/proceso/flow-confirm y flow-return).
//     El webhook de reservas (/api/flow/confirm) nunca recibe estos pagos.
//   * Boleta: Valentina emite a mano UNA boleta por el total el día del pago y
//     anota el folio en /admin/proceso. Este módulo nunca llama a API Gateway.

import type { AstroCookies } from 'astro';
import { supabase } from './supabase';
import { getPaymentStatus, FLOW_URLS, type FlowStatus } from './flow';
import { sendProcesoConfirmation, sendProcesoAdminNotification, ADMIN_EMAIL_FALLBACK, type ProcesoEmailData } from './email';
import { logInfo, logWarn, logError } from './logger';
import { COOKIE_ADMIN, tokenAdminValido, tokenRevocado } from './adminSession';
import {
  PROCESO_EXPIRA_MS, PROCESO_EXPIRA_TRANSFERENCIA_MS, PROCESO_PRECIO_DEFECTO, PROCESO_PRECIO_TRANSFERENCIA_DEFECTO, PROCESO_CUPOS_DEFECTO, datosTransferenciaDesdeSitio,
  idDesdeOrdenProceso, enteroSetting, cuposLibres, condicionesProceso, TERMINOS_VERSION,
} from './procesoUtils';

export const SETTING_ACTIVO = 'proceso_activo';
export const SETTING_CUPOS = 'proceso_cupos';
export const SETTING_PRECIO = 'proceso_precio';
export const SETTING_PRECIO_TRANSFERENCIA = 'proceso_precio_transferencia';
export const SETTING_DATOS_TRANSFERENCIA = 'proceso_datos_transferencia';
export const COOKIE_PAGO_PROCESO = 'vo_proceso_pago';

export interface ProcesoInscripcion {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  rut: string | null;
  status: 'pending_payment' | 'paid' | 'finished' | 'cancelled' | 'expired';
  amount: number;
  metodo: 'flow' | 'transferencia';
  flow_token: string | null;
  flow_order: string | null;
  paid_at: string | null;
  payment_note: string | null;
  confirmation_sent_at: string | null;
  terms_version: string;
  terms_accepted_at: string;
  terms_ip: string | null;
  boleta_folio: string | null;
  boleta_fecha: string | null;
  sesiones: unknown;
  faltas: unknown;
  certificados: unknown;
  admin_note: string | null;
  origen: unknown;
  created_at: string;
  updated_at: string;
}

// Copias de 3 ayudas de la vitrina (no se importan para que un cambio allá no
// afecte esta sección).

/** ¿Quien visita tiene la sesión del panel abierta? (vista previa y pruebas). */
export async function esAdmin(cookies: AstroCookies): Promise<boolean> {
  const token = cookies.get(COOKIE_ADMIN)?.value ?? '';
  if (!tokenAdminValido(token)) return false;
  try { return !(await tokenRevocado(token)); } catch { return false; }
}

/** Entorno de Flow igual que las reservas: setting flow_env o la variable de entorno. */
export async function flowBaseDesdeSettings(): Promise<string | undefined> {
  const { data } = await supabase.from('settings').select('value').eq('key', 'flow_env').maybeSingle();
  return data?.value === 'production' ? FLOW_URLS.production : data?.value === 'sandbox' ? FLOW_URLS.sandbox : undefined;
}

export const correoAdminProceso = () => correoAdmin();

async function correoAdmin(): Promise<string> {
  const { data } = await supabase.from('settings').select('value').eq('key', 'notification_email').maybeSingle();
  return data?.value || ADMIN_EMAIL_FALLBACK;
}

export interface ConfigProceso {
  activo: boolean; cupos: number; precio: number; precioTransferencia: number;
  /** Lo que se muestra al paciente: los datos propios del proceso o, si están vacíos, los de Configuración → Pagos. */
  datosTransferencia: string;
  /** Solo lo escrito en el panel del proceso (puede estar vacío). */
  datosTransferenciaPropios: string;
}

/** Interruptor, cupos y precio (settings). Si falla la base, queda apagado. */
const CLAVES_TRANSFERENCIA_SITIO = ['transfer_account_holder', 'transfer_rut', 'transfer_bank_name', 'transfer_account_type', 'transfer_account_number', 'transfer_email'];

export async function configProceso(): Promise<ConfigProceso> {
  try {
    const { data } = await supabase.from('settings').select('key, value').in('key', [SETTING_ACTIVO, SETTING_CUPOS, SETTING_PRECIO, SETTING_PRECIO_TRANSFERENCIA, SETTING_DATOS_TRANSFERENCIA, ...CLAVES_TRANSFERENCIA_SITIO]);
    const v = new Map((data ?? []).map((r: { key: string; value: string | null }) => [r.key, r.value]));
    return {
      activo: v.get(SETTING_ACTIVO) === 'true',
      cupos:  enteroSetting(v.get(SETTING_CUPOS), PROCESO_CUPOS_DEFECTO, 1, 20),
      precio: enteroSetting(v.get(SETTING_PRECIO), PROCESO_PRECIO_DEFECTO, 1000, 50_000_000),
      precioTransferencia: enteroSetting(v.get(SETTING_PRECIO_TRANSFERENCIA), PROCESO_PRECIO_TRANSFERENCIA_DEFECTO, 1000, 50_000_000),
      datosTransferencia: String(v.get(SETTING_DATOS_TRANSFERENCIA) ?? '').trim() || datosTransferenciaDesdeSitio(Object.fromEntries(v)),
      datosTransferenciaPropios: String(v.get(SETTING_DATOS_TRANSFERENCIA) ?? '').trim(),
    };
  } catch {
    return { activo: false, cupos: PROCESO_CUPOS_DEFECTO, precio: PROCESO_PRECIO_DEFECTO, precioTransferencia: PROCESO_PRECIO_TRANSFERENCIA_DEFECTO, datosTransferencia: '', datosTransferenciaPropios: '' };
  }
}

/** Vence los pagos pendientes: tarjeta a los 30 min, transferencia a las 48 h
 *  (se hace al pasar; no hay cron). */
export async function expirarPendientesProceso(): Promise<void> {
  const ahora = new Date().toISOString();
  for (const [metodo, ms] of [['flow', PROCESO_EXPIRA_MS], ['transferencia', PROCESO_EXPIRA_TRANSFERENCIA_MS]] as const) {
    const corte = new Date(Date.now() - ms).toISOString();
    const { error } = await supabase.from('proceso_inscripciones').update({ status: 'expired', updated_at: ahora })
      .eq('status', 'pending_payment').eq('metodo', metodo).lt('created_at', corte);
    if (error) console.warn('[proceso] no se pudieron vencer pendientes:', error.message);
  }
}

/** Cupos ocupados: procesos en curso + pagos pendientes de menos de 30 min. */
export async function cuposProceso(cupos?: number): Promise<{ ocupados: number; libres: number; total: number }> {
  const total = cupos ?? (await configProceso()).cupos;
  const corte = new Date(Date.now() - PROCESO_EXPIRA_MS).toISOString();
  const corteTransf = new Date(Date.now() - PROCESO_EXPIRA_TRANSFERENCIA_MS).toISOString();
  const { count, error } = await supabase.from('proceso_inscripciones').select('id', { count: 'exact', head: true })
    .or(`status.eq.paid,and(status.eq.pending_payment,metodo.eq.flow,created_at.gte."${corte}"),and(status.eq.pending_payment,metodo.eq.transferencia,created_at.gte."${corteTransf}")`);
  if (error) throw new Error(error.message);
  const ocupados = count ?? 0;
  return { ocupados, libres: cuposLibres(total, ocupados), total };
}

async function datosCorreo(i: ProcesoInscripcion): Promise<ProcesoEmailData> {
  const fmt = (n: number) => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);
  const cfg = await configProceso();
  const aceptadas = new Date(i.terms_accepted_at).toLocaleString('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' });
  // Solo se copian las condiciones vigentes si son las mismas que aceptó (misma versión).
  const mismas = i.terms_version === TERMINOS_VERSION;
  return {
    inscripcion_id: i.id, name: i.name, email: i.email, phone: i.phone, rut: i.rut, amount: i.amount,
    condiciones: mismas ? condicionesProceso(fmt(cfg.precio), fmt(cfg.precioTransferencia)) : undefined,
    terminos: mismas ? `versión ${i.terms_version}, aceptadas el ${aceptadas}` : null,
  };
}

/**
 * Envía la confirmación del pago (una sola vez en automático; `forzar` desde
 * el panel siempre envía). Misma lógica que la vitrina: se "toma" la fila con
 * confirmation_sent_at IS NULL y se suelta si el envío falla.
 */
export async function enviarConfirmacionProceso(id: string, opts: { forzar?: boolean; avisarAdmin?: boolean } = {}): Promise<{ sent: boolean; reason?: string }> {
  const { data: fila } = await supabase.from('proceso_inscripciones').select('*').eq('id', id).maybeSingle();
  const insc = fila as ProcesoInscripcion | null;
  if (!insc) return { sent: false, reason: 'Inscripción no encontrada' };
  if (insc.status !== 'paid' && insc.status !== 'finished') return { sent: false, reason: 'La inscripción no está pagada' };

  const ahora = new Date().toISOString();
  if (!opts.forzar) {
    const { data: tomada } = await supabase.from('proceso_inscripciones')
      .update({ confirmation_sent_at: ahora }).eq('id', id).is('confirmation_sent_at', null).select('id');
    if (!tomada?.length) return { sent: true, reason: 'ya enviada' };
  }
  let res: { sent: boolean; reason?: string };
  try {
    res = await sendProcesoConfirmation(await datosCorreo(insc), opts.forzar ? {} : { idempotencyKey: `proceso-confirmacion-${id}` });
  } catch (e) {
    res = { sent: false, reason: e instanceof Error ? e.message : String(e) };
  }
  if (!res.sent) {
    if (!opts.forzar) await supabase.from('proceso_inscripciones').update({ confirmation_sent_at: null }).eq('id', id).eq('confirmation_sent_at', ahora);
    await logError('proceso/confirmacion', `No se pudo enviar la confirmación del Proceso a ${insc.name}. Reenvíala desde Proceso en el panel.`, { inscripcionId: id, error: res.reason });
    return res;
  }
  if (opts.forzar) await supabase.from('proceso_inscripciones').update({ confirmation_sent_at: ahora }).eq('id', id);

  if (opts.avisarAdmin) {
    try {
      const { ocupados, total } = await cuposProceso();
      await sendProcesoAdminNotification({ ...(await datosCorreo(insc)), cupos: `${ocupados} de ${total} ocupados` }, await correoAdmin(), { idempotencyKey: `proceso-admin-${id}` });
    } catch (e) {
      await logWarn('proceso/aviso-admin', 'No se pudo enviar el aviso de Proceso pagado a Valentina', { inscripcionId: id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return res;
}

export type ResultadoPago = 'pagada' | 'pendiente' | 'rechazada' | 'cancelada' | 'desconocida';

/**
 * Consulta el estado REAL del pago en Flow y actualiza la inscripción.
 * Idempotente (guardia paid_at IS NULL + confirmation_sent_at): un reintento
 * de Flow o la página de vuelta llamándolo a la vez no duplican nada.
 * Lanza si Flow no responde (el webhook responde 500 y Flow reintenta).
 */
export async function procesarPagoProceso(token: string): Promise<{ resultado: ResultadoPago; inscripcion: ProcesoInscripcion | null; status?: FlowStatus; correoFallido?: boolean }> {
  const status = await getPaymentStatus(token, await flowBaseDesdeSettings());

  let { data: insc } = await supabase.from('proceso_inscripciones').select('*').eq('flow_token', token).maybeSingle();
  if (!insc) {
    const id = idDesdeOrdenProceso(status.commerceOrder);
    if (id) ({ data: insc } = await supabase.from('proceso_inscripciones').select('*').eq('id', id).maybeSingle());
  }
  if (!insc) {
    if (status.status === 2 && idDesdeOrdenProceso(status.commerceOrder)) {
      await logError('proceso/pago-huerfano', 'Flow confirmó un pago del Proceso pero ninguna inscripción coincide. Revisar en Flow y conciliar a mano.', { token, flowOrder: status.flowOrder, commerceOrder: status.commerceOrder, amount: status.amount });
    }
    return { resultado: 'desconocida', inscripcion: null, status };
  }

  if (status.status === 2) {
    const flowOrder = String(status.flowOrder);
    if (insc.status === 'cancelled') {
      if (!insc.paid_at) {
        await supabase.from('proceso_inscripciones')
          .update({ paid_at: new Date().toISOString(), flow_order: flowOrder, payment_note: 'Flow (inscripción cancelada)', updated_at: new Date().toISOString() })
          .eq('id', insc.id).is('paid_at', null);
        await logError('proceso/pago-cancelada', `Pago del Proceso recibido de ${insc.name} (${insc.email}) por una inscripción que estaba cancelada. Sigue cancelada: hay que reactivarla o devolver el pago.`, { inscripcionId: insc.id, flowOrder, amount: status.amount });
      }
      return { resultado: 'cancelada', inscripcion: insc as ProcesoInscripcion, status };
    }
    if (insc.paid_at && insc.flow_order !== flowOrder && insc.payment_note !== 'Flow') {
      await logError('proceso/posible-pago-doble', `${insc.name} pagó por Flow (${status.amount}) un Proceso que ya figuraba pagado (${insc.payment_note ?? 'otro medio'}). Revisa si hay que devolver el pago.`, { inscripcionId: insc.id, flowOrder, amount: status.amount });
    }
    if (!insc.paid_at) {
      if (Number(status.amount) !== Number(insc.amount)) {
        await logError('proceso/monto-distinto', `El pago de Flow (${status.amount}) no coincide con el valor del Proceso (${insc.amount}). Se confirmó igual; revisa la diferencia.`, { inscripcionId: insc.id, flowOrder });
      }
      const estabaVencida = insc.status === 'expired';
      const { data: upd, error } = await supabase.from('proceso_inscripciones')
        .update({ status: 'paid', paid_at: new Date().toISOString(), flow_order: flowOrder, payment_note: 'Flow', updated_at: new Date().toISOString() })
        .eq('id', insc.id).is('paid_at', null).select('*');
      if (error) {
        await logError('proceso/confirmar-pago', 'Pago del Proceso recibido pero la inscripción no se pudo marcar como pagada', { inscripcionId: insc.id, flowOrder, error: error.message });
        throw new Error(error.message);
      }
      if (upd?.length) {
        insc = upd[0];
        await logInfo('proceso/pagado', `Proceso pagado: ${insc.name}`, { inscripcionId: insc.id, flowOrder });
        if (estabaVencida) {
          // Pagó después de los 30 min: el pago es real y se confirma igual.
          const { ocupados, total } = await cuposProceso();
          if (ocupados > total) {
            await logWarn('proceso/sobrecupo', `${insc.name} pagó tarde el Proceso y quedó sobre los cupos (${ocupados} de ${total}). Se confirmó igual.`, { inscripcionId: insc.id });
          }
          const { data: otras } = await supabase.from('proceso_inscripciones').select('id')
            .eq('email', insc.email).in('status', ['paid']).neq('id', insc.id).limit(1);
          if (otras?.length) {
            await logError('proceso/posible-pago-doble', `${insc.name} (${insc.email}) tiene dos Procesos pagados (uno vencido y otro vigente). Revisa en Flow si hay que devolver uno.`, { inscripcionId: insc.id, otra: otras[0].id, flowOrder });
          }
        }
      }
    }
    const envio = await enviarConfirmacionProceso(insc.id, { avisarAdmin: true });
    return { resultado: 'pagada', inscripcion: insc as ProcesoInscripcion, status, correoFallido: !envio.sent };
  }

  if (status.status === 3 || status.status === 4) {
    await supabase.from('proceso_inscripciones').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', insc.id).eq('status', 'pending_payment');
    return { resultado: 'rechazada', inscripcion: insc as ProcesoInscripcion, status };
  }
  return { resultado: 'pendiente', inscripcion: insc as ProcesoInscripcion, status };
}
