// Ejecuta el respaldo semanal cifrado (ver respaldo.ts para el diseño y las reglas).
// Lo llaman /api/cron/respaldo (pg_cron, domingos) y /api/admin/respaldo ("Enviar ahora").
// Todo en memoria: nada se escribe en disco, en Supabase (salvo el estado sin datos) ni en otra nube.
import { Encrypter } from 'age-encryption';
import { deflateRawSync } from 'node:zlib';
import { supabase } from './supabase';
import { secreto } from './secretos';
import { todayCL } from './dateUtils';
import { enviarRespaldoCifrado } from './email';
import { crearZip, type ArchivoZip } from './transcriptor/zip';
import { recopilarFicha, armarArchivo } from './transcriptor/exportacion';
import { auditar, auditarObligatorio } from './transcriptor/auditoria';
import { registrarAlerta, resolverAlertasPorPrefijo } from './transcriptor/alertas';
import {
  CLAVE_EN_CURSO, CLAVE_ESTADO, CLAVE_LLAVE, CORREO_RESPALDO, ESPERA_MANUAL_MS,
  agruparEnPartes, carpetaFicha, enCurso, esLlavePublicaAge, huellaLlave, leerEstado,
  limpiarSettings, llavePrimaria, nombreRespaldo, tablasDeOpenApi, textoCorreo, textoLeeme,
  type EstadoRespaldo, type FilaSetting, type ResumenRespaldo,
} from './respaldo';

const PAGINA = 1000;
const enc = new TextEncoder();

async function leerSetting(clave: string): Promise<unknown> {
  const { data, error } = await supabase.from('settings').select('value').eq('key', clave).maybeSingle();
  if (error) throw new Error(`settings ${clave}: ${error.message}`);
  return data?.value ?? null;
}
async function guardarSetting(clave: string, valor: string): Promise<void> {
  const { error } = await supabase.from('settings').upsert({ key: clave, value: valor }, { onConflict: 'key' });
  if (error) throw new Error(`settings ${clave}: ${error.message}`);
}

async function leerOpenApi(): Promise<unknown> {
  const url = import.meta.env.SUPABASE_URL;
  const key = secreto('SUPABASE_SERVICE_ROLE_KEY');
  const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: key ?? '', Authorization: `Bearer ${key}`, Accept: 'application/openapi+json' } });
  if (!res.ok) throw new Error(`no se pudo leer la lista de tablas (HTTP ${res.status})`);
  return res.json();
}

async function leerTabla(tabla: string, orden: string[]): Promise<Record<string, unknown>[]> {
  const filas: Record<string, unknown>[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    let q = supabase.from(tabla).select('*');
    for (const c of orden) q = q.order(c, { ascending: true });
    const { data, error } = await q.range(desde, desde + PAGINA - 1);
    if (error) throw new Error(`tabla ${tabla}: ${error.message}`);
    filas.push(...((data ?? []) as Record<string, unknown>[]));
    if (!data || data.length < PAGINA) break;
    if (desde > 2_000_000) throw new Error(`tabla ${tabla}: demasiadas filas`);
  }
  return filas;
}

/** Pacientes con contenido clínico (grabaciones, notas o consentimientos): a ellos se les arma la ficha. */
async function pacientesConFicha(): Promise<{ id: string; name: string | null }[]> {
  const ids = new Set<string>();
  for (const t of ['grabaciones', 'session_notes', 'consents']) {
    const { data, error } = await supabase.from(t).select('patient_id').not('patient_id', 'is', null).limit(50_000);
    if (error) throw new Error(`${t}: ${error.message}`);
    for (const f of data ?? []) if (f.patient_id) ids.add(String(f.patient_id));
  }
  if (!ids.size) return [];
  const { data, error } = await supabase.from('patients').select('id, name').in('id', [...ids]);
  if (error) throw new Error(`patients: ${error.message}`);
  return (data ?? []).map((p) => ({ id: String(p.id), name: (p.name as string | null) ?? null }));
}

export type ResultadoRespaldo = { ok: true; estado: EstadoRespaldo } | { ok: false; error: string; ocupado?: boolean };

