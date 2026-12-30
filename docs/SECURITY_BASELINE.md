# Security baseline

Esta entrega es una base de desarrollo reforzada, pero todavía no una certificación para
datos clínicos reales en producción.

## Incluido ahora

- Helmet con Content-Security-Policy explícita (sin `unsafe-inline` en scripts, sin frames).
- Validación estricta de entrada (`whitelist` + `forbidNonWhitelisted`).
- Hash de contraseñas con bcrypt (coste 12) y comparación en tiempo constante también cuando
  el email no existe (evita enumeración de usuarios por timing).
- Sesión basada en cookies `httpOnly` + `SameSite=Lax` (ya no en `localStorage`, invisible a XSS).
- Access token JWT de vida corta (15 min) + refresh token opaco de un solo uso con rotación:
  cada `/auth/refresh` invalida el token anterior y emite uno nuevo. Si un token ya revocado
  se reutiliza (señal de robo/filtración), se revoca toda la familia de sesiones derivadas de
  ese login.
- Cookies de sesión (`access_token`, `refresh_token`, `portal_access_token`) host-only de la API,
  sin `Domain`; solo `csrf_token` y `portal_csrf_token` llevan `COOKIE_DOMAIN` para que la web los lea.
  Las rutas del portal usan `PortalCsrfGuard`, que solo acepta `portal_csrf_token`; las del personal,
  `CsrfGuard`, solo `csrf_token`. El portal no emite ni borra `csrf_token`. Test: `portal-csrf.security-spec.ts`. Limpieza de las
  cookies antiguas: antes de la salida de Vercel `access_token` y `refresh_token` llevaban
  `Domain=COOKIE_DOMAIN`, y si conviven con las nuevas el navegador envía las dos, `cookie-parser`
  coge la antigua (revocada) y el refresh lo trata como reutilización (revoca la familia, 401 cada
  15 min durante hasta 7 días). Por eso, con `COOKIE_DOMAIN` definido, cada login, refresh, MFA y
  logout borra también esas cookies antiguas con su mismo ámbito (`Domain` + `path` `/` y
  `/api/v1/auth`) antes de poner las nuevas sin `Domain`. Test: `auth-cookies-legacy-domain.security-spec.ts`.
- Cambio de contraseña de los profesionales (`POST /auth/change-password`, pantalla
  `/settings/security`): exige la contraseña actual y, con MFA activo, un código TOTP no usado
  (no acepta códigos de recuperación); OWNER/ADMIN/THERAPIST sin MFA reciben 403
  `MFA_SETUP_REQUIRED` y los tokens del portal, 401. Política: 12 caracteres mínimo y 72 bytes
  UTF-8 máximo, bcrypt coste 12. En una sola transacción guarda el nuevo hash, revoca **todos**
  los refresh tokens del usuario, audita `USER_PASSWORD_CHANGED` (sin correo, IP ni user agent)
  y emite una sesión nueva para el navegador actual. En la misma transacción sube
  `User.tokenVersion` y guarda `passwordChangedAt`: los access tokens ya emitidos en otros
  dispositivos dejan de valer en su siguiente petición (ver el punto siguiente).
- Revalidación del access token en **cada** petición (`JwtAuthGuard` → `assertActiveSession`):
  además de firma y caducidad, exige contra la BD que la membresía del workspace del token siga
  `ACTIVE` y que el claim `tv` del token coincida con `User.tokenVersion`. Si no, 401 con código
  estable `SESSION_REVOKED` (la web renueva con el refresh token o vuelve al login). Suben
  `tokenVersion`: el cambio de contraseña, desactivar el MFA (el token vivo decía
  `mfaEnabled=true`) y **activar el MFA** (condición de Argos, panel de plataforma): `mfa/confirm`
  sube `tokenVersion`, revoca **todos** los refresh tokens del usuario (ninguna sesión abierta sin
  segundo factor puede renovarse con `mfaEnabled=true`) y, como esa misma petición acaba de verificar
  contraseña + TOTP, emite una sesión nueva solo para el navegador que lo activa. Los demás
  dispositivos vuelven al login. Los tokens emitidos antes de existir `tv` cuentan como versión 0. Login,
  refresh y `/auth/me` ignoran membresías que no estén `ACTIVE`.
