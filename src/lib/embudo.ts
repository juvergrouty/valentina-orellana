// Embudo de pacientes (29 nov 2026, aprobado por Vale): consulta → primera sesión pagada → sigue.
// Parte PURA (probada en embudo.test.ts). La página /admin/embudo lee la base y llama a esto.
//
// Qué cuenta:
//  - Consulta: una fila tipo 'consulta' de seguimiento_personas (marcada a mano con «Consulta nueva»,
//    o creada por el aviso de WhatsApp cuando se conecte). Solo nombre, contacto, canal y fechas:
//    nunca lo que la persona contó.
//  - Primera sesión: el primer pago (≥ $10.000, para no contar pruebas) de cada persona en su historia.
//  - Siguió: tuvo otra sesión dentro de 21 días después de la primera.
//  - Cuatro sesiones: llegó a 4 sesiones en total (la terapia ya tomó forma).
// Una persona = todos los correos y teléfonos que aparecen juntos en alguna reserva (igual que
// primerasSesiones en conversionesMetaUtil).
import { clasificarOrigen, nueveDigitos, type GrupoOrigen, type OrigenGuardado } from './conversionesMetaUtil';

export const MONTO_MINIMO = 10000;   // pagos menores son pruebas (ej. $100 o $1.000)
export const DIAS_SIGUIO = 21;       // segunda sesión dentro de 3 semanas
export const SESIONES_FORMA = 4;     // 4 sesiones = proceso en marcha
export const SIN_FECHA = '2099-12-31';

/** Canales para «Consulta nueva». Los mismos nombres que el selector de origen del panel. */
export const CANALES_CONSULTA = [
  'Anuncio de Instagram o Facebook',
  'Anuncio de Google',
  'Instagram (sin anuncio)',
  'Google orgánico',
  'Psychology Today',
  'Doctoralia',
  'Inteligencia artificial (ChatGPT u otra)',
  'Recomendación',
  'Paciente que vuelve',
  'Otro',
] as const;

export type ReservaEmbudo = {
  id: string; patient_name: string | null; patient_email: string | null; patient_phone: string | null;
  session_date: string; status: string; paid_at: string | null; amount: number | null;
  created_by_admin?: boolean | null; notes?: string | null; origen?: OrigenGuardado;
};
export type ConsultaEmbudo = {
  id: string; nombre: string | null; email: string | null; telefono: string | null;
  canal?: string | null; origen: string; estado: string; no_escribir: boolean; creado_at: string;
};

export type PacienteNuevo = {
  persona: string; nombre: string; primeraFecha: string; primerPagoMs: number; grupo: GrupoOrigen; canal: string;
  sesiones: number; ultima: string | null; proxima: string | null; siguio: boolean | null; forma: boolean;
};
export type FilaSemana = { lunes: string; consultas: number; primeras: number; siguieron: number; pendientesSiguio: number; forma: number };
export type ConsultaVista = ConsultaEmbudo & { agendo: boolean; canalVisible: string };

// ── Fechas (YYYY-MM-DD, calendario de Chile) ───────────────────────────────────
export const sumarDias = (fecha: string, n: number): string => {
  const [y, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
export const lunesDe = (fecha: string): string => {
  const [y, m, d] = fecha.split('-').map(Number);
  const dia = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 domingo
  return sumarDias(fecha, -((dia + 6) % 7));
};
/** Día en Chile de un instante ISO. */
export const diaChile = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });

/** Sesión que cuenta: pagada, confirmada o agendada por Vale; con fecha real. */
export function sesionCuenta(b: ReservaEmbudo): boolean {
  if (!b.session_date || b.session_date === SIN_FECHA) return false;
  if (b.status === 'cancelled' || b.status === 'expired') return false;
  return !!b.paid_at || b.status === 'confirmed' || b.created_by_admin === true || (b.notes ?? '').includes('ComprobanteTransferencia');
}

// ── Personas ──────────────────────────────────────────────────────────────────
function agrupar(reservas: ReservaEmbudo[]) {
  const padre = new Map<string, string>();
  const raiz = (k: string): string => { let r = k; while (padre.get(r) !== r) r = padre.get(r)!; padre.set(k, r); return r; };
  const nodo = (k: string) => { if (!padre.has(k)) padre.set(k, k); return k; };
  const correo = (e: string | null | undefined) => { const v = String(e ?? '').trim().toLowerCase(); return v.includes('@') ? v : null; };
  const llaves = (email: string | null | undefined, tel: string | null | undefined) =>
    [correo(email) && `e:${correo(email)}`, nueveDigitos(tel) && `t:${nueveDigitos(tel)}`].filter(Boolean) as string[];
  for (const b of reservas) {
    const ks = llaves(b.patient_email, b.patient_phone).map(nodo);
    for (let i = 1; i < ks.length; i++) { const x = raiz(ks[0]), y = raiz(ks[i]); if (x !== y) padre.set(y, x); }
  }
  /** Persona de un correo/teléfono, o null si nunca apareció en una reserva. */
  const quien = (email: string | null | undefined, tel: string | null | undefined): string | null => {
    for (const k of llaves(email, tel)) if (padre.has(k)) return raiz(k);
    return null;
  };
  return { quien };
}

