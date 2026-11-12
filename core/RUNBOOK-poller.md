# Runbook · Poller de Gmail + rebote (Gate 0)

Todo se corre desde `core/`. Los comandos y las variables de este documento están verificados contra `package.json`, `src/config.ts` y el código del poller.

## 1. Qué hace el sistema hoy

- **Poller:** cada `POLL_INTERVAL_MS` lista el INBOX de UNA casilla Gmail y procesa los mails nuevos de a lotes (`POLL_BATCH_SIZE`).
- **Gate 0:** para cada mail decide, sin leer la factura:
  - **aceptado**: el remitente está en el maestro (`autorizaciones`), está `activo` y Gmail certificó el From (`dmarc=pass` en el `Authentication-Results` de `GMAIL_AUTHSERV_ID`).
  - **rebotado**: remitente no autorizado o inactivo. Se le responde un aviso (sin revelar el maestro) y se registra.
  - **ignorado**: no se responde nada (auto-respuestas, listas, nuestra propia casilla, From no verificable, cooldown, dry-run).
- **Rebote:** respuesta en el mismo hilo, con `Auto-Submitted: auto-replied`, y como máximo uno por remitente cada `BOUNCE_COOLDOWN_HOURS`.

**Todavía NO hace:** extraer datos de los PDF de los mails aceptados (Bloque E) ni nada contra CQR. Un mail aceptado queda en estado `aceptado` y ahí termina.

## 2. Prerrequisitos

1. **Postgres** accesible y su URL en `DATABASE_URL` (en `core/.env`).
2. **Cargar el entorno.** El servidor (`npm run dev` / `npm start`) y los scripts (`seed`, `import:autorizaciones`, `gmail:auth`) leen `core/.env` solos (sin pisar variables ya definidas en el entorno; si no hay `.env` usan solo el entorno). Para `npm run db:migrate`, drizzle-kit también busca `.env` en el directorio actual (lo vemos en su código, no lo corrimos contra una DB); si no encuentra `DATABASE_URL`, cargalo a mano:
   ```bash
   set -a; source .env; set +a
   ```
3. **Migraciones** (`drizzle-kit migrate`, aplica `core/drizzle/*.sql` sobre `DATABASE_URL`):
   ```bash
   npm run db:migrate
   ```
4. **Seed** (idempotente: crea el tenant `TENANT_SLUG` y las 5 empresas):
   ```bash
   npm run seed
   ```
5. **Importar el maestro de autorizaciones.** Sin filas acá, TODO remitente es "no autorizado".
   ```bash
   npm run import:autorizaciones -- autorizaciones.ejemplo.csv
   ```
   Formato del CSV (ver `core/autorizaciones.ejemplo.csv`):
   ```csv
   nombre,email,whatsapp,rubro,cc,tope_por_factura,tope_mensual
   Ana Ejemplo,ana@example.com,+5491100000001,Limpieza,CC-10,150000.00,900000.00
   ```
   - Columnas obligatorias en el header: `nombre,email,whatsapp,rubro,cc,tope_por_factura,tope_mensual`. Solo `nombre` y `email` pueden no estar vacíos.
   - Delimitador `,` o `;` (se detecta por la primera línea). Con `;` se acepta coma decimal en los topes (`1500,50`). Nada de separador de miles.
   - Es upsert por email (minúsculas). **Celda vacía = conserva lo guardado**; `nombre` siempre se sobrescribe.
   - **`activo` NUNCA lo toca el import**: las filas nuevas nacen `activo=true`. Para probar "inactivo" hay que hacerlo a mano en SQL:
     ```sql
     update autorizaciones set activo = false where lower(email) = 'inactivo@example.com';
     ```
   - Si hay UN error de validación no se escribe nada. El maestro se relee en cada mensaje: no hace falta reiniciar.

## 3. Credenciales de Google (cuenta Gmail personal, para pruebas)