- Baja de un miembro del equipo (`POST /workspace-members/:userId/remove`, OWNER/ADMIN; ADMIN solo
  sobre THERAPIST/ASSISTANT; nadie a sí mismo ni al último OWNER): la membresía pasa a `REMOVED`
  con fecha, autor y motivo de lista cerrada (CHECK `REMOVED ⇔ removedAt`); **no se borra** ni la
  fila ni el `User`, así que la autoría y la auditoría se conservan. En una transacción, serializada
  por workspace y con el lock de la agenda del profesional: revoca sus refresh tokens de ese
  workspace, cierra sus accesos excepcionales (`MEMBER_REMOVED`), rechaza sus solicitudes de cita
  pendientes, desactiva su reserva desde el portal y audita `MEMBER_REMOVED` con recuentos. La
  reserva del portal revalida bajo ese mismo lock (409 `BOOKING_UNAVAILABLE`). Con destino (o más
  tarde con `POST :userId/reassign`), sus procesos ACTIVE/PAUSED y las citas futuras sin proceso,
  de esos procesos o de un proceso abierto que ya sea del destino pasan a otro profesional clínico activo, con 409 si choca con su agenda
  (`REASSIGN_SCHEDULE_CONFLICT`) o si ya tiene un proceso abierto con el paciente
  (`REASSIGN_PROCESS_CONFLICT`). El resumen interno de esas citas (`internalSummary`) se archiva
  cifrado tal cual, con su autor, en `SessionPrivateNote`, y el campo vivo queda vacío, en la misma
  transacción; ni la respuesta ni la exportación administrativa dicen en qué citas lo había. Mismas
  reglas que las notas internas del proceso, abajo: sin vía de lectura hoy, y entra en H1.
  `MEMBER_WORK_REASSIGNED` guarda ids de procesos y citas, sin nombres.
  Las notas internas de un proceso tienen autor: al reasignarlo, sus `internalNotes` pasan
  cifradas tal cual a `ClinicalProcessPrivateNote` (con `authorId`) y el campo vivo queda vacío
  para el nuevo profesional, que ni las lee, ni las pisa, ni ve que existen (auditado como
  `CLINICAL_PROCESS_PRIVATE_NOTES_ARCHIVED`, solo ids; ese evento no sale en la exportación
  administrativa). El `updatedAt` de un proceso o de una cita solo lo recibe su autor, y los
  procesos se ordenan siempre con `CLINICAL_PROCESS_ORDER`, nunca por `updatedAt`. Las notas
  archivadas **no tienen hoy ninguna vía de lectura**: ningún endpoint ni exportación devuelve su
  contenido ni su recuento, y nadie las lee consultando la BD directamente. Su devolución a la
  consulta depende de la futura exportación clínica completa **H1**, que deberá incluir en el
  mismo apartado las `internalNotes` vivas y `ClinicalProcessPrivateNote` con su autor, solo para
  el OWNER con reautenticación, con auditoría por proceso (ids) y excluidas siempre de la
  exportación del paciente (art. 18.3 Ley 41/2002) y de la de un THERAPIST. **H1 es requisito
  antes de que un cliente real se dé de baja o pida la devolución de sus datos.** La lectura de un
  proceso ajeno por un co-terapeuta queda auditada (`CLINICAL_PROCESS_READ_NOT_AUTHOR`).
  Mientras no se reasigne ("decidir después"), los avisos de mensajes del portal y los
  recordatorios dirigidos al miembro dado de baja se reenvían a los OWNER/ADMIN activos del
  espacio; los selectores de profesional, la reserva y los destinatarios de avisos solo usan
  membresías `ACTIVE`.
- **`updatedFields` en la auditoría:** guarda solo los campos enviados en la petición (`sentFields`).
  Los registros anteriores a este cambio **no son fiables** en historia clínica, objetivos, informes,
  tareas, plantillas y consentimientos: podían incluir campos que no se habían enviado. No se
  reescriben, porque la auditoría no se modifica; no deben usarse para afirmar que alguien editó un
  campo concreto. En la exportación administrativa, los eventos clínicos de otras personas salen sin
  `updatedFields` y solo con las claves de una lista permitida (`exports.service.ts`); una
  clave nueva en esos eventos no sale hasta añadirla a la lista, y `updatedFields` no sale en
  ningún evento ajeno salvo el de plantillas. Un tipo de entidad clínica nuevo hay que añadirlo a
  `CLINICAL_ENTITY_TYPES`.
- Protección CSRF con patrón *double-submit cookie* en los endpoints que modifican estado.
- Rate limiting: 5 intentos/minuto en login y registro; 10/minuto en refresh; 100/minuto global. Va por
  IP y en memoria de cada instancia.
- **Espera por cuenta en el login del personal** (`apps/api/src/auth/login-lock.ts`), guardada en `User` y
  común a todas las instancias: al 5.º fallo seguido, 15 minutos. Los intentos durante la espera no la
  alargan. Desde una IP con la que esa cuenta abrió sesión en los últimos 30 días se puede entrar durante la
  espera. Las sesiones abiertas no se ven afectadas. La respuesta es siempre el mismo 401. Auditoría
  `USER_LOGIN_LOCKED` en la misma transacción, sin actor y sin el correo. La quitan un acceso correcto fuera
  de la espera, el cambio de contraseña y `users:set-password`.
- **Espera por cuenta en el login del portal** (`apps/api/src/portal/portal-login-lock.ts`): mismos 5 fallos
  y 15 minutos, con un solo `UPDATE` condicionado. El mismo 401 con cuenta en espera, desactivada o
  inexistente, y con paciente archivado o bloqueado. Auditoría `PORTAL_LOGIN_LOCKED`, una por espera, en la
  misma transacción, sin actor, correo ni contraseña. Límite por IP de 5 intentos/minuto, como el del personal.
- **Rutas públicas opcionales apagadas por defecto** (404 salvo `"true"` exacto,
  `apps/api/src/config/public-endpoints.ts`): `/public/waitlist` con `WAITLIST_ENABLED`; la solicitud por QR
  (`/public/portal-signup/requests`) con `PORTAL_SIGNUP_ENABLED`; la activación de cuentas del portal
  (`/activation-info` y `/activate`) con `PORTAL_ACTIVATION_ENABLED`. `/docs` solo existe con `API_DOCS_ENABLED="true"`.
- Aislamiento por `workspaceId` aplicado tanto en lectura como en las propias operaciones de
  escritura (defensa en profundidad, no solo una comprobación previa).
- Acceso al contenido clínico decidido en un único punto (`ClinicalAccessService`, falla en
  cerrado y audita las denegaciones como `CLINICAL_ACCESS_DENIED`): solo un miembro con
  `WorkspaceMember.isClinician` (nunca `ASSISTANT`, garantizado también por un CHECK en la BD)
  con proceso **ACTIVO** con el paciente; el autor de un proceso no activo conserva solo la
  lectura de lo suyo. `OWNER`/`ADMIN` por su rol solo ven datos administrativos. Notas internas
  (`ClinicalProcess.internalNotes`, `Session.internalSummary`): solo su autor. Mensajes con el
  paciente: solo quien le trata y solo los de la ventana de sus procesos; el resto, metadatos.
  `isClinician` solo lo cambia el OWNER (auditado) y no da acceso a ningún paciente por sí solo.
  Las vistas generales de Patients/Sessions nunca exponen motivo de consulta, objetivos, notas
  internas ni notas de sesión.
