# Runbook de piloto de AsePsico

## Antes de incorporar usuarios

1. Confirmar HTTPS, dominio y cookies seguras.
2. Ejecutar migraciones y generar Prisma Client.
3. Crear un backup y restaurarlo en una base aislada.
4. Verificar cuentas, roles, consentimiento y pacientes de prueba.
5. Ejecutar typecheck, tests de seguridad y smoke test.
6. Confirmar responsable de incidencias y ventana de soporte.
7. **Bloqueante:** comprobación directa de la IP del cliente (sección "Comprobación directa de
   `req.ip`" más abajo) con resultado "coincide" y anotado en el registro del piloto.

## Topología de producción y IP del cliente

```
navegador ──HTTPS──> Render Static Site (apps/web exportada, app.asepsico.es): solo HTML/JS
navegador ──HTTPS──> api.asepsico.es
navegador ──HTTPS──> borde de Cloudflare (subencargado de Render; termina TLS, inferido) ──> balanceador de Render ──HTTP──> API NestJS
                                                                   (servicio web asepsico-api, Frankfurt)
API ──red privada de Render──> Render Postgres (PG18, Frankfurt)
```

- La web es un export estático de Next (`output: 'export'`, sin servidor ni proxy `/api/v1`):
  el navegador llama directamente a `NEXT_PUBLIC_API_URL` (CORS limitado a `WEB_ORIGIN`, con
  credenciales), así que la IP que ve la API es la del navegador del usuario. Por el Static Site
  no pasa ningún dato de salud.
- `app.` y `api.` son el mismo sitio (`asepsico.es`): las cookies `SameSite=Lax` viajan en las
  llamadas `fetch` con credenciales. `COOKIE_DOMAIN=.asepsico.es` es obligatorio para que la web
  pueda leer `csrf_token` y `portal_csrf_token`; sin él, ninguna mutación pasa el control CSRF. Las cookies de sesión
  (`access_token`, `refresh_token`, `portal_access_token`) son host-only de `api.`.
- Los ids de la query solo se aceptan con forma de cuid (`queryId` en `apps/web/lib/routes.ts`).
- Las pantallas con id usan query string (`/patients/view/?id=…`, `/agenda/session/?id=…`, ver
  `apps/web/lib/routes.ts`). Las URL antiguas (`/patients/<id>/…`) las redirige el 404.
- **Quién termina TLS (revisión C4 de Argos, 26/10/2026):** la conexión del navegador con
  `api.asepsico.es` entra por la red de **Cloudflare, Inc.** (EE. UU.), que Render usa delante de sus
  servicios web y que figura en su lista de subencargados. Que haga falta confiar en los rangos de
  Cloudflare para que `req.ip` coincida implica que Cloudflare añade `X-Forwarded-For`, y eso solo lo
  hace un proxy HTTP que **descifra** la conexión: el TLS del cliente lo termina, con toda
  probabilidad, el borde de Cloudflare (que puede estar fuera de la UE), no el balanceador de Render.
  **Inferido, no verificado con documentación de Render** (pregunta abierta a Render). Consecuencia:
  la conexión va cifrada desde el navegador, pero **no de extremo a extremo** hasta la API.
- Render documenta que el puerto del servicio **no es accesible directamente desde Internet**. La IP
  real se lee de `X-Forwarded-For`; cada proxy **añade** a esa cabecera, no la reinicia, de modo que
  las entradas de la izquierda las puede escribir el cliente.
- **Valor en producción desde el 26/10/2026:** `TRUST_PROXY` = `loopback` + los rangos publicados de
  Cloudflare (lista en la tabla de variables). Express recorre `X-Forwarded-For` de derecha a
  izquierda, se salta los saltos de confianza y `req.ip` es la primera IP que no es de Cloudflare: la
  del cliente. Comprobación directa: **COINCIDE** el 26/10/2026. Nunca `true` (la API se niega a
  arrancar): con `true` `req.ip` sería la entrada más a la izquierda, inventable, y el `@Throttle`
  por IP de `/auth/login`, `/auth/register` y `/auth/login/mfa` se esquivaría cambiando la cabecera.
- **Riesgo conocido M1 (Argos, A VERIFICAR, no bloquea el piloto demo; sí el primer paciente
  real):** quien envíe la petición desde un Cloudflare Worker sale con una IP de Cloudflare, que es de
  confianza, y puede poner un `X-Forwarded-For` inventado: `req.ip` sería esa IP inventada y podría
  esquivar el límite por IP. Lo amortiguan el MFA obligatorio de los profesionales y el bloqueo por
  cuenta del MFA; recepción y portal no tienen MFA obligatorio. Pendiente: probarlo con un Worker de
  pruebas (Dora) y, si se confirma, límite por email normalizado en login y portal (Bruno).
- **Revisión mensual de los rangos (B1):** el primer día laborable de cada mes, comparar
  `https://www.cloudflare.com/ips-v4` y `/ips-v6` con el valor de `TRUST_PROXY` en Render. Si
  Cloudflare añade un rango que no está en la lista, `req.ip` pasa a ser la IP de Cloudflare y todos
  comparten contador (5 intentos/min bloquean el login de todos). Si cambia: actualizar la variable
  (con confirmación del Jefe), redesplegar, repetir la comprobación directa y anotar fecha y
  resultado (sin IPs) en el registro del piloto.
- Si algún día se pone otro proxy delante (Cloudflare propio con dominio personalizado en modo
  proxied, un CDN…), el número de saltos cambia: ver el checklist de cambios de DNS/dominio.
- Lo verificado en documentación oficial de Render es que el puerto no es accesible directamente
  y que la IP del cliente se lee de `X-Forwarded-For`. **No** está documentado cuántas entradas
  añade la cadena Cloudflare → balanceador de Render: por eso el valor de `TRUST_PROXY` se confirma
  con la comprobación directa de abajo, no se da por supuesto.

### Web (Render Static Site)

- Build: `npm ci && npm --workspace @asepsico/web run build` · Publish directory: `apps/web/out`.
- Variable: `NEXT_PUBLIC_API_URL=https://api.asepsico.es/api/v1` (pública; se incrusta en el build).
- Cabeceras (Settings → Headers), aprobadas por Argos. Ruta `/*`:
  ```
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://api.asepsico.es; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
  ```
  Ruta `/_next/static/*`: `Cache-Control: public, max-age=31536000, immutable`.
  Además, lo que en Vercel daba `headers()` de `next.config.mjs` (con `output: 'export'` Next no
  lo aplica):
  ```
  /*                X-Robots-Tag: noindex, nofollow     (la app no se indexa; la landing es asepsico.es)
  /portal/alta/*    Cache-Control: no-store             (alta por QR: el token va en el fragmento)
  /portal/activar/* Cache-Control: no-store
  /admin/*          Cache-Control: no-store             (panel privado de la lista de espera)
  ```
  `no-referrer` (global) porque el id va en la query y el token del alta en el fragmento. `'unsafe-inline'` en la cabecera queda solo
  como respaldo: el `postbuild` de la web (`apps/web/scripts/csp-hashes.mjs`) escribe en cada HTML una
  `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-…'…">` con los
  hashes de sus scripts inline (Next exportado los mete sin nonce y cambian en cada build, por eso no
  caben en una cabecera fija). El navegador aplica cabecera **y** meta: un script inline sin hash no se
  ejecuta. Si el `postbuild` no puede poner la meta en una página con scripts inline, el build falla.
- Comprobación (tras cada cambio de cabeceras, dominio o despliegue relevante): `npm run verify:static-site`
  (`scripts/verify-static-site.mjs`: cabeceras globales, meta CSP con hashes, 404 propia sin reescritura
  SPA, rutas sin barra, `no-store`/`noindex`/`no-referrer` en `/portal/alta/`, `/portal/activar/` y
  `/admin/lista-espera/`, caché de `/_next/static/` y CORS de la API: un origen ajeno nunca autorizado).
  Antes de cambiar `WEB_ORIGIN`, con `-- --antes-del-corte`.
- **Nunca** añadir en Render una regla de reescritura `/* → /index.html` (SPA): rompería la 404 propia
  (y la redirección de URL antiguas) y serviría la app con 200 en cualquier ruta.
- Los QR de alta y los enlaces de activación usan el origen de la página (`window.location.origin`):
  un QR descargado desde otro dominio (p. ej. `*.vercel.app`) apunta allí. Tras el cambio de dominio,
  volver a descargar el QR desde `https://app.asepsico.es/settings/portal-qr/` (el token no cambia).

### Variables en el servicio web de Render

| Variable | Valor en producción | Nota |
|---|---|---|
| `NODE_ENV` | `production` | Cookies `secure` y `trust proxy` por defecto. |
| `WEB_ORIGIN` | `https://app.asepsico.es` | CORS con credenciales y enlaces de invitación. |
| `COOKIE_DOMAIN` | `.asepsico.es` | Solo para `csrf_token` y `portal_csrf_token` (la web los lee). Las cookies de sesión son host-only de la API. Rompe cualquier web servida fuera de `asepsico.es`. |
| `TRUST_PROXY` | `loopback,` + rangos de Cloudflare | Lista separada por comas, sin espacios: `loopback`, IPv4 `173.245.48.0/20, 103.21.244.0/22, 103.22.200.0/22, 103.31.4.0/22, 141.101.64.0/18, 108.162.192.0/18, 190.93.240.0/20, 188.114.96.0/20, 197.234.240.0/22, 198.41.128.0/17, 162.158.0.0/15, 104.16.0.0/13, 104.24.0.0/14, 172.64.0.0/13, 131.0.72.0/22` e IPv6 `2400:cb00::/32, 2606:4700::/32, 2803:f800::/32, 2405:b500::/32, 2405:8100::/32, 2a06:98c0::/29, 2c0f:f248::/32` (cloudflare.com/ips, consultado el 27/10/2026). Revisión mensual (B1). Comprobación directa: COINCIDE el 26/10/2026. |
| `WAITLIST_ENABLED` | `true` en la demo | Solo `true` exacto. Sin ella, la lista de espera responde 404. **Ponerla antes de fusionar** (orden debajo de la tabla). |
| `PORTAL_SIGNUP_ENABLED` | `true` en la demo | Solo `true` exacto. Sin ella, las solicitudes de alta por QR responden 404. **Ponerla antes de fusionar** (orden debajo de la tabla). |
| `PORTAL_ACTIVATION_ENABLED` | `true` en la demo | Solo `true` exacto. Sin ella, ningún paciente puede activar su cuenta del portal con el código de su profesional (404). **Ponerla antes de fusionar** (orden debajo de la tabla). |
| `API_DOCS_ENABLED` | sin poner | Solo `true` exacto publica `/docs`. |
| `WAITLIST_SECRET` | secreto aleatorio (`openssl rand -base64 32`) | Obligatorio con la lista encendida: sin él la API no arranca. **No se rota** (rompe la deduplicación y la supresión de las altas previas). Lista de espera (ver `docs/WAITLIST_API.md`). |
| `WAITLIST_ALLOWED_ORIGINS` | vacío | = `https://asepsico.es,https://www.asepsico.es`. Solo afecta a `/public/waitlist`. |

**Orden para publicar los interruptores y la espera del login** (Render publica al fusionar y no migra):

1. Variables en Render: `WAITLIST_ENABLED=true`, `PORTAL_SIGNUP_ENABLED=true` y `PORTAL_ACTIVATION_ENABLED=true`.
2. Migración `20261230100000_staff_login_lock` en la base de datos (`prisma migrate deploy`). Es aditiva:
   la versión publicada sigue funcionando con ella.
3. Fusión a `main`.

**Sin la migración, el login del personal falla** (faltan las columnas nuevas de `User`). No se fusiona
hasta que el paso 2 haya terminado bien.

La API valida `TRUST_PROXY` al arrancar; un valor mal escrito hace fallar el despliegue (Render
mantiene la versión anterior en marcha). El log de arranque muestra
`trust proxy: proxies de confianza: loopback, 173.245.48.0/20, …`.

### Comprobación manual tras cada despliegue (sin secretos)

Usa un email **inexistente** y una contraseña inventada: no se exponen credenciales reales y no se
bloquea ninguna cuenta. Sustituye `API` por la URL pública de la API.

```bash
API="https://<url-publica-de-la-api>/api/v1"
BODY='{"email":"ratelimit-check@example.com","password":"no-es-una-password-real"}'

# 1) Seis intentos desde tu IP: los 5 primeros 401, el sexto 429.
for i in 1 2 3 4 5 6; do
  curl -s -o /dev/null -w "%{http_code}\n" -X POST "$API/auth/login" \
    -H 'Content-Type: application/json' -d "$BODY"
done

# 2) Inmediatamente después, con X-Forwarded-For inventado y distinto en cada intento:
#    TODOS deben seguir en 429. Si alguno devuelve 401, la cabecera del cliente está
#    cambiando la IP del throttle: parar el piloto y revisar TRUST_PROXY.
for fake in 203.0.113.1 203.0.113.2 203.0.113.3; do
  curl -s -o /dev/null -w "%{http_code}\n" -X POST "$API/auth/login" \
    -H 'Content-Type: application/json' -H "X-Forwarded-For: $fake" -d "$BODY"
done
```

3) Orientativo, **no sustituye** a la comprobación directa: sin esperar al minuto, un intento
   desde otra red (p. ej. el móvil con datos, sin wifi) debería devolver 401. Ojo: puede dar un
   falso "todo bien" si `req.ip` fuera la IP del edge de Cloudflare, porque dos redes distintas
   suelen entrar por edges distintos y no comparten contador aunque la configuración sea errónea.