1. Entrá a <https://console.cloud.google.com> y creá un proyecto (ej. `rochester-poller-test`).
2. **APIs y servicios > Biblioteca**: buscá **Gmail API** y habilitala.
3. **Pantalla de consentimiento OAuth**: tipo de usuario **Externo**, estado **Testing**. En **Usuarios de prueba** agregá la casilla receptora (la que va a leer el poller). Scopes que usa el script: `gmail.readonly` y `gmail.send`.
4. **Credenciales > Crear credenciales > ID de cliente de OAuth**. Tipo "Aplicación web" con URI de redireccionamiento autorizado **exactamente** `http://127.0.0.1:53682/callback` (el script también acepta tipo "Desktop"). Copiá `client_id` y `client_secret`.
5. Poné en `core/.env`:
   ```env
   GMAIL_CLIENT_ID=...
   GMAIL_CLIENT_SECRET=...
   ```
6. Corré:
   ```bash
   npm run gmail:auth            # puerto por defecto 53682; otro: npm run gmail:auth -- --port 53700
   ```
   Abrí la URL que imprime, entrá con la casilla receptora y aceptá. Si no usás el puerto por defecto, el redirect URI registrado tiene que coincidir.
7. El script imprime el refresh token **una sola vez** y no lo guarda en ningún lado. Pegalo en `core/.env` como `GMAIL_REFRESH_TOKEN`. Si dice "Google no devolvió refresh_token", revocá la app en <https://myaccount.google.com/permissions> y repetí.

**Avisos:**
- `gmail.send` es un scope sensible: vas a ver la pantalla **"Google no verificó esta aplicación"**. Es esperable en modo Testing: "Avanzado > Ir a ... (no seguro)".
- En estado **Testing el refresh token vence a los 7 días**. Síntoma: el poller falla todos los ciclos con `invalid_grant`. En logs aparece un error con `requiere_atencion: true` y `evento: "gmail_auth_invalida"`; en `GET /health` `poller.fallosConsecutivos` sube y `poller.hayError` es `true`. Los mails no se pierden: el cursor no avanza y se procesan al recuperarse.
- **Renovar:** revocá el acceso en la cuenta, corré de nuevo `npm run gmail:auth`, reemplazá `GMAIL_REFRESH_TOKEN` y reiniciá el servidor.
- Para producción hay que publicar la app o usar Workspace interno.

## 4. Variables de entorno

| Variable | ¿Requerida? | Default | Significado |
|---|---|---|---|
| `DATABASE_URL` | Sí | n/a | URL de Postgres. |
| `PORT` | No | `3001` | Puerto HTTP (`/health`). |
| `TENANT_SLUG` | No | `rochester` | Tenant sobre el que opera el poller (lo crea `npm run seed`). |
| `GMAIL_POLLING_ENABLED` | No | `false` | `true` activa el poller. Con `false` no se lee Gmail ni se envía nada y no se exigen credenciales. |
| `GMAIL_CLIENT_ID` | Solo si `GMAIL_POLLING_ENABLED=true` | n/a | Client id OAuth. |
| `GMAIL_CLIENT_SECRET` | Solo si polling activo | n/a | Client secret OAuth. |
| `GMAIL_REFRESH_TOKEN` | Solo si polling activo | n/a | Salida de `npm run gmail:auth`. |
| `GMAIL_USER` | Solo si polling activo | n/a | Mail de la casilla receptora (válido como email). Se usa como remitente de los rebotes y para ignorar mails propios. |
| `GMAIL_AUTHSERV_ID` | No | `mx.google.com` | authserv-id del `Authentication-Results` en el que se confía. Cualquier otro se descarta como posible inyección. |
| `POLL_INTERVAL_MS` | No | `60000` | Espera entre ciclos. Mínimo `10000`. |
| `POLL_BATCH_SIZE` | No | `50` | Mensajes por ciclo (1 a 500). |
| `BOUNCE_COOLDOWN_HOURS` | No | `24` | Horas mínimas entre dos rebotes al mismo remitente (número > 0). |
| `BOUNCE_DRY_RUN` | No | `true` | `true` decide y registra pero NO envía. Solo `false` (exacto) envía de verdad. Otro valor hace fallar el arranque. |

Bloque para `core/.env.example` (agregá las que falten; no pude leer ese archivo):

