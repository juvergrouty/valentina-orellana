-- Glosa de la boleta de pareja (17 dic 2026), pedida por Valentina.
-- Código 0902003 = psicoterapia de pareja (arancel Fonasa MLE, Res. Exenta 54/2020 Minsal).
-- Solo cambia las boletas que se emitan desde ahora; las ya emitidas quedan igual.
-- Los paquetes de 4 sesiones de pareja no se tocan aquí (pendiente su decisión).
update services_catalog
   set fonasa_description = 'Sesión de psicoterapia de pareja, código 0902003, duración 50 minutos'
 where id in ('54139918-37e4-4428-b477-5eaa77949186',  -- Terapia de pareja Las Condes
              'd2c8bbc1-d2ed-49b5-80f5-c5e6aa37e4e9'); -- Terapia de pareja online
