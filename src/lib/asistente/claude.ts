// Asistente de WhatsApp: un turno de conversación con Claude y sus tres herramientas.
// El cliente y las herramientas se inyectan (pruebas con un Claude falso en conversaciones.test.ts).
//
// Modelo (skill claude-api, 22 nov 2026): claude-opus-5-5 por defecto, esfuerzo 'low' (chat corto,
// el razonamiento largo no mejora nada aquí), pensamiento adaptativo (en Opus 5.5 no se apaga).
// Configurable en /admin/asistente (Sonnet 5.5 o Haiku 5.5 si Vale prefiere bajar el costo).
// Caché: herramientas + prompt del sistema son idénticos para todos los chats → caché de 1 hora.
// Lo variable (fecha, nombre, horas ofrecidas) va en un mensaje de sistema al final del turno.
// Privacidad: no se envía metadata ni ids; solo el texto de la conversación.
import Anthropic from '@anthropic-ai/sdk';
import type { OpcionHora } from './textos';
import { promptSistema } from './textos';
import type { Modelo } from './reglas';

export type LlamarClaude = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => Promise<Anthropic.Beta.BetaMessage>;

export type EntradaBuscar = {
  tipo: 'individual' | 'pareja'; modalidad: 'presencial' | 'online' | 'cualquiera';
  dias_semana: number[]; hora_desde: string | null; hora_hasta: string | null; fecha_desde: string | null; fecha_hasta: string | null;
};
export type EntradaReservar = { opcion: number; nombre_completo: string; correo: string | null };
export type MotivoPaso = 'riesgo' | 'no_se' | 'queja' | 'paciente_actual' | 'pide_hablar_con_valentina' | 'tema_delicado' | 'sin_horas' | 'descuento' | 'otro';
export type EntradaPasar = { motivo: MotivoPaso; nota: string };

export interface Herramientas {
  buscarHoras(e: EntradaBuscar): Promise<{ opciones: OpcionHora[] } | { error: string }>;
  reservarHora(e: EntradaReservar): Promise<{ ok: true; url: string; venceTexto: string; resumen: string } | { ok: false; error: string }>;
  /** La persona contó detalles de salud: lo que escribió en este turno no queda guardado (Ley 21.719). */
  noGuardarDetalleDeSalud(): Promise<void>;
}

export type ResultadoTurno =
  | { tipo: 'texto'; texto: string; costoUsd: number; linkReserva: string | null }
  | { tipo: 'pasar'; motivo: MotivoPaso; nota: string; costoUsd: number; linkReserva: string | null }
  | { tipo: 'error'; motivo: string; costoUsd: number; linkReserva?: string | null };

// USD por millón de tokens (skill claude-api, tabla del 6 oct 2026). Escritura de caché de 1 h = 2× entrada.
const TARIFA: Record<Modelo, { e: number; s: number; cl: number }> = {
  'claude-opus-5-5': { e: 4, s: 20, cl: 0.2 },
  'claude-sonnet-5-5': { e: 2, s: 10, cl: 0.2 },
  'claude-haiku-5-5': { e: 0.1, s: 0.5, cl: 0.01 },
};
export function costoUsd(modelo: Modelo, u: Partial<Anthropic.Beta.BetaUsage> | null | undefined): number {
  const t = TARIFA[modelo];
  const usd = ((u?.input_tokens ?? 0) * t.e + (u?.output_tokens ?? 0) * t.s
    + (u?.cache_creation_input_tokens ?? 0) * t.e * 2 + (u?.cache_read_input_tokens ?? 0) * t.cl) / 1_000_000;
  return Math.round(usd * 100_000) / 100_000;
}