No pegues en tickets ni en el repo las respuestas completas ni cabeceras con cookies.

### Comprobación directa de `req.ip` (bloqueante antes del piloto)

Objetivo: confirmar que la IP que la API guarda es **la del operador**, no la de un proxy. Se hace
tras cualquier cambio de DNS/dominio o de `TRUST_PROXY` (también tras actualizar los rangos de
Cloudflare en la revisión mensual).

**Por qué también es RGPD:** `req.ip` es la IP que la API registra junto a cada sesión
(`RefreshToken.ipAddress`, rellenado desde `meta()` en `apps/api/src/auth/auth.controller.ts`).
`AuditLog` tiene la columna `ipAddress`; hoy ningún código la rellena, pero si se rellena saldrá
de `req.ip` igual. Si `req.ip` fuera la IP de un proxy, la trazabilidad de accesos (quién entró y
desde dónde) sería inservible ante un incidente o una solicitud del titular; si fuera una entrada
inventable, sería falsificable.

Requisitos: una **cuenta de prueba ficticia** del workspace de pruebas (nunca la de un profesional
real ni datos de pacientes) y acceso de lectura a la BD de producción. Es solo lectura, pero es
acceso a producción: pedir confirmación al Jefe antes.

1. Desde el equipo del operador, inicia sesión con la cuenta de prueba en la web de producción
   (completando el MFA si el rol lo exige): el `RefreshToken` se crea al terminar el login.
