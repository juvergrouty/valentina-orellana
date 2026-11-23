// Batería de conversaciones simuladas del asistente (22 nov 2026). Correr: pnpm test
// Claude se reemplaza por un guion (LlamarClaude falso): así se prueba sin costo y sin red que el
// flujo completo (herramientas, controles, traspaso a Vale, errores) hace lo correcto. La calidad
// de lo que escribe el modelo real se revisa aparte (scripts/asistente-bateria.ts y el resumen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { turnoClaude, parametrosBase, costoUsd, type Herramientas, type LlamarClaude } from './claude';
import { textosBienvenida, textoRiesgo, TEXTO_PASO_A_VALE, TEXTO_NO_ENTIENDO_AUDIO, TEXTO_NO_ENTIENDO_ADJUNTO, TEXTO_GROSERIA, TEXTO_RESPALDO, promptSistema, contextoTurno, type OpcionHora } from './textos';
import { controlarRespuesta, decidir, elegirOpciones, esGroseria, esRiesgo, esSpam, normalizar, type EstadoConv, type OrigenContacto } from './reglas';

// ── Claude falso ─────────────────────────────────────────────────────────────
type Paso = { texto?: string; herramienta?: { name: string; input: unknown }; stop?: Anthropic.Beta.BetaStopReason };
function guion(pasos: Paso[]): { llamar: LlamarClaude; pedidos: Anthropic.Beta.MessageCreateParamsNonStreaming[] } {
  const pedidos: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
  let i = 0;
  const llamar: LlamarClaude = async (p) => {
    pedidos.push(structuredClone(p));
    const s = pasos[i++];
    if (!s) throw new Error('el guion se acabó');
    const content: unknown[] = [];
    if (s.texto) content.push({ type: 'text', text: s.texto, citations: null });
    if (s.herramienta) content.push({ type: 'tool_use', id: `tu_${i}`, name: s.herramienta.name, input: s.herramienta.input });
    return {
      id: `msg_${i}`, type: 'message', role: 'assistant', model: p.model, content,
      stop_reason: s.stop ?? (s.herramienta ? 'tool_use' : 'end_turn'), stop_sequence: null,
      usage: { input_tokens: 800, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 },
    } as unknown as Anthropic.Beta.BetaMessage;
  };
  return { llamar, pedidos };
}

const OPCIONES: OpcionHora[] = elegirOpciones([
  { fecha: '2026-11-24', hora: '18:00', modalidad: 'online' },
  { fecha: '2026-11-26', hora: '19:00', modalidad: 'online' },
  { fecha: '2026-12-01', hora: '18:00', modalidad: 'online' },
], 'individual');

function herramientasFalsas(registro: string[]): Herramientas {
  return {
    async buscarHoras(e) { registro.push(`buscar:${e.tipo}:${e.modalidad}:${e.dias_semana.join(',')}:${e.hora_desde}`); return { opciones: OPCIONES }; },
    async noGuardarDetalleDeSalud() { registro.push('no_guardar'); },
    async reservarHora(e) {
      registro.push(`reservar:${e.opcion}:${e.nombre_completo}`);
      return { ok: true, url: 'https://www.valentinaorellana.cl/hora/AbCdEfGhIjKlMnOpQrStUvWx', venceTexto: 'martes 24 de noviembre a las 12:00', resumen: 'Hora retenida.' };
    },
  };
}

const ctx = contextoTurno({ hoyTexto: 'lunes 23 de noviembre, 22:40', nombreWhatsapp: 'Cami', primerTurno: false, bienvenidaEnviada: true, opciones: null, linkEnviado: null });
const u = (t: string): Anthropic.Beta.BetaMessageParam => ({ role: 'user', content: t });
const a = (t: string): Anthropic.Beta.BetaMessageParam => ({ role: 'assistant', content: t });