export async function ejecutarRespaldo(motivo: 'semanal' | 'manual'): Promise<ResultadoRespaldo> {
  // 1) Llave pública y candado (un solo respaldo a la vez; "Enviar ahora" con espera mínima).
  const llave = String((await leerSetting(CLAVE_LLAVE)) ?? '').trim();
  if (!esLlavePublicaAge(llave)) return { ok: false, error: 'Falta crear la llave de cifrado en el panel (Más → Respaldo de pacientes).' };
  if (enCurso(await leerSetting(CLAVE_EN_CURSO))) return { ok: false, ocupado: true, error: 'Ya hay un respaldo en curso. Espera unos minutos.' };
  if (motivo === 'manual') {
    const previo = leerEstado(await leerSetting(CLAVE_ESTADO));
    if (previo?.ok && Date.now() - Date.parse(previo.at) < ESPERA_MANUAL_MS) {
      return { ok: false, ocupado: true, error: 'Acabas de hacer un respaldo. Espera 10 minutos para otro.' };
    }
  }
  await guardarSetting(CLAVE_EN_CURSO, new Date().toISOString());

  const actor = motivo === 'manual' ? 'vale' : 'cron';
  const fecha = todayCL();
  const huella = huellaLlave(llave);
  try {
    // 2) Todas las tablas (menos las omitidas), settings sin secretos.
    const spec = await leerOpenApi();
    const tablas = tablasDeOpenApi(spec);
    if (!tablas.includes('patients') || !tablas.includes('bookings')) throw new Error('la lista de tablas vino incompleta');
    const archivos: ArchivoZip[] = [];
    let filas = 0;
    let settingsOmitidas = 0;
    for (const t of tablas) {
      let datos = await leerTabla(t, llavePrimaria(spec, t));
      if (t === 'settings') {
        const l = limpiarSettings(datos as FilaSetting[]);
        datos = l.filas;
        settingsOmitidas = l.omitidas;
      }
      filas += datos.length;
      archivos.push({ nombre: `00-tablas/${t}.json`, datos: enc.encode(JSON.stringify(datos)) });
    }

    // 3) Ficha completa de cada paciente con contenido clínico (descifrada en memoria), con bitácora.
    const { almacenamiento } = await import('./transcriptor/almacenamiento');
    const pacientes = await pacientesConFicha();
    let fichas = 0;
    let fichasConError = 0;
    for (const p of pacientes) {
      try {
        await auditarObligatorio(actor, 'exportar', { patientId: p.id, detalle: { fase: 'respaldo', motivo } });
        const ficha = await recopilarFicha(p.id, { db: supabase, leerTranscripcion: (k) => almacenamiento.leerTranscripcion(k), alm: almacenamiento });
        const carpeta = carpetaFicha(p.name, p.id);
        archivos.push({ nombre: `${carpeta}/ficha.pdf`, datos: armarArchivo(ficha, 'pdf').bytes });
        archivos.push({ nombre: `${carpeta}/datos.json`, datos: armarArchivo(ficha, 'json').bytes });
        fichas++;
      } catch (e) {
        fichasConError++;
        console.warn('[respaldo] ficha', p.id.slice(0, 8), e instanceof Error ? e.message.slice(0, 120) : 'error');
      }
    }

    // 4) Repartir en partes que quepan en un correo, comprimir, cifrar y enviar.
    const medidos = archivos.map((a) => ({ ...a, tamano: deflateRawSync(a.datos).length }));
    const partes = agruparEnPartes(medidos);
    let bytesTotal = 0;
    for (let i = 0; i < partes.length; i++) {
      const resumen: ResumenRespaldo = { fecha, tablas: tablas.length, filas, fichas, fichasConError, settingsOmitidas, parte: i + 1, totalPartes: partes.length, huella };
      const zip = crearZip([
        { nombre: '00-LEEME.txt', datos: enc.encode(textoLeeme(resumen)) },
        ...partes[i].map(({ nombre, datos }) => ({ nombre, datos })),
      ]);
      const e = new Encrypter();
      e.addRecipient(llave);
      const cifrado = await e.encrypt(zip);
      bytesTotal += cifrado.length;
      const nombre = nombreRespaldo(fecha, i + 1, partes.length);
      const r = await enviarRespaldoCifrado({
        to: CORREO_RESPALDO,
        subject: `Respaldo cifrado de tu consulta · ${fecha.split('-').reverse().join('-')}${partes.length > 1 ? ` (parte ${i + 1} de ${partes.length})` : ''}`,
        texto: textoCorreo(resumen, cifrado.length),
        filename: nombre,
        contenidoBase64: Buffer.from(cifrado).toString('base64'),
      });
      if (!r.sent) throw new Error(`no se pudo enviar el correo${partes.length > 1 ? ` (parte ${i + 1})` : ''}: ${String(r.reason ?? '').slice(0, 160)}`);
    }

    const estado: EstadoRespaldo = { at: new Date().toISOString(), ok: true, motivo, partes: partes.length, bytes: bytesTotal, tablas: tablas.length, filas, fichas, fichasConError, huella };
    await guardarSetting(CLAVE_ESTADO, JSON.stringify(estado));
    await auditar(actor, 'exportar', { detalle: { fase: 'respaldo_listo', motivo, partes: partes.length, bytes: bytesTotal, fichas, fichasConError } });
    await resolverAlertasPorPrefijo('respaldo:semanal', []);
    return { ok: true, estado };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    console.error('[respaldo] falló:', error);
    const estado: EstadoRespaldo = { at: new Date().toISOString(), ok: false, motivo, huella, error };
    await guardarSetting(CLAVE_ESTADO, JSON.stringify(estado)).catch(() => {});
    await registrarAlerta({ tipo: 'respaldo', clave: 'respaldo:semanal', accion: 'revisar', titulo: 'El respaldo cifrado de pacientes no se pudo enviar', detalle: error });
    await auditar(actor, 'exportar', { resultado: 'error', detalle: { fase: 'respaldo_fallo', motivo, error } });
    return { ok: false, error };
  } finally {
    await guardarSetting(CLAVE_EN_CURSO, '').catch(() => {});
  }
}
