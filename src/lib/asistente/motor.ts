// Asistente de WhatsApp (22 nov 2026): la parte con base de datos y envíos.
//
//  1. /api/webhooks/whatsapp → registrarEventosAsistente(): guarda cada mensaje UNA vez (wamid
//     único) y, si es un eco de Vale (escribió desde su app), deja el chat en sus manos.
//  2. procesarConversacion(): con un candado por chat junta los mensajes sin responder, decide con
//     reglas.ts (riesgo, paciente actual, spam, topes…) y solo entonces llama a Claude.
//  3. /api/cron/asistente cada 5 min: responde lo que haya quedado colgado y borra textos vencidos.
//
// Si la migración 0029 no está aplicada, todo se omite sin romper el webhook (los seguimientos siguen).
import type Anthropic from '@anthropic-ai/sdk';
import { supabase } from '../supabase';
import { logError, logInfo, logWarn } from '../logger';
import { secreto } from '../secretos';
import { todayCL, nowCL } from '../dateUtils';
import { sendWhatsappText, sendWhatsappInteractive } from '../whatsapp';
import { sendAvisoAsistente, ADMIN_EMAIL_FALLBACK } from '../email';
import { calcularDisponibilidad, horaDisponible } from '../disponibilidad';
import { mismoTelefono } from '../seguimientos/reglas';
import {
  decidir, historialPara, esGroseria, esRiesgo, tieneIntencion, leerOrigen, origenReserva, primerMensajeTraeAlgoMas, controlarRespuesta,
  fechasCandidatas, horaEnFranja, elegirOpciones, fechaTexto, diasRetencion, modoValido, motorValido, tipoRiesgo, fechasEnTexto, respuestaSinIA, MAX_GROSERIAS,
  type Candidata, type EstadoConv, type Modo, type Motor, type OrigenContacto, type TipoRiesgo,
} from './reglas';
import {
  textosBienvenida, textoRiesgo, contextoTurno, TEXTO_PASO_A_VALE, TEXTO_NO_ENTIENDO_AUDIO, TEXTO_NO_ENTIENDO_ADJUNTO, TEXTO_GROSERIA, TEXTO_RESPALDO,
  SITIO, URL_AGENDA, type OpcionHora,
} from './textos';
import { turnoClaude, llamadorReal, type LlamarClaude, type Herramientas, type EntradaBuscar, type EntradaReservar, type MotivoPaso } from './claude';
import { crearHoraConLink } from './horaConLink';
import { conectarHoraLink } from './conectarHoraLink';
import type { EventoAsistente } from './webhook';
import { tipoDesde, elegirTresHoras, listaHoras, leerEleccion, preguntaDe, textoRespuesta, textoLinkElegida, textoOtrasHoras, TEXTO_HORA_TOMADA, TEXTO_SIN_HORAS } from './horasLista';
import { bloqueHoras } from '../linkHora';
import { anotarPorTelefono } from '../decisionesDb';
import { randomUUID } from 'node:crypto';

conectarHoraLink();

const URL_PANEL = `${SITIO}/admin/asistente`;
const CANDADO_MS = 290_000;          // más que un turno completo (5 rondas de Claude + agenda), menos que maxDuration (300 s)
const ESPERA_RAFAGA_MS = 2_500;      // junta los mensajes que llegan seguidos
const RENUNCIA_ENVIO_MS = 30 * 60_000; // si no se pudo enviar en 30 min, pasa a Vale

type ErrorDb = { code?: string; message?: string } | null;
const tablaFalta = (e: ErrorDb) => !!e && (e.code === '42P01' || /does not exist|schema cache/i.test(e.message ?? ''));

export type Conversacion = {
  id: string; telefono: string; nombre: string | null; estado: EstadoConv; motivo: string | null; origen: OrigenContacto | null;
  opciones: OpcionHora[] | null; booking_id: string | null; link_url: string | null; respuestas_total: number; respuestas_dia: number;
  dia_respuestas: string | null; groserias: number; costo_usd: number; creado_at: string; ultimo_entrante_at: string | null;
  ultima_respuesta_at: string | null;
  link_vence_at: string | null;                    // hasta cuándo queda retenida la hora (para el control de la respuesta)
  vence?: { fecha: string; hora: string } | null;
  ficha?: string;                                  // candado del turno: solo quien lo tiene envía
  pendientesIds?: number[];                        // mensajes de este turno (no_guardar_detalle_de_salud)
};
type Mensaje = { id: number; direccion: 'entrante' | 'asistente' | 'vale'; tipo: string; texto: string | null; respondido: boolean; riesgo: boolean; riesgo_tipo: TipoRiesgo | null; creado_at: string };

export type Ajustes = { modo: Modo; telefonoPrueba: string; modelo: Motor; retencionDias: number; responderSinAnuncio: boolean; correoAvisos: string };

export async function leerAjustes(): Promise<Ajustes> {
  const { data } = await supabase.from('settings').select('key, value').in('key', [
    'asistente_modo', 'asistente_telefono_prueba', 'asistente_modelo', 'asistente_retencion_dias', 'asistente_responder_sin_anuncio', 'notification_email',
  ]);
  const m: Record<string, string> = {};
  for (const r of (data ?? []) as { key: string; value: string }[]) m[r.key] = r.value;
  return {
    modo: modoValido(m.asistente_modo),
    telefonoPrueba: String(m.asistente_telefono_prueba ?? '').replace(/\D/g, ''),
    modelo: motorValido(m.asistente_modelo),
    retencionDias: diasRetencion(m.asistente_retencion_dias),
    responderSinAnuncio: m.asistente_responder_sin_anuncio === 'true',
    correoAvisos: String(m.notification_email ?? '').trim() || ADMIN_EMAIL_FALLBACK,
  };
}

// ── 1. Guardar lo que llega ──────────────────────────────────────────────────

