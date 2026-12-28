import { supabase } from './supabase';
import { esCorreoInterno } from './sinCorreo';

type Level = 'info' | 'warn' | 'error';

export async function log(level: Level, context: string, message: string, data?: unknown): Promise<void> {
  const { error } = await supabase.from('admin_logs').insert({
    level,
    context,
    message,
    data: data !== undefined ? data : null,
  });
  if (error) console.warn('[logger] could not write log:', error.message);
}

export const logInfo  = (ctx: string, msg: string, data?: unknown) => log('info',  ctx, msg, data);
export const logWarn  = (ctx: string, msg: string, data?: unknown) => log('warn',  ctx, msg, data);
export const logError = (ctx: string, msg: string, data?: unknown) => log('error', ctx, msg, data);

/** Registra el resultado de un envío de correo (aparece en /admin/logs). */
export function logEmail(context: string, to: string, subject: string, ok: boolean, errorMsg?: string) {
  // Paciente sin correo: no se esperaba que saliera, así que no cuenta como correo fallido.
  if (!ok && esCorreoInterno(to)) return Promise.resolve();
  return log(
    ok ? 'info' : 'error',
    context,
    ok ? `✉ Correo enviado a ${to} — "${subject}"` : `✉ Falló envío a ${to} — "${subject}": ${errorMsg ?? 'error desconocido'}`,
    { to, subject, ok, error: errorMsg ?? null },
  );
}
