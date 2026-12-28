import { avisosSinCorreo, type AvisoSinCorreo } from './avisosSinCorreo';
import { supabase } from './supabase';
import { getBoletaAlerts, type BoletaAlert } from './boletaAlerts';
import { getConsentAlerts, type ConsentAlert } from './consent';
import { getBlockedDayAlerts, resumenDiaCompleto, leerCierresOk, claveCierre, type BlockedDayAlert } from './blockedDayAlerts';
import { feriadosPorDecidir, type FeriadoEstado } from './feriados';
import { corregirPrefijoInvitacionesUnaVez, listarCalendarioPendiente, type AvisoCalendario } from './syncCalendar';
import { leerRebotes, type Rebote } from './rebotes';
import { getComprobanteAlerts, getTransferenciasPorRevisar, type ComprobanteAlert } from './comprobantes';
import { avisosCambioTarifa, type AvisoTarifa } from './cambiosTarifa';
import { avisosSalud, type AvisoSalud } from './saludSitio';
import { avisosBoxCala, type AvisosBox } from './boxCala';
import { avisosImpuestos, type MesImpuestos } from './impuestos';
import { cobrosProximos, type CobroProximo } from './cobrosProximos';
import { contarCorreosFallidos } from './correosAutomaticos';
import { avisosPagosPorDevolver, type PagoPorDevolver } from './pagosPorDevolver';
import { avisosHoraLink, type AvisoHora } from './horaLink';
import { sesionesSinRut, type SinRut } from './rutFaltante';
import { transferenciasEsperandoBanco, gmailConectado } from './gmailBanco';
import { avisosRevisarAgenda, type AvisoRevisarAgenda } from './revisarAgenda';

// Transferencias que esperan el correo del banco (22 nov 2026, gmailBanco.ts): estado por comprobante.
export type EstadoBanco = { gmail: boolean; porComprobante: Record<string, 'buscando' | 'dudoso' | 'no'> };
async function estadoBanco(): Promise<EstadoBanco> {
  const [g, lista] = await Promise.all([gmailConectado(), transferenciasEsperandoBanco()]);
  return { gmail: g.conectado, porComprobante: Object.fromEntries(lista.map((x) => [x.path, x.estado])) };
}

// Seguimientos (18 nov 2026, ver src/lib/seguimientos/): mensajes listos esperando que Valentina los
// apruebe (pacientes en pausa y segundos mensajes a consultas por correo). 0 sin la migración 0027.
async function contarPausasPorAprobar(): Promise<number> {
  const { count, error } = await supabase.from('seguimiento_envios').select('id', { count: 'exact', head: true })
    .in('paso', ['3A', '1B']).eq('estado', 'por_aprobar');
  return error ? 0 : count ?? 0;
}

// Avisos del panel (antes calculados dentro de AdminLayout.astro). Salen a
// este archivo (14 oct 2026) para que el Inicio (/admin) los use en su lista
// "Para hacer" sin consultarlos dos veces: la página los carga, los muestra y
// se los pasa al layout.