- Citas entre profesionales (`GET /sessions/patient/:patientId/agenda`): un `THERAPIST` que
  trata al paciente ve sus citas con metadatos de agenda y, de las de otros profesionales, solo
  las programadas futuras con id, inicio, fin y nombre del profesional (sin estado, notas,
  proceso, tipo, lugar ni enlace). Quien no lo trata recibe 403 auditado. `OWNER`, `ADMIN` y
  `ASSISTANT` conservan la vista administrativa de la agenda.
- Recepción (`ASSISTANT` y cualquier rol que no sea `OWNER`, `ADMIN` o `THERAPIST`; falla en
  cerrado) no recibe metadatos del proceso clínico (07/11/2026): en agenda y citas
  (`GET /sessions`, `GET /sessions/:id`, agenda del paciente y respuestas de crear, mover, cancelar
  y cerrar) solo `hasClinicalProcess`, sin id, estado, modalidad ni frecuencia del proceso; en
  `GET/PATCH /patients` solo el proceso activo del espacio con id, profesional (sin email) y
  `hasActiveProcess`, sin recuentos, fechas ni procesos de alta o cerrados, y sin
  `clinicalProcessId` en las citas de la ficha. Tests `agenda-reception-process` y
  `patients-reception-process`, y paso 9b del smoke HTTP real con un `ASSISTANT`.
- Avisos en la app al personal cuando cambia una cita (`docs/STAFF_NOTIFICATIONS_API.md`):
  acotados a `workspaceId` y destinatario; lo guardado es genérico y el nombre y la fecha se
  componen al leer con el acceso de agenda de quien lee; el portal nunca devuelve avisos del
  personal. Sin correo ni SMS. Un envío externo futuro solo podrá usar el título y el cuerpo
  guardados. **Pendiente:** retención (propuesta de 90 días) y borrado con la supresión del paciente.
- Cerrar o dar de alta un proceso con citas futuras programadas devuelve 409
  `PROCESS_HAS_FUTURE_SESSIONS` (citas solo como metadatos) salvo `cancelFutureSessions: true`,
  que las cancela en la misma transacción con auditoría por cita. Crear o reprogramar una cita
  exige proceso `ACTIVE` y bloquea la fila del proceso en la misma transacción, igual que el
  cierre: no puede quedar una cita programada nueva en un proceso cerrado.
- Bandeja de mensajes (`GET /messages`): cada fila lleva `therapist` (`id`, `firstName`,
  `lastName`) del proceso activo del paciente, nunca contenido. `OWNER`/`ADMIN` lo ven siempre
  (quién atiende a quién es dato administrativo); un `THERAPIST` solo en los pacientes que trata
  ahora (el autor de un proceso cerrado no averigua quién le sustituye). `ASSISTANT` no accede a
  la bandeja (403), así que tampoco lo ve.
- Texto de los mensajes: solo sale al abrir el hilo (`GET /messages/:id`), en el del portal y en la respuesta al
  enviar. `GET /messages` y `POST /patients/:patientId/conversation` no lo piden a la base de datos ni lo
  descifran: del último mensaje llevan quién lo escribió, cuándo y si está leído.
- Envío de mensajes (`POST /messages/:id` y `POST /portal/messages`): mensaje, aviso y auditoría en una
  transacción. La cabecera opcional `Idempotency-Key` identifica el envío dentro de su espacio, conversación y
  autor: repetirlo devuelve el mensaje guardado sin otro aviso ni otra anotación, con los mismos permisos que la
  primera vez, y con otro contenido responde 409 `MESSAGE_KEY_REUSED`. Test: `messages-key-db.security-spec.ts`.
- Soft delete y auditoría transaccional para altas, modificaciones y archivado de pacientes.

## Cifrado a nivel de campo (en reposo)

AES-256-GCM con IV aleatorio por valor (`apps/api/src/common/crypto/field-encryption.ts`).
La lista de campos cifrados es única y vive en `apps/api/src/common/crypto/clinical-crypto.ts`:
la usan los servicios al escribir y leer, la exportación, el script de migración y los tests
(`encrypted-fields-writes.security-spec.ts` falla si un campo del registro no se escribe cifrado).

| Modelo | Campos cifrados |
|---|---|
| `Patient` | `consultationReason` |
| `ClinicalHistory` | `reasonForConsultation`, `currentProblem`, `personalHistory`, `familyHistory`, `medicalHistory`, `currentMedication`, `primaryDiagnosis`, `riskFactors`, `protectiveFactors`, `clinicalObservations` |
| `TherapyGoal` | `title`, `description` |
| `TherapeuticTask` | `title`, `instructions`, `clinicianNotes`, `reviewComment`, `patientFeedback` |
| `TherapeuticTaskTemplate` | `instructions` |
| `ClinicalProcess` | `consultationReason`, `goals`, `internalNotes` |
| `Session` | `notes`, `internalSummary` |
| `ClinicalAssessment` | `answers` (Json cifrado como texto), `interpretation`, `clinicalNotes`, `result` (JSON cifrado con `totalScore`, `severity`, `riskFlag`) |
| `ClinicalReport` | `content` |
| `PatientDocument` | `description`, `fileName` |
| `ConsentRecord` | `notes` |
| `Message` | `body`, `attachmentName` |
| `User` | `totpSecret` |
| `WaitlistEntry` (lista de espera pública, sin workspace) | `name`, `email`, `tools` (+ `emailHash` HMAC para deduplicar) |

**Fuera del cifrado (decisión consciente o pendiente):**

- `Patient.firstName`, `lastName`, `email`, `phone`, `birthDate`: se buscan y ordenan en BD.
  Protegidos por control de acceso, TLS y cifrado del disco/backups del proveedor.
- Puntuación, gravedad y alerta de riesgo de las escalas: ya no existen columnas en claro
  (`totalScore`, `severity`, `riskFlag` se eliminaron tras migrar su contenido a `result`).
  Consecuencia aceptada: no se puede filtrar ni ordenar por ellas en SQL. El `AuditLog` de
  escalas no las copia y el portal del paciente no recibe `riskFlag`.
