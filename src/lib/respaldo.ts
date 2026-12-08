// Respaldo semanal cifrado de la base de pacientes (pedido por Valentina, 7 dic 2026).
// Partes PURAS (sin red ni base), probadas en respaldo.test.ts. La ejecución está en respaldoEjecutar.ts.
//
// Cómo funciona (resumen para quien lea esto en 2030):
//   • Valentina genera su llave en SU navegador (/admin/respaldo). La llave PRIVADA (AGE-SECRET-KEY-1…)
//     nunca sale de su navegador: ella la guarda en su gestor de claves y en papel. Al servidor solo
//     llega la llave PÚBLICA (age1…), que solo sirve para cifrar.
//   • Cada domingo (pg_cron) el sitio arma un ZIP con todas las tablas + la ficha completa de cada
//     paciente (resúmenes y transcripciones descifrados en memoria), lo cifra con age para esa llave
//     pública y lo manda como adjunto a CORREO_RESPALDO. Nada se guarda en disco ni en otra nube.
//   • Sin la llave privada nadie puede abrir el archivo: ni Google, ni Resend, ni Vercel, ni Claude.
//     Si Valentina pierde la llave privada, los respaldos quedan ilegibles para siempre.
//   • El correo destino está fijo en el código (no se puede cambiar desde el panel) para que una
//     sesión robada del panel no pueda desviar el respaldo a otra casilla.

/** Casilla creada por Valentina el 7 dic 2026 solo para los respaldos. Cambiarla exige cambiar código. */
export const CORREO_RESPALDO = 'respaldo1pacientes@gmail.com';

/** Claves de settings que usa el respaldo (prefijo reservado: el formulario general no las toca). */
export const CLAVE_LLAVE = 'respaldo_llave_publica';
export const CLAVE_ESTADO = 'respaldo_ultimo';
export const CLAVE_EN_CURSO = 'respaldo_en_curso';

/**
 * Gmail recibe hasta 25 MB por correo y el adjunto viaja en base64 (+33 %). Cada parte cifrada se
 * mantiene bajo ~15 MB para que el correo quede bajo ~20 MB con margen.
 */
export const TOPE_PARTE_BYTES = 15 * 1024 * 1024;

/** Un respaldo que quedó "en curso" más de esto se considera caído (Vercel corta a los 300 s). */
export const MAX_EN_CURSO_MS = 10 * 60 * 1000;

/** No se puede apretar "Enviar ahora" más seguido que esto (evita llenar la casilla por error). */
export const ESPERA_MANUAL_MS = 10 * 60 * 1000;

/**
 * Tablas que NO van en el respaldo, con el motivo (se listan también en el LEEME del archivo):
 * secretos de acceso o datos técnicos sin valor clínico ni administrativo.
 */
export const TABLAS_OMITIDAS: Readonly<Record<string, string>> = {
  admin_codigos_respaldo: 'códigos de acceso al panel (secreto)',
  admin_webauthn_desafios: 'desafíos temporales de passkey (técnico, caducan en minutos)',
  transcriptor_bot_sesion: 'sesión del robot de grabación (secreto técnico)',
  transcriptor_webhooks: 'avisos técnicos crudos de proveedores (técnico)',
};

/** Claves de settings que parecen secretos: nunca salen del servidor, ni cifradas. */
const PATRON_SECRETO = /(secret|token|clave|password|passwd|pass_|api_?key|private|privad|refresh|cookie|credencial|_key$|^key_)/i;

export function esClaveSecreta(clave: string): boolean {
  return PATRON_SECRETO.test(String(clave ?? ''));
}

/** Nombres de tabla a partir del OpenAPI de PostgREST (raíz /rest/v1/ con la llave de servicio). */
export function tablasDeOpenApi(spec: unknown): string[] {
  const paths = (spec && typeof spec === 'object' ? (spec as { paths?: Record<string, unknown> }).paths : null) ?? {};
  return Object.keys(paths)
    .filter((p) => /^\/[a-z_][a-z0-9_]*$/i.test(p))
    .map((p) => p.slice(1))
    .filter((t) => !(t in TABLAS_OMITIDAS))
    .sort();
}