// Aviso de errores nuevos, visible en TODAS las páginas del admin — a pedido
// explícito de Valentina (24 sep 2026): "queda visible en /admin/logs" no
// sirve de nada si nadie va a mirarlo. Un correo tampoco: ya está saturada de
// correos. Esto se compara contra la última vez que abrió /admin/logs
// (guardado en settings) — si hay errores más nuevos que esa visita, se avisa
// acá mismo, en cualquier página que abra, sin que tenga que acordarse de nada.
// Los avisos se consultan EN PARALELO (antes uno tras otro, unas 12
// consultas en serie antes de mostrar cada página del panel). Cada uno
// tiene su propio catch: una falla no debe tumbar el resto del admin.
async function contarErroresNuevos(): Promise<number> {
  const { data: setting } = await supabase.from('settings').select('value').eq('key', 'logs_last_seen_at').maybeSingle();
  const lastSeen = setting?.value || '1970-01-01T00:00:00.000Z';
  const { count } = await supabase
    .from('admin_logs')
    .select('id', { count: 'exact', head: true })
    .eq('level', 'error')
    .gt('created_at', lastSeen);
  return count ?? 0;
}
// Días cerrados (feriados/vacaciones) de las próximas 2 semanas, con las horas
// que se pierden por modalidad (ver src/lib/blockedDayAlerts.ts). Antes del
// aviso se cierran los feriados confirmados que se acercan (también lo hace la
// tarea diaria google-reviews-refresh; esto solo escribe si falta alguno).
// Los que Valentina ya marcó "OK" no se muestran, salvo que se haya agendado
// otra sesión en ese día después del OK (12 oct 2026).
async function avisosDiasCerrados(): Promise<BlockedDayAlert[]> {
  const [alertas, oks] = await Promise.all([getBlockedDayAlerts(), leerCierresOk().catch(() => new Map<string, number>())]);
  return alertas
    .filter(a => a.presencial.length || a.online.length || a.agendadas)
    .filter(a => { const ok = oks.get(claveCierre(a)); return ok === undefined || a.agendadas > ok; });
}
// Feriados de las próximas 2 semanas sin decidir (ya no se cierran solos:
// Valentina elige "Cerrar el día" o "Atender normal" desde el aviso).
export type FeriadoAviso = FeriadoEstado & { presencial: number; online: number; agendadas: number };
async function avisosFeriados(): Promise<FeriadoAviso[]> {
  const lista = await feriadosPorDecidir();
  if (!lista.length) return [];
  const resumen = await resumenDiaCompleto(lista.map(f => f.fecha));
  return lista.map(f => ({ ...f, ...(resumen[f.fecha] ?? { presencial: 0, online: 0, agendadas: 0 }) }));
}
// Google Calendar: si no está conectado, o falla al leer los horarios ocupados,
// los eventos personales de Valentina dejan de bloquear horas en la agenda web
// (la agenda sigue mostrando horas para no quedar vacía). Antes nadie se enteraba.
async function estadoGoogle(): Promise<'ok' | 'desconectado' | 'fallando'> {
  const { data: rt } = await supabase.from('settings').select('value').eq('key', 'google_refresh_token').maybeSingle();
  if (!rt?.value) return 'desconectado';
  const desde = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { count } = await supabase.from('admin_logs').select('id', { count: 'exact', head: true })
    .eq('context', 'availability/google').gt('created_at', desde);
  return (count ?? 0) >= 3 ? 'fallando' : 'ok';
}
// Cumpleaños de hoy (hora de Chile) de pacientes activos con fecha de
// nacimiento en la ficha. Un 29 de febrero se saluda el 28 en años no bisiestos.
export type Cumple = { id: string; nombre: string; edad: number | null; wa: string | null; tieneTel: boolean };
async function cumpleanosHoy(): Promise<Cumple[]> {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [y, m, d] = hoy.split('-').map(Number);
  const bisiesto = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const { data } = await supabase.from('patients').select('id, name, phone, birthdate').eq('active', true).not('birthdate', 'is', null);
  return (data ?? []).flatMap((p) => {
    const [by, bm, bd] = String(p.birthdate).slice(0, 10).split('-').map(Number);
    const esHoy = (bm === m && bd === d) || (!bisiesto && bm === 2 && bd === 29 && m === 2 && d === 28);
    if (!esHoy || !p.name) return [];
    const digitos = String(p.phone ?? '').replace(/\D/g, '');
    const telWa = digitos.length === 9 ? '56' + digitos : digitos;
    const nombre = String(p.name).trim().split(/\s+/)[0];
    const texto = mensajeCumpleanos(nombre);
    return [{
      id: p.id, nombre: String(p.name).trim(),
      edad: by > 1900 && by < y ? y - by : null,
      wa: telWa.length >= 10 && telWa.length <= 15 ? `https://wa.me/${telWa}?text=${encodeURIComponent(texto)}` : null,
      tieneTel: !!digitos,
    }];
  });
}
// Correos que rebotaron (aviso de Resend) con la paciente a la que pertenecen.
export type ReboteAviso = Rebote & { paciente: { id: string; name: string } | null };
async function avisosRebotes(): Promise<ReboteAviso[]> {
  const lista = await leerRebotes();
  if (!lista.length) return [];
  const { data } = await supabase.from('patients').select('id, name, email').in('email', lista.map((r) => r.correo));
  return lista.map((r) => ({ ...r, paciente: (data ?? []).find((p) => String(p.email).toLowerCase() === r.correo) ?? null }));
}
// Saludo por WhatsApp: Valentina lo envía desde su teléfono y puede editarlo antes.
function mensajeCumpleanos(nombre: string): string {
  return `${nombre}, feliz cumpleaños! 🎉 Te mando un saludo grande, que hoy lo disfrutes mucho y que este nuevo año venga con cosas lindas para ti`;
}


export type { BoletaAlert, ConsentAlert, BlockedDayAlert, ComprobanteAlert, AvisoTarifa, AvisoSalud, AvisosBox, MesImpuestos, CobroProximo, PagoPorDevolver };

