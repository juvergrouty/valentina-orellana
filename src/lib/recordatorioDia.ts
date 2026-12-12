// Día en que sale el recordatorio de sesión por correo (Vale, 12 dic 2026): 24 horas antes, o sea
// el día anterior a la sesión; si ese día es domingo o feriado, el día hábil anterior. El sábado
// es día hábil. Puro: sin base de datos (los feriados se pasan como parámetro).

/** YYYY-MM-DD del día en que corresponde enviar el recordatorio por correo. */
export function diaRecordatorioCorreo(sessionDate: string, feriados: ReadonlySet<string> = new Set()): string {
  const [y, m, d] = sessionDate.split('-').map(Number);
  for (let atras = 1; atras <= 7; atras++) {
    const f = new Date(Date.UTC(y, m - 1, d - atras));
    const iso = f.toISOString().slice(0, 10);
    if (f.getUTCDay() !== 0 && !feriados.has(iso)) return iso;
  }
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}