- Títulos de documentos, consentimientos, informes y procesos, `Session.location` y
  `videoCallUrl`, `scaleName`, y metadatos (fechas, estados, tipos, ids, `storageKey`, `mimeType`).
- `AuditLog.metadata` no lleva contenido clínico (solo nombres de campo e ids).

**Formatos y claves:**

- `enc:v1:<iv>:<tag>:<ct>` con `FIELD_ENCRYPTION_KEY` (histórico; sigue siendo el formato por
  defecto si no se configura llavero).
- `enc:v2:<kid>:<iv>:<tag>:<ct>` con el llavero `FIELD_ENCRYPTION_KEYS="kid:clave,…"`; se escribe
  siempre con `FIELD_ENCRYPTION_ACTIVE_KID` y se lee con el `kid` del propio valor. Los v1 se
  siguen leyendo con `FIELD_ENCRYPTION_KEY`.
- En producción, sin clave la API lanza al cifrar. Un llavero mal formado o un kid activo
  inexistente lanza siempre.
- Nunca se persiste el marcador `[No se pudo descifrar este contenido]`: `encryptField` responde
  422 si se intenta guardar, y ningún camino re-cifra un valor leído (p. ej. reprogramar una
  sesión solo toca las notas si llegan en la petición).
- Autocomprobación al arrancar (`FieldEncryptionCheckService`): ida y vuelta con la clave activa
  y descifrado del valor cifrado más reciente de varias columnas. Si ninguna muestra se puede
  descifrar, en producción la API no arranca (clave equivocada); solo registra modelo/campo/kid.
- Las notificaciones al paciente (tarea próxima a vencer, consentimiento que caduca) usan texto
  genérico y no copian títulos; el dashboard no selecciona notas de sesión ni títulos de tarea, y sus
  mensajes sin leer son solo los de las ventanas de los procesos de quien consulta (como la bandeja).

**Migración y rotación:** `npm run db:encrypt-fields -- --dry-run` (solo cuenta),
`npm run db:encrypt-fields` (cifra lo que siga en claro) y `-- --rotate` (re-cifra con la clave
activa). Idempotente, por lotes transaccionales con compare-and-set, conserva `updatedAt`,
nunca imprime valores y aborta sin escribir si algún valor cifrado no se puede descifrar.
**Antes de retirar una clave antigua** (`FIELD_ENCRYPTION_KEY` o un kid del llavero): con todas las
instancias de la API ya en la clave nueva, ejecutar `-- --rotate` y repetir `-- --dry-run --rotate`
hasta que todos los campos den `pendientes=0`; si alguno no da 0, otra vez `-- --rotate`. Las tablas
de archivo (`ClinicalProcessPrivateNote`, `SessionPrivateNote`) reciben texto ya cifrado de otra tabla
y se recorren después de su origen. Las copias de seguridad antiguas siguen necesitando la clave
antigua: guardarla fuera de la API mientras se conserven.

**Exportación (arts. 15/20 RGPD):** mismo alcance que la API: quien trata al paciente exporta su
contenido clínico (sin notas internas ajenas); el autor de un proceso no activo, solo lo suyo;
OWNER/ADMIN que no le tratan, 403 (custodia y copia del art. 15 sin terapeuta: pendientes).
THERAPIST nunca exporta facturación. La exportación clínica descifra con los mismos helpers y,
como red de seguridad, descifra cualquier string que aún lleve prefijo `enc:` (registrando solo
la ruta, nunca el valor).

## Lista de espera pública (`/api/v1/public/waitlist`)

Endpoint público, sin sesión ni CSRF, llamado desde la landing estática (módulo `apps/api/src/waitlist/`; contrato en
`docs/WAITLIST_API.md`). No pertenece a ningún workspace y no admite datos de salud.

- CORS propio solo para esa ruta (`WAITLIST_ALLOWED_ORIGINS`, por defecto `https://asepsico.es` y
  `https://www.asepsico.es`, sin credenciales) y además se exige la cabecera `Origin` permitida
  (403 si falta o no coincide). El resto de la API sigue con `WEB_ORIGIN`.
- Anti-abuso sin terceros: rate limit por IP (`req.ip`, `TRUST_PROXY`) de 5 envíos y 80 tokens
  cada 10 min, honeypot `website` (202 idéntico sin guardar) y token de formulario firmado
  (HMAC, sin estado ni cookies) con tiempo mínimo de 3 s y caducidad de 2 h.
- Cuerpo máximo de 16 KB en la ruta (413) y solo JSON (415), antes de los parsers globales.
- Alta solo con `create` (nunca upsert): un email repetido o dos altas simultáneas chocan en el
  índice único de `emailHash` (P2002) y reciben el mismo 202 sin tocar la fila existente.
- **Sin comunicaciones comerciales (política `lista-espera-v3`, 17/10/2026):** el formulario ya no
  tiene la casilla de novedades ni de comunicaciones comerciales, y quien se apunta solo recibe
  mensajes sobre su solicitud y el piloto. La API rechaza con 400 (`WAITLIST_COMMERCIAL_NOT_OFFERED`)
  un alta v3 con `commercialConsentRequested=true`. Decisión de producto: se borra la marca
  `commercialConsentRequested` de las altas anteriores (v2); las columnas `commercialConsent*` y los
  CLI `waitlist:confirm-commercial` / `waitlist:withdraw-commercial` quedan solo por compatibilidad y
  **no se usan**. Ofrecer comunicaciones comerciales en el futuro exigiría una política nueva con
  consentimiento separado y doble opt-in.
- No se guarda IP ni user-agent; el contador del rate limit vive solo en memoria y caduca.
  Logs sin nombre, email, herramientas, hash ni IP (test `waitlist.security-spec.ts`).