/** Guarda los eventos del aviso de Meta. Devuelve los ids de conversación que hay que procesar. */
export async function registrarEventosAsistente(eventos: EventoAsistente[], aj?: Ajustes): Promise<{ listo: boolean; porProcesar: string[] }> {
  const porProcesar = new Set<string>();
  const ajustes = aj ?? await leerAjustes();
  // Apagado: no se guarda nada. En prueba: solo el teléfono de prueba.
  if (ajustes.modo === 'apagado') return { listo: true, porProcesar: [] };
  const ordenados = [...eventos].sort((a, b) => a.at.localeCompare(b.at))
    .filter((ev) => ajustes.modo === 'encendido' || (!!ajustes.telefonoPrueba && ev.telefono === ajustes.telefonoPrueba));
  for (const ev of ordenados) {
    try {
      const r = await registrarUno(ev, ajustes);
      if (r === 'falta_tabla') return { listo: false, porProcesar: [] };
      if (r) porProcesar.add(r);
    } catch (e) {
      // Un evento que falla no bloquea los demás. El mensaje igual le llega a Vale en su teléfono.
      await logError('asistente/registrar', 'No se pudo guardar un mensaje de WhatsApp para el asistente', { motivo: e instanceof Error ? e.message.slice(0, 300) : String(e) });
    }
  }
  return { listo: true, porProcesar: [...porProcesar] };
}

/** Guarda un evento. Devuelve el id de la conversación por procesar, null si no hay nada que hacer. */
async function registrarUno(ev: EventoAsistente, ajustes: Ajustes): Promise<string | null | 'falta_tabla'> {
  {
    if (ev.tipo === 'eco') {
      // ¿Es el eco de un mensaje que mandó el propio asistente? Entonces no es Vale.
      if (ev.wamid) {
        const { data: propio, error } = await supabase.from('asistente_mensajes').select('id').eq('wamid', ev.wamid).maybeSingle();
        if (tablaFalta(error)) return 'falta_tabla';
        if (propio) return null;
      }
      const { data: conv, error } = await supabase.from('asistente_conversaciones').select('id, estado').eq('telefono', ev.telefono).maybeSingle();
      if (tablaFalta(error)) return 'falta_tabla';
      if (!conv) return null; // sus chats de siempre (familia, pacientes): no se guarda nada
      // Su texto no se guarda (lo tiene en su teléfono): solo que escribió.
      const ins = await supabase.from('asistente_mensajes').insert({ conversacion_id: conv.id, wamid: ev.wamid, direccion: 'vale', tipo: 'eco', texto: null, respondido: true });
      if (ins.error && ins.error.code !== '23505') throw new Error(ins.error.message);
      if (ins.error?.code === '23505') return null;
      const estado = conv.estado === 'riesgo' ? 'riesgo' : 'vale';
      await supabase.from('asistente_conversaciones').update({ estado, motivo: conv.estado === 'riesgo' ? undefined : 'Vale escribió en el chat', vale_at: ev.at, actualizado_at: new Date().toISOString() }).eq('id', conv.id);
      return null;
    }

    const origenNuevo = leerOrigen(ev.texto, ev.referral);
    const { data: existente, error } = await supabase.from('asistente_conversaciones').select('id, nombre, origen, estado').eq('telefono', ev.telefono).maybeSingle();
    if (tablaFalta(error)) return 'falta_tabla';
    if (error) throw new Error(error.message);
    let convId = existente?.id as string | undefined;
    const tipoR = tipoRiesgo(ev.texto);
    const riesgo = tipoR !== null;
    if (!convId) {
      // Datos mínimos: de un número que no llega desde un anuncio ni el sitio (familia, amigos, pacientes)
      // no se guarda nada, salvo que traiga palabras de riesgo (para avisarle a Vale).
      const esPrueba = !!ajustes.telefonoPrueba && ev.telefono === ajustes.telefonoPrueba;
      const crear = origenNuevo.tipo !== 'directo' || esPrueba || riesgo || (ajustes.responderSinAnuncio && tieneIntencion(ev.texto));
      if (!crear) return null;
      const ins = await supabase.from('asistente_conversaciones').insert({ telefono: ev.telefono, nombre: ev.nombre, origen: origenNuevo, ultimo_entrante_at: ev.at }).select('id').single();
      if (ins.error?.code === '23505') {
        const { data } = await supabase.from('asistente_conversaciones').select('id').eq('telefono', ev.telefono).single();
        convId = data?.id;
      } else if (ins.error) throw new Error(ins.error.message);
      else convId = ins.data.id;
    } else {
      const previo = existente?.origen as OrigenContacto | null;
      const mejora = (!previo || previo.tipo === 'directo') && origenNuevo.tipo !== 'directo';
      await supabase.from('asistente_conversaciones').update({
        ultimo_entrante_at: ev.at, nombre: existente?.nombre ?? ev.nombre, actualizado_at: new Date().toISOString(), ...(mejora ? { origen: origenNuevo } : {}),
      }).eq('id', convId);
    }
    if (!convId) return null;
    // En chats ignorados (paciente, familia) o que sigue Vale no se guarda el texto.
    const guardarTexto = !riesgo && (!existente || existente.estado === 'activa' || (existente.estado === 'ignorada' && origenNuevo.tipo !== 'directo'));
    const ins = await supabase.from('asistente_mensajes').insert({
      conversacion_id: convId, wamid: ev.wamid, direccion: 'entrante', tipo: ev.clase,
      texto: guardarTexto ? ev.texto : null, riesgo, riesgo_tipo: tipoR, creado_at: ev.at,
      // Reacciones y avisos del sistema no esperan respuesta.
      respondido: ['reaction', 'system', 'unsupported', 'ephemeral'].includes(ev.clase),
    });
    if (ins.error?.code === '23505') return null; // Meta reintentó el mismo aviso
    if (ins.error) throw new Error(ins.error.message);
    // Origen del anuncio también en el CRM del sitio (seguimientos, 0027), si la persona está ahí.
    if (origenNuevo.tipo === 'anuncio' || origenNuevo.tipo === 'mensaje_anuncio') {
      await supabase.from('seguimiento_personas').update({ origen_detalle: origenNuevo }).eq('telefono', ev.telefono).is('origen_detalle', null);
    }
    return convId;
  }
}

// ── 2. Responder ─────────────────────────────────────────────────────────────

