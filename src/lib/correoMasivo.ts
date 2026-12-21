// Armado del correo masivo a pacientes (Comunicaciones → "Enviar correo").
// Módulo sin dependencias de servidor (ni base de datos, ni Resend, ni variables de entorno) para que
// lo usen LOS TRES caminos con el mismo HTML exacto (pedido de Vale, 19 oct 2026: "quiero ver cómo va a
// quedar antes de mandarlo"):
//   • el envío real (sendBulkEmail en email.ts),
//   • el correo "Enviarme una prueba" (sendBulkTestEmail en email.ts),
//   • la vista previa del panel (script de src/pages/admin/comunicaciones.astro, en el navegador).
// Lo revisan las pruebas (src/lib/transcriptor/correoMasivo.test.ts).
import { cierreFirmaHtml, LOGO_HEADER_HTML } from './firmaCorreo';

function escapeHtml(s: string | null | undefined): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Texto que escribe Vale → HTML del cuerpo: se escapa (un "<" no rompe el correo) y los saltos pasan a <br>. */
export function textoMasivoAHtml(texto: string): string {
  return String(texto ?? '').trim()
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
}

// Enlace de baja de ejemplo (vista previa y "Enviarme una prueba"): la página /baja sin token
// explica que es un ejemplo. El envío real pasa el enlace firmado de cada persona (bajaCorreo.ts).
export const URL_BAJA_EJEMPLO = 'https://www.valentinaorellana.cl/baja';

/** Pie con la baja (10 dic 2026, hallazgo H3). Solo en el correo masivo: los correos de la atención no lo llevan. */
export function pieBajaHtml(urlBaja: string): string {
  const url = /^https:\/\/www\.valentinaorellana\.cl\/baja(\?t=[\w.%-]{1,200})?$/.test(urlBaja) ? urlBaja : URL_BAJA_EJEMPLO;
  return `<p style="font-size:0.75rem;line-height:1.6;color:#8A867E;margin-top:2rem;border-top:1px solid #E8E2DA;padding-top:1rem;">`
    + `Recibes este correo porque eres paciente de la consulta. Si prefieres no recibir más correos como este, `
    + `<a href="${url}" style="color:#6B6860;text-decoration:underline;">date de baja con un clic</a>. `
    + `Los avisos de tus sesiones (confirmación, pago y recordatorio) te seguirán llegando.</p>`;
}

/** HTML completo de UN correo masivo: logo, "Hola <nombre>,", el texto, "Un saludo," + firma y el pie de baja.
 *  Sin imagen de apertura desde el 10 dic 2026 (hallazgo H3: no se mide por persona). */
export function htmlCorreoMasivo(opts: { nombre: string; cuerpoHtml: string; urlBaja?: string }): string {
  return `
      <div style="font-family:'Inter',sans-serif;max-width:560px;margin:0 auto;padding:2rem;color:#1A1A18;background:#FAF7F4;">
        ${LOGO_HEADER_HTML}
        <p style="font-size:0.9rem;color:#6B6860;margin-bottom:1.5rem;">Hola ${escapeHtml(opts.nombre)},</p>
        <div style="font-size:0.92rem;line-height:1.7;color:#1A1A18;">${opts.cuerpoHtml}</div>
        ${cierreFirmaHtml({ registro: true })}
        ${pieBajaHtml(opts.urlBaja ?? URL_BAJA_EJEMPLO)}
      </div>`;
}

/** Asunto del correo de prueba que va solo a Vale. */
export function asuntoPrueba(asunto: string): string {
  return `[Prueba] ${String(asunto ?? '').trim()}`;
}

export const AVISO_CIERRE_DUPLICADO = "Tu firma ya agrega 'Un saludo,' y tu nombre al final; puedes borrar el cierre de tu texto.";

const quitarTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

// Despedidas típicas al final del texto: "Un saludo", "Saludos cordiales", "Un abrazo grande", "Cariños",
// "Muchos cariños", "Abrazos", y la firma a mano ("Valentina", "Ps. Valentina Orellana", "Vale").
// La línea entera tiene que ser la despedida (anclada al final): "Saludos a quienes se suman" no cuenta.
const NOMBRE = String.raw`(?:ps\s*|psicologa\s+)?(?:valentina|vale)(?:\s+o|\s+orellana(?:\s+\w)?)?`;
const DESPEDIDA_RE = new RegExp(String.raw`^(?:(?:les|te|os)\s+(?:mando|envio|dejo)\s+)?`
  + String.raw`(?:(?:un|una|muchos|muchas|mucho|mucha|mil|gran|grande|fuerte|afectuoso|afectuosos|cordial|cordiales|con|todo|todos|mi|mis)\s+)*`
  + String.raw`(?:saludos?|abrazos?|carinos?|besos?|atte|atentamente|cordialmente)`
  + String.raw`(?:\s+(?:grande|grandes|enorme|enormes|cordial|cordiales|fuerte|fuertes|afectuoso|afectuosos|apretado|para\s+todas?|para\s+todos|a\s+todas?|a\s+todos))*`
  + String.raw`(?:\s+${NOMBRE})?$`);
const FIRMA_A_MANO_RE = new RegExp(String.raw`^${NOMBRE}$`);

/**
 * ¿El texto ya termina con un saludo/despedida o con su nombre? (la firma automática ya los agrega).
 * Solo mira la última línea con texto, y solo si es corta (una despedida, no un párrafo).
 * NO borra nada: el panel solo muestra AVISO_CIERRE_DUPLICADO.
 */
export function terminaConCierre(texto: string): boolean {
  const lineas = String(texto ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const ultima = lineas[lineas.length - 1];
  if (!ultima || ultima.length > 60) return false;
  const l = quitarTildes(ultima.toLowerCase())
    .replace(/[\p{Extended_Pictographic}\p{S}‍️]/gu, ' ') // emojis y símbolos ("Vale 💛")
    .replace(/[.,;:!¡?¿…\-–—"'()*]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!l) return false;
  return DESPEDIDA_RE.test(l) || FIRMA_A_MANO_RE.test(l);
}