- Teléfono (política `lista-espera-v5`, 27/10/2026): obligatorio en la v5; en la v6, según la
  preferencia de contacto (siguiente punto). Las altas nuevas con v1–v4 → 400
  `WAITLIST_POLICY_VERSION_RETIRED` desde el 28/10/2026 (las filas ya guardadas con v2–v4 no
  cambian); normalizado a E.164 con una única función
  (`waitlist-phone.ts`) y cifrado en reposo (registro `waitlistEntry`). Sin hash ni búsqueda por
  teléfono. Nunca en logs, errores, `PlatformAuditLog` ni en el aviso por correo. Solo lo ve
  PLATFORM_ADMIN con MFA en el panel. Se borra con la supresión y la purga, y se puede borrar
  **solo el teléfono** (panel con contraseña o `waitlist:set-phone --clear`, auditado). El CLI
  `waitlist:set-phone` lee email y teléfono por stdin, nunca por argumentos (tests
  `waitlist-phone.security-spec.ts` y `waitlist-phone-db.security-spec.ts`).
- Preferencia de contacto (política `lista-espera-v6`, publicada el 07/11/2026, migración 40;
  retirada desde el 16/11/2026): la v6 exigía `contactPreference` (`PHONE_AND_EMAIL` /
  `EMAIL_ONLY`), sin opción marcada por defecto en el formulario. Con `PHONE_AND_EMAIL` el teléfono
  era obligatorio; con `EMAIL_ONLY` cualquier teléfono → 400 `WAITLIST_PHONE_NOT_ALLOWED`. Las filas
  v6 guardadas se conservan tal cual.
- Política vigente `lista-espera-v7`: teléfono obligatorio (E.164, cifrado); si llega
  `contactPreference` → 400 `WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED`; se guarda `PHONE_AND_EMAIL`
  (`waitlist-v7.security-spec.ts`). La v5 y la v6 están retiradas en el código
  (solo se acepta la v7); `WAITLIST_V5_ACCEPTED_UNTIL` / `WAITLIST_V6_ACCEPTED_UNTIL` se ignoran con un
  aviso en el log (`waitlist-retired-v5-v6.security-spec.ts`). Borrar el teléfono deja la
  preferencia en `EMAIL_ONLY`. La preferencia no va a logs, auditoría ni al aviso interno
  (`waitlist-retired-v5-v6.security-spec.ts`).
- `WAITLIST_SECRET` (obligatorio en producción con la lista encendida) deriva dos subclaves: hash del email y firma del
  token. No se rota: rompe la deduplicación y `waitlist:delete` de las altas previas.
- Gestión solo por CLI: `npm run waitlist:export -- --out <ruta fuera del repo>` (CSV descifrado,
  permisos 600, sin sobrescribir, celdas neutralizadas contra fórmulas) y
  `npm run waitlist:delete -- --email <email>` (vacía todos los datos personales y el hash; deja
  `deletedAt`) y `npm run waitlist:purge` (plazo de 12 meses; tarea mensual en el runbook). Las
  claves de producción solo se usan en ejecuciones puntuales, nunca en un `.env` permanente.

### Aviso interno por correo de altas nuevas (Scaleway como subencargado)

- Módulo `apps/api/src/mail/` y `apps/api/src/waitlist/waitlist-notifier.ts`. Apagado por defecto
  (`WAITLIST_NOTIFY_ENABLED`); con él encendido, la API valida al arrancar la configuración SMTP y,
  si falta algo, no arranca (el error nombra variables, nunca valores).
- **Subencargado:** Scaleway SAS (Transactional Email, región fr-par, UE) para **avisos internos**
  al equipo. El correo **no contiene datos personales del apuntado ni datos de salud**: solo
  recuento de altas nuevas, total activo, fecha y la orden para consultarlas. Destinatario: el Jefe.
- SMTP con TLS obligatorio (465/2465 TLS implícito o 587/2587 con STARTTLS exigido, TLS ≥ 1.2,
  certificado verificado; en Render gratuito se usa 2465 porque bloquea la salida a 25/465/587),
  timeouts cortos (conexión 15 s, saludo 10 s, socket 30 s), AUTH PLAIN, nodemailer con versión exacta fijada, sin acceso a ficheros ni URLs desde el
  mensaje, texto plano sin imágenes ni seguimiento. Credenciales solo en Render.
- `MailService` **solo escribe a los destinatarios internos** de `WAITLIST_NOTIFY_TO` (403 con
  cualquier otro). Escribir a pacientes está fuera de alcance y bloqueado: exigiría un servicio
  aparte que pase por `portalEmailUsableForDelivery` (correo verificado) y revisión de Argos y Lex Psi.
  El test `no-email-sending.security-spec.ts` falla si aparece código de envío fuera de la lista permitida.
- Asíncrono y agrupado (1 aviso cada 10 min), 1 reintento como mucho; los fallos solo dejan en el log
  el tipo de error, nunca destinatario ni contenido. Un fallo de correo nunca afecta al alta.

## Panel privado de la lista de espera (`/api/v1/admin/*`, capacidad `PLATFORM_ADMIN`)

Módulo `apps/api/src/platform/`; contrato en `packages/contracts/src/platform-waitlist.ts`.

- **`PLATFORM_ADMIN` no es un rol de workspace** ni se guarda en la BD. Se asigna **solo** con la
  variable `PLATFORM_ADMIN_EMAILS` de la API (falla cerrado: vacía = nadie). No hay endpoint, DTO,
  pantalla ni seed que la conceda (test estático en `platform-admin.security-spec.ts`).
- Requisitos acumulativos en cada petición: sesión normal válida (`JwtAuthGuard`: firma, caducidad,
  membresía ACTIVE, `tokenVersion`, condiciones), token con `mfaEnabled=true` (como activar el MFA
  cierra las sesiones previas, eso implica una sesión abierta o reemitida con segundo factor),
  cuenta con `totpEnabled=true` **en la BD** (desactivar el MFA quita el acceso al momento) y email
  **de la BD** (no el del token) en la variable.