/** Toma el candado del chat con una ficha propia; null si otro proceso lo tiene. */
async function tomarCandado(id: string): Promise<string | null> {
  const ahora = new Date();
  const ficha = randomUUID();
  const { data, error } = await supabase.from('asistente_conversaciones')
    .update({ procesando_hasta: new Date(ahora.getTime() + CANDADO_MS).toISOString(), procesando_token: ficha })
    .eq('id', id)
    .or(`procesando_hasta.is.null,procesando_hasta.lt.${ahora.toISOString()}`)
    .select('id');
  return !error && (data ?? []).length === 1 ? ficha : null;
}
/** Suelta el candado solo si sigue siendo suyo (si venció y lo tomó otro, no se lo quita). */
const soltarCandado = (id: string, ficha: string) => supabase.from('asistente_conversaciones').update({ procesando_hasta: null, procesando_token: null }).eq('id', id).eq('procesando_token', ficha);

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Responde la conversación (si corresponde). Nunca lanza. */
export async function procesarConversacion(id: string, o: { esperaMs?: number; llamar?: LlamarClaude } = {}): Promise<void> {
  try {
    if (o.esperaMs ?? ESPERA_RAFAGA_MS) await esperar(o.esperaMs ?? ESPERA_RAFAGA_MS);
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const ficha = await tomarCandado(id);
      if (!ficha) return; // otro proceso está respondiendo: él verá estos mensajes
      let hubo = false;
      try {
        hubo = await unTurno(id, ficha, o.llamar);
      } finally {
        await soltarCandado(id, ficha);
      }
      if (!hubo) return;
      // ¿Llegó algo mientras respondía? Se vuelve a mirar (máximo 3 vueltas; el cron cubre el resto).
      const { count } = await supabase.from('asistente_mensajes').select('id', { count: 'exact', head: true })
        .eq('conversacion_id', id).eq('direccion', 'entrante').eq('respondido', false);
      if (!count) return;
    }
  } catch (e) {
    await logError('asistente/procesar', 'No se pudo procesar una conversación del asistente', { motivo: e instanceof Error ? e.message.slice(0, 300) : String(e) });
  }
}

type Envio = 'ok' | 'fallo' | 'callado';

/**
 * Envía un mensaje del asistente. Antes vuelve a leer el estado: si Vale escribió o tomó el chat
 * mientras Claude pensaba, no se envía nada ('callado'). `urgente` (riesgo) se envía igual.
 * `cuentaSeguimiento`: solo una respuesta normal hace partir la secuencia de seguimientos (0027).
 */
async function enviar(conv: Conversacion, texto: string, o: { urgente?: boolean; cuentaSeguimiento?: boolean; interactivo?: object } = {}): Promise<Envio> {
  const { data: actual } = await supabase.from('asistente_conversaciones').select('estado, procesando_token').eq('id', conv.id).maybeSingle();
  // Si el candado venció y lo tomó otro proceso, este ya no envía (evita respuestas dobles).
  if (actual && conv.ficha && actual.procesando_token !== conv.ficha) return 'callado';
  if (!o.urgente && actual && actual.estado !== 'activa') return 'callado';
  const r = o.interactivo ? await sendWhatsappInteractive(conv.telefono, o.interactivo) : await sendWhatsappText(conv.telefono, texto);
  if (!r.sent) {
    await logWarn('asistente/enviar', 'El asistente no pudo enviar un WhatsApp', { motivo: r.reason });
    return 'fallo';
  }
  await supabase.from('asistente_mensajes').insert({ conversacion_id: conv.id, wamid: r.id ?? null, direccion: 'asistente', tipo: o.interactivo ? 'interactive' : 'text', texto, respondido: true });
  const hoy = todayCL();
  const mismoDia = conv.dia_respuestas === hoy;
  conv.respuestas_dia = (mismoDia ? conv.respuestas_dia : 0) + 1;
  conv.respuestas_total += 1;
  conv.dia_respuestas = hoy;
  const ahora = new Date().toISOString();
  await supabase.from('asistente_conversaciones').update({
    respuestas_total: conv.respuestas_total, respuestas_dia: conv.respuestas_dia, dia_respuestas: hoy, ultima_respuesta_at: ahora, actualizado_at: ahora,
  }).eq('id', conv.id);
  conv.ultima_respuesta_at = ahora;
  // Seguimientos (0027): la secuencia de "no respondió" cuenta desde la última respuesta del asistente.
  if (o.cuentaSeguimiento !== false) await supabase.from('seguimiento_personas').update({ ultima_respuesta_vale_at: ahora, actualizado_at: ahora }).eq('telefono', conv.telefono);
  return 'ok';
}

async function cambiarEstado(conv: Conversacion, estado: EstadoConv, motivo: string) {
  conv.estado = estado;
  // Riesgo o chat que pasa a Vale: aviso en el panel hasta que apriete "Ya lo vi".
  const aviso = estado === 'riesgo' || estado === 'pausada' ? { aviso_visto: false } : {};
  await supabase.from('asistente_conversaciones').update({ estado, motivo: motivo.slice(0, 200), actualizado_at: new Date().toISOString(), ...aviso }).eq('id', conv.id);
}

async function avisarVale(aj: Ajustes, conv: Conversacion, urgente: boolean, titulo: string, detalle: string) {
  const r = await sendAvisoAsistente(aj.correoAvisos, { urgente, titulo, nombre: conv.nombre ?? '', telefono: conv.telefono, detalle, urlPanel: `${URL_PANEL}?c=${conv.id}` }, { idempotencyKey: `asistente-${conv.id}-${Date.now()}` });
  if (!r.sent) await logError('asistente/aviso', 'No se pudo avisar a Vale por correo', { titulo, motivo: r.reason });
}

const marcarRespondidos = (ids: number[]) => ids.length ? supabase.from('asistente_mensajes').update({ respondido: true }).in('id', ids) : Promise.resolve();

/**
 * ¿El teléfono es de una paciente? Para un chat NUEVO: ficha activa o sesión pagada/confirmada en el
 * último año. Para un chat que ya atiende el asistente: solo si ya tuvo una sesión (fecha pasada), así
 * quien acaba de pagar su primera hora sigue pudiendo preguntar la dirección.
 * El patrón "%9%1%2%…" encuentra el número aunque esté guardado con espacios o guiones.
 */