const HERRAMIENTAS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'buscar_horas',
    description: 'Busca horas libres reales en la agenda de Valentina para los días y horarios que le acomodan a la persona. Úsala solo cuando ya sabes qué días u horarios le acomodan. Devuelve como mucho 3 opciones numeradas; ofrécelas tal cual.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['tipo', 'modalidad', 'dias_semana', 'hora_desde', 'hora_hasta', 'fecha_desde', 'fecha_hasta'],
      properties: {
        tipo: { type: 'string', enum: ['individual', 'pareja'], description: 'Terapia individual o de pareja.' },
        modalidad: { type: 'string', enum: ['presencial', 'online', 'cualquiera'], description: 'cualquiera si le da lo mismo.' },
        dias_semana: { type: 'array', items: { type: 'integer', enum: [0, 1, 2, 3, 4, 5, 6] }, description: 'Días de la semana que le acomodan: 0 domingo, 1 lunes … 6 sábado. Vacío si cualquier día.' },
        hora_desde: { type: ['string', 'null'], description: 'Hora más temprana que le acomoda, HH:MM (ej. "18:00" si dice "después de las 6 de la tarde"). null si no dijo.' },
        hora_hasta: { type: ['string', 'null'], description: 'Hora más tarde a la que puede empezar, HH:MM. null si no dijo.' },
        fecha_desde: { type: ['string', 'null'], description: 'Desde qué fecha, YYYY-MM-DD (ej. "la próxima semana"). null si desde ya.' },
        fecha_hasta: { type: ['string', 'null'], description: 'Hasta qué fecha, YYYY-MM-DD. null si no dijo.' },
      },
    },
  },
  {
    name: 'reservar_hora',
    description: 'Deja retenida una de las horas ofrecidas por buscar_horas y devuelve el link de pago de esa hora. Úsala solo cuando la persona eligió una opción y te dio su nombre y apellido.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['opcion', 'nombre_completo', 'correo'],
      properties: {
        opcion: { type: 'integer', description: 'Número de la opción que eligió (1, 2 o 3).' },
        nombre_completo: { type: 'string', description: 'Nombre y apellido tal como los escribió la persona.' },
        correo: { type: ['string', 'null'], description: 'Correo, solo si la persona lo dio. Si no, null.' },
      },
    },
  },
  {
    name: 'no_guardar_detalle_de_salud',
    description: 'Úsala cuando la persona cuente síntomas, diagnósticos o detalles de salud o de lo que le pasa: su mensaje no queda guardado. Después igual respondes con tu texto.',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: [], properties: {} },
  },
  {
    name: 'pasar_a_valentina',
    description: 'Le pasa la conversación a Valentina y el asistente deja de responder en este chat. Úsala ante una señal de riesgo (motivo riesgo, siempre primero), algo que no sabes, una queja, alguien que ya es paciente con un tema personal, alguien que pide hablar con ella, un pedido de descuento o un tema delicado. No escribas texto junto con esta herramienta.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['motivo', 'nota'],
      properties: {
        motivo: { type: 'string', enum: ['riesgo', 'no_se', 'queja', 'paciente_actual', 'pide_hablar_con_valentina', 'tema_delicado', 'sin_horas', 'descuento', 'otro'] },
        nota: { type: 'string', description: 'Una frase para Valentina sobre qué necesita la persona, SIN detalles personales ni de salud (ej. "Pregunta si atiende adolescentes").' },
      },
    },
  },
];

const MAX_RONDAS = 5;

function textoFinal(m: Anthropic.Beta.BetaMessage): string {
  return m.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
}

