// Lectura y escritura de "Mi orden" (tabla orden_items, migración 0033). Reglas en orden.ts.
import { supabase } from './supabase';
import { nowCL } from './dateUtils';
import type { OrdenItem } from './orden';

/** Ítems abiertos. null = no se pudo leer (por ejemplo, falta la migración 0033). */
export async function itemsAbiertos(): Promise<OrdenItem[] | null> {
  const { data, error } = await supabase.from('orden_items')
    .select('id, tipo, titulo, detalle, carpeta, enlace, fecha, hora, programado, creado_at, actualizado_at')
    .eq('estado', 'abierto').order('creado_at', { ascending: false }).limit(500);
  return error ? null : (data ?? []) as OrdenItem[];
}

/** Total pagado en el mes de `hoy`: la misma regla que "Ingresos del mes" en /admin/finanzas. null = no se pudo leer. */
export async function pagadoDelMes(hoy: string): Promise<number | null> {
  const mes = hoy.slice(0, 7);
  // Desde el inicio del mes en UTC (Chile va detrás, así que alcanza); el mes exacto se filtra en hora de Chile.
  const { data, error } = await supabase.from('bookings').select('amount, paid_at, debt_voided')
    .gte('paid_at', `${mes}-01T00:00:00Z`).gt('amount', 0).not('status', 'in', '(cancelled,expired)').limit(1000);
  if (error) return null;
  return (data ?? [])
    .filter((b) => b.debt_voided !== true && nowCL(new Date(b.paid_at)).toISOString().slice(0, 7) === mes)
    .reduce((s, b) => s + (Number(b.amount) || 0), 0);
}

export async function guardarIdea(idea: { titulo: string; carpeta: string }): Promise<void> {
  const { error } = await supabase.from('orden_items').insert({ tipo: 'idea', ...idea });
  if (error) throw new Error(error.message);
}

export async function cambiarEstado(id: string, estado: 'abierto' | 'hecho'): Promise<void> {
  const { error } = await supabase.from('orden_items').update({ estado, actualizado_at: new Date().toISOString() }).eq('id', id);
  if (error) throw new Error(error.message);
}
