-- 0032_glosa_pareja.sql - glosa de la boleta de pareja (pedida por Vale el 17 dic 2026).
--
-- Ejecutar UNA VEZ en el SQL Editor de Supabase, solo con el visto bueno de Vale.
-- ESTE ARCHIVO ES SOLO ASCII A PROPOSITO (ver 0024): las tildes van como \00f3 (o con tilde).
-- Codigo 0902003 = psicoterapia de pareja (arancel Fonasa MLE, Res. Exenta 54/2020 Minsal).
-- Solo cambia las boletas que se emitan desde ahora; las ya emitidas quedan igual.
-- Los paquetes de 4 sesiones de pareja no se tocan aqui (pendiente su decision).
-- Texto final: Sesion de psicoterapia de pareja, codigo 0902003, duracion 50 minutos (con tildes).
update services_catalog
   set fonasa_description = U&'Sesi\00f3n de psicoterapia de pareja, c\00f3digo 0902003, duraci\00f3n 50 minutos'
 where id in ('54139918-37e4-4428-b477-5eaa77949186',  -- Terapia de pareja Las Condes
              'd2c8bbc1-d2ed-49b5-80f5-c5e6aa37e4e9'); -- Terapia de pareja online