async function esPacienteActual(conv: Conversacion, nueva: boolean): Promise<boolean> {
  const patron = `%${conv.telefono.slice(-8).split('').join('%')}%`;
  const hoy = todayCL();
  const desde = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  let q = supabase.from('bookings').select('id, patient_phone, status, paid_at, session_date').ilike('patient_phone', patron).gte('session_date', desde).neq('status', 'cancelled').limit(50);
  if (!nueva) q = q.lt('session_date', hoy);
  const [{ data: fichas }, { data: sesiones }] = await Promise.all([
    nueva ? supabase.from('patients').select('id, phone, active').ilike('phone', patron).limit(20) : Promise.resolve({ data: [] as unknown[] }),
    q,
  ]);
  const fichaActiva = ((fichas ?? []) as { phone: string | null; active: boolean | null }[]).some((f) => f.active !== false && mismoTelefono(f.phone, conv.telefono));
  const sesion = ((sesiones ?? []) as { id: string; patient_phone: string | null; status: string; paid_at: string | null }[]).some((b) =>
    mismoTelefono(b.patient_phone, conv.telefono) && (b.status === 'confirmed' || !!b.paid_at));
  return fichaActiva || sesion;
}

/** Un turno. true si había mensajes por responder. */
async function unTurno(id: string, ficha: string, llamar?: LlamarClaude): Promise<boolean> {
  const [{ data: c, error }, { data: msgs }, aj] = await Promise.all([
    supabase.from('asistente_conversaciones').select('*').eq('id', id).maybeSingle(),
    supabase.from('asistente_mensajes').select('id, direccion, tipo, texto, respondido, riesgo, riesgo_tipo, creado_at').eq('conversacion_id', id).order('id', { ascending: true }).limit(500),
    leerAjustes(),
  ]);
  if (error || !c) return false;
  const conv = c as Conversacion;
  conv.ficha = ficha;
  if (conv.link_vence_at) {
    const v = new Date(conv.link_vence_at);
    if (Number.isFinite(v.getTime())) { const h = nowCL(v); conv.vence = { fecha: todayCL(v), hora: `${String(h.getHours()).padStart(2, '0')}:${String(h.getMinutes()).padStart(2, '0')}` }; }
  }
  const todos = (msgs ?? []) as Mensaje[];
  const pendientes = todos.filter((m) => m.direccion === 'entrante' && !m.respondido);
  if (!pendientes.length) return false;
  const idsPendientes = pendientes.map((m) => m.id);
  conv.pendientesIds = idsPendientes;

  // Mensajes que no se pudieron enviar por mucho rato: se deja de intentar y pasa a Vale.
  const masViejo = Date.parse(pendientes[0].creado_at);
  const yaEsViejo = Number.isFinite(masViejo) && Date.now() - masViejo > RENUNCIA_ENVIO_MS && conv.estado === 'activa' && aj.modo !== 'apagado';

  // Nueva = el asistente nunca le ha escrito (se guarda en la conversación: los mensajes se borran a los 30 días).
  const nueva = !conv.ultima_respuesta_at;
  const { data: persona } = await supabase.from('seguimiento_personas').select('no_escribir, ultima_respuesta_vale_at').eq('telefono', conv.telefono).maybeSingle();
  const valeYaRespondio = !!persona?.ultima_respuesta_vale_at && Date.parse(persona.ultima_respuesta_vale_at) < Date.parse(conv.creado_at);
  const textos = pendientes.map((m) => m.texto ?? '');
  const d = decidir({
    modo: aj.modo, telefono: conv.telefono, telefonoPrueba: aj.telefonoPrueba, estado: conv.estado, nueva,
    textos: pendientes.map((m) => m.texto ?? ''),
    riesgoMarcado: pendientes.find((m) => m.riesgo)?.riesgo_tipo ?? (pendientes.some((m) => m.riesgo) ? 'suicidio' : null), // su texto no se guarda
    origen: conv.origen ?? { tipo: 'directo' }, pacienteActual: conv.estado === 'activa' || conv.estado === 'ignorada' ? await esPacienteActual(conv, nueva) : false,
    valeYaRespondio, noEscribir: !!persona?.no_escribir, responderSinAnuncio: aj.responderSinAnuncio,
    respuestasDia: conv.dia_respuestas === todayCL() ? conv.respuestas_dia : 0, respuestasTotal: conv.respuestas_total,
  });

  if (d.accion === 'nada') {
    if (d.motivo === 'tope_total' || d.motivo === 'tope_dia') {
      await cambiarEstado(conv, 'pausada', d.motivo === 'tope_total' ? 'Conversación muy larga: te toca a ti' : 'Muchos mensajes hoy: te toca a ti');
      await avisarVale(aj, conv, false, 'Un chat necesita que lo sigas tú', 'La conversación ya tiene muchos mensajes automáticos.');
    }
    await marcarRespondidos(idsPendientes);
    return true;
  }
  if (d.accion === 'ignorar') {
    await cambiarEstado(conv, 'ignorada', d.motivo);
    await marcarRespondidos(idsPendientes);
    // No es una consulta (paciente, familia, spam): no se guarda nada de lo que escribió.
    await supabase.from('asistente_mensajes').update({ texto: null }).eq('conversacion_id', conv.id).not('texto', 'is', null);
    return true;
  }
  if (d.accion === 'riesgo') {
    await marcarRespondidos(idsPendientes);
    await atenderRiesgo(aj, conv, d.responder, d.tipo);
    return true;
  }

  // d.accion === 'responder'
  if (yaEsViejo) {
    await pasarAVale(aj, conv, idsPendientes, null, 'No se pudo responder a tiempo', 'El asistente no pudo responder en 30 minutos (WhatsApp o Claude no respondieron).');
    return true;
  }
  // Motor «horas» (5 dic 2026): solo el primer mensaje con 3 horas reales en una lista; lo demás, Vale.
  if (aj.modelo === 'horas') { await turnoHoras(aj, conv, pendientes, idsPendientes, nueva); return true; }

  /** Envía y cierra el turno. Si WhatsApp falla, NO se reintenta (evita repetir Claude y reservas): pasa a Vale. */
  const responderCon = async (texto: string, cuentaSeguimiento = true): Promise<boolean> => {
    const e = await enviar(conv, texto, { cuentaSeguimiento });
    await marcarRespondidos(idsPendientes);
    if (e === 'fallo') await pasarAVale(aj, conv, [], null, 'No se pudo enviar por WhatsApp', 'WhatsApp no aceptó el mensaje del asistente. Revisa la conexión en Conectar WhatsApp.');
    return e === 'ok';
  };
  const soloAdjuntos = pendientes.every((m) => m.tipo !== 'text' && m.tipo !== 'button' && m.tipo !== 'interactive');
  if (soloAdjuntos) { await responderCon(pendientes.some((m) => m.tipo === 'audio') ? TEXTO_NO_ENTIENDO_AUDIO : TEXTO_NO_ENTIENDO_ADJUNTO, false); return true; }
  if (textos.some(esGroseria)) {
    const g = conv.groserias + 1;
    await supabase.from('asistente_conversaciones').update({ groserias: g }).eq('id', conv.id);
    if (g > MAX_GROSERIAS) {
      await cambiarEstado(conv, 'pausada', 'Insultos: el asistente dejó de responder');
      await marcarRespondidos(idsPendientes);
      return true;
    }
    await responderCon(TEXTO_GROSERIA, false);
    return true;
  }

  const nombre = primerNombreSeguro(conv.nombre);
  let bienvenidaEnviada = !nueva;
  if (nueva) {
    const sigue = textos.some(primerMensajeTraeAlgoMas);
    const [saludo, practico] = textosBienvenida(nombre, !sigue);
    const e1 = await enviar(conv, saludo);
    const e2 = e1 === 'ok' ? await enviar(conv, practico) : e1;
    if (e2 !== 'ok') {
      await marcarRespondidos(idsPendientes);
      if (e2 === 'fallo') await pasarAVale(aj, conv, [], null, 'No se pudo enviar por WhatsApp', 'WhatsApp no aceptó la bienvenida del asistente. Revisa la conexión en Conectar WhatsApp.');
      return true;
    }
    bienvenidaEnviada = true;
    if (!sigue) { await marcarRespondidos(idsPendientes); return true; }
  }

  // Modo sin IA: preguntas frecuentes con textos fijos; lo demás, link de la agenda y pasa a Vale.
  if (aj.modelo === 'sin_ia') {
    const r0 = respuestaSinIA(textos.join(' '));
    if (r0.pasarAVale) await pasarAVale(aj, conv, idsPendientes, r0.texto, 'Quiere coordinar una hora: te toca a ti', 'Quiere coordinar una hora (asistente en modo sin IA). Le mandé el link de tu agenda.');
    else await responderCon(r0.texto);
    return true;
  }

  const apiKey = secreto('ANTHROPIC_API_KEY');
  const llamador = llamar ?? (apiKey ? llamadorReal(apiKey) : null);
  if (!llamador) {
    await logError('asistente/claude', 'Falta ANTHROPIC_API_KEY: el asistente no puede responder');
    await pasarAVale(aj, conv, idsPendientes, TEXTO_RESPALDO, 'El asistente no tiene la clave de Claude', 'Falta la clave de Claude en el servidor: el asistente no puede escribir.');
    return true;
  }

  const ahoraCL = nowCL();
  const r = await turnoClaude({
    llamar: llamador, modelo: aj.modelo, historial: historialPara(todos), herramientas: herramientasPara(conv),
    contexto: contextoTurno({
      hoyTexto: `${fechaTexto(todayCL())}, ${String(ahoraCL.getHours()).padStart(2, '0')}:${String(ahoraCL.getMinutes()).padStart(2, '0')}`,
      nombreWhatsapp: conv.nombre, primerTurno: nueva, bienvenidaEnviada, opciones: conv.opciones, linkEnviado: conv.link_url,
    }),
  });
  await supabase.from('asistente_conversaciones').update({ costo_usd: Math.round((Number(conv.costo_usd ?? 0) + r.costoUsd) * 100_000) / 100_000 }).eq('id', conv.id);

  if (r.tipo === 'pasar') {
    if (r.motivo === 'riesgo') {
      await marcarRespondidos(idsPendientes);
      await atenderRiesgo(aj, conv, true, 'suicidio');
      return true;
    }
    // Si alcanzó a dejar una hora retenida, el link no se pierde.
    if (r.linkReserva) await enviar(conv, textoLink(r.linkReserva), { cuentaSeguimiento: false });
    await pasarAVale(aj, conv, idsPendientes, TEXTO_PASO_A_VALE, `Te toca a ti: ${NOMBRE_MOTIVO[r.motivo]}`, `${NOMBRE_MOTIVO[r.motivo]}${r.nota ? `: ${r.nota}` : ''}.`);
    return true;
  }
  if (r.tipo === 'error') {
    await logError('asistente/claude', 'Claude no respondió un turno del asistente', { motivo: r.motivo });
    if (r.linkReserva) await enviar(conv, textoLink(r.linkReserva), { cuentaSeguimiento: false });
    await pasarAVale(aj, conv, idsPendientes, TEXTO_RESPALDO, 'El asistente tuvo un error y no siguió', 'El asistente tuvo un error y le dije a la persona que le escribes tú.');
    return true;
  }
  // Las opciones pudieron cambiar en este turno (buscar_horas las guarda en conv.opciones).
  let texto = r.texto;
  if (r.linkReserva && !texto.includes(r.linkReserva)) texto = `${texto}\n\n${r.linkReserva}`;
  const control = controlarRespuesta(texto, {
    opciones: conv.opciones ?? [], linksPermitidos: [r.linkReserva, conv.link_url].filter((x): x is string => !!x), vence: conv.vence ?? null,
    fechasDichas: fechasEnTexto(todos.filter((m) => m.direccion === 'entrante').map((m) => m.texto)),
  });
  if (!control.ok) {
    await logWarn('asistente/control', 'Una respuesta del asistente no pasó el control y no se envió', { motivo: control.motivo });
    // Si había una hora retenida, igual se le manda su link.
    if (r.linkReserva) await enviar(conv, textoLink(r.linkReserva), { cuentaSeguimiento: false });
    await pasarAVale(aj, conv, idsPendientes, TEXTO_RESPALDO, 'Una respuesta no pasó los controles y no se envió', 'La respuesta del asistente no pasó los controles y no se envió. Le dije a la persona que le escribes tú.');
    return true;
  }
  await responderCon(control.texto);
  return true;
}