- **Comparación del email (veto ALTA de Argos):** misma normalización con la que se guardan las
  cuentas (`trim` + minúsculas, **sin NFKC**) e igualdad **exacta** con `User.email`. Tanto las
  entradas de la variable como el email de la cuenta deben ser ASCII imprimible
  (`/^[\x21-\x7e]+@[\x21-\x7e]+$/`); si no, no es admin. Así una cuenta registrada con un homógrafo
  («ａdmin@…» de ancho completo, la ligadura «ﬁ», un punto de ancho completo) nunca coincide con el
  email del admin aunque NFKC los igualara (tests unitario y con BD).
- **Orden obligatorio:** crear la cuenta exclusiva **antes** de poner su email en la variable. Si la
  variable nombrara un email sin cuenta, quien consiguiera registrarse con él (p. ej. con una
  invitación de miembro de su propia consulta) obtendría la capacidad.
- **Cualquier fallo → 404** idéntico al de una ruta inexistente (sin sesión, sesión revocada,
  condiciones pendientes, no admin, MFA desactivado, variable vacía). `PlatformAdminGuard` va antes
  de `CsrfGuard` para que un no admin nunca vea un 403. `GET /admin/me` devuelve solo
  `{ platformAdmin }` a cualquier sesión (para pintar o no el enlace) y no audita.
- **No concede nada clínico ni de workspaces:** no toca roles ni `workspaceId` del token y el módulo
  no lee ni escribe ninguna tabla con `workspaceId`. Test de regresión con la app completa y
  PostgreSQL real (`platform-admin-db.security-spec.ts`): las respuestas de `/patients`,
  `/clinical-processes`, `/sessions` y `/exports` son idénticas siendo o no `PLATFORM_ADMIN`.
- **Cuenta exclusiva:** el `PLATFORM_ADMIN` usa una cuenta propia con MFA cuyo único workspace es
  uno interno vacío ("AsePsico interno"); nunca una cuenta de una consulta ni la del demo.
- `GET /admin/waitlist`: altas activas descifradas (nunca `emailHash`; las suprimidas no aparecen),
  campos no descifrables como `null` + `unreadableFields`, contadores (8 semanas ISO en
  `Europe/Madrid`, origen, situación). `Cache-Control: no-store`, 30/min.
- `POST /admin/waitlist/:id/delete`: reautenticación con contraseña (como las exportaciones), CSRF,
  5/min; misma supresión que `waitlist:delete` (`suppressedData`, por id). 401
  `PLATFORM_REAUTH_FAILED` sin cambios; 404 si no existe o ya estaba suprimida. Pasa por
  `MfaService.runAttempt`: los fallos de contraseña cuentan en el **mismo contador por cuenta** que
  el MFA y el cambio de contraseña (espera creciente, 429 mientras dura); una contraseña correcta lo
  reinicia. Ese contador deja además su fila `PLATFORM_REAUTH_FAILED` `{ reason, failedAttempts }`
  (sin IP) en el `AuditLog` del workspace **propio** del admin (el interno vacío).
- **Auditoría propia `PlatformAuditLog`** (sin `workspaceId`, sin IP ni user-agent), en la misma
  transacción que la operación: `PLATFORM_WAITLIST_VIEWED` `{ activeCount }`,
  `PLATFORM_WAITLIST_ENTRY_SUPPRESSED` `{}` (entityId = id de la fila ya vacía),
  `PLATFORM_REAUTH_FAILED` `{ operation }`, `PLATFORM_ACCESS_DENIED` `{}` (usuario autenticado no
  admin). Nunca nombre, email, hash, herramientas ni contraseña en metadata ni en logs (test).
  Plazo de conservación de esta tabla: pendiente (Lex Psi, P7).
- **`PLATFORM_ADMIN_EMAILS` solo con los cuatro bloqueos resueltos:**
  1. **Proxy de Vercel: resuelto el 26/10/2026.** La web es un export estático en Render Static Site
     y llama directamente a `api.asepsico.es`; comprobación directa de `req.ip`: COINCIDE. Un test
     (`apps/web/test/static-export.spec.ts`) y un paso de CI (`scripts/check-web-static-export.mjs`)
     impiden que vuelvan `output: 'standalone'`, los `rewrites` o `API_INTERNAL_URL`. Pendiente:
     apagar y borrar el proyecto de Vercel (A2).
     Topología actual: navegador → borde de Cloudflare (subencargado de Render, EE. UU.; termina TLS,
     inferido y no verificado) → balanceador de Render → API (Frankfurt). Riesgo conocido M1: con los
     rangos de Cloudflare en `TRUST_PROXY`, una petición desde un Cloudflare Worker puede falsear
     `req.ip` (ver `ops/PILOT_RUNBOOK.md`); no bloquea el piloto demo, sí el primer paciente real.
  2. **Política:** con la `lista-espera-v3` publicada no se puede activar (dice que no hay panel
     web). Primero se publica la `lista-espera-v4` en la landing.
  3. **IP del cliente:** comprobación directa de `req.ip` con resultado COINCIDE, hecha después de
     apuntar `api.asepsico.es` y anotada en el registro del piloto. Resuelto el 26/10/2026 con
     `TRUST_PROXY` = loopback + rangos de Cloudflare (revisión mensual de los rangos).
  4. **CSP sin scripts inline sin hash:** `npm run verify:static-site` TODO OK contra la web
     (meta CSP con hashes por página; `ops/PILOT_RUNBOOK.md`).
- Fase 2 (no implementada): exportación CSV y nota de seguimiento.

## Registro por invitación y aceptación de condiciones

- **Registro cerrado:** `POST /auth/register` solo funciona con una invitación de plataforma de un
  solo uso (`npm run invites:create -- --email x`; solo el hash SHA-256 en la BD, caduca a los 14 días,
  ligada al correo). Cualquier fallo responde 400 neutro `REGISTRATION_NOT_ALLOWED`.