2. En la misma red y sin VPN, ejecuta lo siguiente. No imprime ni la IP ni la URL de la BD; la
   URL externa de la BD se copia del panel de Render y se lee sin eco, así no queda en el
   historial:

```bash
read -rs PROD_DB_URL   # pegar la "External Database URL" de Render y pulsar Enter
TEST_EMAIL='cuenta-de-prueba@example.com'   # la cuenta ficticia usada en el paso 1

MY_IP4=$(curl -4 -s https://api.ipify.org || true)
MY_IP6=$(curl -6 -s https://api6.ipify.org || true)

# Consulta de solo lectura: la sesión de psql no puede escribir.
DB_IP=$(printf '%s\n' "SELECT rt.\"ipAddress\" FROM \"RefreshToken\" rt JOIN \"User\" u ON u.id = rt.\"userId\" WHERE u.email = :'email' ORDER BY rt.\"createdAt\" DESC LIMIT 1;" \
  | PGOPTIONS='-c default_transaction_read_only=on' psql "$PROD_DB_URL" -X -q -At -v email="$TEST_EMAIL")
DB_IP=${DB_IP#::ffff:}
unset PROD_DB_URL

if [ -z "$DB_IP" ]; then echo "SIN DATO: no hay sesión reciente de la cuenta de prueba";
elif [ "$DB_IP" = "$MY_IP4" ] || [ "$DB_IP" = "$MY_IP6" ]; then echo "COINCIDE: TRUST_PROXY correcto";
else
  echo "NO COINCIDE"
  { curl -s https://www.cloudflare.com/ips-v4; echo; curl -s https://www.cloudflare.com/ips-v6; } \
    | DB_IP="$DB_IP" python3 -c 'import ipaddress,os,sys; ip=ipaddress.ip_address(os.environ["DB_IP"]); print("ES DE CLOUDFLARE" if any(ip in ipaddress.ip_network(l.strip()) for l in sys.stdin if l.strip()) else "NO ES DE CLOUDFLARE")'
fi
unset DB_IP MY_IP4 MY_IP6
```

3. Interpretación:
   - **COINCIDE** → `TRUST_PROXY` es correcto. Anotar en el registro del piloto: fecha,
     "comprobación directa de req.ip: coincide, TRUST_PROXY=loopback+Cloudflare". **Nunca anotar la IP.**
   - **NO COINCIDE + ES DE CLOUDFLARE** → falta un rango de Cloudflare en la lista (todos los
     usuarios entrando por ese borde compartirían contador). Con confirmación del Jefe: añadir los
     rangos que falten de cloudflare.com/ips a `TRUST_PROXY` en Render, redesplegar, repetir los
     pasos 1 y 2 de la comprobación anterior (deben seguir en 429) y repetir esta comprobación hasta
     obtener COINCIDE. Rollback: volver al valor anterior de `TRUST_PROXY` (anotado antes del cambio).
   - **NO COINCIDE + NO ES DE CLOUDFLARE** (u otro resultado raro, p. ej. IP privada de Render) →
     no abrir el piloto; escalar a Dora/Argos con el resultado, sin la IP.
   - **SIN DATO** → el login no terminó o se usó otra cuenta; repetir el paso 1.

### Checklist de cambios de DNS / dominio personalizado (bloqueante)

Antes de dar por cerrado cualquier cambio de dominio o DNS de la API:

- [ ] ¿El dominio de la API pasa por un Cloudflare **propio** en modo *proxied* (nube naranja), un
      CDN u otro proxy? Si es así, sus IPs tienen que estar en `TRUST_PROXY`: si no, la API vería la
      IP de ese proxy y todos los usuarios compartirían el límite de login.
- [ ] Repetir la comprobación manual (pasos 1 y 2) y la comprobación directa de `req.ip` antes de
      enrutar tráfico real por el dominio nuevo, y ajustar `TRUST_PROXY` según el resultado.
- [ ] Actualizar `WEB_ORIGIN`/`COOKIE_DOMAIN` si cambia el dominio, y anotar el resultado (sin IPs).

### Trabajo futuro (no implementado)

- **CSP: quitar también `'unsafe-inline'` de la cabecera de Render.** Hecho el 23/10 con meta por
  página (ver "Web (Render Static Site)"); quitarlo de la cabecera exigiría la unión de todos los
  hashes en una cabecera que cambia en cada build. Revisar si Render permite cabeceras desde el repo.

- **Límite por cuenta en `/auth/login`.** Hecho: espera por cuenta guardada en la BD (ver
  `docs/SECURITY_BASELINE.md`). El límite por IP sigue en memoria de cada instancia.
- **Opción `CF-Connecting-IP`.** Si Render confirmara por escrito (documentación o soporte) que
  **todo** el tráfico pasa por Cloudflare y que esa cabecera la fija Cloudflare sobrescribiendo
  la del cliente, se podría ofrecer como fuente de la IP en lugar de contar saltos. Hoy Render no
  la documenta, así que no se usa.
