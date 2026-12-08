// Guardar decisiones en contacto_decisiones (migración 0031). Nunca rompe el flujo que la llama:
// si la tabla no existe o algo falla, se registra en el log y se sigue.
import { supabase } from './supabase';
import { logError } from './logger';
import { esRepetida, limpiarDetalle, type AutorDecision, type Decision, type DecisionGuardada } from './decisiones';

const tablaFalta = (e: { code?: string; message?: string } | null) => !!e && (e.code === '42P01' || /does not exist|schema cache/i.test(e.message ?? ''));

/** Guarda las decisiones de una persona, sin repetir la misma dentro de 24 horas. */
export async function anotarDecisiones(personaId: string, decisiones: Decision[], autor: AutorDecision): Promise<{ guardadas: number; falta0031: boolean }> {
  const limpias = decisiones.map((d) => ({ ...d, detalle: limpiarDetalle(d.detalle) })).filter((d) => d.detalle);
  if (!personaId || !limpias.length) return { guardadas: 0, falta0031: false };
  try {
    const { data: previas, error: e1 } = await supabase.from('contacto_decisiones').select('tipo, detalle, autor, creado_at')
      .eq('persona_id', personaId).gte('creado_at', new Date(Date.now() - 24 * 3600e3).toISOString());
    if (tablaFalta(e1)) return { guardadas: 0, falta0031: true };
    if (e1) throw new Error(e1.message);
    const nuevas = limpias.filter((d) => !esRepetida(d, (previas ?? []) as DecisionGuardada[], Date.now()));
    if (!nuevas.length) return { guardadas: 0, falta0031: false };
    const { error } = await supabase.from('contacto_decisiones').insert(nuevas.map((d) => ({ persona_id: personaId, tipo: d.tipo, detalle: d.detalle, autor })));
    if (tablaFalta(error)) return { guardadas: 0, falta0031: true };
    if (error) throw new Error(error.message);
    return { guardadas: nuevas.length, falta0031: false };
  } catch (e) {
    await logError('decisiones/anotar', 'No se pudo guardar una decisión del contacto', { motivo: e instanceof Error ? e.message.slice(0, 300) : String(e) });
    return { guardadas: 0, falta0031: false };
  }
}

/** Igual, buscando la consulta por teléfono. Si no es una consulta registrada (familia, pacientes), no guarda nada. */
export async function anotarPorTelefono(telefono: string, decisiones: Decision[], autor: AutorDecision): Promise<void> {
  if (!decisiones.length) return;
  const { data } = await supabase.from('seguimiento_personas').select('id').eq('telefono', telefono).eq('tipo', 'consulta').maybeSingle();
  if (data?.id) await anotarDecisiones(data.id, decisiones, autor);
}
