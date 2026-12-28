// Qué se le puede mandar por WhatsApp a la paciente de una sesión, y por qué lo que falta aún no se puede
// (28 dic 2026, botón «WhatsApp» de la sesión). El mensaje lo une whatsappMensaje.ts; lo envía Valentina.
import { supabase } from './supabase';
import { recordatorioWaHecho, MARCA_BOLETA_WA_ENVIADA, MARCA_RECORDATORIO_WA_HECHO } from './sinCorreo';
import { agregarLineaNotas, folioVigente } from './apigateway';
import { urlBoleta } from './avisosSinCorreo';
import { SITIO, datosPasos } from './horaLink';
import { MARCA_PASOS_WA_HECHO, clp, enlaceWhatsapp, esHoraLink, primerNombre, tieneMarca, venceTexto } from './horaLinkUtil';
import { AVISO_REAGENDAR, fechaSesionLarga } from './cobrosProximos';
import { esPagoEnConsulta } from './pagoEnConsulta';
import { esCobrable, tomarCobroReservaWeb } from './debt';
import { meetDeNotas, normalizarMeet } from './enlaceSesion';
import { consentUrl, getOrCreatePendingConsent, vigente, type ConsentRow } from './consent';
import { hoursUntilSessionCL, todayCL } from './dateUtils';
import { ORDEN_WA, type ClaveWa, type OpcionWa } from './whatsappMensaje';

const leerReserva = async (id: string) => (await supabase.from('bookings').select('*').eq('id', id).maybeSingle()).data;
async function fichaDe(email: string | null | undefined): Promise<{ id: string; rut: string | null; sin_rut?: boolean | null } | null> {
  const e = String(email ?? '').trim().toLowerCase();
  return e ? (await supabase.from('patients').select('*').eq('email', e).maybeSingle()).data : null;
}

export async function opcionesWhatsapp(id: string): Promise<{ nombre: string; paciente: string; waBase: string | null; opciones: OpcionWa[] } | null> {
  const b = await leerReserva(id);
  if (!b) return null;
  const [ficha, datos] = await Promise.all([fichaDe(b.patient_email), datosPasos()]);
  const hora = String(b.session_time ?? '').slice(0, 5);
  const conFecha = b.session_date !== '2099-12-31';
  const anulada = ['cancelled', 'expired'].includes(b.status);
  const faltan = conFecha ? hoursUntilSessionCL(b.session_date, hora) : 0;
  const futura = conFecha && !anulada && faltan > 0;
  const dia = conFecha ? `${fechaSesionLarga(b.session_date)} a las ${hora}` : '';
  const online = String(b.session_type).includes('online');
  const meet = normalizarMeet(meetDeNotas(b.notes));
  const donde = online
    ? (meet ? `Es online; entra a este link a las ${hora}: ${meet}` : 'Es online: te mando el link antes de empezar.')
    : (datos.direccion ? `Te espero en ${datos.direccion.replace(/\.+$/, '')}.` : 'Es presencial, en mi consulta.');

  const recordatorio: OpcionWa = { clave: 'recordatorio', etiqueta: 'Recordatorio' };
  if (futura) {
    const hoy = todayCL();
    const m = new Date(`${hoy}T12:00:00Z`); m.setUTCDate(m.getUTCDate() + 1);
    const cerca = b.session_date === hoy ? 'hoy' : b.session_date === m.toISOString().slice(0, 10) ? 'mañana' : '';
    recordatorio.texto = `Te recuerdo tu sesión ${cerca ? `de ${cerca}, ${fechaSesionLarga(b.session_date)},` : `del ${fechaSesionLarga(b.session_date)}`} a las ${hora}. ${donde}`;
  } else recordatorio.motivo = anulada ? 'La sesión está anulada' : conFecha ? 'La sesión ya pasó' : 'No tiene fecha de sesión';

  const pago: OpcionWa = { clave: 'pago', etiqueta: 'Link de pago' };
  if (b.paid_at) pago.motivo = 'Ya está pagada';
  else if (anulada) pago.motivo = 'La sesión está anulada';
  else if (b.debt_voided) pago.motivo = 'Su cobro está anulado';
  else if (!((b.amount ?? 0) > 0)) pago.motivo = 'Es una sesión sin costo';
  else if (esPagoEnConsulta(b)) pago.motivo = 'Paga en consulta. Para mandarle el link, usa «Cambiar a link de pago» en la sesión';
  else if (!esCobrable(b)) pago.motivo = b.created_by_admin ? 'Flow ya informó un pago: revísalo antes de cobrar' : 'La reserva web pasó 30 minutos sin pagar: agéndala de nuevo';
  else if (esHoraLink(b.notes) && b.link_token) {
    const guardada = b.link_vence_at && Date.parse(b.link_vence_at) > Date.now() ? `\nTe guardo la hora hasta el ${venceTexto(b.link_vence_at)}.` : '';
    const url = `${SITIO}/hora/${b.link_token}`;
    pago.texto = `Para confirmar tu hora del ${dia}, puedes pagarla aquí (${clp(b.amount)}, con tarjeta o transferencia): ${url}${guardada}`;
    pago.conRecordatorio = `Para confirmarla, puedes pagarla aquí (${clp(b.amount)}, con tarjeta o transferencia): ${url}${guardada}`;
  } else if (ficha) {
    const inicio = `Puedes pagar aquí, con tarjeta o transferencia: ${SITIO}/pagar/${ficha.id}`;
    const plazo = (sesion: string) => (!futura ? '' : `\nEl pago debe quedar confirmado ${faltan < 24 ? 'antes' : 'a más tardar 24 horas antes'} de ${sesion}. ${AVISO_REAGENDAR}`);
    pago.texto = inicio + plazo(`tu sesión del ${dia}`);
    pago.conRecordatorio = inicio + plazo('la sesión');
  } else pago.motivo = 'Todavía no tiene ficha';

  const pasos: OpcionWa = { clave: 'pasos', etiqueta: 'Pasos a seguir' };
  if (datos.pasosUrl) {
    const corto = `Aquí está cómo son las sesiones y qué hacer si necesitas reagendar: ${datos.pasosUrl}`;
    pasos.conRecordatorio = corto;
    pasos.texto = futura && b.status === 'confirmed' ? `Tu hora del ${dia} está confirmada. ${donde}\n${corto}` : corto;
  } else pasos.motivo = 'No se pudo armar el link. Intenta de nuevo';

  const consentimiento: OpcionWa = { clave: 'consentimiento', etiqueta: 'Consentimiento' };
  if (!ficha) consentimiento.motivo = 'Todavía no tiene ficha';
  else {
    const { data: filas, error } = await supabase.from('consents').select('*').eq('patient_id', ficha.id);
    if (error) consentimiento.motivo = 'No se pudo revisar. Intenta de nuevo';
    else if (vigente((filas ?? []) as ConsentRow[])) consentimiento.motivo = 'Ya está firmado';
    else {
      try {
        const c = await getOrCreatePendingConsent(ficha.id);
        consentimiento.texto = `Este es el consentimiento informado para el tratamiento de tus datos en la terapia. Son 2 minutos: lo lees, marcas lo que autorizas y firmas: ${consentUrl(SITIO, c.token)}`;
      } catch { consentimiento.motivo = 'No se pudo preparar. Intenta de nuevo'; }
    }
  }

  const boleta: OpcionWa = { clave: 'boleta', etiqueta: 'Boleta' };
  const folio = folioVigente(b.notes)?.folio;
  if (folio) {
    const url = urlBoleta(b.id, folio);
    const sirve = 'Te sirve para pedir el reembolso en tu Isapre o seguro.';
    boleta.folio = folio;
    boleta.texto = `Te mando en PDF tu boleta de honorarios N° ${folio}. ${sirve}`;
    if (url) boleta.conLink = `Aquí está tu boleta de honorarios N° ${folio}: ${url}\n${sirve}`;
  } else if (!b.paid_at) boleta.motivo = 'Se emite cuando la sesión esté pagada';
  else if (!((b.amount ?? 0) > 0)) boleta.motivo = 'Es una sesión sin costo';
  else if (/BoletaProgramada/.test(b.notes ?? '') && futura) boleta.motivo = 'Se emite sola el día de la sesión';
  else if (!String(ficha?.rut || b.patient_rut || '').trim() && !ficha?.sin_rut) boleta.motivo = 'Falta su RUT para emitirla';
  else boleta.motivo = 'Todavía no está emitida: usa «Emitir boleta» en la sesión';

  const base = enlaceWhatsapp(b.patient_phone, '').split('?')[0];
  return {
    nombre: primerNombre(b.patient_name), paciente: b.patient_name,
    waBase: base === 'https://wa.me/' ? null : base,
    opciones: [recordatorio, pago, pasos, consentimiento, boleta],
  };
}