```env
DATABASE_URL=postgres://usuario:clave@localhost:5432/rochester
PORT=3001
TENANT_SLUG=rochester

# Poller de Gmail (apagado por defecto)
GMAIL_POLLING_ENABLED=false
GMAIL_CLIENT_ID=
GMAIL_CLIENT_SECRET=
GMAIL_REFRESH_TOKEN=
GMAIL_USER=
GMAIL_AUTHSERV_ID=mx.google.com
POLL_INTERVAL_MS=60000
POLL_BATCH_SIZE=50
BOUNCE_COOLDOWN_HOURS=24
# true = no envía rebotes (solo registra). Poner false únicamente con cuentas controladas.
BOUNCE_DRY_RUN=true
```

## 5. Test local paso a paso (dos cuentas)

Necesitás **dos cuentas Gmail**: la **receptora** (la del OAuth, `GMAIL_USER`) y una **emisora** desde la que mandás. No sirve mandarte un mail a vos mismo desde la receptora: es el mismo From que `GMAIL_USER`, y el Gate lo ignora como `propia_casilla` a propósito (si no, el sistema se contestaría a sí mismo en loop). Además el poller filtra `-from:me`.

Orden recomendado:

1. Prerrequisitos de la sección 2 y credenciales de la sección 3 listos. Poné en `.env`: `GMAIL_POLLING_ENABLED=true`, `GMAIL_USER=<receptora>`, `BOUNCE_DRY_RUN=true`, `POLL_INTERVAL_MS=10000`.
2. Importá un CSV con la cuenta emisora (o con otra cuenta tuya) como autorizada si querés probar el caso "aceptado".
3. Levantá el servidor (lee `core/.env` solo):
   ```bash
   npm run dev
   ```
   Tiene que loguear `BOUNCE_DRY_RUN=ON`.
4. **La primera corrida solo siembra el cursor con el instante de arranque**: los mails que llegaron ANTES de levantar el servidor no se procesan. Mandá los mails de prueba DESPUÉS de arrancar.
5. **Primero en dry-run.** Probá los casos y mirá las decisiones (sección 6):

| Qué mandás | Qué esperar |
|---|---|
| Desde la emisora, que ESTÁ en el maestro y activa | `aceptado`, sin respuesta. |
| Desde una emisora que NO está en el maestro | Dry-run: `ignorado` + `motivo_ignorado=dry_run` + `causal=remitente_no_autorizado`, sin envío. En vivo: `rebotado`, la emisora recibe el aviso en el mismo hilo. |
| Emisora puesta `activo=false` (SQL de la sección 2) | Igual que el anterior con `causal=remitente_inactivo`. |
| From de una dirección autorizada pero que Gmail no certifica (`dmarc` sin pass: spoofing, reenvío, dominio sin DMARC) | `ignorado` + `causal=remitente_no_verificado`. NUNCA se rebota (sería backscatter a un tercero). |
| Segundo mail de la misma emisora no autorizada dentro de `BOUNCE_COOLDOWN_HOURS` | `ignorado` + `motivo_ignorado=cooldown_rebote` (si el primero fue dry-run, no hay cooldown: cada uno se ve como `dry_run`). |

6. **Recién después** poné `BOUNCE_DRY_RUN=false`, reiniciá, y probá SOLO con cuentas tuyas: un no autorizado debe responder una vez; el segundo dentro de 24 h queda en `cooldown_rebote`. Para repetir la prueba sin esperar, bajá el cooldown (ej. `BOUNCE_COOLDOWN_HOURS=0.01`) o usá otra emisora.
7. **Ojo:** pasar `BOUNCE_DRY_RUN` a `false` NO rebota retroactivamente lo ya registrado como `ignorado/dry_run`. Esas filas son terminales y el poller no las vuelve a mirar. Solo afecta a los mails que lleguen después. Para repetir un caso hay que mandar un mail nuevo.

## 6. Cómo ver resultados