/** Link de la hora cuando el texto de Claude no se pudo enviar (retenida, o la agenda web de respaldo). */
const textoLink = (url: string) => url.startsWith(URL_AGENDA)
  ? `Puedes reservar y pagar tu hora aquí: ${url}`
  : `Te dejé la hora guardada. Se confirma al pagar, aquí: ${url}`;

/** Riesgo: contención con las líneas de ayuda (si corresponde), el chat queda para Vale y aviso urgente. */
async function atenderRiesgo(aj: Ajustes, conv: Conversacion, responder: boolean, tipo: TipoRiesgo) {
  // Si Vale tomó el chat mientras Claude pensaba, el asistente no escribe: solo se le avisa.
  const { data: actual } = await supabase.from('asistente_conversaciones').select('estado').eq('id', conv.id).maybeSingle();
  if (actual?.estado === 'vale') responder = false;
  if (responder) await enviar(conv, textoRiesgo(tipo), { urgente: true, cuentaSeguimiento: false });
  // El chat queda en "riesgo" (el asistente no vuelve a escribir y no se guarda lo que llegue).
  await cambiarEstado(conv, 'riesgo', responder ? 'Palabras de riesgo: síguelo tú' : 'Palabras de riesgo en un chat que sigues tú');
  // Lo que escribió no se guarda (también si el riesgo lo detectó Claude y no la lista de palabras).
  await supabase.from('asistente_mensajes').update({ texto: null, riesgo: true }).eq('conversacion_id', conv.id).eq('direccion', 'entrante').not('texto', 'is', null);
  // Nunca un seguimiento automático después de un mensaje de riesgo.
  await supabase.from('seguimiento_personas').update({ no_escribir: true, actualizado_at: new Date().toISOString() }).eq('telefono', conv.telefono);
  await avisarVale(aj, conv, true, 'Mensaje con palabras de riesgo', responder
    ? (tipo === 'violencia' ? 'Le respondí con una contención breve y los números 133, 149 y 131. Escríbele tú lo antes posible.' : 'Le respondí con una contención breve, la Línea de Prevención del Suicidio *4141 y el SAMU 131. Escríbele tú lo antes posible.')
    : 'Es un chat que sigues tú o de alguien que ya es paciente: el asistente no le escribió nada. Revísalo lo antes posible.');
}