- **Condiciones versionadas** (`apps/api/src/legal/`): en el piloto demo están vigentes las
  condiciones de uso del piloto demo (`PILOT_TERMS`, `demo-1.1`) y la política de privacidad para
  profesionales (`PRIVACY_PRODUCT`, `demo-1.2`, en vigor desde el 27/10/2026). **Pendiente, no
  vigente:** la `demo-1.3` (avisos por email al equipo) va con la rama `feat/email-staff-web`, aún
  sin fusionar en `main`; al publicarse, cada profesional tendrá que aceptarla (428). El contrato art. 28 (`DPA_ART28`) **no** está
  vigente durante el demo (sigue en borrador y no debe haber datos de pacientes); vuelve con el
  piloto real. Cada profesional acepta por sí mismo: el titular al registrarse (`POST /auth/register`)
  y cada miembro invitado al darse de alta (`POST /auth/register/member`). Cada aceptación guarda
  la versión, el hash SHA-256 del texto, la fecha, la IP y el user agent, y se audita en la misma
  transacción. Si hay una versión nueva, cualquier profesional con condiciones pendientes recibe
  428 `TERMS_ACCEPTANCE_REQUIRED` hasta aceptarla (`POST /legal/terms/accept`).
- **Textos sin marcadores en producción:** un texto que conserve cualquier marcador sin rellenar
  (`[NIF]`, `[DOMICILIO]`, `[PENDIENTE DEL DESPACHO]`...) es borrador. Con `NODE_ENV=production`
  registro, alta de miembros y aceptación responden 503 `LEGAL_TERMS_DRAFT`. No hay válvula de
  escape (`LEGAL_ALLOW_DRAFT` se eliminó y se ignora).
- **Datos del titular fuera del repositorio:** `[NIF]` y `[DOMICILIO]` se sustituyen al arrancar con
  `LEGAL_TITULAR_NIF` y `LEGAL_TITULAR_DOMICILIO`, definidas solo en el panel de Render. El NIF se
  valida (DNI/NIE con letra de control) y el domicilio debe ser una línea sin corchetes; si faltan o
  no son válidos, el marcador se queda y el texto sigue en borrador (503). Los valores nunca se
  registran en logs. Cambiar cualquiera de ellos cambia el hash y obliga a aceptar de nuevo.
- **Entorno de prueba:** `GET /api/v1/environment` (público) devuelve `{ demo }`. Solo
  `DEMO_ENVIRONMENT=false` lo pone a `false`; por defecto la web muestra el aviso fijo.
- **Miembros invitados:** aceptan las mismas condiciones vigentes que el titular, y la respuesta de
  `POST /auth/register/member` incluye además la política de privacidad (`privacyNotice`, art. 13
  RGPD), cuya versión queda en la auditoría (`MEMBER_JOINED`).
- **Conservación de la evidencia frente a la supresión:** `TermsAcceptance` referencia a `User` y a
  `Workspace` con `ON DELETE RESTRICT`. La prueba de qué contrato se aceptó, quién lo aceptó y cuándo
  se conserva aunque el usuario pida la supresión, porque es necesaria para la formulación, el
  ejercicio o la defensa de reclamaciones (art. 17.3.e RGPD). Por eso, al suprimir un usuario **no
  se borra su fila de `User`**: se **seudonimiza**. Se sustituyen el correo, el nombre y los
  apellidos por valores no identificativos, se invalidan la contraseña, el MFA y los refresh tokens,
  y se eliminan sus membresías. Así se mantienen las aceptaciones y la auditoría. Plazo de
  conservación (piloto demo): la evidencia de aceptación y la auditoría se conservan **bloqueadas
  3 años** desde el fin de la prueba o la baja, y después se suprimen (política de privacidad del
  demo, apartado 4). **Pendiente:** el procedimiento de purga a los 3 años.
  **TODO (flujo de supresión de cuentas de profesionales):** todavía no existe. Cuando se
  implemente, debe seudonimizar en lugar de borrar, en una transacción auditada, y nunca saltarse el
  `RESTRICT`.

## Alta en el portal con el QR del profesional (`/api/v1/public/portal-signup`)

- **QR fijo por profesional** con token aleatorio de 256 bits, guardado como hash SHA-256 y cifrado;
  solo lo ve, rota o desactiva quien lo gestiona (`ASSISTANT` no gestiona QR ajenos). El QR de un
  profesional dado de baja deja de funcionar.
- **Envío público sin enumeración:** la respuesta es idéntica con token válido, inválido, rotado o
  desactivado y con solicitudes descartadas por límites (10 por IP y hora, 10 por QR y hora, 20
  pendientes por profesional). Cuerpo limitado a 16 KB. Alta con QR solo para mayores de 18; el
  resto, activación manual en persona.
- **Solicitud pendiente cifrada y sin acceso a nada.** Aceptarla, rechazarla o que caduque (14
  días, purga automática cada hora en la API) la borra; la auditoría guarda solo ids y motivos.
- **Vincular a una ficha** con diferencias de correo o teléfono exige confirmación explícita y auditada
  (409 `PORTAL_SIGNUP_CONFIRMATION_REQUIRED`). Si el paciente ya tiene cuenta propia, también desactivada,
  409 `PORTAL_ACCOUNT_ALREADY_EXISTS`: nunca se crea una segunda.
- **Código de activación** (activar, reactivar o restablecer): de un solo uso, 1 hora, en persona y nunca
  por correo. Solo lo recibe quien trata al paciente (proceso ACTIVO, comprobado otra vez dentro de la
  transacción) y solo si la cuenta sigue teniendo el correo que ha comprobado. El resto del equipo prepara,
  acepta altas y desactiva; nadie elige ni ve una contraseña. En la misma transacción se avisa a los demás
  profesionales que tratan al paciente. Lo anulan desactivar, archivar, bloquear y cambiar el correo o el
  modo de acceso, que solo cambia quien trata. Al usarse caen las sesiones anteriores del portal.
- **Cuentas de tutor:** solo se activan con pacientes de ejemplo en el entorno de demostración
  (`guardianActivationOpen`), hasta que tengan su propia información de privacidad.