**Últimos 20 mensajes:**
```sql
select creado_en, remitente, left(asunto, 40) as asunto, estado, causal, motivo_ignorado, rebote_enviado_en, intentos
from mensajes_entrantes
order by creado_en desc
limit 20;
```
**Conteo por estado:**
```sql
select estado, count(*) from mensajes_entrantes group by estado order by 2 desc;
```
**Pendientes (no deberían quedarse; si persisten, el poller está fallando con ellos):**
```sql
select id, gmail_message_id, remitente, intentos, error, actualizado_en
from mensajes_entrantes where estado = 'pendiente' order by creado_en;
```
**En error (mensajes veneno):**
```sql
select id, gmail_message_id, remitente, intentos, error, actualizado_en
from mensajes_entrantes where estado = 'error' order by actualizado_en desc;
```
**Cursor del poller:**
```sql
select fuente, ultimo_poll_ok_en, actualizado_en from sync_state;
```

**`GET /health`** (`curl -s localhost:3001/health`). El status HTTP (200/503) depende solo de la DB. El bloque `poller` (solo con polling activo):

| Campo | Qué significa |
|---|---|
| `corriendo` | El lazo está activo. |
| `fallosConsecutivos` | Ciclos fallidos seguidos (0 = sano). |
| `ultimoCicloOkEn` | Fin del último ciclo exitoso. |
| `cursor` | Hasta dónde se procesó. |
| `hayError` | Hay un error vigente (el texto no se expone; está en los logs). |
| `colgado` | Un ciclo lleva más de 5 min sin terminar. |
| `obsoleto` | Sin ciclo OK hace más de `max(3 x POLL_INTERVAL_MS, 5 min)`. |

**Logs a buscar** (JSON de Fastify/pino; filtrá por `requiere_atencion`):
- `requiere_atencion: true` + `evento: "gmail_auth_invalida"` (msg igual): credenciales vencidas o revocadas, o 401/403 de Gmail (sección 3). Se loguea en cada ciclo fallido y por mensaje; nada se pierde mientras tanto.
- `requiere_atencion: true` + `evento: "db_config_invalida"`: Postgres devolvió un error de schema/permisos/auth/config (SQLSTATE 28, 3D, 3F, 42, 0A, 55, 58, XX, F0: por ejemplo tabla inexistente porque falta migrar). Es transitorio: no cuenta intentos y se reintenta hasta que se arregle.
- `requiere_atencion: true` + `evento: "tls_invalido"`: error de certificado/TLS (`CERT_*`, `SELF_SIGNED_CERT_IN_CHAIN`, `ERR_TLS_*`, `ERR_SSL_*`...). Transitorio con aviso fuerte (proxy corporativo, reloj o CA del contenedor).
- `requiere_atencion: true`, `evento: "envio_ambiguo_reiterado"`: 5 o más rebotes con envío ambiguo en 15 min (se avisa una vez cada 15 min).
- `requiere_atencion: true`, msg `mensaje veneno: se marca 'error' y se saltea`: un mail falló 10 veces con error permanente.
- `requiere_atencion: true`, msg `ciclo de polling colgado (watchdog)`.
- `requiere_atencion: true`, msg `envio_ambiguo_sin_causa_conocida`: el envío del rebote falló sin señal de red/HTTP (probable bug nuestro).
- Warn `envio_ambiguo: true`: el envío falló de forma ambigua (timeout, reset, 5xx); el mensaje queda `rebotado` y NO se reintenta. Queda rastro en la columna `error` (`envio_ambiguo: ...`): `select * from mensajes_entrantes where error like 'envio_ambiguo:%'`.
- Info por mensaje: `{ gmailMessageId, dominio, accion, causal, motivoIgnorado }`; en dry-run msg `dry-run: rebote NO enviado`.
- Warn `mensaje_no_disponible`: Gmail devolvió 404 al obtenerlo. NO se descarta de entrada (la consistencia eventual de Gmail puede dar 404 sobre un mail legítimo): el lote se frena y se reintenta; recién al 3er 404 queda `ignorado / mensaje_no_disponible` y la cola sigue.

## 7. Guion sugerido para el video (5 a 6 pasos)