export type AvisosPanel = {
  newErrorCount: number;
  boletaAlerts: BoletaAlert[];
  consentAlerts: ConsentAlert[];
  comprobanteAlerts: ComprobanteAlert[];
  // Transferencias confirmadas solas, por revisar en el banco (28 oct 2026). null = no se pudo revisar.
  transferenciasPorRevisar: ComprobanteAlert[] | null;
  // Eventos de Google Calendar que no se pudieron borrar o mover; se reintentan solos (28 oct 2026). null = no se pudo revisar.
  calendarioPendiente: AvisoCalendario[] | null;
  blockedDayAlerts: BlockedDayAlert[];
  feriadoAlerts: FeriadoAviso[];
  google: 'ok' | 'desconectado' | 'fallando';
  cumpleanos: Cumple[];
  rebotes: ReboteAviso[];
  tarifas: AvisoTarifa[];
  mantencion: AvisoSalud[];
  box: AvisosBox;
  cobros: CobroProximo[] | null;
  impuestos: MesImpuestos[];
  // Correos automáticos que fallaron desde la última vez que se miró la pestaña.
  correosFallidos: number;
  // Sesiones pagadas que se anularon o vencieron, hasta "Resuelto" (19 oct 2026).
  // null = no se pudo revisar (el panel lo dice en vez de callar).
  pagosPorDevolver: PagoPorDevolver[] | null;
  // Mensajes de seguimiento por aprobar (18 nov 2026).
  pausasPorAprobar: number;
  // Horas con link: vencidas, Pasos por WhatsApp por mandar, boleta pendiente de datos (22 nov 2026). null = no se pudo revisar.
  horasLink: AvisoHora[] | null;
  banco: EstadoBanco | null;
  // Sesiones pagadas sin RUT para la boleta (23 nov 2026, obligatorio). null = no se pudo revisar.
  sinRut: SinRut[] | null;
  // Asistente de WhatsApp (22 nov 2026): chats con riesgo o que pasaron a Vale, hasta "Ya lo vi".
  chatsAsistente: ChatAsistente[];
  // Reservas tomadas con Google Calendar caído o desconectado: "revisar: posible choque de agenda",
  // hasta "Ya lo revisé" (10 dic 2026, revisarAgenda.ts). null = no se pudo revisar.
  revisarAgenda: AvisoRevisarAgenda[] | null;
  // Pacientes sin correo: pasos, recordatorio y boleta por mandar por WhatsApp (28 dic 2026). null = no se pudo revisar.
  sinCorreo: AvisoSinCorreo[] | null;
};
export type ChatAsistente = { id: string; nombre: string | null; telefono: string; estado: string; motivo: string | null };

async function chatsAsistenteSinVer(): Promise<ChatAsistente[]> {
  const { data, error } = await supabase.from('asistente_conversaciones').select('id, nombre, telefono, estado, motivo')
    .eq('aviso_visto', false).order('actualizado_at', { ascending: false }).limit(10);
  if (error) return []; // migración 0029 sin aplicar
  return (data ?? []) as ChatAsistente[];
}

/** Medición de tiempos (5 nov 2026: "por qué demora tanto el panel"): cuánto tarda cada aviso, en ms.
 *  Solo números, sin datos; AdminLayout los deja en una etiqueta interna del HTML. */
