// Links cortos por hora para WhatsApp (5 dic 2026, pedido de Vale).
// Vale ofrece 3 horas por WhatsApp y cada una lleva su link, que abre la agenda ya en
// «Tus datos» con servicio, modalidad, día y hora elegidos:
//   valentinaorellana.cl/r/9dic-09h-presencial          (individual)
//   valentinaorellana.cl/r/pareja-10dic-20h30-online    (pareja)
// El link no guarda ni bloquea nada: la hora se vuelve a revisar al abrirlo y la reserva
// final la valida el servidor como siempre. No lleva ningún dato de la persona.
// Funciones puras (sin Supabase) para poder probarlas: linkHora.test.ts.

export type TipoServicio = 'individual' | 'pareja';
export type Modalidad = 'presencial' | 'online';

export interface HoraLink {
  tipo: TipoServicio;
  modalidad: Modalidad;
  fecha: string; // YYYY-MM-DD
  hora: string;  // HH:MM
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** Código corto: «9dic-09h-presencial», «pareja-10dic-20h30-online». */
export function codigoHora(h: HoraLink): string {
  const [, m, d] = h.fecha.split('-').map(Number);
  const [hh, mm] = h.hora.split(':');
  const hora = `${hh}h${mm === '00' ? '' : mm}`;
  return `${h.tipo === 'pareja' ? 'pareja-' : ''}${d}${MESES[m - 1]}-${hora}-${h.modalidad}`;
}

/** Lee un código. El año es el de la próxima vez que cae ese día desde «hoy» (hora de Chile);
 *  un día que pasó hace menos de 15 días se deja en este año (la agenda dirá que ya no está). */
export function leerCodigoHora(codigo: string, hoy: string): HoraLink | null {
  const m = /^(pareja-)?(\d{1,2})([a-z]{3})-(\d{2})h(\d{2})?-(presencial|online)$/.exec(String(codigo ?? '').toLowerCase().trim());
  if (!m) return null;
  const dia = Number(m[2]);
  const mes = MESES.indexOf(m[3]);
  const hh = Number(m[4]);
  const mm = m[5] ? Number(m[5]) : 0;
  if (mes < 0 || dia < 1 || dia > 31 || hh > 23 || mm > 59) return null;
  const [y0] = hoy.split('-').map(Number);
  const iso = (y: number) => `${y}-${String(mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  const valida = (y: number) => {
    const f = new Date(Date.UTC(y, mes, dia));
    return f.getUTCMonth() === mes && f.getUTCDate() === dia;
  };
  let y = y0;
  const dif = (Date.parse(iso(y0) + 'T12:00:00Z') - Date.parse(hoy + 'T12:00:00Z')) / 86400000;
  if (!Number.isNaN(dif) && dif < -15) y = y0 + 1;
  if (!valida(y)) return null; // 31 de febrero, 29 de febrero en año no bisiesto, etc.
  return {
    tipo: m[1] ? 'pareja' : 'individual',
    modalidad: m[6] as Modalidad,
    fecha: iso(y),
    hora: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  };
}

/** «Miércoles 9 dic, 9:00» */
export function etiquetaHora(fecha: string, hora: string): string {
  const [y, m, d] = fecha.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const dia = DIAS[dow].charAt(0).toUpperCase() + DIAS[dow].slice(1);
  const [hh, mm] = hora.split(':');
  return `${dia} ${d} ${MESES[m - 1]}, ${Number(hh)}:${mm}`;
}

/** Una viñeta del mensaje: «• Miércoles 9 dic, 9:00, presencial en Las Condes» + link debajo. */
export function lineaHora(h: HoraLink, dominio = 'valentinaorellana.cl'): string {
  const lugar = h.modalidad === 'online' ? 'online' : 'presencial en Las Condes';
  return `• ${etiquetaHora(h.fecha, h.hora)}, ${lugar}\n${dominio}/r/${codigoHora(h)}`;
}

/** Bloque para pegar en WhatsApp. Siempre termina con una pregunta para elegir (regla de Vale, 5 dic). */
export function bloqueHoras(horas: HoraLink[], dominio = 'valentinaorellana.cl'): string {
  const n = horas.length;
  const pareja = horas.length > 0 && horas.every((h) => h.tipo === 'pareja');
  const intro = n === 1
    ? `Tengo esta hora. ${pareja ? 'Toquen' : 'Toca'} el link para reservarla:`
    : `Tengo estas ${n} horas. ${pareja ? 'Toquen la que les acomode' : 'Toca la que te acomode'} para reservarla:`;
  const cierre = pareja ? '¿Les acomoda alguna? Si prefieren, me dicen cuál y yo se la reservo.' : '¿Te acomoda alguna? Si prefieres, me dices cuál y yo te la reservo.';
  return `${intro}\n\n${horas.map((h) => lineaHora(h, dominio)).join('\n\n')}\n\n${cierre}`;
}

/** Parámetros de /agenda para un servicio ya resuelto. */
export function urlAgendaHora(h: HoraLink, serviceId: string): string {
  const p = new URLSearchParams({
    servicio: serviceId,
    modalidad: h.modalidad,
    fecha: h.fecha,
    hora: h.hora,
    utm_source: 'whatsapp',
    utm_medium: 'respuesta',
    utm_campaign: 'horas-directas',
  });
  return `/agenda?${p.toString()}`;
}
