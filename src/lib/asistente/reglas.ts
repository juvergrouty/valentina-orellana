// Asistente de WhatsApp: reglas PURAS (sin base de datos ni red), probadas en reglas.test.ts.
// Todo lo que decide si el asistente habla o se calla está aquí, antes de llamar a Claude:
// riesgo, spam, groserías, quién es una consulta, topes, y el control de la respuesta final.
import type Anthropic from '@anthropic-ai/sdk';
import { detectarCodigo } from '../seguimientos/reglas';
import type { OpcionHora } from './textos';
import { DATOS, SITIO } from './textos';

/** Minúsculas, sin tildes ni signos repetidos: para buscar palabras sin depender de cómo escriben. */
export function normalizar(t: string | null | undefined): string {
  return String(t ?? '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}*@.:/\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Riesgo ───────────────────────────────────────────────────────────────────
// Falla hacia el lado seguro: un falso positivo solo hace que Vale responda ese chat ella.
// LA LISTA LA APRUEBA VALE ANTES DE ENCENDER (se le muestra en /admin/asistente, «Palabras de riesgo»).
const SUICIDIO: RegExp[] = [
  /suicid/,
  /\b(matarme|matarse|me quiero matar|quiero matarme|me voy a matar)\b/,
  /quitarme la vida|quitarse la vida|terminar con mi vida|acabar con mi vida|acabar con todo/,
  /no quiero (seguir )?(vivir|viviendo)|no puedo (seguir|mas)( asi)?$|ganas de morir(me)?$|ganas de morir(me)? (ya|de verdad|todos los dias)|quiero morir(me)?$|quiero morir(me)? (ya|de verdad)|prefiero (estar )?muert|mejor (estaria|estar) muert/,
  /no vale la pena vivir|no tiene sentido vivir|desaparecer para siempre|quiero desaparecer/,
  /hacerme dano|hacerme algo|me hago dano|autolesi|cortarme (los brazos|las munecas|las piernas)?$|cortarme (los brazos|las munecas|las piernas)|me corto (los brazos|las munecas|las piernas)|me estoy cortando/,
  /sobredosis|tomarme (todas )?las pastillas|me tome (todas )?las pastillas/,
  // Expresiones chilenas frecuentes (revisión panel-vale, 22 nov 2026).
  /no doy mas$|no aguanto mas$|no doy mas (ya|de verdad)|chat[oa] de vivir|\bme mato\b|tirarme (al|del|de un|de una|desde) (metro|edificio|puente|balcon|piso)/,
  /colgarme|ahorcarme|dormir y no despertar|no despertar mas|ser una carga|soy una carga|estarian mejor sin mi|me quiero ir de este mundo|carta de despedida|despedirme de todos/,
];
const VIOLENCIA: RegExp[] = [
  // Golpes o amenazas de un adulto (no "el sol me pega" ni "mi hijo me pega jugando").
  /\b(pareja|marido|esposo|esposa|pololo|polola|ex|novio|novia|papa|mama|padre|madre|padrastro|jefe|el|ella)( me| nos) (pega|pego|pegaba|golpea|golpeo|golpeaba|maltrata|maltrato)\b/,
  /\bme (golpea|golpeo|golpeaba|golpean|golpearon|pegaron|maltrata|maltrato|maltrataba)\b/,
  /me (quiere|va a|amenazo con|amenaza con) matar|me (amenaza|amenazan|amenazo|amenazaron) de muerte/,
  /violencia (intrafamiliar|de genero|domestica|fisica|sexual|en (la|mi) (pareja|casa))|\bvif\b/,
  /abus(o|aron|o de mi|ando) (sexual|de mi)|me violaron|me abusaron|violacion|me (violo|forzo|obligo a tener relaciones)\b/,
  /me (ahorca|ahorco|empuja|empujo|zamarrea|zamarreo)\b/,
  /estoy en peligro|tengo miedo de que me (mate|haga)/,
];

/** Exageraciones comunes que NO son riesgo: se quitan antes de buscar. */
const EXAGERACION = new RegExp([
  String.raw`\b(me muero|me mato|me quiero morir|quiero morirme|ganas de morir(me)?|muerta|muerto) (de|del|por) (la )?(risa|verguenza|ganas|sueno|calor|frio|hambre|cansancio|pena|nervios|susto|amor|envidia|lata)\b`,
  String.raw`\b(me mato|me estoy matando|matandome) (estudiando|trabajando|en el trabajo|con la pega|en la pega|corriendo|entrenando)\b`,
  String.raw`\b(no doy mas|no aguanto mas) (de|del|con|en)\b[^.?!]*`,
  String.raw`\bme voy a tirar a la (piscina|playa|cama)\b`,
].join('|'), 'g');

export type TipoRiesgo = 'suicidio' | 'violencia';

/** ¿Qué señal de riesgo trae el mensaje? null si ninguna. Si trae las dos, cuenta como suicidio (primero). */
export function tipoRiesgo(texto: string | null | undefined): TipoRiesgo | null {
  const t = normalizar(texto).replace(EXAGERACION, ' ');
  if (!t.trim()) return null;
  if (SUICIDIO.some((r) => r.test(t))) return 'suicidio';
  if (VIOLENCIA.some((r) => r.test(t))) return 'violencia';
  return null;
}
export const esRiesgo = (texto: string | null | undefined) => tipoRiesgo(texto) !== null;

/** Las frases que activan el protocolo, en palabras, para que Vale las apruebe (panel). */
export const FRASES_RIESGO_LEGIBLES = {
  suicidio: [
    'suicidio, suicidarme', 'matarme / me quiero matar / me voy a matar / me mato', 'quitarme la vida, terminar o acabar con mi vida, acabar con todo',
    'no quiero vivir / seguir viviendo', 'ganas de morir, quiero morirme (no «de la risa», «de vergüenza», etc.)', 'prefiero o mejor estaría muerta o muerto',
    'no vale la pena vivir, quiero desaparecer', 'hacerme daño, autolesión, cortarme (los brazos, las muñecas)', 'sobredosis, tomarme todas las pastillas',
    '«no doy más» o «no aguanto más» solos (no «no doy más con el trabajo»)', 'chata o chato de vivir', 'tirarme del metro, de un edificio o un puente',
    'colgarme, ahorcarme, dormir y no despertar', 'ser una carga, estarían mejor sin mí, irme de este mundo, carta de despedida',
    'No puedo más así (como mensaje completo)',
  ],
  violencia: [
    'mi pareja, marido, ex, papá, mamá o jefe me pega, golpea o maltrata', 'me golpeó, me pegaron, me maltrata',
    'me quiere matar, me amenaza de muerte', 'violencia intrafamiliar, de género, doméstica o sexual, VIF',
    'abuso sexual, me violaron, me abusaron, me forzó', 'me ahorca, me empuja, me zamarrea', 'estoy en peligro, tengo miedo de que me mate',
  ],
  ademas: 'Además, Claude pasa el chat a Valentina como riesgo si nota una señal indirecta, aunque no use estas palabras.',
};

// ── Spam y groserías ─────────────────────────────────────────────────────────
const SPAM = /\b(bitcoin|cripto|crypto|forex|inversion garantizada|gana dinero|ganar dinero|prestamo|credito rapido|trabaja desde casa|seo|posicionamiento web|marketing digital|seguidores|followers|casino|apuestas|sorteo|premio|loteria)\b/;
const ENLACE = /https?:\/\/|www\.|\.com\b|bit\.ly|t\.me\//;

/** Publicidad o estafa: no se responde ni se guarda como consulta (solo si NO viene de un anuncio). */
export function esSpam(texto: string | null | undefined): boolean {
  const t = normalizar(texto);
  if (!t) return false;
  return SPAM.test(t) && (ENLACE.test(t) || t.length > 60);
}

const GROSERIA = /\b(conchetumadre|conchetumare|conchesumadre|ctm|csm|culiao|culiado|hijo de puta|hija de puta|maricon|puta madre|andate a la chucha|chupala|estafadora|ladrona|sinverguenza)\b/;

/** Insulto fuerte. "Weón" solo no cuenta: en Chile se usa con cariño. */
export function esGroseria(texto: string | null | undefined): boolean {
  return GROSERIA.test(normalizar(texto));
}

// ── Origen (atribución por anuncio) ──────────────────────────────────────────
export type Referral = {
  source_url?: string; source_id?: string; source_type?: string; headline?: string; body?: string; ctwa_clid?: string;
};
export type OrigenContacto = {
  tipo: 'anuncio' | 'codigo' | 'mensaje_anuncio' | 'directo' | 'prueba';
  anuncio_id?: string; ctwa_clid?: string; titular?: string; url?: string; palabra_clave?: string; codigo?: string;
};

const recorte = (s: unknown, n: number) => {
  const v = String(s ?? '').replace(/[<>]/g, '').trim().slice(0, n);
  return v || undefined;
};

/**
 * Palabra clave del mensaje precargado de cada anuncio. Los anuncios de Vale dicen
 * "Hola Valentina, vi tu video del rechazo, quiero empezar terapia. ¿Cómo partimos?" (una palabra
 * distinta por anuncio). Devuelve "rechazo", "repetir", etc.
 */
export function palabraClaveAnuncio(texto: string | null | undefined): string | null {
  const t = normalizar(texto);
  const m = /vi (tu|el|su) (video|reel|anuncio|publicacion) (del|de la|de los|de las|de|sobre( el| la)?) ([a-z0-9]+(?: [a-z0-9]+)?)/.exec(t);
  if (!m) return null;
  const palabra = m[5].split(' ').filter((p) => !['quiero', 'y', 'me', 'hola', 'para'].includes(p))[0];
  return palabra ? palabra.slice(0, 40) : null;
}

/** De dónde llegó la persona: anuncio (referral de Meta), código del sitio, mensaje precargado o directo. */
export function leerOrigen(texto: string | null | undefined, referral: Referral | null | undefined): OrigenContacto {
  const palabra = palabraClaveAnuncio(texto) ?? undefined;
  if (referral && typeof referral === 'object' && (referral.source_id || referral.ctwa_clid || referral.source_url)) {
    return {
      tipo: 'anuncio',
      anuncio_id: recorte(referral.source_id, 60),
      ctwa_clid: recorte(referral.ctwa_clid, 200),
      titular: recorte(referral.headline, 120),
      url: recorte(referral.source_url, 300),
      palabra_clave: palabra,
    };
  }
  const codigo = detectarCodigo(texto);
  if (codigo) return { tipo: 'codigo', codigo, palabra_clave: palabra };
  if (palabra) return { tipo: 'mensaje_anuncio', palabra_clave: palabra };
  return { tipo: 'directo' };
}

/** Origen para bookings.origen (mismo formato que src/lib/origen.ts): el panel lo muestra como canal. */
export function origenReserva(o: OrigenContacto | null | undefined, ahoraMs: number) {
  const touch = {
    utm_source: 'whatsapp',
    utm_medium: o?.tipo === 'anuncio' ? 'anuncio' : (o?.tipo ?? 'directo'),
    ...(o?.palabra_clave ? { utm_campaign: o.palabra_clave } : {}),
    ...(o?.anuncio_id ? { utm_content: o.anuncio_id } : {}),
    landing_path: '/asistente-whatsapp',
    ts: ahoraMs,
  };
  const canal = o?.tipo === 'anuncio' || o?.tipo === 'mensaje_anuncio' ? 'WhatsApp (anuncio)' : 'WhatsApp';
  return { canal, first: touch, last: touch, asistente: true, ...(o?.ctwa_clid ? { ctwa_clid: o.ctwa_clid } : {}) };
}

// Palabras que indican que alguien busca terapia (solo se usan si Vale activa "responder sin anuncio").
// Sin "hora", "consulta" ni "online": "¿a qué hora llegas?" de un familiar no es una consulta.
const INTENCION = /\b((empezar|hacer|tomar|comenzar|iniciar|busco|buscando|quiero|necesito) (una )?terapia|terapia (de pareja|individual|online|psicologica)|(eres|busco|necesito) (una )?psicologa|agendar una (hora|sesion)|valor de la sesion|precio de la sesion|cuanto (cuesta|sale|vale) (la|una) sesion|reembolso (de|en) (la )?isapre)\b/;
export const tieneIntencion = (t: string | null | undefined) => INTENCION.test(normalizar(t));

// ── ¿Responde el asistente? ──────────────────────────────────────────────────
export type Modo = 'apagado' | 'prueba' | 'encendido';
export type EstadoConv = 'activa' | 'vale' | 'riesgo' | 'pausada' | 'ignorada';

export const TOPE_DIA = 15;    // respuestas automáticas por chat por día
export const TOPE_TOTAL = 40;  // respuestas automáticas por chat en total → pasa a Vale
export const MAX_GROSERIAS = 1; // a la segunda, se calla

export type Decision =
  | { accion: 'nada'; motivo: string }
  | { accion: 'ignorar'; motivo: string }          // marca la conversación como "ignorada"
  // responder = false: chat de una paciente o que sigue Vale → solo se le avisa a ella, sin mensaje automático.
  | { accion: 'riesgo'; responder: boolean; tipo: TipoRiesgo }
  | { accion: 'responder' };

/**
 * Decide, sin Claude, qué hacer con el mensaje nuevo de una conversación.
 * `pacienteActual`: el teléfono es de una paciente (ficha o sesión pagada en el último año).
 * `valeYaRespondio`: Vale ya le había escrito antes de que existiera esta conversación.
 */
export function decidir(p: {
  modo: Modo; telefono: string; telefonoPrueba: string; estado: EstadoConv; nueva: boolean;
  textos: string[]; origen: OrigenContacto; pacienteActual: boolean; valeYaRespondio: boolean; noEscribir: boolean;
  responderSinAnuncio: boolean; respuestasDia: number; respuestasTotal: number;
  /** Riesgo ya detectado al guardar (el texto de esos mensajes no se guarda). */
  riesgoMarcado?: TipoRiesgo | null;
}): Decision {
  if (p.modo === 'apagado') return { accion: 'nada', motivo: 'apagado' };
  const esPrueba = !!p.telefonoPrueba && p.telefono === p.telefonoPrueba;
  if (p.modo === 'prueba' && !esPrueba) return { accion: 'nada', motivo: 'modo_prueba' };
  // El riesgo se revisa SIEMPRE primero (aunque la conversación esté en manos de Vale: igual se le avisa).
  const tipo = p.riesgoMarcado ?? p.textos.map(tipoRiesgo).find((x) => x) ?? null;
  if (tipo) {
    // Solo se escribe la contención automática a una consulta que el asistente atiende (desde un anuncio
    // o el sitio). A familia, amigos, pacientes o chats de Vale no se les escribe nada: solo se le avisa a ella.
    // En un chat ya marcado con riesgo tampoco se escribe, pero se vuelve a avisar.
    const chatDeVale = p.estado !== 'activa' || p.pacienteActual || p.noEscribir || (p.nueva && p.valeYaRespondio)
      || (p.origen.tipo === 'directo' && !(p.responderSinAnuncio && !p.nueva));
    return { accion: 'riesgo', responder: esPrueba || !chatDeVale, tipo };
  }
  if (p.estado !== 'activa') {
    // Una conversación ignorada "sin anuncio" vuelve a evaluarse si ahora llega desde un anuncio.
    if (!(p.estado === 'ignorada' && p.origen.tipo !== 'directo')) return { accion: 'nada', motivo: `estado_${p.estado}` };
  }
  if (esPrueba) return { accion: 'responder' };
  if (p.noEscribir) return { accion: 'ignorar', motivo: 'no_escribir' };
  if (p.pacienteActual) return { accion: 'ignorar', motivo: 'paciente_actual' };
  if (p.nueva && p.valeYaRespondio) return { accion: 'ignorar', motivo: 'chat_de_vale' };
  if (p.origen.tipo === 'directo') {
    if (p.textos.some(esSpam)) return { accion: 'ignorar', motivo: 'spam' };
    if (!(p.responderSinAnuncio && p.textos.some(tieneIntencion))) return { accion: 'ignorar', motivo: 'sin_anuncio' };
  }
  if (p.respuestasTotal >= TOPE_TOTAL) return { accion: 'nada', motivo: 'tope_total' };
  if (p.respuestasDia >= TOPE_DIA) return { accion: 'nada', motivo: 'tope_dia' };
  return { accion: 'responder' };
}

// ── Primer mensaje: ¿basta la bienvenida o hay que seguir? ───────────────────
const SALUDOS = /^(hola+|buenas( tardes| noches| dias)?|buenos dias|que tal|holi|hello|hi)\b/;
/**
 * ¿El primer mensaje pide algo más que el saludo o el texto precargado del anuncio? (días, una
 * pregunta concreta). Si sí, después de la bienvenida responde Claude.
 */
export function primerMensajeTraeAlgoMas(texto: string | null | undefined): boolean {
  let t = normalizar(texto);
  t = t.replace(/vi (tu|el|su) (video|reel|anuncio|publicacion) [^,.?]*/g, ' ')
    .replace(/quiero (empezar|comenzar|iniciar|hacer|tomar) (una )?terapia/g, ' ')
    .replace(/como partimos|como empiezo|como comienzo|me (gustaria|interesa) (agendar|una hora|empezar)/g, ' ')
    // Mensajes precargados del sitio ("quiero agendar mi hora de terapia. ¿Me ayudas a coordinarla?") y su código.
    .replace(/quiero (agendar|reservar|pedir)( una| mi)?( hora| sesion)?( de terapia)?|me ayudas a coordinarla|\(?codigo [a-z]-[a-z0-9]{4}\)?/g, ' ')
    .replace(/\b(valentina|vale|gracias|por favor|porfa)\b/g, ' ')
    .replace(SALUDOS, ' ')
    .replace(/[,.?¿!:-]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').filter((w) => w.length > 1).length >= 3;
}

// ── Búsqueda de horas ────────────────────────────────────────────────────────
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function sumarDias(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const diaSemana = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export function fechaTexto(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${DIAS[diaSemana(iso)]} ${d} de ${MESES[m - 1]}`;
}
const aMin = (h: string) => { const [a, b] = h.slice(0, 5).split(':').map(Number); return a * 60 + b; };

/** Fechas a revisar: desde mañana (u hoy) hasta `dias` días, solo los días de la semana pedidos. */
export function fechasCandidatas(hoy: string, p: { diasSemana: number[]; desde?: string | null; hasta?: string | null; dias?: number }): string[] {
  const n = Math.min(Math.max(p.dias ?? DATOS.diasBusqueda, 1), 45);
  const inicio = p.desde && p.desde > hoy ? p.desde : hoy;
  const out: string[] = [];
  for (let i = 0; i <= n; i++) {
    const f = sumarDias(hoy, i);
    if (f < inicio) continue;
    if (p.hasta && f > p.hasta) break;
    if (p.diasSemana.length && !p.diasSemana.includes(diaSemana(f))) continue;
    out.push(f);
  }
  return out;
}

export function horaEnFranja(hora: string, desde: string | null | undefined, hasta: string | null | undefined): boolean {
  const m = aMin(hora);
  if (desde && m < aMin(desde)) return false;
  if (hasta && m > aMin(hasta)) return false;
  return true;
}

export type Candidata = { fecha: string; hora: string; modalidad: 'presencial' | 'online' };

/** Hasta 3 horas, repartidas en días distintos primero (más fácil que alguna calce), en orden. */
export function elegirOpciones(c: Candidata[], tipo: 'individual' | 'pareja', max = 3): OpcionHora[] {
  const orden = [...c].sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  const elegidas: Candidata[] = [];
  const dias = new Set<string>();
  for (const x of orden) { if (elegidas.length >= max) break; if (!dias.has(x.fecha)) { elegidas.push(x); dias.add(x.fecha); } }
  for (const x of orden) { if (elegidas.length >= max) break; if (!elegidas.includes(x)) elegidas.push(x); }
  elegidas.sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  return elegidas.map((x, i) => ({ n: i + 1, ...x, tipo, texto: `${fechaTexto(x.fecha)} a las ${x.hora} (${x.modalidad})` }));
}

// ── Control de la respuesta de Claude antes de enviarla ──────────────────────
const MAX_LARGO = 900;
// Páginas del sitio que el asistente puede enlazar (cualquier otra ruta se considera inventada).
const PAGINAS_SITIO = [/^\/agenda(\?grupo=(individual|pareja))?$/, /^\/precios$/, /^\/condiciones(#asistente-whatsapp|#privacidad)?$/, /^\/terapia-online$/, /^\/terapia-de-pareja-las-condes$/, /^\/terapia-individual-adultos$/, /^\/sobre-mi$/, /^\/?$/];
const FRASES_PROHIBIDAS = [
  /te (propongo|ofrezco) dos horarios/, /\bte (la )?reservo\b/, /\bes una inversion\b/,
  /\btu diagnostico\b|\bte diagnostic|\b(podrias|puedes|parece que) (tener|tienes|sufrir|sufres) (ansiedad|depresion|un trastorno|estres|trauma)/,
  /\bte (va|vas) a (ayudar|sanar|curar|mejorar|hacer bien)/, /\bvas a estar mejor/, /\ben pocas sesiones\b/,
  /\bgarantiz/, /\bquedan pocas\b/, /\baprovecha\b/, /\bultimos cupos\b/,
  /\bte (recomiendo|sugiero) que (hagas|practiques|intentes|pruebes|respires)/, /\bdeberias (intentar|probar|hacer|hablar)/, /\brespira (profundo|hondo)/,
  /\bes normal que sientas/, /\btrastorno\b/, /\bmedicamento/,
  /\b(min|hrs|aprox)\b/,
];

export type Control = { ok: true; texto: string } | { ok: false; motivo: string };

/**
 * Revisa la respuesta del modelo: largo, enlaces permitidos, montos conocidos, horas ofrecidas de
 * verdad y frases prohibidas. Si no pasa, no se envía (se pasa el chat a Vale con un texto fijo).
 */
export function controlarRespuesta(texto: string, p: { opciones: OpcionHora[]; linksPermitidos: string[]; vence?: { fecha: string; hora: string } | null; fechasDichas?: string[] }): Control {
  let t = String(texto ?? '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/gm, '').replace(/[ \t]+\n/g, '\n').trim();
  if (!t) return { ok: false, motivo: 'vacia' };
  if (t.length > MAX_LARGO) return { ok: false, motivo: 'muy_larga' };
  const n = normalizar(t);
  for (const r of FRASES_PROHIBIDAS) if (r.test(n)) return { ok: false, motivo: `frase_prohibida:${r.source.slice(0, 30)}` };
  // Enlaces: solo páginas conocidas del sitio o el link de pago que devolvió reservar_hora.
  const enlaces = (t.match(/(https?:\/\/|www\.)[^\s)]+/g) ?? []).map((e) => e.replace(/[.,;:!?]+$/, ''));
  for (const e of enlaces) {
    const ruta = e.replace(/^https?:\/\//, '').replace(/^(www\.)?valentinaorellana\.cl/, '');
    const conocida = /^(www\.)?valentinaorellana\.cl/.test(e.replace(/^https?:\/\//, '')) && PAGINAS_SITIO.some((r) => r.test(ruta));
    if (!conocida && !p.linksPermitidos.includes(e)) return { ok: false, motivo: 'enlace_desconocido' };
  }
  // Montos: "$65.000", "65.000", "65 mil" o "$50000" tienen que ser los precios reales.
  const permitidos = new Set<number>([DATOS.precioIndividual, DATOS.precioPareja]);
  const montos = [
    ...(t.match(/\$\s?\d{1,3}(?:\.\d{3})+|\$\s?\d{4,}|\b\d{1,3}(?:\.\d{3})+\b/g) ?? []).map((m) => Number(m.replace(/\D/g, ''))),
    ...(n.match(/\b\d{1,3} mil\b/g) ?? []).map((m) => Number(m.replace(/\D/g, '')) * 1000),
  ];
  for (const m of montos) if (!permitidos.has(m)) return { ok: false, motivo: 'monto_desconocido' };
  // Horas: "18:00", "18.00" o "a las 6 (de la tarde)" tienen que ser de las ofrecidas por buscar_horas.
  const ofrecidas = new Set([...p.opciones.map((o) => o.hora), ...(p.vence ? [p.vence.hora] : [])]);
  const horas = (t.match(/\b([01]?\d|2[0-3])[:.][0-5]\d\b/g) ?? []).map((h) => h.replace('.', ':').padStart(5, '0'))
    .filter((h) => !/^\d{2}:\d{3}/.test(h));
  for (const h of horas) if (!ofrecidas.has(h)) return { ok: false, motivo: 'hora_no_ofrecida' };
  const horasSueltas = [...n.matchAll(/\ba las (\d{1,2})(?!\s*horas de anticipacion)(?![:.\d])( de la (manana|tarde|noche))?/g)];
  for (const m of horasSueltas) {
    const h = Number(m[1]);
    const enPunto = (m[3] === 'manana' ? [h] : m[3] ? [h + 12] : [h, h + 12]).map((x) => String(x).padStart(2, '0'));
    if (![...ofrecidas].some((o) => enPunto.includes(o.slice(0, 2)))) return { ok: false, motivo: 'hora_no_ofrecida' };
  }
  // Fechas: "26 de noviembre" tiene que ser una de las fechas ofrecidas.
  const fechasOfrecidas = new Set([...p.opciones.map((o) => o.fecha), ...(p.vence ? [p.vence.fecha] : [])].map((f) => { const [, mm, dd] = f.split('-').map(Number); return `${dd} de ${MESES[mm - 1]}`; }));
  for (const m of n.matchAll(/\b(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/g)) {
    // También vale repetir una fecha que dijo la persona ("busqué el 3 de diciembre y no hay").
    const f = `${Number(m[1])} de ${m[2]}`;
    if (!fechasOfrecidas.has(f) && !(p.fechasDichas ?? []).includes(f)) return { ok: false, motivo: 'fecha_no_ofrecida' };
  }
  t = t.replace(/;/g, ',');
  // Mayúscula inicial de cada párrafo (regla de Vale).
  t = t.split('\n').map((l) => l.replace(/^(\s*[¿¡"]?)(\p{Ll})/u, (_m, a: string, b: string) => a + b.toLocaleUpperCase('es-CL'))).join('\n');
  return { ok: true, texto: t };
}

// ── Retención ────────────────────────────────────────────────────────────────
export function diasRetencion(v: string | null | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 && n <= 7 ? Math.floor(n) : 7; // la política de privacidad dice máximo 7 días
}

export function modoValido(v: string | null | undefined): Modo {
  return v === 'prueba' || v === 'encendido' ? v : 'apagado';
}

export const MODELOS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
export type Modelo = typeof MODELOS[number];
/** 'sin_ia': respuestas fijas (sin Claude), para encender primero si algo de la IA no está listo.
 *  'horas' (5 dic 2026): solo el primer mensaje, con 3 horas reales en una lista; lo demás lo sigue Vale (horasLista.ts). */
export type Motor = Modelo | 'sin_ia' | 'horas';
// Sin elegir (o valor raro): «horas», lo que Vale aprobó el 5 dic 2026. Claude solo si se elige a propósito.
export const motorValido = (v: string | null | undefined): Motor => v === 'sin_ia' || v === 'horas' ? v : (MODELOS as readonly string[]).includes(String(v)) ? v as Modelo : 'horas';
export const modeloValido = (v: string | null | undefined): Modelo => (MODELOS as readonly string[]).includes(String(v)) ? v as Modelo : 'claude-opus-5-5';

// ── Historial para Claude ────────────────────────────────────────────────────
const HISTORIAL_MAX = 30; // mensajes de la conversación que ve Claude

/** Historial para Claude: solo los mensajes con texto, empezando por uno de la persona. */
export function historialPara(todos: { direccion: string; tipo: string; texto: string | null; riesgo?: boolean }[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (const m of todos.slice(-HISTORIAL_MAX)) {
    if (m.direccion === 'vale') continue;
    const texto = m.texto ?? (m.direccion === 'entrante' && !['text', 'button', 'interactive'].includes(m.tipo) ? `[La persona mandó un ${m.tipo === 'audio' ? 'audio' : 'archivo'}]` : null);
    if (!texto) continue;
    const role = m.direccion === 'entrante' ? 'user' : 'assistant';
    const ultimo = out[out.length - 1];
    if (ultimo && ultimo.role === role) ultimo.content = `${ultimo.content as string}\n${texto}`;
    else out.push({ role, content: texto });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}



/** Fechas "D de mes" que escribió la persona (para no bloquear a Claude cuando las repite). */
export function fechasEnTexto(textos: (string | null)[]): string[] {
  const out = new Set<string>();
  for (const t of textos) for (const m of normalizar(t).matchAll(/\b(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/g)) out.add(`${Number(m[1])} de ${m[2]}`);
  return [...out];
}

// ── Modo sin IA (respuestas fijas) ───────────────────────────────────────────
// Para encender primero si algo de la IA (contrato, prompt, costos) no está listo. Responde las
// preguntas frecuentes con textos fijos; cualquier otra cosa, con el link de la agenda, y le pasa el chat a Vale.
export function respuestaSinIA(texto: string | null | undefined): { texto: string; pasarAVale: boolean } {
  const t = normalizar(texto);
  const r = (x: string) => ({ texto: x, pasarAVale: false });
  if (/isapre|reembolso|boleta|fonasa|bono/.test(t)) return r('Por cada sesión te entrego boleta de honorarios para que pidas el reembolso en tu Isapre o seguro complementario. Cuánto te devuelven depende de tu plan. No tengo convenio con Fonasa.');
  if (/donde|direccion|ubicad|queda|estacionamiento|llegar/.test(t)) return r(`Atiendo presencial en ${DATOS.direccion}. ${DATOS.estacionamiento} También atiendo online en todo Chile.`);
  if (/cancel|reagend|cambiar la hora|no puedo ir/.test(t)) return r(`Si me avisas con al menos ${DATOS.avisoReagendar} horas, la cambiamos sin costo. Con menos aviso, la sesión cuenta como realizada.`);
  if (/transferencia|pago|pagar|tarjeta|webpay|mach/.test(t)) return r('Puedes pagar con Webpay (tarjeta de crédito o débito), MACH o transferencia, desde el link de pago de tu hora.');
  if (/primera sesion|como es|como funciona|nunca he ido/.test(t)) return r(`La sesión dura ${DATOS.duracionMin} minutos. En la primera me cuentas qué te trae y qué te gustaría que cambiara, y definimos juntos un plan claro de terapia.`);
  if (/online|videollamada|zoom|meet/.test(t)) return r('Sí, atiendo online por videollamada a personas en todo Chile. El link te llega con la confirmación de tu hora.');
  if (/precio|valor|cuanto|cuesta|sale/.test(t)) return r(`La sesión individual cuesta ${clpTexto(DATOS.precioIndividual)} y la de pareja ${clpTexto(DATOS.precioPareja)}, de ${DATOS.duracionMin} minutos, con boleta para tu Isapre.`);
  return { texto: `Cuéntame qué días y horarios te acomodan y te escribo yo. Si prefieres reservar directamente, aquí están mis horas disponibles: ${SITIO}/agenda`, pasarAVale: true };
}
const clpTexto = (n: number) => '$' + Math.round(n).toLocaleString('es-CL').replace(/,/g, '.');