- La cuenta queda inactiva hasta poner la contraseña. Las páginas públicas del alta y la activación
  sirven `Referrer-Policy: no-referrer` y `X-Robots-Tag: noindex, nofollow`, y la web borra el
  token de la URL al leerlo.
- **Pendiente antes de pacientes reales:** endpoint público con los datos del responsable (hoy la
  pantalla muestra un marcador) y revisión por abogado de los textos v1.0 (borrador).

## Reserva de citas desde el portal: límites de frecuencia

- El límite de 30 peticiones/minuto va **en memoria y por instancia**: con varias instancias el
  límite efectivo se multiplica por su número y se pierde al reiniciar.
- El conteo de 5 solicitudes/hora por cuenta se hace **fuera de la transacción** de alta; dos
  peticiones simultáneas pueden pasarlo a la vez y superar el límite en una o dos solicitudes. Los
  topes de pendientes por paciente y el hueco retenido sí se aplican dentro de la transacción.
- Vale para una sola instancia. **Antes de escalar a varias instancias hay que pasar ambos
  contadores a Redis** (contador atómico con caducidad).

## M1 · Recordatorios de cita por email, visibles en el espacio de prueba

- **No se envía nada a pacientes.** La bandeja de salida sigue cancelando toda entrega `PATIENT_*`
  (`TEMPLATE_UNAVAILABLE`). M1 solo añade la vista previa, el estado por cita y una prueba al
  correo de la propia profesional.
- **Modo prueba solo con `DEMO_ENVIRONMENT=true` exacto** (`patientRemindersTrialMode`, igual que
  la carga de datos de ejemplo). Sin la variable o con cualquier otro valor, `PATCH
  /notifications/patient-reminders` con `enabled: true` y `POST .../test-email` responden 409
  `PATIENT_REMINDERS_PENDING_APPROVAL`.
- **Ajustes** (`GET`/`PATCH /notifications/patient-reminders`): OWNER/ADMIN según el token **y** la
  BD. Las denegaciones se auditan (`PATIENT_REMINDERS_ACCESS_DENIED`) y los cambios llevan un
  `AuditLog` en la misma transacción, con el antes y el después.
- **«Enviarme una prueba»:** el destinatario es siempre el `User.email` de quien la pide, leído de
  la BD, y nunca el de un paciente. Solo se envía con el interruptor del equipo
  (`STAFF_EMAIL_NOTIFICATIONS_ENABLED` + lista blanca), a cuentas no demo y a dominios entregables.
  Límite de 3 en 24 h por usuario y espacio, reservado bajo `pg_advisory_xact_lock` con su
  `AuditLog`. El resultado se audita solo con un código, sin dirección, asunto ni cuerpo.
- **Plantilla** (`notifications/email/patient-reminder-email.ts`): solo para la vista previa, con un
  nombre inventado fijo. No recibe datos de ningún paciente (regla N0-10).
- **Estado por cita** (`GET /sessions/:id/reminder-preview`): solo el estado y la hora, sin email ni
  contenido clínico. El rol se toma de la BD: un THERAPIST solo ve sus citas y, sin membresía
  activa, la respuesta es 403.
- **Lista permitida de `no-email-sending.security-spec.ts`:** se añade
  `src/notifications/patient-reminders.service.ts` (prueba al correo propio, revisada por Argos el
  21/12/2026).

### Requisitos previos a P1 (envío real a pacientes), según Argos (21/12/2026)

1. Un consentimiento propio para los recordatorios por email, en lugar de reutilizar
   `NotificationPreference.emailEnabled`.
2. El «sí» registrado desde la consulta (quién, cuándo, origen), además del portal.
3. El candado del terapeuta («no enviar emails a este paciente»), que recepción y el portal no
   pueden levantar.
4. Al activar P1, una migración que ponga a `false` todos los `Workspace.patientRemindersEnabled`
   (los encendidos en modo prueba no pueden heredarse).
5. Además: visto bueno del abogado y de Argos (decisión del 07/11).

## M2 · «Preparar la sesión» (`GET /sessions/:id/preparation`)

- Es contenido clínico y el acceso se decide **solo** con `ClinicalAccessService`. ASSISTANT recibe
  403 antes de leer la cita. Con TREATING se ve todo menos las notas internas ajenas. La autora de
  un proceso en pausa o cerrado (FORMER_AUTHOR) lo ve en solo lectura y solo lo suyo, y solo de sus
  citas.
- Las notas internas (el resumen interno de la sesión y las notas internas del proceso) solo
  aparecen si eres su autora: la nota y el proceso que se devuelven son siempre los propios.
- Nunca se devuelven las instrucciones ni las respuestas de las tareas, las respuestas, la
  interpretación ni las notas de las escalas, ni el texto de los mensajes (solo el número de no
  leídos).
- Cada apertura se audita (`SESSION_PREPARATION_VIEWED`). No aparece en la agenda ni en los
  listados.
- **Acceso excepcional → 403 (fallo seguro).** `resolveScope` devuelve EXCEPTIONAL antes que
  FORMER_AUTHOR. Por eso, una OWNER clínica que es autora de un proceso cerrado y tiene un acceso
  excepcional abierto con ese paciente recibe 403, aunque sin ese acceso podría preparar sus
  propias citas. Es aceptable: preparar la sesión es del profesional que trata. Si hiciera falta,
  se resolverá en `ClinicalAccessService`, no en el servicio.

## Antes de producción (pendiente)

- MFA para las cuentas de terapeutas/administradores.
- Ejecutar `npm run db:encrypt-fields` en producción tras desplegar (datos previos en claro).
- Gestión de secretos (Vault/Secrets Manager) en vez de variables de entorno planas.
- DPA con proveedores, DPIA, política de retención, exportación y borrado de datos (RGPD).
- Backups verificados con pruebas de restauración periódicas.
- SAST/DAST en CI y pruebas de penetración externas antes del primer cliente real.
- Revisión jurídica RGPD / normativa sanitaria aplicable.
- Rotar `JWT_SECRET` mediante un proceso definido y documentar el plan de respuesta a incidentes.