export async function cargarAvisosPanel(origen: string, tiempos?: Record<string, number>): Promise<AvisosPanel> {
  const medir = <T,>(nombre: string, p: Promise<T>): Promise<T> => {
    const t0 = Date.now();
    return p.finally(() => { if (tiempos) tiempos[nombre] = Date.now() - t0; });
  };
  const [newErrorCount, boletaAlerts, consentAlerts, comprobanteAlerts, blockedDayAlerts, feriadoAlerts, google, , cumpleanos, rebotes, tarifas, mantencion, box, cobros, impuestos, correosFallidos, pagosPorDevolver, transferenciasPorRevisar, calendarioPendiente, pausasPorAprobar, horasLink, banco, sinRut, chatsAsistente, revisarAgenda, sinCorreo] = await Promise.all([
    // Errores nuevos desde la última visita a /admin/logs (pedido explícito de
    // Valentina, 24 sep 2026: "queda visible en /admin/logs" no sirve si nadie mira).
    medir('errores', contarErroresNuevos().catch(() => 0)),
    // Boletas con error de emisión/envío: visibles hasta que se resuelvan.
    medir('boletas', getBoletaAlerts().catch((): BoletaAlert[] => [])),
    // Pacientes activos sin consentimiento firmado (Ley 21.719).
    medir('consentimientos', getConsentAlerts().catch((): ConsentAlert[] => [])),
    // Comprobantes de transferencia por confirmar (ver src/lib/comprobantes.ts).
    medir('comprobantes', getComprobanteAlerts().catch((): ComprobanteAlert[] => [])),
    medir('diasCerrados', avisosDiasCerrados().catch((): BlockedDayAlert[] => [])),
    medir('feriados', avisosFeriados().catch((): FeriadoAviso[] => [])),
    medir('google', estadoGoogle().catch(() => 'ok' as const)),
    // Corrección única de invitaciones ya enviadas con "Por pagar" (ver syncCalendar.ts).
    medir('prefijoInvitaciones', corregirPrefijoInvitacionesUnaVez().catch(() => undefined)),
    medir('cumpleanos', cumpleanosHoy().catch((): Cumple[] => [])),
    medir('rebotes', avisosRebotes().catch((): ReboteAviso[] => [])),
    // Cambios de tarifa de pacientes actuales (ver src/lib/cambiosTarifa.ts).
    medir('tarifas', avisosCambioTarifa().catch((): AvisoTarifa[] => [])),
    // Dominio, Resend, WhatsApp, Instagram, tareas automáticas y reseñas que hay
    // que renovar o reconectar para que la página no se caiga (8 oct 2026, ver src/lib/saludSitio.ts).
    medir('salud', avisosSalud().catch((): AvisoSalud[] => [])),
    // Horas de box por comprar (o liberar) en Espacio Cala para cada sesión
    // presencial (12 oct 2026, ver src/lib/boxCala.ts).
    medir('box', avisosBoxCala().catch((): AvisosBox => ({ pendientes: [], liberar: [], error: true }))),
    // Sesiones sin pagar que empiezan en las próximas 32 horas, con el WhatsApp
    // de cobro listo (14 oct 2026, ver src/lib/cobrosProximos.ts).
    medir('cobros', cobrosProximos(origen).catch((): CobroProximo[] | null => null)),
    // Pagar impuestos desde el día 16 de cada mes, hasta "Ya lo hice" (14 oct 2026, ver src/lib/impuestos.ts).
    medir('impuestos', avisosImpuestos().catch((): MesImpuestos[] => [])),
    // Correos automáticos que no se pudieron enviar (16 oct 2026, ver src/lib/correosAutomaticos.ts).
    medir('correosFallidos', contarCorreosFallidos().catch(() => 0)),
    // Pago por devolver o reagendar: sesión pagada que se anuló o venció, hasta que
    // Valentina aprieta "Resuelto" (19 oct 2026, ver src/lib/pagosPorDevolver.ts).
    medir('pagosPorDevolver', avisosPagosPorDevolver().catch((): PagoPorDevolver[] | null => null)),
    // Transferencias confirmadas solas al subir el comprobante: revisar el banco (28 oct 2026, ver comprobantes.ts).
    medir('transferencias', getTransferenciasPorRevisar().catch((): ComprobanteAlert[] | null => null)),
    // Google Calendar: eventos por borrar o mover que se están reintentando (28 oct 2026, ver syncCalendar.ts).
    medir('calendarioPendiente', listarCalendarioPendiente().catch((): AvisoCalendario[] | null => null)),
    medir('pausas', contarPausasPorAprobar().catch(() => 0)),
    medir('horasLink', avisosHoraLink().catch((): AvisoHora[] | null => null)),
    medir('banco', estadoBanco().catch((): EstadoBanco | null => null)),
    medir('sinRut', sesionesSinRut().catch((): SinRut[] | null => null)),
    medir('asistente', chatsAsistenteSinVer().catch((): ChatAsistente[] => [])),
    medir('revisarAgenda', avisosRevisarAgenda().catch((): AvisoRevisarAgenda[] | null => null)),
    medir('sinCorreo', avisosSinCorreo().catch((): AvisoSinCorreo[] | null => null)),
  ]);
  return { newErrorCount, boletaAlerts, consentAlerts, comprobanteAlerts, blockedDayAlerts, feriadoAlerts, google, cumpleanos, rebotes, tarifas, mantencion, box, cobros, impuestos, correosFallidos, pagosPorDevolver, transferenciasPorRevisar, calendarioPendiente, pausasPorAprobar, horasLink, banco, sinRut, chatsAsistente, revisarAgenda, sinCorreo };
}