1. **Contexto (30 s).** "Todos los proveedores mandan facturas a un solo mail. Antes de gastar IA en leer nada, el sistema pregunta: ¿este remitente está autorizado?". Mostrá el CSV del maestro y el `select ... from autorizaciones`.
2. **Arranque.** Levantá el servidor con `BOUNCE_DRY_RUN=true` y mostrá el log del dry-run. Aclará que nada sale hacia afuera todavía.
3. **Mail autorizado.** Mandá desde la cuenta emisora autorizada. En la tabla `mensajes_entrantes`: `aceptado`, sin respuesta.
4. **Mail no autorizado, dry-run.** Mandá desde otra cuenta. Mostrá `ignorado / dry_run / remitente_no_autorizado`: "decidió rebotar pero no envió".
5. **Modo vivo.** Cambiá a `BOUNCE_DRY_RUN=false`, reiniciá, mandá otro no autorizado: mostrá el rebote llegando en el mismo hilo y la fila `rebotado`. Mandá un segundo mail: `cooldown_rebote`, no se vuelve a contestar. Si podés, mostrá un spoofing: `remitente_no_verificado`, jamás se contesta.
6. **Cierre y alcance.** Mostrá `GET /health`. Decí explícitamente: **no hay conexión a CQR** todavía. Es adrede: CQR no tiene API pública; el acceso (réplica MySQL de lectura + API de escritura, con IP fija) se habilita después de la migración del 06/10, y hasta tener entorno de prueba no se carga nada contra producción. Hoy se demuestra el control de identidad, que no depende de CQR. Lo próximo: extraer los PDF de los mails aceptados.

## 8. Límites conocidos y troubleshooting

- **Mails indexados tarde:** la ventana de búsqueda arranca 300 s antes del cursor. Un mail cuyo `internalDate` sea más viejo que eso respecto del cursor (menos el desfase de reloj local vs Gmail) no se recupera.
- **`internalDate` retroactivo** (importaciones IMAP, mails restaurados) anterior a `cursor - 300 s`: NO se procesa.
- **Mensaje veneno:** si procesar un mail falla de forma permanente, se cuentan intentos; tras 10 queda en `error` (con el texto en la columna `error` y un log `requiere_atencion`) y el poller sigue con los demás. Los fallos transitorios NO cuentan intentos: se reintenta con backoff indefinidamente. Son transitorios: red y sockets (`E*`, `UND_ERR_*`, `ERR_SOCKET_*`, `ERR_HTTP2_*`, `ERR_STREAM_*`, en general cualquier código con forma de constante salvo `ERR_INVALID_ARG_*` y otros bugs de programación), 5xx/408/429, cuotas de Gmail, credenciales (401/403/OAuth), TLS y errores de configuración de la DB. Son permanentes (cuentan intentos): un 4xx explícito (400/404/410/422...), errores de datos de Postgres (clases 22 y 23) y errores sin ninguna señal de red/DB/HTTP.
- **Mails con `List-Unsubscribe` o `List-Id` se ignoran** (`motivo_ignorado=lista_distribucion`), aunque el remitente esté autorizado. Una factura de un proveedor enviada desde una plataforma de facturación o mailing con esos headers cae acá. Es visible en la tabla; si pasa con un proveedor real, hay que verlo con el equipo antes de relajar la regla.
- **Otras reglas que ignoran:** `Auto-Submitted` distinto de `no`, `Precedence: bulk/list/junk`, `Return-Path: <>`, remitentes `mailer-daemon/postmaster/no-reply/do-not-reply`, y nuestra propia casilla.
- **Un único buzón por instalación** (`GMAIL_USER`). `gmail_message_id` es único global (no por tenant): hay que revisarlo antes de pasar a multi-casilla.
- **Solo INBOX** y solo mails recibidos después del primer arranque.
- **Todo falla con `invalid_grant`:** sección 3, "Renovar".
- **Arranca y dice que falta el tenant:** corré `npm run seed`.
- **Todo sale como "no autorizado":** el maestro está vacío (`select count(*) from autorizaciones`) o el From no coincide exactamente (se compara en minúsculas).
- **Un mail legítimo sale `remitente_no_verificado`:** Gmail no lo certificó con DMARC (reenvío, dominio sin DMARC). Ver el header `Authentication-Results` del original.