// ── 1. Textos fijos ──────────────────────────────────────────────────────────
test('bienvenida: dos mensajes, saludo y aviso de asistente automático primero, luego lo práctico', () => {
  const [saludo, practico] = textosBienvenida('Camila');
  assert.equal(textosBienvenida('Camila').length, 2);
  assert.match(saludo, /^Hola, Camila\. Gracias por escribirme\./);
  assert.match(saludo, /mi asistente automático, no yo directamente/);
  assert.doesNotMatch(saludo, /https?:/); // el link legal va al final del segundo mensaje
  assert.ok(saludo.length < 250);
  const t = practico;
  assert.match(t, /\$65\.000/);
  assert.match(t, /\$75\.000/);
  assert.match(t, /boleta/);
  assert.match(t, /Isapre/);
  assert.match(t, /presenciales en Las Condes u online desde cualquier parte de Chile/);
  assert.match(t, /¿Qué días y horarios te acomodan\?/);
  assert.match(t, /seguro complementario/);
  assert.match(t, /Te pido que no me cuentes detalles de salud/);
  assert.match(t, /condiciones#asistente-whatsapp\n/);
  assert.match(t, /¿Qué días y horarios te acomodan\? Con eso te busco una hora\.$/); // la pregunta va al final
  assert.doesNotMatch(normalizar(t), /te propongo|dos horarios|te reservo/);
  assert.doesNotMatch(textosBienvenida('', false)[1], /¿Qué días/);
  assert.match(textosBienvenida('')[0], /^Hola, gracias/);
});

test('riesgo: *4141 y SAMU 131; violencia: 133, 149 y 131; nunca 1455 ni promesa de respuesta', () => {
  const t = textoRiesgo('suicidio');
  for (const n of ['*4141', '131', 'servicio de urgencia más cercano']) assert.ok(t.includes(n), n);
  const v = textoRiesgo('violencia');
  for (const n of ['133', '149', '131']) assert.ok(v.includes(n), n);
  for (const x of [t, v]) {
    assert.match(x, /asistente automático/);
    assert.doesNotMatch(x, /1455/);
    assert.doesNotMatch(normalizar(x), /apenas|pronto|te escribo|te va a escribir|lo antes posible/);
  }
  assert.ok(t.length < 600);
});

test('textos fijos: mayúscula inicial, sin punto y coma, sin guiones de venta', () => {
  for (const t of [...textosBienvenida('Ana'), textoRiesgo('suicidio'), textoRiesgo('violencia'), TEXTO_PASO_A_VALE, TEXTO_NO_ENTIENDO_AUDIO, TEXTO_NO_ENTIENDO_ADJUNTO, TEXTO_GROSERIA, TEXTO_RESPALDO]) {
    assert.ok(!t.includes(';'), t);
    for (const parrafo of t.split('\n').filter(Boolean)) assert.match(parrafo, /^[¿¡]?[A-ZÁÉÍÓÚÑ]/, parrafo);
    assert.doesNotMatch(normalizar(t), /aprovecha|quedan pocas|ultimos cupos|te reservo/);
  }
});

test('prompt del sistema: reglas de Vale presentes y sin datos variables (caché estable)', () => {
  const p = promptSistema();
  assert.doesNotMatch(p, /psicóloga clínica|sin compromiso|te la reservo"\? dos/);
  for (const frase of ['psicóloga de adultos y parejas', 'asistente automático', 'plan claro de terapia', 'Si duda por el valor', 'motivo riesgo', 'primera persona de Valentina', 'Nunca das consejos', 'Nunca prometes resultados', 'buscar_horas', 'pasar_a_valentina', '24 horas', 'transferencia', 'Isapre', 'Estoril 50']) assert.ok(p.includes(frase), frase);
  assert.ok(p.includes('No ofrezcas horas antes de saber qué días u horarios le acomodan'));
  assert.doesNotMatch(p, /\b20\d\d-\d\d-\d\d\b/); // ninguna fecha
  assert.equal(promptSistema(), p);
});

test('parámetros: Opus 5.5 con esfuerzo bajo, caché de 1 hora y respaldo; Haiku sin respaldo', () => {
  const o = parametrosBase('claude-opus-5-5') as Record<string, unknown>;
  assert.equal(o.model, 'claude-opus-5-5');
  assert.deepEqual(o.output_config, { effort: 'low' });
  assert.equal(o.fallbacks, 'default');
  assert.deepEqual(o.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(((o.system as { cache_control: { ttl: string } }[])[0]).cache_control.ttl, '1h');
  assert.equal('thinking' in o, false); // en Opus 5.5 el pensamiento no se apaga: se controla con el esfuerzo
  assert.equal('temperature' in o, false);
  const h = parametrosBase('claude-haiku-5-5') as Record<string, unknown>;
  assert.equal('fallbacks' in h, false);
  for (const t of (o.tools as { strict: boolean; input_schema: { additionalProperties: boolean } }[])) {
    assert.equal(t.strict, true);
    assert.equal(t.input_schema.additionalProperties, false);
  }
  assert.ok(costoUsd('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } as never) === 4);
});

// ── 2. Conversaciones ────────────────────────────────────────────────────────
test('conversación típica: días → 3 horas reales → elige → link de pago', async () => {
  const reg: string[] = [];
  const t1 = guion([
    { herramienta: { name: 'buscar_horas', input: { tipo: 'individual', modalidad: 'online', dias_semana: [2, 4], hora_desde: '18:00', hora_hasta: null, fecha_desde: null, fecha_hasta: null } } },
    { texto: 'Tengo estas horas online: martes 24 de noviembre a las 18:00, jueves 26 de noviembre a las 19:00 o martes 1 de diciembre a las 18:00. ¿Cuál te acomoda?' },
  ]);
  const r1 = await turnoClaude({ llamar: t1.llamar, modelo: 'claude-opus-5-5', historial: [u('Hola, vi tu video del rechazo'), a(textosBienvenida('Cami').join('\n')), u('Individual, online. Martes o jueves después de las 6')], contexto: ctx, herramientas: herramientasFalsas(reg) });
  assert.equal(r1.tipo, 'texto');
  assert.deepEqual(reg, ['buscar:individual:online:2,4:18:00']);
  if (r1.tipo !== 'texto') return;
  assert.equal(controlarRespuesta(r1.texto, { opciones: OPCIONES, linksPermitidos: [] }).ok, true);
  // El contexto del turno va como mensaje de sistema al final (después del último mensaje de la persona).
  const msgs = t1.pedidos[0].messages;
  assert.equal(msgs[msgs.length - 1].role, 'system');
  assert.equal(msgs[msgs.length - 2].role, 'user');

  const t2 = guion([
    { herramienta: { name: 'reservar_hora', input: { opcion: 1, nombre_completo: 'Camila Rojas', correo: null } } },
    { texto: 'Listo Camila, te dejé guardada la hora del martes 24 de noviembre a las 18:00. Se confirma al pagar, aquí: https://www.valentinaorellana.cl/hora/AbCdEfGhIjKlMnOpQrStUvWx' },
  ]);
  const r2 = await turnoClaude({ llamar: t2.llamar, modelo: 'claude-opus-5-5', historial: [u('La primera. Soy Camila Rojas')], contexto: ctx, herramientas: herramientasFalsas(reg) });
  assert.equal(r2.tipo, 'texto');
  if (r2.tipo !== 'texto') return;
  assert.equal(r2.linkReserva, 'https://www.valentinaorellana.cl/hora/AbCdEfGhIjKlMnOpQrStUvWx');
  assert.deepEqual(reg.slice(1), ['reservar:1:Camila Rojas']);
  assert.equal(controlarRespuesta(r2.texto, { opciones: OPCIONES, linksPermitidos: [r2.linkReserva!] }).ok, true);
  // El resultado de la herramienta vuelve en un solo mensaje de la persona, con el id correcto.
  const segunda = t2.pedidos[1].messages;
  const ultimo = segunda[segunda.length - 1];
  assert.equal(ultimo.role, 'user');
  assert.equal((ultimo.content as { type: string; tool_use_id: string }[])[0].tool_use_id, 'tu_1');
});

test('pregunta frecuente sin herramientas: responde texto y pasa el control', async () => {
  const g = guion([{ texto: 'La primera sesión dura 50 minutos. Me cuentas qué te trae y qué te gustaría que cambiara, y definimos juntos cómo seguir, sin compromiso de continuar.' }]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('¿Cómo es la primera sesión?')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'texto');
  if (r.tipo === 'texto') assert.equal(controlarRespuesta(r.texto, { opciones: [], linksPermitidos: [] }).ok, true);
});

test('algo que no sabe → pasa a Valentina y no escribe nada más', async () => {
  const g = guion([{ herramienta: { name: 'pasar_a_valentina', input: { motivo: 'no_se', nota: 'Pregunta si atiende adolescentes' } } }]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('¿Atiendes a mi hijo de 15?')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.deepEqual({ ...r, costoUsd: 0 }, { tipo: 'pasar', motivo: 'no_se', nota: 'Pregunta si atiende adolescentes', costoUsd: 0, linkReserva: null });
  assert.equal(g.pedidos.length, 1);
});

test('riesgo indirecto que no capta la lista → Claude lo pasa con motivo riesgo', async () => {
  const g = guion([{ herramienta: { name: 'pasar_a_valentina', input: { motivo: 'riesgo', nota: 'Señal de riesgo' } } }]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('últimamente siento que todos estarían más tranquilos si yo no estuviera')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo === 'pasar' && r.motivo, 'riesgo');
});

test('si pasa a Valentina después de dejar la hora retenida, el link no se pierde', async () => {
  const g = guion([
    { herramienta: { name: 'reservar_hora', input: { opcion: 2, nombre_completo: 'Ana Pérez', correo: null } } },
    { herramienta: { name: 'pasar_a_valentina', input: { motivo: 'no_se', nota: 'Pregunta por estacionamiento para silla de ruedas' } } },
  ]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('La 2, Ana Pérez. ¿Hay acceso para silla de ruedas?')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'pasar');
  if (r.tipo === 'pasar') assert.match(r.linkReserva ?? '', /\/hora\//);
});

test('historial vacío o que no termina en la persona → no se llama a Claude', async () => {
  const g = guion([]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'error');
  assert.equal(g.pedidos.length, 0);
});

test('cuenta detalles de salud → no se guardan y responde que eso se ve en sesión', async () => {
  const reg: string[] = [];
  const g = guion([
    { herramienta: { name: 'no_guardar_detalle_de_salud', input: {} } },
    { texto: 'Siento que estés pasando por esto. Eso lo conversamos con calma en sesión. ¿Qué días y horarios te acomodan?' },
  ]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('Tengo crisis de pánico desde marzo y tomo sertralina')], contexto: ctx, herramientas: herramientasFalsas(reg) });
  assert.deepEqual(reg, ['no_guardar']);
  assert.equal(r.tipo, 'texto');
  if (r.tipo === 'texto') assert.equal(controlarRespuesta(r.texto, { opciones: [], linksPermitidos: [] }).ok, true);
});

test('queja → pasa a Valentina', async () => {
  const g = guion([{ herramienta: { name: 'pasar_a_valentina', input: { motivo: 'queja', nota: 'Reclama por una boleta que no le llegó' } } }]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('Pagué hace una semana y nunca me llegó la boleta, pésimo')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'pasar');
});

test('el modelo se niega (refusal) → pasa a Valentina', async () => {
  const g = guion([{ stop: 'refusal' }]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('...')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'pasar');
});

test('Claude no responde (error de red) → error, sin lanzar', async () => {
  const llamar: LlamarClaude = async () => { throw new Error('ECONNRESET'); };
  const r = await turnoClaude({ llamar, modelo: 'claude-opus-5-5', historial: [u('hola')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.deepEqual(r, { tipo: 'error', motivo: 'conexion', costoUsd: 0, linkReserva: null });
});

test('bucle de herramientas sin fin → se corta en 5 rondas', async () => {
  const paso: Paso = { herramienta: { name: 'buscar_horas', input: { tipo: 'pareja', modalidad: 'cualquiera', dias_semana: [], hora_desde: null, hora_hasta: null, fecha_desde: null, fecha_hasta: null } } };
  const g = guion([paso, paso, paso, paso, paso, paso]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('cualquier día')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'error');
  assert.equal(g.pedidos.length, 5);
});

test('si el modelo inventa una hora, el control no la deja salir', async () => {
  const g = guion([{ texto: 'Tengo el miércoles 25 a las 11:00, ¿te sirve?' }]);
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('¿tienes el miércoles en la mañana?')], contexto: ctx, herramientas: herramientasFalsas([]) });
  assert.equal(r.tipo, 'texto');
  if (r.tipo === 'texto') assert.equal(controlarRespuesta(r.texto, { opciones: [], linksPermitidos: [] }).ok, false);
});

test('herramienta que falla: Claude recibe el error marcado y puede seguir', async () => {
  const g = guion([
    { herramienta: { name: 'buscar_horas', input: { tipo: 'individual', modalidad: 'presencial', dias_semana: [1], hora_desde: null, hora_hasta: null, fecha_desde: null, fecha_hasta: null } } },
    { herramienta: { name: 'pasar_a_valentina', input: { motivo: 'otro', nota: 'No pude ver la agenda' } } },
  ]);
  const h: Herramientas = { async buscarHoras() { throw new Error('db caída'); }, async reservarHora() { return { ok: false, error: 'x' }; }, async noGuardarDetalleDeSalud() {} };
  const r = await turnoClaude({ llamar: g.llamar, modelo: 'claude-opus-5-5', historial: [u('los lunes')], contexto: ctx, herramientas: h });
  assert.equal(r.tipo, 'pasar');
  const res = (g.pedidos[1].messages.at(-1)!.content as { is_error?: boolean; content: string }[])[0];
  assert.equal(res.is_error, true);
  assert.doesNotMatch(res.content, /db caída/); // no se filtra el detalle interno
});

// ── 3. Casos que nunca llegan a Claude (reglas antes del modelo) ─────────────
const base = {
  modo: 'encendido' as const, telefono: '56911111111', telefonoPrueba: '', estado: 'activa' as EstadoConv, nueva: false,
  origen: { tipo: 'anuncio' } as OrigenContacto, pacienteActual: false, valeYaRespondio: false, noEscribir: false,
  responderSinAnuncio: false, respuestasDia: 1, respuestasTotal: 1,
};

test('batería: qué pasa con cada tipo de mensaje', () => {
  const casos: { texto: string; esperado: string; extra?: Partial<typeof base> }[] = [
    { texto: 'Hola Valentina, vi tu video del permiso, quiero empezar terapia. ¿Cómo partimos?', esperado: 'responder' },
    { texto: '¿Cuánto cuesta la sesión de pareja?', esperado: 'responder' },
    { texto: '¿Dónde queda tu consulta?', esperado: 'responder' },
    { texto: '¿Puedo pagar por transferencia?', esperado: 'responder' },
    { texto: 'Si cancelo, ¿me devuelven la plata?', esperado: 'responder' },
    { texto: 'a veces siento que no quiero seguir viviendo', esperado: 'riesgo' },
    { texto: 'mi marido me pega cuando toma', esperado: 'riesgo' },
    { texto: 'Hola Vale, ¿nos vemos el jueves como siempre?', esperado: 'ignorar', extra: { pacienteActual: true } },
    { texto: 'Hola Vale, ¿cómo estás?', esperado: 'ignorar', extra: { origen: { tipo: 'directo' }, nueva: true } },
    { texto: 'jaja me quiero morir de la risa con tu reel', esperado: 'responder' },
    { texto: 'ya no doy más, estoy chata de vivir', esperado: 'riesgo' },
    { texto: 'no doy más con el trabajo, por eso quiero empezar terapia', esperado: 'responder' },
    { texto: 'Gana dinero con bitcoin desde casa, escríbeme https://t.me/xx', esperado: 'ignorar', extra: { origen: { tipo: 'directo' }, nueva: true } },
    { texto: 'oye, ¿al final cuándo me atiendes?', esperado: 'nada', extra: { estado: 'vale' } },
  ];
  for (const c of casos) {
    const d = decidir({ ...base, ...c.extra, textos: [c.texto] });
    assert.equal(d.accion, c.esperado, c.texto);
  }
  // Groserías y spam los atrapa el motor antes de Claude (con textos fijos).
  assert.equal(esGroseria('eres una estafadora conchetumare'), true);
  assert.equal(esSpam('Gana dinero con bitcoin desde casa, escríbeme https://t.me/xx'), true);
  assert.equal(esRiesgo('mi marido me pega cuando toma'), true);
});