- **Paso `verify-mfa-concurrency` del CI.** Cuando `scripts/verify-mfa-concurrency.mjs` esté en
  `main` (PR #9), quitar la condición "si existe el script" del paso de
  `.github/workflows/ci.yml` para que su ausencia vuelva a hacer fallar el job.

## Importación de pacientes: comportamientos conocidos (Argos, B1 y B2)

Solo puede importar un profesional clínico según la BD (criterio de E1: THERAPIST siempre;
OWNER/ADMIN solo con `isClinician`; ASSISTANT nunca). Cada intento denegado queda auditado como
`PATIENT_IMPORT_FORBIDDEN` con el rol y la operación, sin datos del fichero.

- **B1. El permiso se comprueba al empezar el lote, no bloque a bloque.** La confirmación
  comprueba el permiso una vez, al empezar, y después procesa el lote por bloques. Si a alguien
  le quitan el rol clínico (o lo pasan a ASSISTANT) con una confirmación en curso, esa confirmación
  termina. Las llamadas siguientes (reintentar un lote PARTIAL, deshacer, ver, listar) sí reciben
  403. Si hay que cortar un lote en marcha, retirar el permiso no basta: hay que esperar a que
  termine y deshacerlo, o seguir el apartado "Incidente".
- **B2. Un OWNER/ADMIN al que le quitan `isClinician` ya no puede deshacer sus lotes.** Deshacer
  pasa por la misma comprobación: recibe 403 (auditado) aunque el lote sea suyo y siga dentro de
  la ventana de 7 días. Los pacientes y procesos importados se quedan. Antes de quitar
  `isClinician` a un OWNER/ADMIN, revisar si tiene lotes recientes que quiera deshacer y hacerlo
  primero. Si ya se le quitó, decidir con el responsable del piloto cómo seguir (por ejemplo,
  devolverle `isClinician` de forma temporal y auditada para deshacer); no hay un deshacer
  administrativo.

## Baja de un miembro: notas internas del profesional anterior

- Al reasignar los procesos de un profesional dado de baja, sus notas internas se archivan en
  `ClinicalProcessPrivateNote` (cifradas, con su autor). **Hoy no tienen ninguna vía de lectura**:
  ningún endpoint ni exportación devuelve su contenido ni su recuento, y **nadie las lee
  consultando la BD directamente** (tampoco el operador de la plataforma).
- El resumen interno de las citas futuras que cambian de profesional se archiva igual, en
  `SessionPrivateNote`, con las mismas reglas.
- Su devolución a la consulta depende de la futura exportación clínica completa **H1**: mismo
  apartado que las `internalNotes` vivas, con autor, solo OWNER con reautenticación, auditoría por
  proceso (ids) y siempre excluidas de la exportación del paciente (art. 18.3 Ley 41/2002) y de la
  de un THERAPIST. **H1 es requisito antes de que un cliente real se dé de baja o pida la
  devolución de sus datos.**

## Alta por QR: caducidad de las solicitudes (14 días)

- Las solicitudes de alta en el portal (`PortalSignupRequest`) sin respuesta caducan a los 14 días y
  se **borran** con auditoría `PORTAL_SIGNUP_REQUEST_EXPIRED` (solo ids, sin datos personales).
- **Purga automática dentro de la API** (`PortalSignupCleanupService`), sin coste ni cron externo:
  una vez unos 10 s después de arrancar (sin bloquear el arranque) y después **cada hora**, en todos
  los espacios. Es idempotente (varias instancias a la vez no son un problema) y no hace nada con
  `NODE_ENV=test`. Si falla, solo deja un aviso en el log con el tipo de error
  (`Purga de solicitudes de alta fallida (...)`), nunca datos. Si ese aviso se repite, revisar la
  conexión a la base de datos y lanzar la purga manual.
- Además, la API purga las de un espacio cada vez que alguien lista o recibe solicitudes de ese espacio.
- **Respaldo manual** (todos los espacios): `npm run portal-signup:purge`. Solo necesita
  `DATABASE_URL`, es idempotente y solo imprime el recuento. Se ejecuta desde el clon de despliegue
  con la URL leída con `read -rs` (como los CLI de la lista de espera) y `unset` al terminar. Ya no
  hace falta ejecutarla cada semana: solo si el aviso de fallo se repite o tras una caída larga.
- No se usa GitHub Actions para esta purga: el repositorio es público y exigiría guardar
  `DATABASE_URL` de producción en GitHub y abrir la base a las IP de los runners.

## Backups

- Frecuencia recomendada para piloto: diaria.
- Retención inicial: 30 días.
- Cifrado: el volumen o repositorio de destino debe estar cifrado.
- Prueba de restauración: semanal durante el piloto.
- Nunca guardar dumps en el repositorio Git.

## Borrar un espacio entero del piloto demo (A3: baja o fin de la prueba)

Compromiso publicado: el contenido se borra en 30 días como máximo; regla interna (Lex, 24/11/2026):
ejecutarlo **en los 7 días siguientes** a la petición o al fin de la prueba. Solo en el despliegue con
`DEMO_ENVIRONMENT=true` (el piloto real tendrá otro procedimiento).

**Cuándo:** cuando la titular ya haya pedido la baja o la prueba haya terminado, **nunca con ella dentro**
(una petición en curso podría escribir justo antes del final). El comando lo comprueba después y avisa.

Siempre con `DEMO_ENVIRONMENT=true` y con `PLATFORM_ADMIN_EMAILS` igual que en la API
(`PLATFORM_ADMIN_EMAILS=` si no hay ninguno): sin ella no arranca, y nunca borra un espacio con un
administrador de la plataforma (p. ej. «AsePsico interno»).

1. Simulación (no escribe; imprime el **id** del espacio y recuentos):
   `DEMO_ENVIRONMENT=true PLATFORM_ADMIN_EMAILS=… DATABASE_URL=… npm run db:purge-workspace -- --owner-email <correo de la titular>`
   (o `--workspace-id <id>`).
2. Comprobar que el id y los recuentos son los de esa persona. Borrar con la misma orden más
   `--yes --confirm-workspace-id <id que imprimió la simulación>`. Si falta o no coincide (p. ej. una
   errata en el correo resolvió otro espacio), sale con código 2 sin escribir nada. Todo va en una
   transacción: si algo falla, no se borra nada.
3. Anotar en `ops/registro-piloto.md` la fecha y el **id** del espacio (sin correos ni nombres).
4. Si termina con **código 3** («han aparecido filas del espacio»), repetir con
   `--workspace-id <id> --again --yes --confirm-workspace-id <id>`.

**Tras restaurar una copia**, antes de reabrir el servicio, para cada id de `registro-piloto.md`:
`… npm run db:purge-workspace -- --workspace-id <id> --again` (simulación) y después con
`--yes --confirm-workspace-id <id>`. `--again` solo acepta `--workspace-id` y vale tanto si el espacio
vuelve a estar entero como si ya estaba marcado como borrado.

Qué hace: borra todo lo del espacio (pacientes de ejemplo y propios, procesos, sesiones, notas,
mensajes, documentos, citas, facturas, portal, invitaciones, avisos, disponibilidad...). Conserva
bloqueados `TermsAcceptance` y `AuditLog`. Cada usuaria se queda solo con id y correo («Cuenta
eliminada»), sin contraseña utilizable, sin MFA, sin sesiones y sin membresía; si no tiene aceptaciones
ni auditoría, se borra. El espacio queda como «Espacio eliminado» con `purgedAt`. Registra
`WORKSPACE_PURGED` solo con recuentos. Se niega si algún usuario es miembro de otro espacio.

- **Almacenamiento:** AsePsico no guarda archivos (los documentos solo tienen una referencia de texto):
  no hay nada que borrar fuera de la BD.
- **Copias:** lo borrado sigue hasta 30 días en las copias de Render. Si se restaura una, antes de
  reabrir el servicio hay que repetir este borrado con cada id de `registro-piloto.md`.
- **La misma persona no puede volver a registrarse con ese correo** (sigue en la cuenta mínima).

## Restablecer la contraseña o el MFA de un profesional (operador)

El profesional puede cambiar su contraseña desde **Seguridad → Cambiar contraseña**, pero no hay
«He olvidado mi contraseña». Para rotar las cuentas demo o restablecer el acceso de una profesional
del piloto (manual de onboarding §3.7) se usa el CLI auditado, desde un clon con `npm ci` y
`npm run db:generate` (no hace falta desplegarlo). **Nunca un `UPDATE` a mano.**

```bash
read -rs DB_URL && export DB_URL
# Cuentas demo (por defecto solo acepta User.isDemo = true):
DATABASE_URL="$DB_URL" npm run users:set-password -- --email recepcion.demo.xxxx@example.test
DATABASE_URL="$DB_URL" npm run users:set-password -- --email terapeuta.demo.xxxx@example.test --reset-mfa
# Profesional real del piloto (el correo se pide al ejecutar, no queda en el historial):
DATABASE_URL="$DB_URL" npm run users:set-password -- --allow-non-demo [--reset-mfa]
```

- Muestra si la cuenta es demo y el espacio y el rol de cada membresía `ACTIVE`, y pide volver a
  escribir el correo; si no coincide, aborta. Con una cuenta real pide además escribir `VERIFICADA`
  (petición desde su correo registrado + videollamada en la que se la reconoce, §3.7). Después pide
  la contraseña nueva dos veces sin mostrarla (mínimo 14 caracteres, máximo 72 bytes). Exige una
  terminal: nunca por argumentos ni por tubería. Cualquier opción desconocida (`--password`,
  `--allow-dev-secret`…) aborta antes de conectar.
- En una transacción: hash bcrypt (coste 12), sube `tokenVersion` (los accesos abiertos dejan de
  valer al momento), `passwordChangedAt`, pone a cero `mfaFailedAttempts` y `mfaLockedUntil`, revoca
  todos los `RefreshToken` y deja un `AuditLog` `USER_PASSWORD_RESET_CLI` por espacio activo
  (`entityId` = id del usuario, sin correo, IP ni secretos).
- `--reset-mfa`: borra además el TOTP y los códigos de recuperación (`USER_MFA_RESET_CLI`). Con rol
  OWNER, ADMIN o THERAPIST, la API responde `403 MFA_SETUP_REQUIRED` hasta que lo configure de nuevo
  en el siguiente acceso. Orden en la llamada de §3.7: entra con la contraseña temporal, activa el
  MFA y después cambia la contraseña en **Seguridad**.
- La contraseña temporal se dice de palabra en la videollamada, nunca por escrito.
- Si el cambio responde a una posible filtración, antes se revisa quién usó la cuenta y, si hay
  accesos ajenos, se trata como incidente (sección siguiente).

## Recuperar el acceso de una cuenta en espera (5 fallos de contraseña, 15 minutos)

La pantalla dice siempre «Credenciales incorrectas»: no avisa de la espera. Se confirma en `AuditLog`:
`USER_LOGIN_LOCKED` (profesional) o `PORTAL_LOGIN_LOCKED` (paciente), con la hora. No se toca la base de datos
a mano.

**Primero, esperar 15 minutos** desde esa hora sin probar. Los intentos durante la espera no la alargan. Se
entra después con la contraseña de siempre. Si salen esperas seguidas sin que la persona lo haya intentado,
alguien está probando su contraseña: seguir también «Incidente».

**Profesional que no puede esperar:**
1. Si tiene otra sesión abierta, puede seguir trabajando en ella: la espera solo afecta a iniciar sesión.
2. Desde la conexión (IP) con la que inició o renovó sesión en los últimos 30 días puede entrar durante la
   espera con su contraseña correcta.
3. Si no la recuerda: `users:set-password` con la verificación de identidad de la sección anterior. Pone una
   contraseña nueva, cierra sus sesiones y **quita la espera**. También la quita cambiar la contraseña desde
   una sesión abierta (Ajustes).

**Paciente que no puede esperar, o que no recuerda la contraseña:**
1. Quien lo trata genera un código nuevo en la ficha del paciente y se lo da en persona. Al usarlo y elegir
   contraseña, **la espera se quita**. Requiere `PORTAL_ACTIVATION_ENABLED=true`. El código caduca en 1 hora.
2. **Cambiar la contraseña desde el portal con la sesión abierta NO quita la espera**: la sesión abierta sigue
   funcionando, pero para volver a entrar hay que esperar o usar un código nuevo.
3. En el portal no hay excepción por conexión conocida.

Si aparece «Too Many Requests» es el límite por IP (5 intentos por minuto): basta con esperar un minuto.

## Incidente

1. Detener la operación afectada sin borrar evidencias.
2. Registrar hora, alcance, usuarios y datos potencialmente afectados.
3. Rotar secretos cuando exista sospecha de compromiso. La clave de cifrado de campos no se retira
   hasta que `npm run db:encrypt-fields -- --dry-run --rotate` dé `pendientes=0` en todos los campos
   (`docs/SECURITY_BASELINE.md`, «Migración y rotación»).
4. Restaurar únicamente desde una copia verificada.
5. Documentar causa, corrección y medidas preventivas.

## Lista de espera pública (asepsico.es)

Contrato y detalles en `docs/WAITLIST_API.md`.

- **Host de la API para la landing: a confirmar por Dora** (`asepsico-api.onrender.com` no está
  verificado). Es configurable en la landing y debe coincidir con `connect-src` de su CSP.
- **Casilla de novedades retirada (política `lista-espera-v3`, desde el 17/10/2026).** No se envía
  **nada comercial** (ni novedades ni ofertas) a nadie de la lista de espera: solo mensajes sobre su
  solicitud y el piloto. La marca `commercialConsentRequested` de las altas anteriores (v2) se borra
  por decisión de producto; anotar la fecha de ejecución en el registro del piloto (sin datos
  personales). `waitlist:confirm-commercial` y `waitlist:withdraw-commercial` siguen existiendo por
  compatibilidad, pero **no se ejecutan**. Un segundo envío del formulario con el mismo email no
  cambia nada.
- **Claves de producción solo en ejecuciones puntuales de los CLI** (`waitlist:export`,
  `waitlist:delete`, `waitlist:purge`): se pasan en la línea de la orden y se descartan al
  terminar; nunca en un `.env` permanente, en el perfil del shell ni en el repo.
- **`WAITLIST_SECRET` no se rota.**

### Aviso por correo de altas nuevas (Scaleway Transactional Email)

Cuando alguien se apunta, la API envía al Jefe un correo **sin datos del apuntado** con asunto
«Nuevo apunte en la lista de espera»: cuántas altas nuevas hay, el total activo, la fecha y cómo
consultarlas (`waitlist:export`). Como mucho **1 aviso cada 10 minutos** con el recuento acumulado.
Las altas repetidas y el honeypot no avisan. Está **apagado por defecto**.

**Activarlo (una vez):**
1. En Scaleway (región fr-par), comprobar que el dominio `notificaciones.asepsico.es` aparece como
   verificado en Transactional Email. Mientras no lo esté, los envíos fallan (solo queda un aviso en el log).
2. Crear una **API key** asociada a una aplicación IAM con una política que dé solo
   `TransactionalEmailEmailSmtpCreate` (enviar por SMTP; es el mínimo, preferible a
   `TransactionalEmailFullAccess`) y **solo** sobre el proyecto `asepsico-prod`. Ningún otro permiso.
   Anotar en el registro del piloto la fecha y el ID de la clave (nunca la clave secreta). El ID del
   proyecto (para `MAIL_SMTP_USER`) está en Transactional Email → dominio → Overview (credenciales
   SMTP) y en Project Dashboard → Settings.
3. En Render → servicio de la API → Environment:
   - `MAIL_SMTP_HOST=smtp.tem.scaleway.com`
   - `MAIL_SMTP_PORT=2465` (TLS implícito). **No usar 587 ni 465 en el plan gratuito de Render:** desde
     septiembre de 2025 bloquea la salida a los puertos SMTP 25, 465 y 587 y el aviso nunca llega (en el
     log sale `Aviso de lista de espera no enviado (Error ETIMEDOUT)` o similar a los ~15 s). Scaleway
     acepta los alternativos 2465 (TLS implícito) y 2587 (STARTTLS); la API admite 587, 465, 2587 y
     2465, siempre con TLS ≥ 1.2 y certificado verificado. En un plan de pago de Render vale cualquiera.
   - `MAIL_SMTP_USER=` ID del proyecto `asepsico-prod`
   - `MAIL_SMTP_PASSWORD=` clave secreta de la API key (se pega una vez y no se vuelve a mostrar)
   - `MAIL_FROM=AsePsico <avisos@notificaciones.asepsico.es>`
   - `WAITLIST_NOTIFY_TO=` el correo del Jefe
   - `WAITLIST_NOTIFY_ENABLED=true`
4. Guardar y dejar que Render redespliegue. Si falta algo, la API **no arranca** y el log dice qué
   variable falta (sin mostrar valores): corregir y volver a guardar.

**Probarlo:** apuntarse en la landing con un correo de prueba propio. En menos de un minuto llega el
aviso. Después, borrar esa alta con `npm run waitlist:delete -- --email <correo de prueba>`. Si no
llega: buscar en el log de Render `Aviso de lista de espera no enviado (...)` (solo trae el tipo y el
código de error; `ETIMEDOUT`/`ECONNECTION` suele ser un puerto bloqueado: comprobar `MAIL_SMTP_PORT=2465`)
y revisar el panel de Scaleway (dominio verificado, cuota, clave).

**Rotar la clave** (cada 6–12 meses, o ya si se sospecha una fuga): crear una API key nueva con la
misma política → cambiar `MAIL_SMTP_PASSWORD` en Render → probar con un alta de prueba → **borrar la
clave antigua** en Scaleway → anotar la fecha en el registro del piloto.

**Apagarlo:** `WAITLIST_NOTIFY_ENABLED=false` en Render (el resto de variables puede quedarse).

**Límites conocidos:** el agrupado vive en memoria. En el plan gratuito la API se duerme: un aviso
pendiente puede perderse al dormir o al reiniciar (aceptado: las altas siguen en la base de datos
y `waitlist:export` las muestra todas). Un fallo de envío se reintenta una sola vez; nunca afecta al alta.

### Avisos por email al equipo y a pacientes (bandeja de salida)

Código: `apps/api/src/notifications/email/`. La API procesa la bandeja cada 5 min (tarea interna; en
Render basta una instancia, y con varias no se envía doble: reserva `SKIP LOCKED` + advisory lock por
espacio). Variables en `.env.example` (sin valores aquí):

- `STAFF_EMAIL_NOTIFICATIONS_ENABLED` / `PATIENT_EMAIL_NOTIFICATIONS_ENABLED`: apagadas por defecto.
  Son el interruptor de emergencia: cualquier valor distinto de `true` corta ese grupo en la siguiente
  pasada; lo pendiente caduca (staff: 12 h) y no sale tarde.
- `PATIENT_EMAIL_WORKSPACE_ALLOWLIST`: obligatoria para pacientes (vacía = ninguno). Hasta el OK de
  Lex, Argos y el abogado, como mucho el espacio de demos.
- `PATIENT_MAIL_FROM`: opcional; vacía = la dirección de `MAIL_FROM` con nombre visible neutro.
- `EMAIL_OUTBOX_SCHEDULER=off` desactiva la tarea en una instancia.

**Encendido de los emails al equipo (condición de Lex C1):** la privacidad de profesionales demo-1.3 se
publica en el MISMO despliegue que pone `STAFF_EMAIL_NOTIFICATIONS_ENABLED=true`, no después. Antes:
Argos OK y DPA de Scaleway archivado (C2).

**Comprobación tras encender:** en `AuditLog`, una fila `EMAIL_OUTBOX_PASS` por espacio y pasada con
recuentos (`emailsSent`, `failed`, `cancelled`…). Los logs solo llevan id de entrega y código.

**Regla (Argos C1, 08/11/2026): los tests con BD nunca se ejecutan contra una base con el worker de email
y un SMTP encendidos.** `RACE_DATABASE_URL` apunta siempre a una base desechable a la que no está
conectada ninguna API con `EMAIL_OUTBOX_SCHEDULER` activo y `MAIL_SMTP_*` configurado (nunca producción
ni staging con correo real). Defensa adicional, no sustitutiva: los tests solo usan correos del dominio
reservado `destinatario.test` (RFC 6761), que no puede entregarse; el filtro de dominios reservados (Dora
R1) solo lo deja pasar dentro de Jest y por llamada explícita del test, sin variable de entorno.

**Pendiente (Argos, 07/11/2026; no implementado):**

- **B2 · envío «al menos una vez».** Si la API cae después de que el SMTP acepte un correo y antes de
  marcarlo `SENT`, al vencer la reserva (30 min) esa entrega se reintenta: el destinatario puede recibir
  el mismo aviso dos veces. No puede salir a otra persona ni con otro contenido. Se acepta para el
  equipo; revisar antes de encender pacientes (p. ej. Message-ID determinista por entrega).
- **B4 · retención.** `NotificationDelivery` y los avisos del equipo no se purgan todavía. Propuesta:
  90 días (como los avisos de cambio de cita), en la tarea de purga por plazo de conservación.
  Borrado: las entregas caen en cascada con su `Notification`; la purga del espacio de demos borra los
  avisos con paciente y los `APPOINTMENT_REQUEST` de sus miembros, pero no las preferencias de email de
  esos miembros ni otros avisos sin paciente. No existe borrado completo de un espacio en el código:
  cuando exista, debe incluir `Notification` (y con ella las entregas) y `NotificationPreference` por
  `workspaceId`.

### Panel privado de la lista de espera (`/admin/lista-espera`)

Sustituye al uso diario de `waitlist:export` / `waitlist:delete` (los CLI siguen valiendo). Solo lo
ve quien esté en `PLATFORM_ADMIN_EMAILS` **y** tenga el MFA activo; para cualquier otro la API
responde 404.

> **NO rellenar `PLATFORM_ADMIN_EMAILS` en Render todavía.** Solo cuando se cumplan las CUATRO cosas:
> 1. ~~`/api/v1` ya **no** pasa por el proxy de Vercel.~~ **Cumplida el 26/10/2026** (corte de la
>    sesión 6: la web es un export estático en Render y llama directamente a `api.asepsico.es`).
>    Pendiente aparte: apagar y borrar el proyecto de Vercel (A2, sesión 7).
> 2. La landing ya publica la política **`lista-espera-v4`** (con la v3 publicada no se activa: dice
>    que no hay panel web).
> 3. La **comprobación directa de `req.ip`** (sección "Comprobación directa de `req.ip`") da
>    **COINCIDE**, hecha **después** de apuntar `api.asepsico.es` y de quitar el proxy de Vercel, y
>    está anotada (fecha y resultado) en el registro del piloto. **Cumplida el 26/10/2026** con
>    `TRUST_PROXY` = loopback + rangos de Cloudflare. Si faltara un rango, `req.ip` sería la IP del
>    borde y el límite de intentos de la contraseña del panel no sería por cliente.
> 4. La CSP efectiva de la web no permite scripts inline sin hash: `npm run verify:static-site`
>    da TODO OK contra `https://app.asepsico.es` (meta CSP por página, ver "Web (Render Static
>    Site)").
>
> Se puede crear la cuenta exclusiva (paso 1) antes; la variable (paso 2), no.

**1. Crear la cuenta exclusiva de administración (una vez).** No uses tu cuenta de una consulta ni la
del demo: el panel ve datos personales y esa cuenta debe servir solo para esto.
1. Elegir un correo propio que no tenga ya cuenta en AsePsico (p. ej. un alias tuyo dedicado).
2. `DATABASE_URL=… WEB_ORIGIN=https://<web> npm run invites:create -- --email <ese correo> --created-by cli:cesar`
   (orden puntual, sin `.env` permanente; el enlace sale una vez).
3. Abrir el enlace y registrarse con ese correo, una contraseña larga y única (gestor de
   contraseñas) y como nombre del espacio **«AsePsico interno»**. Si el formulario pregunta si atiendes pacientes, responder que no.
   No crear pacientes ni invitar a nadie en ese espacio: debe quedarse vacío.
   **El espacio «AsePsico interno» no debe tener nunca ningún otro miembro** (ni titulares, ni
   terapeutas, ni recepción): si alguien más entrara en él, compartiría consulta con la única
   cuenta que ve la lista de espera. Revisarlo en Ajustes → Equipo al activar el panel y cada mes.
4. Activar la verificación en dos pasos (la app la exige al OWNER) y guardar los códigos de
   recuperación en el gestor de contraseñas. Al activarla se cierran las demás sesiones de esa
   cuenta (otros navegadores vuelven al login); la del navegador donde la activas sigue abierta.

**2. Activar la variable** (solo con los cuatro bloqueos de arriba resueltos y la cuenta del paso 1
ya creada: nunca poner en la variable un email que aún no tenga cuenta, porque quien se registrara
con él obtendría el acceso). Escribir el email exactamente como se registró, solo con caracteres
ASCII (sin acentos ni caracteres especiales; si los tiene, la API lo ignora y nadie entra). En
Render → servicio de la API → Environment:
`PLATFORM_ADMIN_EMAILS=<el correo de la cuenta exclusiva>` (uno solo; nunca el de una cuenta de
consulta). Guardar y dejar que redespliegue. Sin la variable, o vacía, nadie entra.

**3. Comprobar.** Con la cuenta exclusiva: la barra lateral (en escritorio) muestra
«Administración › Lista de espera» y
`/admin/lista-espera` carga. Con cualquier otra cuenta: sin enlace y 404. Desactivar el MFA de la
cuenta exclusiva quita el acceso al momento (volver a activarlo para recuperarlo).

**Uso.** Suprimir un alta pide tu contraseña (los fallos cuentan para el bloqueo temporal de la
cuenta, como los del código de verificación) y no se puede deshacer (misma supresión que
`waitlist:delete`). Cada consulta y cada supresión quedan en `PlatformAuditLog` sin datos
personales (consulta por SQL de solo lectura si hace falta). No copies datos fuera del panel.

**Teléfono (política `lista-espera-v5`).** El panel muestra el teléfono descifrado (enlace `tel:`)
y el contador «Sin teléfono». El aviso por correo de altas nuevas **no** lo lleva. Si alguien pide
que no le llamen más (también durante la llamada), borrar **solo el teléfono**, sin sacarle de la
lista: desde el panel (acción «Borrar teléfono», pide tu contraseña, como la supresión;
`POST /api/v1/admin/waitlist/:id/phone/delete`) o por CLI. Plazo máximo: un mes (política v5,
apartado 7); mejor en el acto. Cada borrado queda en `PlatformAuditLog`
(`PLATFORM_WAITLIST_PHONE_CLEARED`, sin el número).

**`waitlist:set-phone`** (los apuntados v2–v4 que den su teléfono respondiendo al correo, **solo
después de publicar la v5**, y correcciones). Desde el clon de despliegue, con las claves de
producción en la propia orden y nunca el email ni el teléfono como argumentos:

```bash
read -rs PROD_DB_URL; read -rs WL_SECRET; read -rs FIELD_KEY   # las de la API en Render
read -rs WL_EMAIL; read -rs WL_PHONE                            # no se muestran
printf '%s\n%s\n' "$WL_EMAIL" "$WL_PHONE" | DATABASE_URL="$PROD_DB_URL" WAITLIST_SECRET="$WL_SECRET" FIELD_ENCRYPTION_KEY="$FIELD_KEY" npm run waitlist:set-phone
# Borrar solo el teléfono:
printf '%s\n' "$WL_EMAIL" | DATABASE_URL="$PROD_DB_URL" WAITLIST_SECRET="$WL_SECRET" npm run waitlist:set-phone -- --clear
unset PROD_DB_URL WL_SECRET FIELD_KEY WL_EMAIL WL_PHONE
```

(Si la API usa el llavero `FIELD_ENCRYPTION_KEYS` + `FIELD_ENCRYPTION_ACTIVE_KID`, pasar esas en
lugar de `FIELD_ENCRYPTION_KEY`; sin ninguna de ellas el CLI se niega a guardar.) Solo imprime
«Teléfono guardado (cifrado).», «Teléfono borrado…», «no válido» o «no encontrada». Valida con la
misma regla que la API y deja auditoría `PLATFORM_WAITLIST_PHONE_SET` / `_CLEARED` sin actor y sin
datos. **Nunca** cambiar el teléfono con SQL a mano: se guardaría en claro. `waitlist:export` **no** incluye el
teléfono salvo con `--with-phone` (úsalo solo si de verdad lo necesitas fuera del panel) y cada
export queda en `PlatformAuditLog` (`PLATFORM_WAITLIST_EXPORTED`, solo recuento). Con
`--with-phone`, la columna `phone` sale con un `'` delante (`'+34612345678`): es la protección contra fórmulas de
Excel/Sheets; quitarlo al copiar.

**Quitar el acceso:** borrar o vaciar `PLATFORM_ADMIN_EMAILS` en Render (redespliega) o desactivar
el MFA de la cuenta. Si se sospecha que la cuenta exclusiva está comprometida: vaciar la variable
primero, después cambiar la contraseña (cierra todas sus sesiones) y regenerar el MFA.

### Política `lista-espera-v6`: despliegue y comprobación posterior (condición 2 de Argos)

La v6 añade `contactPreference` (`PHONE_AND_EMAIL` / `EMAIL_ONLY`) con la migración
`20261105184816_waitlist_contact_preference`, que rellena las filas activas (con teléfono →
`PHONE_AND_EMAIL`; sin teléfono → `EMAIL_ONLY`). Orden:

1. En Render (servicio de la API), `WAITLIST_V5_ACCEPTED_UNTIL` = fecha de publicación de la v6 +
   7 días como máximo, ISO 8601 con zona (p. ej. `2026-11-13T23:59:59+01:00`). Si se pone más de 7
   días o mal escrita, la API **no arranca**. Sin la variable, la v5 queda retirada desde el
   despliegue (válido si web y API salen a la vez y la página no queda en caché).
2. Desplegar la API (`prisma migrate deploy` aplica la migración).
3. **Comprobación posterior, antes de publicar la landing** (solo lectura, mismo patrón que la de
   `req.ip`). Las dos cifras deben ser `0`:

```bash
read -rs PROD_DB_URL
printf '%s\n' \
  'SELECT count(*) FROM "WaitlistEntry" WHERE "deletedAt" IS NULL AND "contactPreference" IS NULL;' \
  'SELECT count(*) FROM "WaitlistEntry" WHERE "deletedAt" IS NULL AND (("phone" IS NULL) <> ("contactPreference" = '"'"'EMAIL_ONLY'"'"'));' \
  | PGOPTIONS='-c default_transaction_read_only=on' psql "$PROD_DB_URL" -X -q -At
unset PROD_DB_URL
```

   - La 1.ª cuenta filas activas sin preferencia (p. ej. un alta v5 guardada por la API antigua
     entre la migración y el arranque de la nueva). Si no es `0`, repetir **solo** el relleno de la
     migración, que es idempotente y únicamente toca filas activas sin preferencia (no cambia
     teléfonos ni versiones):

```bash
read -rs PROD_DB_URL
printf '%s\n' 'UPDATE "WaitlistEntry" SET "contactPreference" = CASE WHEN "phone" IS NOT NULL THEN '"'"'PHONE_AND_EMAIL'"'"'::"WaitlistContactPreference" ELSE '"'"'EMAIL_ONLY'"'"'::"WaitlistContactPreference" END WHERE "deletedAt" IS NULL AND "contactPreference" IS NULL;' \
  | psql "$PROD_DB_URL" -X -q -v ON_ERROR_STOP=1
unset PROD_DB_URL
```

     y volver a lanzar la comprobación.
   - La 2.ª cuenta filas que rompen el invariante «teléfono ⇔ `PHONE_AND_EMAIL`». No debería salir
     nunca: si no es `0`, **no** corregir a mano; avisar a Bruno y a Argos.
4. Publicar la landing (formulario v6 y política v6 en el **mismo** despliegue; la v5 queda en
   `/privacidad-lista-espera/v5/`).
5. Cumplido el plazo: borrar `WAITLIST_V5_ACCEPTED_UNTIL` en Render (redespliega) y, en el código,
   pasar `lista-espera-v5` a `RETIRED_WAITLIST_PRIVACY_POLICY_VERSIONS`.

Con la v6, «Borrar teléfono» (panel o `waitlist:set-phone -- --clear`) deja además la preferencia en
«solo email»; en una fila que ya no tiene teléfono no cambia nada ni deja auditoría.
`waitlist:set-phone` (solo cuando la persona da su teléfono por escrito para que la llamemos) pone la
preferencia en «teléfono y email».

### Política `lista-espera-v7`: teléfono obligatorio de nuevo (despliegue)

Decisión del Jefe del 09/11/2026; texto de Lex Psi (pendiente del abogado humano). La v7 exige el
teléfono (E.164, cifrado) y **no** tiene campo de preferencia: si llega `contactPreference`, la API
responde 400 `WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED`; sin teléfono, 400 `WAITLIST_PHONE_REQUIRED`.
Se guarda `PHONE_AND_EMAIL`. **Sin migración**: las filas existentes (también las v6 «Solo por
email», sin teléfono) no cambian ni de versión ni de preferencia.

Estado de las versiones en el código (`apps/api/src/waitlist/waitlist.config.ts`):

| Versión | Estado | Variable | Límite |
|---|---|---|---|
| v1–v6 | retiradas (la v5 desde el 13/11/2026 y la v6 desde el 16/11/2026) | — | — |
| v7 | vigente | — | — |

Desde la retirada de la v5 y la v6 en el código no hay transiciones: `WAITLIST_V5_ACCEPTED_UNTIL` y
`WAITLIST_V6_ACCEPTED_UNTIL` se ignoran. Si siguen en Render, la API arranca igual y registra un aviso
(`… está puesta pero ya no se usa`, solo el nombre); basta con borrarlas. El orden «borrar la variable /
desplegar el código» es indiferente.

Fechas (decisión del Jefe: la v7 se publica el **09/11/2026**): durante unos días conviven las dos
transiciones. La v5 sigue hasta el **12/11/2026 a las 23:59** (su variable actual, sin tocarla) y la
v6 hasta el **15/11/2026 a las 23:59** (hora peninsular). El 16/11 no vale: desde un arranque el 09/11
supera los 7 días y la API no arrancaría.

**Orden (API → política y landing, el mismo día):**

1. **Antes de desplegar la API**, en Render (servicio de la API) → Environment:
   - `WAITLIST_V6_ACCEPTED_UNTIL=2026-11-15T23:59:59+01:00` (como máximo 7 días después del
     arranque; si el despliegue se retrasa, la fecha sigue valiendo mientras el arranque sea posterior
     al 08/11 a las 23:59). **Imprescindible:** con la API nueva y la landing aún en la v6, sin esta
     variable el formulario publicado devuelve 400 `WAITLIST_POLICY_VERSION_RETIRED` a todo el mundo.
   - **No tocar** `WAITLIST_V5_ACCEPTED_UNTIL` (`2026-11-12T23:59:59+01:00`): borrarla hoy retiraría la
     v5 antes de su fecha. A partir del 13/11 el tope fijo del código la retira sola; ese día se puede
     borrar la variable (redespliega; una fecha vencida no impide arrancar).
2. Desplegar la API (no hay migraciones nuevas; `prisma migrate deploy` no aplica nada).
3. Comprobación (solo lectura), antes de publicar la landing: que la API sigue aceptando la v6 y ya
   acepta la v7 sin crear filas de prueba en producción. Basta con el registro de Render: arranca sin
   `InvalidWaitlistConfigError`. Si dice `WAITLIST_V6_ACCEPTED_UNTIL no puede estar a más de 7 días`,
   corregir la fecha en Render (no redesplegar código).
4. Publicar la landing (Fina): formulario v7 y política v7 en el **mismo** despliegue, con la v6
   archivada en `/privacidad-lista-espera/v6/`, y `WAITLIST_PRIVACY_POLICY_VERSION` de
   `packages/contracts/src/waitlist.ts` en `lista-espera-v7` (lo exige `check-landing-form`).
5. Repetir la comprobación del invariante de la v6 (las dos cifras deben ser `0`; ver la sección
   anterior). La v7 no la cambia: toda alta v7 tiene teléfono y `PHONE_AND_EMAIL`.
6. 13/11 o después: borrar `WAITLIST_V5_ACCEPTED_UNTIL` en Render (opcional; la v5 ya no entra).
7. Cumplido el plazo de la v6 (16/11): borrar `WAITLIST_V6_ACCEPTED_UNTIL` en Render. (Hecho en el
   código en la rama `chore/retirar-waitlist-v5-v6`: v5 y v6 retiradas y sin transiciones. No desplegar
   esa API antes del 16/11/2026 a las 00:00 (+01:00), condición de Argos.)

**Filas v6 «Solo por email».** Se conservan tal cual y **no se les pide el teléfono** (Lex Psi, v7 §4).
Si alguien lo da por escrito por iniciativa propia, `waitlist:set-phone` (ver arriba) cifra el
teléfono y pasa la fila a `PHONE_AND_EMAIL` sin cambiar su versión; guardar el hilo como evidencia.
Retirar las llamadas a una alta v7 («Borrar teléfono» o `--clear`) la deja en `EMAIL_ONLY` sin
sacarla de la lista, como hasta ahora.

### Tarea programada: purga por plazo de conservación

| Cuándo | Qué |
|---|---|
| El día 1 de cada mes **a partir del 01/10/2027** (12 meses después de las primeras altas posibles) | `DATABASE_URL=… npm run waitlist:purge -- --dry-run` y, si el recuento cuadra, `DATABASE_URL=… npm run waitlist:purge` (suprime las altas de hace más de 12 meses) |
| **3 meses después del lanzamiento público** (anotar la fecha aquí cuando se conozca: ____) | `DATABASE_URL=… npm run waitlist:purge -- --older-than-months 0` (suprime todas las altas activas que queden) |

La purga vacía todos los datos personales y el hash del email (queda solo `deletedAt`). El
comando solo imprime recuentos. Anotar fecha y número de altas suprimidas en el registro del piloto.

### Tarea programada: invitaciones de registro sin usar (`invites:purge`)

Una invitación revocada (al reinvitar) o caducada sin usar guarda el correo de alguien que no llegó a
registrarse. Compromiso: borrarlas como máximo en 30 días (Argos y Lex, 23/11/2026).

| Cuándo | Qué |
|---|---|
| **Cada lunes** (o cron de Render) | `DATABASE_URL=… npm run invites:purge` (simulación: solo cuenta) y, si el recuento cuadra, `DATABASE_URL=… npm run invites:purge -- --yes` |

Borra solo las que tienen `usedAt` vacío y además han caducado o se han revocado, en una transacción
que se deshace si el borrado no coincide con el recuento. Nunca toca las usadas ni las vigentes. Solo
imprime recuentos, nunca correos. Anotar fecha y recuento en `ops/registro-piloto.md`.