/** El chat pasa a Vale: mensaje fijo (si hay), estado "te toca a ti", aviso en el panel y por correo. */
async function pasarAVale(aj: Ajustes, conv: Conversacion, ids: number[], texto: string | null, motivo: string, detalle: string) {
  // Si Vale ya tomó el chat (escribió mientras Claude pensaba), no se le cambia el estado ni se le avisa.
  const { data: actual } = await supabase.from('asistente_conversaciones').select('estado').eq('id', conv.id).maybeSingle();
  if (actual?.estado === 'vale') { await marcarRespondidos(ids); return; }
  if (texto) await enviar(conv, texto, { cuentaSeguimiento: false });
  await cambiarEstado(conv, 'pausada', motivo);
  await anotarPorTelefono(conv.telefono, [{ tipo: 'pasa_a_vale', detalle: motivo }], 'asistente');
  await marcarRespondidos(ids);
  await avisarVale(aj, conv, false, 'Un chat necesita que lo sigas tú', detalle);
}

const NOMBRE_MOTIVO: Record<MotivoPaso, string> = {
  riesgo: 'Una señal de riesgo', no_se: 'Una pregunta que el asistente no sabe responder', queja: 'Una queja o un problema',
  paciente_actual: 'Alguien que ya es paciente, con un tema personal', pide_hablar_con_valentina: 'Pide hablar contigo',
  tema_delicado: 'Un tema delicado', sin_horas: 'No hubo horas que le calzaran', descuento: 'Pide un descuento o un valor distinto', otro: 'Otro motivo',
};