export interface FilaSetting { key: string; value: unknown; [k: string]: unknown }

/** Quita de settings toda fila cuya clave parezca un secreto. Devuelve también cuántas se omitieron. */
export function limpiarSettings(filas: FilaSetting[]): { filas: FilaSetting[]; omitidas: number } {
  const quedan = filas.filter((f) => !esClaveSecreta(String(f.key ?? '')));
  return { filas: quedan, omitidas: filas.length - quedan.length };
}

/** Llave pública age X25519: "age1" + 58 caracteres bech32 (sin 1, b, i, o). */
export function esLlavePublicaAge(s: unknown): s is string {
  return typeof s === 'string' && /^age1[02-9ac-hj-np-z]{58}$/.test(s.trim());
}

/** Huella corta para mostrar en el panel y en el correo (los últimos 8 caracteres de la llave pública). */
export function huellaLlave(llave: string): string {
  return llave.trim().slice(-8);
}

export interface ArchivoMedido { nombre: string; tamano: number }

/**
 * Reparte los archivos en partes de hasta `tope` bytes (tamaño ya comprimido). Los archivos que empiezan
 * con "00-" (LEEME y tablas) van siempre en la parte 1. Un archivo más grande que el tope va solo en su
 * propia parte (y el envío avisará si esa parte no cabe en un correo).
 */
export function agruparEnPartes<T extends ArchivoMedido>(archivos: T[], tope = TOPE_PARTE_BYTES): T[][] {
  const primeros = archivos.filter((a) => a.nombre.startsWith('00-'));
  const resto = archivos.filter((a) => !a.nombre.startsWith('00-'));
  const partes: T[][] = [[...primeros]];
  let usado = primeros.reduce((n, a) => n + a.tamano, 0);
  for (const a of resto) {
    const actual = partes[partes.length - 1];
    if (actual.length > 0 && usado + a.tamano > tope) {
      partes.push([a]);
      usado = a.tamano;
    } else {
      actual.push(a);
      usado += a.tamano;
    }
  }
  return partes.filter((p) => p.length > 0);
}

/** "respaldo-pacientes-2026-12-13.zip.age" o "…-parte-2-de-3.zip.age". */
export function nombreRespaldo(fechaYmd: string, parte = 1, total = 1): string {
  const sufijo = total > 1 ? `-parte-${parte}-de-${total}` : '';
  return `respaldo-pacientes-${fechaYmd}${sufijo}.zip.age`;
}