/**
 * Pacientes cuya primera sesión pagada cae en [desde, hasta] (fechas del pago, en Chile), con cuántas
 * sesiones llevan, la última, la próxima y si siguieron. `hoy` decide qué es pasado y qué es futuro.
 */
export function pacientesNuevos(reservas: ReservaEmbudo[], desde: string, hasta: string, hoy: string,
  consultas: ConsultaEmbudo[] = []): PacienteNuevo[] {
  const { quien } = agrupar(reservas);
  const porPersona = new Map<string, ReservaEmbudo[]>();
  for (const b of reservas) {
    const q = quien(b.patient_email, b.patient_phone);
    if (q) porPersona.set(q, [...(porPersona.get(q) ?? []), b]);
  }
  const salida: PacienteNuevo[] = [];
  for (const [persona, lista] of porPersona) {
    const pagos = lista.filter((b) => b.paid_at && (Number(b.amount) || 0) >= MONTO_MINIMO && b.status !== 'expired')
      .sort((a, b) => Date.parse(a.paid_at!) - Date.parse(b.paid_at!) || a.session_date.localeCompare(b.session_date));
    if (!pagos.length) continue;
    const primera = pagos[0];
    const diaPago = diaChile(primera.paid_at!);
    if (diaPago < desde || diaPago > hasta) continue;
    // Fechas de sesión distintas (un mismo día cuenta una vez).
    const fechas = [...new Set(lista.filter(sesionCuenta).map((b) => b.session_date))].sort();
    const pasadas = fechas.filter((f) => f <= hoy);
    const futuras = fechas.filter((f) => f > hoy);
    // La primera sesión es la más temprana de las que pagó juntas en ese primer pago.
    const mismoPago = lista.filter((b) => b.paid_at === primera.paid_at && b.session_date !== SIN_FECHA).map((b) => b.session_date).sort();
    const primeraFecha = mismoPago[0] ?? primera.session_date;
    const limite = sumarDias(primeraFecha, DIAS_SIGUIO);
    const otra = fechas.some((f) => f > primeraFecha && f <= limite);
    // Si todavía no pasan los 21 días y no hay otra sesión, aún no se sabe (null).
    const siguio = otra ? true : (hoy < limite ? null : false);
    // Canal: el de la reserva (si Vale lo marcó o vino de la web); si no, el de su consulta registrada.
    let o = clasificarOrigen(primera.origen);
    let canal = String(primera.origen?.canal ?? '');
    if (o.grupo === 'Sin confirmar') {
      const c = consultas.find((x) => quien(x.email, x.telefono) === persona && x.canal);
      if (c?.canal) { canal = c.canal; o = clasificarOrigen({ canal: c.canal, manual: true }); }
    }
    salida.push({
      persona, nombre: primera.patient_name?.trim() || 'Sin nombre', primeraFecha, primerPagoMs: Date.parse(primera.paid_at!),
      grupo: o.grupo, canal: canal || (o.grupo === 'Sin confirmar' ? '' : o.grupo),
      sesiones: pasadas.length + futuras.length, ultima: pasadas.at(-1) ?? null, proxima: futuras[0] ?? null,
      siguio, forma: fechas.length >= SESIONES_FORMA,
    });
  }
  return salida.sort((a, b) => b.primerPagoMs - a.primerPagoMs);
}

/** Consultas con si ya agendaron (alguna reserva con el mismo correo o teléfono). */
export function consultasConEstado(consultas: ConsultaEmbudo[], reservas: ReservaEmbudo[]): ConsultaVista[] {
  const { quien } = agrupar(reservas);
  return consultas.map((c) => ({
    ...c,
    agendo: c.estado === 'agendo' || quien(c.email, c.telefono) !== null,
    canalVisible: c.canal || (c.origen === 'anuncio' ? 'Anuncio (WhatsApp)' : c.origen === 'codigo' ? 'Botón de WhatsApp del sitio' : 'Sin canal'),
  }));
}

/** Semanas (lunes a domingo) desde la más reciente hacia atrás. */
export function porSemana(lunesActual: string, semanas: number, consultas: ConsultaEmbudo[], nuevos: PacienteNuevo[]): FilaSemana[] {
  const filas: FilaSemana[] = [];
  for (let i = 0; i < semanas; i++) {
    const lunes = sumarDias(lunesActual, -7 * i);
    const domingo = sumarDias(lunes, 6);
    const enSemana = (f: string) => f >= lunes && f <= domingo;
    const n = nuevos.filter((p) => enSemana(diaChile(new Date(p.primerPagoMs).toISOString())));
    filas.push({
      lunes,
      consultas: consultas.filter((c) => enSemana(diaChile(c.creado_at))).length,
      primeras: n.length,
      siguieron: n.filter((p) => p.siguio === true).length,
      pendientesSiguio: n.filter((p) => p.siguio === null).length,
      forma: n.filter((p) => p.forma).length,
    });
  }
  return filas;
}

/** Porcentaje entero, o null si no hay base. */
export const pct = (parte: number, total: number): number | null => total > 0 ? Math.round((parte / total) * 100) : null;