function primerNombreSeguro(n: string | null): string {
  const p = String(n ?? '').trim().split(/\s+/)[0] ?? '';
  if (!p || /[^\p{L}'-]/u.test(p) || p.length > 20) return '';
  return p.charAt(0).toLocaleUpperCase('es-CL') + p.slice(1).toLocaleLowerCase('es-CL');
}

// ── Herramientas reales ──────────────────────────────────────────────────────

// ── Motor «horas»: primer mensaje con 3 horas reales en una lista ─────────────
/** Horas libres reales de los próximos días (misma calcularDisponibilidad de /agenda), de a 7 fechas. */
async function buscarCandidatas(tipo: 'individual' | 'pareja', excluir: { fecha: string; hora: string }[] = []): Promise<Candidata[]> {
  const servicios = await serviciosDe(tipo);
  if (!servicios.length) return [];
  const fechas = fechasCandidatas(todayCL(), { diasSemana: [] });
  const out: Candidata[] = [];
  for (let i = 0; i < fechas.length; i += 7) {
    const lote = fechas.slice(i, i + 7);
    const res = await Promise.all(lote.flatMap((fecha) => (['presencial', 'online'] as const).map(async (modalidad) => {
      const svc = servicios.find((s) => !s.modality || s.modality === 'ambos' || s.modality === modalidad);
      if (!svc) return [];
      const r = await calcularDisponibilidad({ date: fecha, serviceId: svc.id, modality: modalidad });
      if ('error' in r) return [];
      return r.slots.map((hora) => ({ fecha, hora, modalidad }));
    })));
    for (const x of res.flat()) {
      if (excluir.some((e) => e.fecha === x.fecha && e.hora === x.hora)) continue;
      if (!out.some((c) => c.fecha === x.fecha && c.hora === x.hora)) out.push(x);
    }
    const presencial = out.some((c) => c.modalidad === 'presencial');
    if (out.length >= 6 && new Set(out.map((c) => c.fecha)).size >= 3 && presencial) break;
  }
  return out;
}

/** Manda la lista; si WhatsApp no acepta la lista, manda las mismas horas como texto con su link corto. */
async function enviarListaHoras(conv: Conversacion, opciones: OpcionHora[], intro?: string): Promise<Envio> {
  conv.opciones = opciones;
  await supabase.from('asistente_conversaciones').update({ opciones }).eq('id', conv.id);
  const resumen = `[Lista de horas] ${opciones.map((o) => o.texto).join(' | ')}`;
  let e = await enviar(conv, resumen, { interactivo: listaHoras(opciones, intro ? { intro } : {}) });
  if (e === 'fallo') e = await enviar(conv, bloqueHoras(opciones.map((o) => ({ tipo: o.tipo, modalidad: o.modalidad, fecha: o.fecha, hora: o.hora }))));
  if (e === 'ok') await anotarPorTelefono(conv.telefono, [{ tipo: 'horas_ofrecidas', detalle: `Le ofreció ${opciones.length} horas: ${opciones.map((o) => o.texto).join('; ')}` }], 'asistente');
  return e;
}

async function turnoHoras(aj: Ajustes, conv: Conversacion, pendientes: Mensaje[], ids: number[], nueva: boolean): Promise<void> {
  const textos = pendientes.map((m) => m.texto ?? '');
  const tipo = conv.opciones?.[0]?.tipo ?? tipoDesde(textos, conv.origen?.titular ? { headline: conv.origen.titular } : null);
  const fallo = (e: Envio) => e === 'fallo'
    ? pasarAVale(aj, conv, [], null, 'No se pudo enviar por WhatsApp', 'WhatsApp no aceptó el mensaje automático con tus horas. Revisa la conexión en el panel del asistente.')
    : Promise.resolve();

  if (nueva) {
    const [opciones, e1] = await Promise.all([
      buscarCandidatas(tipo).then((c) => elegirTresHoras(c, tipo)),
      enviar(conv, textoRespuesta(preguntaDe(textos), tipo)),
    ]);
    await marcarRespondidos(ids);
    if (e1 !== 'ok') { await fallo(e1); return; }
    if (!opciones.length) {
      await pasarAVale(aj, conv, [], TEXTO_SIN_HORAS, 'No había horas libres para ofrecer', 'Le mandé el saludo, pero no encontré horas libres en tu agenda de los próximos días.');
      return;
    }
    await fallo(await enviarListaHoras(conv, opciones));
    return;
  }

  const el = leerEleccion(textos, conv.opciones);
  // Tocó otra de las preguntas del saludo de Meta: se responde y se vuelven a mostrar las horas.
  const otraPregunta = !el ? preguntaDe(textos) : null;
  if (otraPregunta) {
    const e1 = await enviar(conv, textoRespuesta(otraPregunta, tipo));
    await marcarRespondidos(ids);
    if (e1 !== 'ok') { await fallo(e1); return; }
    const nuevas = elegirTresHoras(await buscarCandidatas(tipo), tipo);
    if (nuevas.length) await fallo(await enviarListaHoras(conv, nuevas));
    return;
  }
  // Escribió otra cosa (pregunta, audio, otro día): lo sigue Vale desde su teléfono, sin respuesta automática.
  if (!el) { await marcarRespondidos(ids); await cambiarEstado(conv, 'vale', 'Escribió algo después de la lista: lo sigues tú'); return; }
  if (el.tipo === 'otras') {
    await pasarAVale(aj, conv, ids, textoOtrasHoras(tipo), 'Pidió otras horas: te toca a ti', 'Tocó «Ver otras horas». Le mandé el link de tu agenda completa; si te dice un día, respóndele tú.');
    return;
  }
  const op = el.opcion;
  const svc = (await serviciosDe(op.tipo)).find((s) => !s.modality || s.modality === 'ambos' || s.modality === op.modalidad);
  const libre = svc ? await horaDisponible({ date: op.fecha, time: op.hora, serviceId: svc.id, modality: op.modalidad }) : null;
  await marcarRespondidos(ids);
  if (libre === false) {
    const nuevas = elegirTresHoras(await buscarCandidatas(op.tipo, conv.opciones ?? []), op.tipo);
    if (!nuevas.length) { await pasarAVale(aj, conv, [], TEXTO_SIN_HORAS, 'La hora que eligió se tomó y no había otras', 'Eligió una hora que se acababa de tomar y no encontré otras libres.'); return; }
    await fallo(await enviarListaHoras(conv, nuevas, TEXTO_HORA_TOMADA));
    return;
  }
  const texto = textoLinkElegida(op);
  const e = await enviar(conv, texto);
  if (e !== 'ok') { await fallo(e); return; }
  const url = texto.split('\n\n')[1];
  await supabase.from('asistente_conversaciones').update({ link_url: url }).eq('id', conv.id);
  await logInfo('asistente/horas', `Eligió ${op.texto} en la lista y se le mandó el link de esa hora`, { conversacion: conv.id });
  await anotarPorTelefono(conv.telefono, [{ tipo: 'eligio_hora', detalle: `Eligió ${op.texto} y le llegó el link para pagar` }], 'asistente');
  // Desde aquí la conversación es de Vale: si escribe, le responde ella.
  await cambiarEstado(conv, 'vale', `Eligió ${op.texto}: le llegó el link para pagar`);
}

type Servicio = { id: string; type: string | null; modality: string | null };

async function serviciosDe(tipo: 'individual' | 'pareja'): Promise<Servicio[]> {
  const { data } = await supabase.from('services_catalog').select('id, type, modality, sort_order').eq('visible', true).eq('type', tipo).order('sort_order');
  return (data ?? []) as Servicio[];
}

export function herramientasPara(conv: Conversacion): Herramientas {
  return {
    async buscarHoras(e: EntradaBuscar) {
      const servicios = await serviciosDe(e.tipo);
      if (!servicios.length) return { error: 'No encontré ese tipo de sesión en la agenda.' };
      const valida = (h: string | null) => (h && /^\d{1,2}:\d{2}$/.test(h) ? h.padStart(5, '0') : null);
      const desde = valida(e.hora_desde), hasta = valida(e.hora_hasta);
      const fechaOk = (f: string | null) => (f && /^\d{4}-\d{2}-\d{2}$/.test(f) ? f : null);
      const fechas = fechasCandidatas(todayCL(), { diasSemana: (e.dias_semana ?? []).filter((n) => n >= 0 && n <= 6), desde: fechaOk(e.fecha_desde), hasta: fechaOk(e.fecha_hasta) });
      const modalidades: ('presencial' | 'online')[] = e.modalidad === 'cualquiera' ? ['presencial', 'online'] : [e.modalidad];
      const candidatas: Candidata[] = [];
      // De a 7 fechas en paralelo; se corta apenas hay de sobra (6 horas en 3 días distintos).
      for (let i = 0; i < fechas.length; i += 7) {
        const lote = fechas.slice(i, i + 7);
        const res = await Promise.all(lote.flatMap((fecha) => modalidades.map(async (modalidad) => {
          const svc = servicios.find((s) => !s.modality || s.modality === 'ambos' || s.modality === modalidad);
          if (!svc) return [];
          const r = await calcularDisponibilidad({ date: fecha, serviceId: svc.id, modality: modalidad });
          if ('error' in r) return [];
          return r.slots.filter((h) => horaEnFranja(h, desde, hasta)).map((hora) => ({ fecha, hora, modalidad }));
        })));
        for (const x of res.flat()) if (!candidatas.some((c) => c.fecha === x.fecha && c.hora === x.hora)) candidatas.push(x);
        if (candidatas.length >= 6 && new Set(candidatas.map((c) => c.fecha)).size >= 3) break;
      }
      const opciones = elegirOpciones(candidatas, e.tipo);
      conv.opciones = opciones;
      await supabase.from('asistente_conversaciones').update({ opciones }).eq('id', conv.id);
      return { opciones };
    },

    async noGuardarDetalleDeSalud() {
      const ids = conv.pendientesIds ?? [];
      if (ids.length) await supabase.from('asistente_mensajes').update({ texto: '[Contó detalles de salud: no se guardaron]' }).in('id', ids);
    },

    async reservarHora(e: EntradaReservar) {
      const op = (conv.opciones ?? []).find((o) => o.n === e.opcion);
      if (!op) return { ok: false as const, error: 'Esa opción no está entre las horas ofrecidas. Vuelve a buscar horas.' };
      const nombre = String(e.nombre_completo ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (nombre.split(' ').length < 2) return { ok: false as const, error: 'Falta el nombre y apellido.' };
      const correo = e.correo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.correo.trim()) ? e.correo.trim().toLowerCase() : null;
      const svc = (await serviciosDe(op.tipo)).find((s) => !s.modality || s.modality === 'ambos' || s.modality === op.modalidad);
      const libre = svc ? await horaDisponible({ date: op.fecha, time: op.hora, serviceId: svc.id, modality: op.modalidad }) : null;
      if (libre === false) return { ok: false as const, error: 'Esa hora se acaba de ocupar. Ofrece buscar otras.' };
      const r = await crearHoraConLink({ fecha: op.fecha, hora: op.hora, tipo: op.tipo, modalidad: op.modalidad, nombre, telefono: conv.telefono, correo, origen: 'asistente' });
      if (!r.ok && r.error === 'sin_link_de_hora') {
        // Respaldo mientras no exista el link de una sola hora: la agenda web (30 minutos para pagar).
        const url = `${SITIO}/agenda?grupo=${op.tipo}`;
        await supabase.from('asistente_conversaciones').update({ link_url: url }).eq('id', conv.id);
        return { ok: true as const, url, venceTexto: '', resumen: `La hora NO queda guardada todavía. Dile que la reserve y la pague en este link eligiendo ${op.texto}, y que si se ocupa antes, le busco otra.` };
      }
      if (!r.ok) return { ok: false as const, error: r.error === 'hora_tomada' ? 'Esa hora se acaba de ocupar. Ofrece buscar otras.' : 'No pude dejar la hora retenida. Usa pasar_a_valentina.' };
      conv.booking_id = r.bookingId;
      conv.link_url = r.url;
      await supabase.from('asistente_conversaciones').update({ booking_id: r.bookingId, link_url: r.url, link_vence_at: r.venceIso }).eq('id', conv.id);
      await supabase.from('bookings').update({ origen: origenReserva(conv.origen, Date.now()) }).eq('id', r.bookingId).is('origen', null);
      await logInfo('asistente/reserva', `El asistente dejó retenida una hora (${op.texto}) con link de pago`, { bookingId: r.bookingId, conversacion: conv.id });
      const vence = new Date(r.venceIso);
      if (Number.isFinite(vence.getTime())) {
        const v = nowCL(vence);
        conv.vence = { fecha: todayCL(vence), hora: `${String(v.getHours()).padStart(2, '0')}:${String(v.getMinutes()).padStart(2, '0')}` };
      }
      const venceTexto = Number.isFinite(vence.getTime()) ? `${fechaTexto(todayCL(vence))} a las ${String(nowCL(vence).getHours()).padStart(2, '0')}:${String(nowCL(vence).getMinutes()).padStart(2, '0')}` : '';
      return { ok: true as const, url: r.url, venceTexto, resumen: `Hora retenida: ${op.texto}. Se confirma al pagar${venceTexto ? `, y queda guardada hasta el ${venceTexto}` : ''}.` };
    },
  };
}

// ── 3. Tarea cada 5 minutos ──────────────────────────────────────────────────

export async function tareaAsistente(): Promise<{ listo: boolean; procesadas: number; textosBorrados: number; mensajesBorrados: number }> {
  const aj = await leerAjustes();
  const hace = (ms: number) => new Date(Date.now() - ms).toISOString();
  // Privacidad: textos vencidos fuera, filas de mensajes a los 30 días, conversaciones sin movimiento en un año.
  const t = await supabase.from('asistente_mensajes').update({ texto: null }).lt('creado_at', hace(aj.retencionDias * 86_400_000)).not('texto', 'is', null).select('id');
  if (tablaFalta(t.error)) return { listo: false, procesadas: 0, textosBorrados: 0, mensajesBorrados: 0 };
  const m = await supabase.from('asistente_mensajes').delete().lt('creado_at', hace(30 * 86_400_000)).select('id');
  await supabase.from('asistente_conversaciones').delete().lt('actualizado_at', hace(365 * 86_400_000));

  // Mensajes sin responder hace más de 1 minuto (la función que debía responder se cortó). También con
  // el asistente apagado: así quedan marcados y no se responden horas después al encenderlo.
  let procesadas = 0;
  const { data: colgados } = await supabase.from('asistente_mensajes').select('conversacion_id')
    .eq('direccion', 'entrante').eq('respondido', false).lt('creado_at', hace(60_000)).limit(200);
  const ids = [...new Set((colgados ?? []).map((x: { conversacion_id: string }) => x.conversacion_id))].slice(0, 10);
  for (const id of ids) { await procesarConversacion(id, { esperaMs: 0 }); procesadas++; }
  return { listo: true, procesadas, textosBorrados: (t.data ?? []).length, mensajesBorrados: (m.data ?? []).length };
}