/** Nombre de carpeta de una ficha dentro del ZIP: slug del nombre + 8 primeros del id (evita choques). */
export function carpetaFicha(nombre: string | null | undefined, id: string): string {
  const s = String(nombre ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `fichas/${s || 'sin-nombre'}-${id.slice(0, 8)}`;
}

export interface ResumenRespaldo {
  fecha: string; // YYYY-MM-DD (Chile)
  tablas: number;
  filas: number;
  fichas: number;
  fichasConError: number;
  settingsOmitidas: number;
  parte: number;
  totalPartes: number;
  huella: string;
}

/** Texto del LEEME.txt que va dentro de cada parte. Sin datos de pacientes. */
export function textoLeeme(r: ResumenRespaldo): string {
  const omitidas = Object.entries(TABLAS_OMITIDAS).map(([t, m]) => `  - ${t}: ${m}`);
  return [
    'Respaldo de la consulta de Ps. Valentina Orellana',
    `Fecha: ${r.fecha} · Parte ${r.parte} de ${r.totalPartes}`,
    '',
    'Qué contiene',
    '  00-tablas/   : todas las tablas de la base de datos, una por archivo (JSON).',
    '  fichas/      : la ficha completa de cada paciente con contenido clínico:',
    '                 ficha.pdf (legible) y datos.json (consentimientos, notas, resúmenes',
    '                 y transcripciones ya descifrados, bitácora de accesos).',
    '',
    `Totales: ${r.tablas} tablas, ${r.filas} filas, ${r.fichas} fichas${r.fichasConError ? ` (${r.fichasConError} no se pudieron armar: revisar el panel)` : ''}.`,
    '',
    'Qué NO contiene (a propósito)',
    ...omitidas,
    `  - ${r.settingsOmitidas} ajustes con claves o secretos de conexión (tabla settings).`,
    '  - Audios de las sesiones (se borran después de transcribir).',
    '',
    'Cómo se abre',
    '  1. En el panel: Más → Respaldo de pacientes → "Abrir un respaldo".',
    '  2. Elige este archivo .age y pega tu llave privada (empieza con AGE-SECRET-KEY-1).',
    '  3. Todo ocurre en tu navegador: la llave no se envía a ningún lado.',
    '  Sin el panel: con el programa libre "age" (https://age-encryption.org):',
    '     age -d -i llave.txt respaldo.zip.age > respaldo.zip',
    '',
    `Llave pública usada (últimos 8 caracteres): ${r.huella}`,
    '',
    'Contiene datos sensibles de salud (Ley 20.584 y Ley 19.628/21.719). La ficha clínica se',
    'conserva al menos 15 años. Guarda el archivo descifrado solo en un lugar seguro y bórralo',
    'cuando termines de usarlo.',
  ].join('\n');
}

export interface EstadoRespaldo {
  at: string; // ISO
  ok: boolean;
  motivo: 'semanal' | 'manual';
  partes?: number;
  bytes?: number;
  tablas?: number;
  filas?: number;
  fichas?: number;
  fichasConError?: number;
  huella?: string;
  error?: string;
}

export function leerEstado(valor: unknown): EstadoRespaldo | null {
  if (valor == null || valor === '') return null;
  try {
    const o = typeof valor === 'string' ? JSON.parse(valor) : valor;
    if (o && typeof o === 'object' && typeof (o as EstadoRespaldo).at === 'string') return o as EstadoRespaldo;
  } catch { /* valor dañado: como si no hubiera */ }
  return null;
}

/** ¿Hay un respaldo corriendo ahora? (marca con fecha; si es muy vieja, se considera caída). */
export function enCurso(valor: unknown, ahora = Date.now()): boolean {
  const t = Date.parse(String(valor ?? ''));
  return Number.isFinite(t) && ahora - t < MAX_EN_CURSO_MS;
}

/** Texto plano corto para el correo (sin datos de pacientes). */
export function textoCorreo(r: ResumenRespaldo, bytes: number): string {
  const mb = (bytes / 1024 / 1024).toFixed(1).replace('.', ',');
  return [
    `Respaldo cifrado de tu consulta del ${r.fecha}${r.totalPartes > 1 ? ` (parte ${r.parte} de ${r.totalPartes})` : ''}.`,
    '',
    `Contiene ${r.tablas} tablas, ${r.filas} filas y ${r.fichas} fichas completas. Tamaño: ${mb} MB.`,
    r.fichasConError ? `Atención: ${r.fichasConError} fichas no se pudieron armar esta vez. Revisa el panel.` : '',
    '',
    'El adjunto está cifrado: solo se abre con tu llave privada, desde el panel (Más → Respaldo de pacientes → Abrir un respaldo).',
    `Llave pública usada: …${r.huella}`,
    '',
    'No reenvíes este correo ni descargues el adjunto en computadores ajenos.',
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}

/**
 * Columnas de la llave primaria de una tabla según el OpenAPI de PostgREST (marca "<pk/>" en la
 * descripción de la columna). Sirven para ordenar al leer por páginas (sin orden, PostgREST puede
 * repetir o saltarse filas entre páginas).
 */
export function llavePrimaria(spec: unknown, tabla: string): string[] {
  const defs = (spec && typeof spec === 'object' ? (spec as { definitions?: Record<string, { properties?: Record<string, { description?: string }> }> }).definitions : null) ?? {};
  const props = defs[tabla]?.properties ?? {};
  return Object.entries(props).filter(([, p]) => String(p?.description ?? '').includes('<pk/>')).map(([c]) => c);
}
