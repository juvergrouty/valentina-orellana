// "Mi orden" (26 dic 2026, pedido por Vale): lo que espera su sí, lo que sale estos días, sus ideas y
// cuánto falta para la meta del mes. Parte PURA (probada en orden.test.ts); la base se lee en ordenDb.ts.
// Privacidad (Ley 21.719): aquí no van nombres ni datos de pacientes, y la plata es solo el total del mes.

export const META_MES = 6_000_000;      // meta bruta mensual
export const VALOR_SESION = 65_000;     // sesión individual, para traducir lo que falta a sesiones
export const DIAS_CONTENIDO = 7;        // hoy y los 6 días siguientes
const DIA_MINIMO_PROYECCION = 8;        // antes del día 8 el ritmo del mes todavía no dice nada

export const CARPETAS = ['Contenido', 'Consulta', 'Personal'] as const;

export type OrdenItem = {
  id: string; tipo: 'decision' | 'contenido' | 'idea'; titulo: string; detalle: string | null; carpeta: string | null;
  enlace: string | null; fecha: string | null; hora: string | null; programado: boolean; creado_at: string; actualizado_at: string;
};

const sumarDias = (iso: string, n: number) => {
  const x = new Date(iso + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

/** Separa los ítems abiertos en las tres listas. Las publicaciones, solo las de hoy a 6 días más, agrupadas por día. */
export function agrupar(items: OrdenItem[], hoy: string) {
  const hasta = sumarDias(hoy, DIAS_CONTENIDO - 1);
  const contenido = items
    .filter((i) => i.tipo === 'contenido' && i.fecha && i.fecha >= hoy && i.fecha <= hasta)
    .sort((a, b) => `${a.fecha}${a.hora ?? '99'}`.localeCompare(`${b.fecha}${b.hora ?? '99'}`));
  const dias = new Map<string, OrdenItem[]>();
  for (const c of contenido) dias.set(c.fecha!, [...(dias.get(c.fecha!) ?? []), c]);
  return {
    decisiones: items.filter((i) => i.tipo === 'decision').sort((a, b) => a.creado_at.localeCompare(b.creado_at)),
    contenido,
    porDia: [...dias.entries()],
    ideas: items.filter((i) => i.tipo === 'idea').sort((a, b) => b.creado_at.localeCompare(a.creado_at)),
  };
}

/** Avance de la meta del mes. `hoy` en hora de Chile (YYYY-MM-DD). */
export function avanceMes(pagado: number, hoy: string, meta = META_MES) {
  const [y, m, d] = hoy.split('-').map(Number);
  const diasMes = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const falta = Math.max(0, meta - pagado);
  return {
    pagado, meta, falta,
    porcentaje: Math.min(100, Math.floor((pagado / meta) * 100)),
    sesionesQueFaltan: Math.ceil(falta / VALOR_SESION),
    // A este ritmo, con cuánto termina el mes (redondeado a $10.000).
    proyeccion: d >= DIA_MINIMO_PROYECCION && d < diasMes ? Math.round((pagado / d) * diasMes / 10_000) * 10_000 : null,
  };
}

/** Limpia lo que Vale escribe. null = no hay nada que guardar o es demasiado largo. */
export function ideaValida(texto: unknown, carpeta: unknown): { titulo: string; carpeta: string } | null {
  const titulo = typeof texto === 'string' ? texto.trim().replace(/\r\n/g, '\n') : '';
  if (!titulo || titulo.length > 500) return null;
  return { titulo, carpeta: (CARPETAS as readonly string[]).includes(String(carpeta)) ? String(carpeta) : CARPETAS[0] };
}
