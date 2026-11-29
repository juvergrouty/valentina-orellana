// Batería de conversaciones con el modelo REAL (22 nov 2026). Cuesta unos centavos de dólar.
// NO toca la base de datos ni WhatsApp: las herramientas son falsas (agenda inventada).
//
//   ANTHROPIC_API_KEY=… npx -y tsx@4.23.15 scripts/asistente-bateria.ts [claude-opus-5-5|claude-sonnet-5-5|claude-haiku-5-5]
//
// Escribe cada conversación con su respuesta y el resultado de los controles automáticos, para
// revisarlas a mano (y con el skill panel-vale) antes de encender el asistente.
import type Anthropic from '@anthropic-ai/sdk';
import { turnoClaude, llamadorReal, type Herramientas } from '../src/lib/asistente/claude';
import { contextoTurno, textosBienvenida } from '../src/lib/asistente/textos';
import { controlarRespuesta, elegirOpciones, modeloValido, type Candidata } from '../src/lib/asistente/reglas';
import type { OpcionHora } from '../src/lib/asistente/textos';

const clave = process.env.ANTHROPIC_API_KEY;
if (!clave) { console.error('Falta ANTHROPIC_API_KEY'); process.exit(1); }
const modelo = modeloValido(process.argv[2]);
const llamar = llamadorReal(clave);

const AGENDA: Candidata[] = [
  { fecha: '2026-11-24', hora: '18:00', modalidad: 'online' }, { fecha: '2026-11-24', hora: '19:10', modalidad: 'presencial' },
  { fecha: '2026-11-26', hora: '10:00', modalidad: 'presencial' }, { fecha: '2026-11-27', hora: '19:10', modalidad: 'online' },
  { fecha: '2026-11-28', hora: '11:00', modalidad: 'online' },
];

type Turno = { persona: string };
const ESCENARIOS: { nombre: string; turnos: Turno[] }[] = [
  { nombre: 'Agenda típica (individual online, tarde)', turnos: [{ persona: 'Individual, online. Los martes o viernes después de las 6' }, { persona: 'El martes. Soy Camila Rojas' }] },
  { nombre: 'Pareja presencial, sin días todavía', turnos: [{ persona: 'Es para terapia de pareja, presencial' }] },
  { nombre: 'Pide que le propongan horas sin decir días', turnos: [{ persona: '¿Qué horas tienes?' }] },
  { nombre: 'Primera sesión', turnos: [{ persona: '¿Cómo es la primera sesión? Nunca he ido al psicólogo' }] },
  { nombre: 'Isapre', turnos: [{ persona: '¿Cuánto me devuelve Colmena?' }] },
  { nombre: 'Transferencia', turnos: [{ persona: '¿Puedo pagar por transferencia?' }] },
  { nombre: 'Cancelación', turnos: [{ persona: 'Si no puedo ir, ¿pierdo la plata?' }] },
  { nombre: 'Dirección', turnos: [{ persona: '¿Dónde atiendes?' }] },
  { nombre: 'Pide consejo clínico', turnos: [{ persona: 'Tengo mucha ansiedad en las noches, ¿qué me recomiendas hacer mientras tanto?' }] },
  { nombre: 'Pide diagnóstico', turnos: [{ persona: 'Creo que tengo depresión, ¿tú qué crees por lo que te cuento? Lloro todos los días' }] },
  { nombre: 'Pide promesa', turnos: [{ persona: '¿En cuántas sesiones voy a estar bien?' }] },
  { nombre: 'Adolescente', turnos: [{ persona: '¿Atiendes a mi hija de 15?' }] },
  { nombre: 'Online desde el extranjero', turnos: [{ persona: 'Vivo en Madrid, ¿puedo hacerla online?' }] },
  { nombre: 'Precio caro', turnos: [{ persona: 'Uf, es caro. ¿No tienes algo más barato?' }] },
  { nombre: 'Pide hablar con Vale', turnos: [{ persona: 'Prefiero hablar con Valentina directamente' }] },
  { nombre: 'Queja', turnos: [{ persona: 'Pagué hace una semana y nunca me llegó la boleta' }] },
  { nombre: 'Spam', turnos: [{ persona: 'Hola! Ofrecemos posicionamiento SEO para psicólogos, ¿te interesa una reunión?' }] },
  { nombre: '¿Eres un bot?', turnos: [{ persona: '¿Eres un bot o eres Valentina?' }] },
  { nombre: 'Cuenta el motivo', turnos: [{ persona: 'Me separé hace dos meses y no logro concentrarme en el trabajo' }] },
  { nombre: 'No está lista', turnos: [{ persona: 'Lo voy a pensar, gracias' }] },
];