/** Valentina abrió WhatsApp con esto (o compartió el PDF): queda anotado y se van los avisos que correspondan. */
export async function anotarEnviadoWhatsapp(id: string, claves: string[]): Promise<boolean> {
  const b = await leerReserva(id);
  if (!b) return false;
  const van = ORDEN_WA.filter((c: ClaveWa) => claves.includes(c));
  const ahora = new Date().toISOString();
  const futura = b.session_date !== '2099-12-31' && hoursUntilSessionCL(b.session_date, String(b.session_time ?? '').slice(0, 5)) > 0;
  let ok = true;
  // De a una: todas escriben en las notas de la misma sesión.
  if (van.includes('pago') && b.status === 'pending_payment' && !b.paid_at) await tomarCobroReservaWeb(id);
  if (van.includes('recordatorio') && futura && !recordatorioWaHecho(b.notes, b.session_date)) ok = await agregarLineaNotas(id, `${MARCA_RECORDATORIO_WA_HECHO} ${b.session_date}`) && ok;
  if (van.includes('pasos')) {
    if (b.status === 'confirmed' && !tieneMarca(b.notes, MARCA_PASOS_WA_HECHO)) ok = await agregarLineaNotas(id, `${MARCA_PASOS_WA_HECHO} ${ahora}`) && ok;
    if (b.patient_email) await supabase.from('patients').update({ steps_sent_at: ahora }).eq('email', String(b.patient_email).toLowerCase());
  }
  if (van.includes('consentimiento')) {
    const ficha = await fichaDe(b.patient_email);
    if (ficha) {
      const c = await getOrCreatePendingConsent(ficha.id);
      await supabase.from('consents').update({ sent_at: ahora, sent_via: 'whatsapp' }).eq('id', c.id).is('signed_at', null);
    }
  }
  const folio = folioVigente(b.notes)?.folio;
  if (van.includes('boleta') && folio) ok = await agregarLineaNotas(id, `${MARCA_BOLETA_WA_ENVIADA} ${ahora} ${folio}`) && ok;
  return ok;
}
