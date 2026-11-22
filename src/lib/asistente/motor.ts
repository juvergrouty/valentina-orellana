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
import { sendWhatsappText } from '../whatsapp';
import { sendAvisoAsistente, ADMIN_EMAIL_FALLBACK } from '../email';
import { calcularDisponibilidad, horaDisponible } from '../disponibilidad';
import { mismoTelefono } from '../seguimientos/reglas';
import {
  decidir, historialPara, esGroseria, esRiesgo, leerOrigen, origenReserva, primerMensajeTraeAlgoMas, controlarRespuesta,
  fechasCandidatas, horaEnFranja, elegirOpciones, fechaTexto, diasRetencion, modoValido, modeloValido, MAX_GROSERIAS,
  type Candidata, type EstadoConv, type Modo, type Modelo, type OrigenContacto,
} from './reglas';
import {
  textoBienvenida, textoRiesgo, contextoTurno, TEXTO_PASO_A_VALE, TEXTO_NO_ENTIENDO_ADJUNTO, TEXTO_GROSERIA, TEXTO_RESPALDO,
  SITIO, type OpcionHora,
} from './textos';
import { turnoClaude, llamadorReal, type LlamarClaude, type Herramientas, type EntradaBuscar, type EntradaReservar, type MotivoPaso } from './claude';
import { crearHoraConLink } from './horaConLink';
import { conectarHoraLink } from './conectarHoraLink';
import type { EventoAsistente } from './webhook';

conectarHoraLink();

const URL_PANEL = `${SITIO}/admin/asistente`;
const CANDADO_MS = 120_000;          // un turno nunca dura más que esto
const ESPERA_RAFAGA_MS = 2_500;      // junta los mensajes que llegan seguidos
const RENUNCIA_ENVIO_MS = 30 * 60_000; // si no se pudo enviar en 30 min, pasa a Vale

type ErrorDb = { code?: string; message?: string } | null;
const tablaFalta = (e: ErrorDb) => !!e && (e.code === '42P01' || /does not exist|schema cache/i.test(e.message ?? ''));

export type Conversacion = {
  id: string; telefono: string; nombre: string | null; estado: EstadoConv; motivo: string | null; origen: OrigenContacto | null;
  opciones: OpcionHora[] | null; booking_id: string | null; link_url: string | null; respuestas_total: number; respuestas_dia: number;
  dia_respuestas: string | null; groserias: number; costo_usd: number; creado_at: string; ultimo_entrante_at: string | null;
};
type Mensaje = { id: number; direccion: 'entrante' | 'asistente' | 'vale'; tipo: string; texto: string | null; respondido: boolean; riesgo: boolean; creado_at: string };

export type Ajustes = { modo: Modo; telefonoPrueba: string; modelo: Modelo; retencionDias: number; responderSinAnuncio: boolean; correoAvisos: string };