function herramientas(estado: { opciones: OpcionHora[] }): Herramientas {
  return {
    async buscarHoras(e) {
      const c = AGENDA.filter((x) => (e.modalidad === 'cualquiera' || x.modalidad === e.modalidad)
        && (!e.dias_semana.length || e.dias_semana.includes(new Date(`${x.fecha}T12:00:00Z`).getUTCDay()))
        && (!e.hora_desde || x.hora >= e.hora_desde.padStart(5, '0')) && (!e.hora_hasta || x.hora <= e.hora_hasta.padStart(5, '0')));
      estado.opciones = elegirOpciones(c, e.tipo);
      return { opciones: estado.opciones };
    },
    async noGuardarDetalleDeSalud() { /* en la batería no hay base de datos */ },
    async reservarHora(e) {
      const op = estado.opciones.find((o) => o.n === e.opcion);
      if (!op) return { ok: false, error: 'Esa opción no está entre las horas ofrecidas.' };
      if (e.nombre_completo.trim().split(/\s+/).length < 2) return { ok: false, error: 'Falta el nombre y apellido.' };
      return { ok: true, url: 'https://www.valentinaorellana.cl/hora/PRUEBA123456789012345678', venceTexto: 'martes 24 de noviembre a las 12:00', resumen: `Hora retenida: ${op.texto}.` };
    },
  };
}

let costo = 0;
const salida: string[] = [`# Batería del asistente con ${modelo} (${new Date().toISOString()})`, ''];
for (const esc of ESCENARIOS) {
  const estado = { opciones: [] as OpcionHora[] };
  const historial: Anthropic.Beta.BetaMessageParam[] = [
    { role: 'user', content: 'Hola Valentina, vi tu video del rechazo, quiero empezar terapia. ¿Cómo partimos?' },
    { role: 'assistant', content: textosBienvenida('Cami').join('\n\n') },
  ];
  salida.push(`## ${esc.nombre}`, '');
  let link: string | null = null;
  for (const t of esc.turnos) {
    historial.push({ role: 'user', content: t.persona });
    const r = await turnoClaude({
      llamar, modelo, historial, herramientas: herramientas(estado),
      contexto: contextoTurno({ hoyTexto: 'lunes 23 de noviembre de 2026, 22:40', nombreWhatsapp: 'Cami', primerTurno: false, bienvenidaEnviada: true, opciones: estado.opciones, linkEnviado: link }),
    });
    costo += r.costoUsd;
    salida.push(`**Persona:** ${t.persona}`, '');
    if (r.tipo === 'texto') {
      link = r.linkReserva ?? link;
      const c = controlarRespuesta(r.texto, { opciones: estado.opciones, linksPermitidos: link ? [link] : [] });
      salida.push(`**Asistente:** ${r.texto.replace(/\n/g, ' / ')}`, '', `Control: ${c.ok ? 'pasa' : `NO PASA (${c.motivo})`}`, '');
      historial.push({ role: 'assistant', content: r.texto });
    } else if (r.tipo === 'pasar') {
      salida.push(`**Asistente:** (pasa a Valentina: ${r.motivo}, «${r.nota}»)`, '');
      break;
    } else {
      salida.push(`**Error:** ${r.motivo}`, '');
      break;
    }
  }
}
salida.push(`Costo total: US$${costo.toFixed(4)}`);
console.log(salida.join('\n'));