/** Parámetros fijos de cada llamada (exportado para probar que el prefijo de caché es estable). */
export function parametrosBase(modelo: Modelo): Omit<Anthropic.Beta.MessageCreateParamsNonStreaming, 'messages'> {
  const conRespaldo = modelo !== 'claude-haiku-5-5'; // Haiku no tiene respaldo del lado del servidor
  return {
    model: modelo,
    max_tokens: 4000,
    output_config: { effort: 'low' },
    system: [{ type: 'text', text: promptSistema(), cache_control: { type: 'ephemeral', ttl: '1h' } }],
    tools: HERRAMIENTAS,
    ...(conRespaldo ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  };
}

/**
 * Un turno: historial (user/assistant alternados, termina en user) + contexto del turno.
 * Ejecuta las herramientas que pida Claude hasta tener el texto final, o hasta que pase el chat a Vale.
 */
export async function turnoClaude(p: {
  llamar: LlamarClaude; modelo: Modelo; historial: Anthropic.Beta.BetaMessageParam[]; contexto: string; herramientas: Herramientas;
}): Promise<ResultadoTurno> {
  const base = parametrosBase(p.modelo);
  if (!p.historial.length || p.historial[p.historial.length - 1].role !== 'user') return { tipo: 'error', motivo: 'sin_historial', costoUsd: 0 };
  const mensajes: Anthropic.Beta.BetaMessageParam[] = [...p.historial, { role: 'system', content: p.contexto }];
  let costo = 0;
  let linkReserva: string | null = null;
  for (let ronda = 0; ronda < MAX_RONDAS; ronda++) {
    let r: Anthropic.Beta.BetaMessage;
    try {
      r = await p.llamar({ ...base, messages: mensajes });
    } catch (e) {
      const motivo = e instanceof Anthropic.RateLimitError ? 'limite_api'
        : e instanceof Anthropic.APIError ? `api_${e.status ?? 'error'}` : 'conexion';
      return { tipo: 'error', motivo, costoUsd: costo, linkReserva };
    }
    costo += costoUsd(p.modelo, r.usage);
    if (r.stop_reason === 'refusal') return { tipo: 'pasar', motivo: 'otro', nota: 'El asistente no supo cómo responder este mensaje.', costoUsd: costo, linkReserva };
    if (r.stop_reason === 'max_tokens') return { tipo: 'error', motivo: 'max_tokens', costoUsd: costo, linkReserva };
    const usos = r.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (r.stop_reason !== 'tool_use' || !usos.length) {
      const texto = textoFinal(r);
      return texto ? { tipo: 'texto', texto, costoUsd: costo, linkReserva } : { tipo: 'error', motivo: 'sin_texto', costoUsd: costo, linkReserva };
    }
    const paso = usos.find((u) => u.name === 'pasar_a_valentina');
    if (paso) {
      const e = paso.input as Partial<EntradaPasar>;
      return { tipo: 'pasar', motivo: (e.motivo ?? 'otro') as MotivoPaso, nota: String(e.nota ?? '').replace(/[.\s]+$/, '').slice(0, 200), costoUsd: costo, linkReserva };
    }
    mensajes.push({ role: 'assistant', content: r.content as Anthropic.Beta.BetaContentBlockParam[] });
    const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of usos) {
      let contenido: unknown;
      let error = false;
      try {
        if (u.name === 'buscar_horas') contenido = await p.herramientas.buscarHoras(u.input as EntradaBuscar);
        else if (u.name === 'no_guardar_detalle_de_salud') { await p.herramientas.noGuardarDetalleDeSalud(); contenido = { ok: true, nota: 'No quedó guardado. Responde con tu texto.' }; }
        else if (u.name === 'reservar_hora') {
          const res = await p.herramientas.reservarHora(u.input as EntradaReservar);
          if (res.ok) linkReserva = res.url;
          contenido = res;
        } else { contenido = { error: 'herramienta_desconocida' }; error = true; }
      } catch (e) {
        contenido = { error: 'fallo_interno' };
        error = true;
      }
      resultados.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(contenido), ...(error ? { is_error: true } : {}) });
    }
    mensajes.push({ role: 'user', content: resultados });
  }
  return { tipo: 'error', motivo: 'demasiadas_rondas', costoUsd: costo, linkReserva };
}

/** Cliente real (en el servidor). Tiempo máximo 30 s por llamada y un reintento. */
export function llamadorReal(apiKey: string): LlamarClaude {
  const client = new Anthropic({ apiKey, timeout: 30_000, maxRetries: 1 });
  return (params) => client.beta.messages.create(params) as Promise<Anthropic.Beta.BetaMessage>;
}