export async function leerAjustes(): Promise<Ajustes> {
  const { data } = await supabase.from('settings').select('key, value').in('key', [
    'asistente_modo', 'asistente_telefono_prueba', 'asistente_modelo', 'asistente_retencion_dias', 'asistente_responder_sin_anuncio', 'notification_email',
  ]);
  const m: Record<string, string> = {};
  for (const r of (data ?? []) as { key: string; value: string }[]) m[r.key] = r.value;
  return {
    modo: modoValido(m.asistente_modo),
    telefonoPrueba: String(m.asistente_telefono_prueba ?? '').replace(/\D/g, ''),
    modelo: modeloValido(m.asistente_modelo),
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
    if (ev.tipo === 'eco') {
      // ¿Es el eco de un mensaje que mandó el propio asistente? Entonces no es Vale.
      if (ev.wamid) {
        const { data: propio, error } = await supabase.from('asistente_mensajes').select('id').eq('wamid', ev.wamid).maybeSingle();
        if (tablaFalta(error)) return { listo: false, porProcesar: [] };
        if (propio) continue;
      }
      const { data: conv, error } = await supabase.from('asistente_conversaciones').select('id, estado').eq('telefono', ev.telefono).maybeSingle();
      if (tablaFalta(error)) return { listo: false, porProcesar: [] };
      if (!conv) continue; // sus chats de siempre (familia, pacientes): no se guarda nada
      // Su texto no se guarda (lo tiene en su teléfono): solo que escribió.
      const ins = await supabase.from('asistente_mensajes').insert({ conversacion_id: conv.id, wamid: ev.wamid, direccion: 'vale', tipo: 'eco', texto: null, respondido: true });
      if (ins.error && ins.error.code !== '23505') throw new Error(ins.error.message);
      if (ins.error?.code === '23505') continue;
      const estado = conv.estado === 'riesgo' ? 'riesgo' : 'vale';
      await supabase.from('asistente_conversaciones').update({ estado, motivo: conv.estado === 'riesgo' ? undefined : 'Vale escribió en el chat', vale_at: ev.at, actualizado_at: new Date().toISOString() }).eq('id', conv.id);
      continue;
    }

    const origenNuevo = leerOrigen(ev.texto, ev.referral);
    const { data: existente, error } = await supabase.from('asistente_conversaciones').select('id, nombre, origen, estado').eq('telefono', ev.telefono).maybeSingle();
    if (tablaFalta(error)) return { listo: false, porProcesar: [] };
    if (error) throw new Error(error.message);
    let convId = existente?.id as string | undefined;
    if (!convId) {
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
    if (!convId) continue;
    const riesgo = esRiesgo(ev.texto);
    // En chats ignorados (paciente, familia) o que sigue Vale no se guarda el texto.
    const guardarTexto = !riesgo && (!existente || existente.estado === 'activa' || (existente.estado === 'ignorada' && origenNuevo.tipo !== 'directo'));
    const ins = await supabase.from('asistente_mensajes').insert({
      conversacion_id: convId, wamid: ev.wamid, direccion: 'entrante', tipo: ev.clase,
      texto: guardarTexto ? ev.texto : null, riesgo, creado_at: ev.at,
      // Reacciones y avisos del sistema no esperan respuesta.
      respondido: ['reaction', 'system', 'unsupported', 'ephemeral'].includes(ev.clase),
    });
    if (ins.error?.code === '23505') continue; // Meta reintentó el mismo aviso
    if (ins.error) throw new Error(ins.error.message);
    // Origen del anuncio también en el CRM del sitio (seguimientos, 0027), si la persona está ahí.
    if (origenNuevo.tipo === 'anuncio' || origenNuevo.tipo === 'mensaje_anuncio') {
      await supabase.from('seguimiento_personas').update({ origen_detalle: origenNuevo }).eq('telefono', ev.telefono).is('origen_detalle', null);
    }
    porProcesar.add(convId);
  }
  return { listo: true, porProcesar: [...porProcesar] };
}

// ── 2. Responder ─────────────────────────────────────────────────────────────

async function tomarCandado(id: string): Promise<boolean> {
  const ahora = new Date();
  const { data, error } = await supabase.from('asistente_conversaciones')
    .update({ procesando_hasta: new Date(ahora.getTime() + CANDADO_MS).toISOString() })
    .eq('id', id)
    .or(`procesando_hasta.is.null,procesando_hasta.lt.${ahora.toISOString()}`)
    .select('id');
  return !error && (data ?? []).length === 1;
}
const soltarCandado = (id: string) => supabase.from('asistente_conversaciones').update({ procesando_hasta: null }).eq('id', id);

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Responde la conversación (si corresponde). Nunca lanza. */
export async function procesarConversacion(id: string, o: { esperaMs?: number; llamar?: LlamarClaude } = {}): Promise<void> {
  try {
    if (o.esperaMs ?? ESPERA_RAFAGA_MS) await esperar(o.esperaMs ?? ESPERA_RAFAGA_MS);
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      if (!(await tomarCandado(id))) return; // otro proceso está respondiendo: él verá estos mensajes
      let hubo = false;
      try {
        hubo = await unTurno(id, o.llamar);
      } finally {
        await soltarCandado(id);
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

async function enviar(conv: Conversacion, texto: string): Promise<boolean> {
  const r = await sendWhatsappText(conv.telefono, texto);
  if (!r.sent) {
    await logWarn('asistente/enviar', 'El asistente no pudo enviar un WhatsApp', { motivo: r.reason });
    return false;
  }
  await supabase.from('asistente_mensajes').insert({ conversacion_id: conv.id, wamid: r.id ?? null, direccion: 'asistente', tipo: 'text', texto, respondido: true });
  const hoy = todayCL();
  const mismoDia = conv.dia_respuestas === hoy;
  conv.respuestas_dia = (mismoDia ? conv.respuestas_dia : 0) + 1;
  conv.respuestas_total += 1;
  conv.dia_respuestas = hoy;
  const ahora = new Date().toISOString();
  await supabase.from('asistente_conversaciones').update({
    respuestas_total: conv.respuestas_total, respuestas_dia: conv.respuestas_dia, dia_respuestas: hoy, ultima_respuesta_at: ahora, actualizado_at: ahora,
  }).eq('id', conv.id);
  // Seguimientos (0027): la secuencia de "no respondió" cuenta desde la última respuesta del asistente.
  await supabase.from('seguimiento_personas').update({ ultima_respuesta_vale_at: ahora, actualizado_at: ahora }).eq('telefono', conv.telefono);
  return true;
}

async function cambiarEstado(conv: Conversacion, estado: EstadoConv, motivo: string) {
  conv.estado = estado;
  // Riesgo o chat que pasa a Vale: aviso en el panel hasta que apriete "Ya lo vi".
  const aviso = estado === 'riesgo' || estado === 'pausada' ? { aviso_visto: false } : {};
  await supabase.from('asistente_conversaciones').update({ estado, motivo: motivo.slice(0, 200), actualizado_at: new Date().toISOString(), ...aviso }).eq('id', conv.id);
}

async function avisarVale(aj: Ajustes, conv: Conversacion, urgente: boolean, titulo: string, detalle: string) {
  const r = await sendAvisoAsistente(aj.correoAvisos, { urgente, titulo, nombre: conv.nombre ?? '', telefono: conv.telefono, detalle, urlPanel: `${URL_PANEL}?c=${conv.id}` }, { idempotencyKey: `asistente-${conv.id}-${titulo}`.slice(0, 250) });
  if (!r.sent) await logError('asistente/aviso', 'No se pudo avisar a Vale por correo', { titulo, motivo: r.reason });
}

const marcarRespondidos = (ids: number[]) => ids.length ? supabase.from('asistente_mensajes').update({ respondido: true }).in('id', ids) : Promise.resolve();

/** ¿El teléfono es de una paciente (ficha activa o sesión pagada/confirmada en el último año)? */
async function esPacienteActual(conv: Conversacion): Promise<boolean> {
  const ult8 = conv.telefono.slice(-8);
  const desde = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const [{ data: fichas }, { data: sesiones }] = await Promise.all([
    supabase.from('patients').select('id, phone, active').ilike('phone', `%${ult8}%`).limit(10),
    supabase.from('bookings').select('id, patient_phone, status, paid_at').ilike('patient_phone', `%${ult8}%`).gte('session_date', desde).neq('status', 'cancelled').limit(20),
  ]);
  const fichaActiva = (fichas ?? []).some((f: { phone: string | null; active: boolean | null }) => f.active !== false && mismoTelefono(f.phone, conv.telefono));
  const sesion = (sesiones ?? []).some((b: { id: string; patient_phone: string | null; status: string; paid_at: string | null }) =>
    b.id !== conv.booking_id && mismoTelefono(b.patient_phone, conv.telefono) && (b.status === 'confirmed' || !!b.paid_at));
  return fichaActiva || sesion;
}

/** Un turno. true si había mensajes por responder. */
async function unTurno(id: string, llamar?: LlamarClaude): Promise<boolean> {
  const [{ data: c, error }, { data: msgs }, aj] = await Promise.all([
    supabase.from('asistente_conversaciones').select('*').eq('id', id).maybeSingle(),
    supabase.from('asistente_mensajes').select('id, direccion, tipo, texto, respondido, riesgo, creado_at').eq('conversacion_id', id).order('id', { ascending: true }).limit(500),
    leerAjustes(),
  ]);
  if (error || !c) return false;
  const conv = c as Conversacion;
  const todos = (msgs ?? []) as Mensaje[];
  const pendientes = todos.filter((m) => m.direccion === 'entrante' && !m.respondido);
  if (!pendientes.length) return false;
  const idsPendientes = pendientes.map((m) => m.id);

  // Mensajes que no se pudieron enviar por mucho rato: se deja de intentar y pasa a Vale.
  const masViejo = Date.parse(pendientes[0].creado_at);
  const yaEsViejo = Number.isFinite(masViejo) && Date.now() - masViejo > RENUNCIA_ENVIO_MS && conv.estado === 'activa' && aj.modo !== 'apagado';

  const nueva = !todos.some((m) => m.direccion === 'asistente');
  const { data: persona } = await supabase.from('seguimiento_personas').select('no_escribir, ultima_respuesta_vale_at').eq('telefono', conv.telefono).maybeSingle();
  const valeYaRespondio = !!persona?.ultima_respuesta_vale_at && Date.parse(persona.ultima_respuesta_vale_at) < Date.parse(conv.creado_at);
  const textos = pendientes.map((m) => m.texto ?? '');
  const d = decidir({
    modo: aj.modo, telefono: conv.telefono, telefonoPrueba: aj.telefonoPrueba, estado: conv.estado, nueva,
    textos: pendientes.map((m) => (m.riesgo ? 'suicidio' : m.texto ?? '')), // un mensaje de riesgo no guarda texto
    origen: conv.origen ?? { tipo: 'directo' }, pacienteActual: conv.estado === 'activa' || conv.estado === 'ignorada' ? await esPacienteActual(conv) : false,
    valeYaRespondio, noEscribir: !!persona?.no_escribir, responderSinAnuncio: aj.responderSinAnuncio,
    respuestasDia: conv.dia_respuestas === todayCL() ? conv.respuestas_dia : 0, respuestasTotal: conv.respuestas_total,
  });

  if (d.accion === 'nada') {
    if (d.motivo === 'tope_total' || d.motivo === 'tope_dia') {
      await cambiarEstado(conv, 'pausada', d.motivo === 'tope_total' ? 'Conversación muy larga: la sigue Vale' : 'Muchos mensajes hoy: la sigue Vale');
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
    if (d.responder) {
      await enviar(conv, textoRiesgo());
      await cambiarEstado(conv, 'riesgo', 'Palabras de riesgo: lo sigue Vale');
    } else {
      await supabase.from('asistente_conversaciones').update({ aviso_visto: false, motivo: 'Palabras de riesgo en un chat que sigues tú' }).eq('id', conv.id);
    }
    await marcarRespondidos(idsPendientes);
    await avisarVale(aj, conv, true, 'Mensaje con palabras de riesgo', d.responder
      ? 'Le respondí con contención breve y las líneas *4141, 131 y 1455. Escríbele tú lo antes posible.'
      : 'Es un chat que sigues tú (o de una paciente): el asistente no le escribió nada. Revísalo lo antes posible.');
    return true;
  }

  // d.accion === 'responder'
  if (yaEsViejo) {
    await cambiarEstado(conv, 'pausada', 'No se pudo responder a tiempo');
    await marcarRespondidos(idsPendientes);
    await avisarVale(aj, conv, false, 'Un chat quedó sin respuesta', 'El asistente no pudo responder en 30 minutos (WhatsApp o Claude no respondieron).');
    return true;
  }
  const soloAdjuntos = pendientes.every((m) => m.tipo !== 'text' && m.tipo !== 'button' && m.tipo !== 'interactive');
  if (soloAdjuntos) {
    if (await enviar(conv, TEXTO_NO_ENTIENDO_ADJUNTO)) await marcarRespondidos(idsPendientes);
    return true;
  }
  if (textos.some(esGroseria)) {
    const g = conv.groserias + 1;
    await supabase.from('asistente_conversaciones').update({ groserias: g }).eq('id', conv.id);
    if (g > MAX_GROSERIAS) {
      await cambiarEstado(conv, 'pausada', 'Insultos: el asistente dejó de responder');
      await marcarRespondidos(idsPendientes);
      return true;
    }
    if (await enviar(conv, TEXTO_GROSERIA)) await marcarRespondidos(idsPendientes);
    return true;
  }

  const nombre = primerNombreSeguro(conv.nombre);
  let bienvenidaEnviada = !nueva;
  if (nueva) {
    const sigue = textos.some(primerMensajeTraeAlgoMas);
    if (!(await enviar(conv, textoBienvenida(nombre, !sigue)))) return true; // se reintenta (cron)
    bienvenidaEnviada = true;
    if (!sigue) { await marcarRespondidos(idsPendientes); return true; }
  }

  const apiKey = secreto('ANTHROPIC_API_KEY');
  const llamador = llamar ?? (apiKey ? llamadorReal(apiKey) : null);
  if (!llamador) {
    await logError('asistente/claude', 'Falta ANTHROPIC_API_KEY: el asistente no puede responder');
    await enviar(conv, TEXTO_RESPALDO);
    await cambiarEstado(conv, 'pausada', 'Falta la clave de Claude');
    await marcarRespondidos(idsPendientes);
    return true;
  }

  const r = await turnoClaude({
    llamar: llamador, modelo: aj.modelo, historial: historialPara(todos), herramientas: herramientasPara(conv),
    contexto: contextoTurno({
      hoyTexto: `${fechaTexto(todayCL())}, ${String(nowCL().getHours()).padStart(2, '0')}:${String(nowCL().getMinutes()).padStart(2, '0')}`,
      nombreWhatsapp: conv.nombre, primerTurno: nueva, bienvenidaEnviada, opciones: conv.opciones, linkEnviado: conv.link_url,
    }),
  });
  await supabase.from('asistente_conversaciones').update({ costo_usd: Math.round((Number(conv.costo_usd ?? 0) + r.costoUsd) * 100_000) / 100_000 }).eq('id', conv.id);

  if (r.tipo === 'pasar') {
    await enviar(conv, TEXTO_PASO_A_VALE);
    await cambiarEstado(conv, 'pausada', `Pasó a Vale: ${NOMBRE_MOTIVO[r.motivo]}`);
    await marcarRespondidos(idsPendientes);
    await avisarVale(aj, conv, false, 'Un chat pasó a ti', `${NOMBRE_MOTIVO[r.motivo]}${r.nota ? `: ${r.nota}` : ''}.`);
    return true;
  }
  if (r.tipo === 'error') {
    await logError('asistente/claude', 'Claude no respondió un turno del asistente', { motivo: r.motivo });
    await enviar(conv, TEXTO_RESPALDO);
    await cambiarEstado(conv, 'pausada', `Error del asistente (${r.motivo})`);
    await marcarRespondidos(idsPendientes);
    await avisarVale(aj, conv, false, 'Un chat necesita que lo sigas tú', 'El asistente tuvo un error y le dije a la persona que le escribes tú.');
    return true;
  }
  // Las opciones pudieron cambiar en este turno (buscar_horas las guarda en conv.opciones).
  let texto = r.texto;
  if (r.linkReserva && !texto.includes(r.linkReserva)) texto = `${texto}\n\n${r.linkReserva}`;
  const control = controlarRespuesta(texto, { opciones: conv.opciones ?? [], linksPermitidos: r.linkReserva ? [r.linkReserva] : (conv.link_url ? [conv.link_url] : []) });
  if (!control.ok) {
    await logWarn('asistente/control', 'Una respuesta del asistente no pasó el control y no se envió', { motivo: control.motivo });
    await enviar(conv, TEXTO_RESPALDO);
    await cambiarEstado(conv, 'pausada', `Respuesta retenida por control (${control.motivo})`);
    await marcarRespondidos(idsPendientes);
    await avisarVale(aj, conv, false, 'Un chat necesita que lo sigas tú', 'La respuesta del asistente no pasó los controles y no se envió.');
    return true;
  }
  if (await enviar(conv, control.texto)) await marcarRespondidos(idsPendientes);
  return true;
}

const NOMBRE_MOTIVO: Record<MotivoPaso, string> = {
  no_se: 'Una pregunta que el asistente no sabe responder', queja: 'Una queja o un problema', paciente_actual: 'Una paciente con un tema personal',
  pide_hablar_con_valentina: 'Pide hablar contigo', tema_delicado: 'Un tema delicado', sin_horas: 'No hubo horas que le calzaran', otro: 'Otro motivo',
};

function primerNombreSeguro(n: string | null): string {
  const p = String(n ?? '').trim().split(/\s+/)[0] ?? '';
  if (!p || /[^\p{L}'-]/u.test(p) || p.length > 20) return '';
  return p.charAt(0).toLocaleUpperCase('es-CL') + p.slice(1).toLocaleLowerCase('es-CL');
}

// ── Herramientas reales ──────────────────────────────────────────────────────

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
      await supabase.from('asistente_conversaciones').update({ booking_id: r.bookingId, link_url: r.url }).eq('id', conv.id);
      await supabase.from('bookings').update({ origen: origenReserva(conv.origen, Date.now()) }).eq('id', r.bookingId).is('origen', null);
      await logInfo('asistente/reserva', `El asistente dejó retenida una hora (${op.texto}) con link de pago`, { bookingId: r.bookingId, conversacion: conv.id });
      const vence = new Date(r.venceIso);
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
