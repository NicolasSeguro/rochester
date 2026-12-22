# Runbook · Poller de Gmail + rebote (Gate 0)

Todo se corre desde `core/`. Los comandos y las variables de este documento están verificados contra `package.json`, `src/config.ts` y el código del poller.

## 1. Qué hace el sistema hoy

- **Poller:** cada `POLL_INTERVAL_MS` lista el INBOX de UNA casilla Gmail y procesa los mails nuevos de a lotes (`POLL_BATCH_SIZE`).
- **Gate 0:** para cada mail decide, sin leer la factura:
  - **aceptado**: el remitente está en el maestro (`autorizaciones`), está `activo` y Gmail certificó el From (`dmarc=pass` en el `Authentication-Results` de `GMAIL_AUTHSERV_ID`).
  - **rebotado**: remitente no autorizado o inactivo. Se le responde un aviso (sin revelar el maestro) y se registra.
  - **ignorado**: no se responde nada (auto-respuestas, listas, nuestra propia casilla, From no verificable, cooldown, dry-run).
- **Rebote:** respuesta en el mismo hilo, con `Auto-Submitted: auto-replied`, y como máximo uno por remitente cada `BOUNCE_COOLDOWN_HOURS`.

- **Extracción (opcional, apagada por defecto):** con `EXTRACCION_ENABLED=true`, a cada mail **aceptado** se le leen los adjuntos con IA, se corren los controles determinísticos y se guardan las facturas con su checklist. Ver la sección "Extracción de facturas" más abajo. Con `false` todo funciona exactamente como antes.

**Todavía NO hace:** nada contra CQR (ni lectura ni carga). Ninguna factura pasa a `autorizada`: como máximo queda `en_espera` (pendiente de validación en CQR) o `rechazada`.

## 2. Prerrequisitos

**Máquina limpia (hacelo una vez):**

1. **Node >= 20.12** (`node -v`). El servidor usa `process.loadEnvFile`, que no existe en versiones anteriores.
2. Dependencias, desde `core/`:
   ```bash
   npm install
   ```
3. **Postgres local.** Si no tenés uno, con Docker:
   ```bash
   docker run --name rochester-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=rochester -p 5432:5432 -d postgres:16
   ```
   Y en `core/.env`: `DATABASE_URL=postgres://postgres:postgres@localhost:5432/rochester`
4. Creá tu `.env` a partir del ejemplo:
   ```bash
   cp .env.example .env
   ```
   Después completalo con el bloque de la sección 4.
5. Para frenar el servidor: `Ctrl+C` en la terminal donde corre.

> **Ojo con el entorno de la shell.** El servidor y los scripts leen `core/.env` solos, pero NUNCA pisan una variable que ya esté definida en la shell: el entorno le gana al `.env`. Si alguna vez hiciste `export BOUNCE_DRY_RUN=...` (o `source .env` / `set -a`) en esa terminal, los cambios que hagas después en el `.env` se van a ignorar sin avisar y el dry-run puede quedar prendido. Abrí una terminal nueva o hacé `unset` de esas variables.
>
> Además, `npm run dev` (`tsx watch`) NO reinicia cuando cambia el `.env`: después de editarlo, frená (`Ctrl+C`) y volvé a levantar.

**Base de datos y maestro:**

1. **Migraciones** (`drizzle-kit migrate`, aplica `core/drizzle/*.sql` sobre `DATABASE_URL`; drizzle-kit también lee `core/.env` desde el directorio actual):
   ```bash
   npm run db:migrate
   ```
2. **Seed** (idempotente: crea el tenant `TENANT_SLUG` y las 5 empresas; en esta etapa solo `concept` queda `activo` para facturas):
   ```bash
   npm run seed
   ```
3. **Padrón de proveedores de Concept** (primera etapa; el import es reutilizable para el resto):
   ```bash
   npm run db:migrate
   npm run seed
   npm run import:proveedores -- --empresa concept
   # o desde la planilla oficial:
   npm run import:proveedores -- --empresa concept --xlsx "/ruta/TABLA DE PROVEEDORES CQR (1).xlsx"
   ```
   Carga los 115 proveedores de `E. BALONGA SACIFI`, las 10 cuentas internas (normaliza `tesorería@` → `tesoreria@`) y los 3 emails directos de proveedor. `PATAGONIA CANDLES SRL` (código 375) entra **sin CUIT**. No carga `empresas.cuit` de Concept: ese faltante no frena la extracción IA; el control `empresa_por_cuit` queda en `warn` hasta que Rochester pase el CUIT.
4. **Preparar el CSV con TUS cuentas.** `autorizaciones.ejemplo.csv` solo trae direcciones `example.com`: si lo importás tal cual, ninguna cuenta real va a estar autorizada y el caso "aceptado" nunca ocurre. Copialo y reemplazá los emails por tus cuentas emisoras:
   ```bash
   cp autorizaciones.ejemplo.csv mis-autorizaciones.csv
   ```
   - Dejá la cuenta emisora que va a figurar como autorizada. Si querés mostrar el caso "inactivo", agregá una segunda cuenta tuya (después se desactiva con SQL, ver abajo).
   - La dirección tiene que coincidir **exactamente** con el From del mail. El maestro se compara solo en minúsculas (el import guarda el email en minúsculas y el Gate compara en minúsculas): los puntos del nombre en Gmail y los `+alias` NO se normalizan, así que `ana.perez@gmail.com`, `anaperez@gmail.com` y `anaperez+x@gmail.com` son tres remitentes distintos.
5. **Importar el maestro.** Sin filas acá, TODO remitente es "no autorizado". El import de proveedores ya carga las cuentas de Concept; este CSV sigue sirviendo para cuentas de prueba.
   ```bash
   npm run import:autorizaciones -- mis-autorizaciones.csv
   ```
   Formato del CSV:
   ```csv
   nombre,email,whatsapp,rubro,cc,tope_por_factura,tope_mensual
   Ana Ejemplo,ana@example.com,+5491100000001,Limpieza,CC-10,150000.00,900000.00
   ```
   - Columnas obligatorias en el header: `nombre,email,whatsapp,rubro,cc,tope_por_factura,tope_mensual`. Solo `nombre` y `email` pueden no estar vacíos.
   - Delimitador `,` o `;` (se detecta por la primera línea). Con `;` se acepta coma decimal en los topes (`1500,50`). Nada de separador de miles.
   - Es upsert por email (minúsculas). **Celda vacía = conserva lo guardado**; `nombre` siempre se sobrescribe.
   - **El import nunca borra ni desactiva filas, y `activo` NUNCA lo toca**: las filas nuevas nacen `activo=true` y una fila existente conserva su `activo`. Para probar "inactivo" hay que hacerlo a mano en SQL:
     ```sql
     update autorizaciones set activo = false where lower(email) = '<tu-cuenta-inactiva@gmail.com>';
     ```
     Para volver a activarla: la misma sentencia con `activo = true`.
   - Si hay UN error de validación no se escribe nada. El maestro se relee en cada mensaje: no hace falta reiniciar.

## 3. Credenciales de Google (cuenta Gmail personal, para pruebas)

1. Entrá a <https://console.cloud.google.com> y creá un proyecto (ej. `rochester-poller-test`).
2. **APIs y servicios > Biblioteca**: buscá **Gmail API** y habilitala.
3. **Google Auth Platform**: **Branding** (nombre de la app y mail de contacto), **Público / Audience** con tipo de usuario **Externo** y estado **Testing**, y en **Usuarios de prueba** agregá la casilla receptora (la que va a leer el poller). En **Acceso a los datos / Data access** los scopes que usa el script son `gmail.readonly` y `gmail.send` (si no los agregás ahí, el flujo igual los pide al autorizar). Los menús de Google cambian seguido: si tu consola muestra "Pantalla de consentimiento de OAuth", es lo mismo.
4. **Clientes / Clients > Crear cliente** (antes "Credenciales > ID de cliente de OAuth"). Tipo "Aplicación web" con URI de redireccionamiento autorizado **exactamente** `http://127.0.0.1:53682/callback` (el script también acepta tipo "Desktop"). Copiá `client_id` y `client_secret`.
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
| `GMAIL_POLLING_ENABLED` | No | `false` | `true` activa el poller. Con `false` no se lee Gmail ni se envía nada y no se exigen credenciales. Solo acepta el literal `true` o `false`: cualquier otro valor (`1`, `TRUE`, `yes`) hace que el servidor no arranque. |
| `GMAIL_CLIENT_ID` | Solo si `GMAIL_POLLING_ENABLED=true` | n/a | Client id OAuth. |
| `GMAIL_CLIENT_SECRET` | Solo si polling activo | n/a | Client secret OAuth. |
| `GMAIL_REFRESH_TOKEN` | Solo si polling activo | n/a | Salida de `npm run gmail:auth`. |
| `GMAIL_USER` | Solo si polling activo | n/a | Mail de la casilla receptora (válido como email). Se usa como remitente de los rebotes y para ignorar mails propios. |
| `GMAIL_AUTHSERV_ID` | No | `mx.google.com` | authserv-id del `Authentication-Results` en el que se confía. Cualquier otro se descarta como posible inyección. |
| `POLL_INTERVAL_MS` | No | `60000` | Espera entre ciclos. Mínimo `10000`. |
| `POLL_BATCH_SIZE` | No | `50` | Mensajes por ciclo (1 a 500). |
| `BOUNCE_COOLDOWN_HOURS` | No | `24` | Horas mínimas entre dos rebotes al mismo remitente (número > 0). |
| `BOUNCE_DRY_RUN` | No | `true` | `true` decide y registra pero NO envía. Persiste en `mensajes_entrantes.respuesta_preview` el destinatario, asunto y cuerpo que se habrían mandado, con `dryRun=true` y `enviado=false`. Solo `false` (exacto) envía de verdad. Igual que `GMAIL_POLLING_ENABLED`, solo acepta `true` o `false`: otro valor hace fallar el arranque. |
| `EXTRACCION_ENABLED` | No | `false` | `true` activa la extracción con IA de los adjuntos. Con `false` no se llama a Anthropic y no hace falta clave, así que la demo con Gmail anda sin ella. Solo acepta `true` o `false`. Necesita `GMAIL_POLLING_ENABLED=true` para hacer algo (sin polling, el arranque loguea un warn y no pasa nada). Al activarla el ciclo del poller puede durar hasta 15 min (en vez de 5) antes de marcarse `colgado`. |
| `ANTHROPIC_API_KEY` | Solo si `EXTRACCION_ENABLED=true` | n/a | Clave de la API de Anthropic. Es un secreto: va solo en el entorno, nunca se loguea. Vacía equivale a no definida. |
| `ANTHROPIC_MODEL` | No | `claude-sonnet-5-5` | Modelo que extrae los datos de las facturas. |
| `EXTRACCION_MAX_ADJUNTOS` | No | `10` | Máximo de adjuntos que se extraen por mail (1 a 20). Antes de aplicar el tope se ordenan (ver "Qué adjuntos se extraen" abajo). Los que sobran se registran como omitidos (`tope_adjuntos`), no se descartan en silencio. |
| `EXTRACCION_MAX_BYTES` | No | `10485760` | Tamaño máximo por adjunto, en bytes (10240 a 24000000: base64 agranda 4/3 y el request a Anthropic tiene tope de 32 MB). Uno más grande se omite. Además, las imágenes tienen su propio tope de 3932160 bytes (5 MB medidos en base64, que es lo que acepta Anthropic), con razón `imagen_demasiado_grande`. |
| `PANEL_LECTURA_TOKEN` | No | (apagado) | Bearer de `GET /panel/mensajes`, para que el hotel vea Gate 0, extracción y facturas (pensado para el modo test). Si falta, está vacío o tiene menos de 24 caracteres, la ruta no se registra. Solo lectura: SELECT en una transacción READ ONLY. Expone datos extraídos por IA, checklist de controles y la vista previa de la respuesta/rebote (`respuesta`). En dry-run esa respuesta queda marcada como no enviada. No expone el cuerpo del mail original, adjuntos, ids de Gmail ni textos de error. El front `/facturas` consume este endpoint. |

Una variable en blanco (`KEY=` sin valor, o solo espacios) se trata como no definida: aplica el default o queda sin setear. Por eso podés dejar `GMAIL_*=` vacías hasta hacer el paso de OAuth y correr `npm run seed` sin problema.

`core/.env.example` hoy solo trae `DATABASE_URL` y `PORT`. Agregá estas líneas a `core/.env.example` (y a tu `.env`):

```env
DATABASE_URL=postgres://postgres:postgres@localhost:5432/rochester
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

# Extracción con IA (apagada por defecto: no hace falta clave para la demo)
EXTRACCION_ENABLED=false
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-sonnet-5-5
EXTRACCION_MAX_ADJUNTOS=10
EXTRACCION_MAX_BYTES=10485760

# Panel de solo lectura del Gate 0 (GET /panel/mensajes). Si falta o tiene menos de 24 caracteres, la ruta no se registra.
# PANEL_LECTURA_TOKEN=
```

### Qué adjuntos se extraen

De cada mail aceptado se eligen los adjuntos así. Nada se descarta en silencio: todo lo que queda afuera se registra con una razón.

- **Tipos soportados:** PDF, JPEG, PNG, WEBP y GIF. Se aceptan alias: `image/jpg` e `image/pjpeg` valen como JPEG; `application/x-pdf`, `application/acrobat` y `applications/pdf` valen como PDF.
- **Tipos genéricos** (`application/octet-stream`, `binary/octet-stream`, `application/force-download`, `application/download`, `application/x-download` o tipo vacío): decide la extensión del nombre (`.pdf`, `.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, sin importar mayúsculas). Si la extensión es otra (`.heic`, `.zip`, `.xml`, `.html`...), se omite como `tipo_no_soportado`.
- **Genérico sin extensión** (por ejemplo un PDF que se llama `factura`): no se descarta. Queda marcado `requiereSniff` y el tipo se decide después de descargarlo, mirando los primeros bytes del archivo. Si ahí tampoco se reconoce, se registra como `tipo_no_soportado`.
- **HEIC, ZIP, XML, HTML y cualquier otro tipo** no están soportados: se omiten como `tipo_no_soportado`, visibles.
- **Razones de omisión:**
  - `tipo_no_soportado`: ver arriba.
  - `imagen_muy_chica`: imagen de menos de 10240 bytes (píxeles de tracking, íconos). Los PDF no tienen este piso.
  - `imagen_inline`: imagen embebida en el cuerpo (inline o con `Content-ID`) de tamaño conocido menor a 51200 bytes, casi seguro un logo de firma. Una imagen inline más grande, o de tamaño desconocido, se conserva: puede ser una foto de la factura pegada en el mail.
  - `imagen_demasiado_grande`: imagen de más de 3932160 bytes.
  - `demasiado_grande`: adjunto que supera `EXTRACCION_MAX_BYTES`.
  - `tope_adjuntos`: quedó afuera por `EXTRACCION_MAX_ADJUNTOS`.
- **Orden antes del tope:** primero los PDF (y los adjuntos a sniffear), después las imágenes sueltas y al final las imágenes inline; dentro de cada grupo se respeta el orden del mail. Así un PDF de términos y condiciones no desplaza a la factura. Cuando hay tope, lo primero que cae son las imágenes inline.
- **Errores por adjunto:** `AdjuntoDemasiadoGrandeError` (supera el máximo al descargar) y `AdjuntoCorruptoError` (la descarga vino vacía o más corta de lo que declara Gmail) son permanentes para ese adjunto: reintentar no lo arregla.
- **Después de descargar** se vuelven a chequear las imágenes (también las que se resolvieron por sniff): si pasan el tope o quedan bajo el piso se omiten como `imagen_demasiado_grande` / `imagen_muy_chica`, y si el sniff no reconoce el contenido, como `tipo_no_soportado`.

## 4b. Extracción de facturas

**Cuándo corre:** solo con `EXTRACCION_ENABLED=true`, y SOLO para mails que el Gate 0 ya **aceptó**. Rebotados, ignorados, en cooldown, con `dmarc` distinto de pass o auto-respuestas no descargan ningún adjunto ni llaman a la IA (hay tests que cuentan las llamadas).

**Qué hace, en este orden:**
1. Si el mensaje ya tiene facturas guardadas (una pasada anterior persistió y se cayó antes de marcarlo), no descarga ni llama a la IA: solo registra el resultado y lo marca `aceptado`.
2. Elige los adjuntos extraíbles (sección anterior). Los descarga y los lee con la IA **de a uno**, en secuencia.
3. Corre los controles determinísticos sobre lo que la IA propuso (la IA solo transcribe: nunca decide montos ni pagos) y guarda TODAS las facturas del mail en una sola transacción, con su checklist en `controles`.
4. Recién ahí marca el mensaje `aceptado` y guarda `extraccion_resultado` + `extraccion_resumen`. Mientras tanto la fila sigue `pendiente`: si algo falla, el poller la reintenta.

**Qué le pasa a cada factura:** `en_espera` (causal `pendiente_validacion_cqr`: pasó los controles, falta CQR) o `rechazada` (causal = nombres de los controles que fallaron, por ejemplo `sumas` o `cuit_emisor,cae`). Nunca `autorizada`. Un comprobante que ya existe (misma clave CUIT + tipo + letra + PV + número) no se duplica: se cuenta en `duplicadas`.

**`extraccion_resultado` (columna de `mensajes_entrantes`):**

| Valor | Cuándo |
|---|---|
| `ok` | Todos los adjuntos leídos y al menos un comprobante (o el mensaje ya tenía facturas de una pasada anterior: `yaPersistido: true`). |
| `parcial` | Algunos adjuntos se leyeron y otros fallaron definitivamente. Lo bueno se guardó. |
| `sin_adjuntos` | No había ningún adjunto extraíble (o todos se omitieron al descargarlos). |
| `sin_comprobantes` | Se leyó todo pero ningún documento era un comprobante (`es_comprobante=false`). |
| `extraccion_invalida` | Todos los adjuntos fallaron definitivamente. |
| `omitida` | Reservado: hoy la extracción apagada deja la columna en `NULL`, no escribe este valor. |
| `NULL` | La extracción estaba apagada, o el mensaje no fue aceptado. |

Ninguno termina en `error`: un adjunto ilegible **no envenena el mail**.

**Fallos por adjunto (`fallosPorRazon`), finales a la primera:** `extraccion_invalida` (la IA devolvió algo inutilizable: rechazo, truncado, salida inválida, ningún comprobante), `proveedor_rechazo` (Anthropic respondió 400/413/422...), `adjunto_demasiado_grande`, `adjunto_corrupto`. No se reintentan: se registran y se sigue con el resto.

**Fallos que SÍ se reintentan** (el mensaje queda `pendiente`, no cuentan intentos): 429, 5xx/529, cortes de red y timeouts, 401/403 (clave), 402 (saldo), 404 (modelo) y errores de la DB. Los errores permanentes sin forma de proveedor (un bug nuestro) sí cuentan intentos y, tras 10, el mail queda en `error`.

**`extraccion_resumen` (jsonb, solo contadores):** `adjuntos`, `elegidos`, `omitidosPorRazon`, `fallosPorRazon`, `comprobantes`, `noComprobantes`, `facturasInsertadas`, `duplicadas`, `yaPersistido`, `cacheHits`, `tokensEntrada`, `tokensSalida`. Nunca nombres de archivo ni datos de la factura.

**Costo:** cada mail aceptado con N adjuntos extraíbles cuesta hasta N llamadas a la IA (los tokens quedan en el resumen). Se descarga cada adjunto (barato) y recién entonces se mira una caché en memoria cuya clave es el hash SHA-256 del contenido más el tipo: si un adjunto falla de forma transitoria, el reintento no vuelve a pagar los que ya se leyeron, aunque Gmail les cambie el id; y el mismo PDF que llega en varios mails dentro de la hora se paga una sola vez (100 entradas, 1 hora, se guardan hashes, nunca los archivos). **Esa caché vive en el proceso**: si se reinicia el servidor, un mail que quedó a medias vuelve a pagar sus adjuntos. Si el mail ya había guardado facturas, no paga nada. Una guarda persistente entre mails (tabla de hashes) sería una optimización futura de costo; hoy no existe.

**Lote chico con extracción:** con `EXTRACCION_ENABLED=true`, el lote por ciclo se topea en 10 mails aunque `POLL_BATCH_SIZE` sea mayor (el arranque loguea el valor efectivo). Si quedan más, el poller encadena el siguiente ciclo sin esperar el intervalo.

**Límites (honestos):**
- Los archivos NO se guardan: `facturas.archivo_r2_key` queda `NULL` (falta el almacenamiento en R2). Solo se guarda lo que leyó la IA (`raw_json`).
- No se avisa a nadie de las facturas `rechazadas`: no hay mail saliente por rechazo de factura (solo los rebotes del Gate 0).
- La empresa se resuelve por el CUIT receptor, pero los CUIT reales de las 5 razones sociales todavía no están cargados: hasta entonces el control `empresa_por_cuit` sale `warn` y `empresa_id` queda `NULL`.
- Nada se carga en CQR ni se lee de CQR: ninguna factura es `autorizada`, no se controlan topes ni se verifica que el proveedor exista.
- Si el mensaje ya tenía facturas, el resultado se reporta como `ok` aunque la primera pasada haya sido parcial (el detalle original no se conserva).
- `facturas.raw_json` es `text` (no `jsonb`) y guarda lo que escribió el modelo: el panel futuro DEBE escapar esas cadenas al mostrarlas (son texto no confiable que vino de un PDF). Antes de guardar se les quitan los caracteres de control (incluido NUL, que Postgres no acepta) y se reemplazan los sustitutos UTF-16 sueltos.
- Con la extracción activa un ciclo largo puede hacer que `/health` marque `obsoleto` (pasaron más de 5 min desde el último ciclo OK) mientras el ciclo sigue trabajando; `colgado` recién salta a los 15 min.

## 4c. Operar con la extracción activa

- **`BOUNCE_DRY_RUN=true` NO frena la extracción.** El dry-run solo evita enviar rebotes. Un mail aceptado se lee con IA y cuesta plata igual.
- **El Gate pasa a depender de Anthropic.** Con la extracción activa, un mail aceptado no se marca hasta que la IA terminó. Si Anthropic falla de forma transitoria (401 clave, 402 saldo, 404 modelo, 5xx largos), el lote se frena en ese mail ("head-of-line") y los mails que vienen detrás (rebotes e ignorados incluidos) esperan hasta que se arregle. Nada se pierde, pero se demora. Cómo te enterás: logs `requiere_atencion` con `anthropic_auth_invalida`, `anthropic_cuenta_invalida` o `anthropic_config_invalida` (sección 6), y en `/health` el bloque `poller` con `hayError: true`, `fallosConsecutivos` creciendo y, pasados 5 min sin ciclo OK, `obsoleto: true`.
- **Salida de emergencia:** poné `EXTRACCION_ENABLED=false` y reiniciá. Los mails pendientes siguen como `aceptado` común, con `extraccion_resultado` en `NULL`, y la cola se destraba. **No hay re-extracción automática** de esos mails todavía: para encontrarlos (incluye también los aceptados antes de que existiera la extracción):
  ```sql
  select m.id, m.gmail_message_id, m.remitente, m.creado_en
  from mensajes_entrantes m
  where m.estado = 'aceptado' and m.extraccion_resultado is null
    and not exists (select 1 from facturas f where f.mensaje_id = m.id)
  order by m.creado_en;
  ```
  Reprocesarlos es el procedimiento de más abajo (necesita que el mail siga en el INBOX).
- **Reprocesar un mail que terminó en `error` (o `aceptado` sin extracción).** El poller solo lista mails desde el cursor menos 300 s y descarta los que ya están en estado terminal (`aceptado`, `rebotado`, `ignorado`, `error`). Entonces hay que (1) devolver el mail a `pendiente` y (2) mover el cursor hacia atrás. Antes, mirá el mail y respaldá (`select * from mensajes_entrantes where id = '<id>'`) y anotá el cursor actual (`select * from sync_state`). Pasos:
  1. Fecha real del mail: en Gmail, "Mostrar original" > `Date`, o la fecha interna. `creado_en` NO sirve como fecha del mail (es cuando lo registramos; es posterior).
  2. Devolverlo a pendiente:
     ```sql
     update mensajes_entrantes
     set estado = 'pendiente', intentos = 0, error = null, causal = null, motivo_ignorado = null,
         extraccion_resultado = null, extraccion_resumen = null,
         actualizado_en = (now() at time zone 'utc')
     where id = '<id>' and tenant_id = '<tenant>';
     ```
  3. Mover el cursor antes de la fecha del mail, con margen (el timestamp es UTC y sin zona; el poller ya resta otros 300 s):
     ```sql
     update sync_state
     set ultimo_poll_ok_en = '<fecha del mail en UTC>'::timestamp - interval '10 minutes',
         actualizado_en = (now() at time zone 'utc')
     where fuente = 'gmail' and tenant_id = '<tenant>';
     ```
     El `update` directo sí puede retroceder el cursor (la monotonía vive solo en el código del poller). Los mails de ese tramo que ya están en estado terminal se saltean solos; los pendientes se procesan.
  4. Esperá al próximo ciclo. Si el mail ya tenía facturas guardadas, no se paga IA de nuevo. Si no, se vuelve a pagar. El cursor vuelve a avanzar solo.
- **Reinicio con un mail en vuelo:** al recibir SIGTERM el servidor espera como máximo 5 s al ciclo en curso y luego cierra. Un mail que estaba leyéndose pierde en memoria lo que ya había pagado y vuelve a pagarlo en el próximo arranque (queda `pendiente`; no se duplica nada en la DB).
- **El gasto de tokens es una cota inferior.** La query de tokens de la sección 6 solo suma `extraccion_resumen` de mails que terminaron: no incluye adjuntos que fallaron, mails que terminaron en `error`, ni intentos perdidos por un corte. Para el gasto real mirá la consola de Anthropic.

## 5. Test local paso a paso (tres cuentas)

Para la demo completa (un remitente autorizado y uno no autorizado en la misma sesión) necesitás **tres cuentas Gmail**:

1. La **receptora**: la del OAuth, `GMAIL_USER`.
2. Una **emisora autorizada**: figura en el maestro y activa.
3. Una **emisora NO autorizada**: no figura en el maestro.

No sirve mandarte un mail a vos mismo desde la receptora: es el mismo From que `GMAIL_USER`, y el Gate lo ignora como `propia_casilla` a propósito (si no, el sistema se contestaría a sí mismo en loop). Además el poller filtra `-from:me`.

**Alternativa con dos cuentas** (receptora + una emisora): alterná el maestro con SQL entre prueba y prueba. El maestro se relee en cada mensaje, no hace falta reiniciar.
- Hacerla **no autorizada**: `delete from autorizaciones where lower(email) = '<emisora>';` (el Gate responde `remitente_no_autorizado` cuando el mail no está en el maestro).
- Volver a **autorizarla**: re-ejecutá `npm run import:autorizaciones -- mis-autorizaciones.csv` (el import inserta la fila que falta con `activo=true`).
- Caso **inactivo**: `update autorizaciones set activo = false where lower(email) = '<emisora>';` (el Gate responde `remitente_inactivo`). Reactivar: `update ... set activo = true`. Re-ejecutar el import NO reactiva una fila inactiva, porque el import no toca `activo`.

Orden recomendado:

1. Prerrequisitos de la sección 2 y credenciales de la sección 3 listos, con el maestro importado con TUS cuentas. Poné en `.env`: `GMAIL_POLLING_ENABLED=true`, `GMAIL_USER=<receptora>`, `BOUNCE_DRY_RUN=true`, `POLL_INTERVAL_MS=10000`.
2. Levantá el servidor (lee `core/.env` solo):
   ```bash
   npm run dev
   ```
   Tiene que loguear `BOUNCE_DRY_RUN=ON`.
3. **Mandá los mails de prueba recién cuando el servidor ya está corriendo.** Cómo funciona el cursor: la primerísima vez que arranca (sin cursor guardado) lo siembra con el instante de arranque y no mira el historial. En los arranques siguientes el cursor persiste en la base (`sync_state`) y SÍ se procesan los mails recibidos mientras el servidor estaba apagado (con un margen de 300 s hacia atrás).
4. **Primero en dry-run.** Probá los casos y mirá las decisiones (sección 6):

| Qué mandás | Qué esperar |
|---|---|
| Desde la emisora, que ESTÁ en el maestro y activa | `aceptado`, sin respuesta. |
| Desde una emisora que NO está en el maestro | Dry-run: `ignorado` + `motivo_ignorado=dry_run` + `causal=remitente_no_autorizado`, sin envío. En vivo: `rebotado`, la emisora recibe el aviso en el mismo hilo. |
| Emisora puesta `activo=false` (SQL de la sección 2) | Igual que el anterior con `causal=remitente_inactivo`. |
| From de una dirección autorizada pero que Gmail no certifica (`dmarc` sin pass: spoofing, reenvío, dominio sin DMARC) | `ignorado` + `causal=remitente_no_verificado`. NUNCA se rebota (sería backscatter a un tercero). **No se demuestra en vivo**: con cuentas Gmail personales no es fácil producir un `dmarc` distinto de pass. Está cubierto por los tests (escenario 5 del e2e en `src/e2e/flujo-gate0.e2e.test.ts`). |
| Segundo mail de la misma emisora no autorizada dentro de `BOUNCE_COOLDOWN_HOURS` | `ignorado` + `motivo_ignorado=cooldown_rebote` (si el primero fue dry-run, no hay cooldown: cada uno se ve como `dry_run`). |

5. **Recién después** poné `BOUNCE_DRY_RUN=false`, frená el servidor (`Ctrl+C`), levantalo de nuevo, y probá SOLO con cuentas tuyas: un no autorizado debe responder una vez; el segundo dentro de 24 h queda en `cooldown_rebote`. Para repetir la prueba sin esperar, bajá el cooldown (ej. `BOUNCE_COOLDOWN_HOURS=0.01`) o usá otra emisora.
6. **Ojo:** pasar `BOUNCE_DRY_RUN` a `false` NO rebota retroactivamente lo ya registrado como `ignorado/dry_run`. Esas filas son terminales y el poller no las vuelve a mirar. Solo afecta a los mails que lleguen después. Para repetir un caso hay que mandar un mail nuevo.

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
**Resultado de la extracción por mensaje (solo con `EXTRACCION_ENABLED=true`):**
```sql
select creado_en, remitente, estado, extraccion_resultado, extraccion_resumen
from mensajes_entrantes
where extraccion_resultado is not null
order by creado_en desc
limit 20;
```
**Facturas guardadas, con su estado y causal:**
```sql
select f.creado_en, m.gmail_message_id, f.tipo, f.estado, f.causal, f.total, f.moneda, f.empresa_id
from facturas f join mensajes_entrantes m on m.id = f.mensaje_id
order by f.creado_en desc
limit 20;
```
**Checklist de controles de una factura (los que no dieron `ok`):**
```sql
select f.id, c.nombre, c.resultado, c.detalle
from facturas f join controles c on c.factura_id = f.id
where c.resultado <> 'ok'
order by f.creado_en desc, c.nombre
limit 50;
```
**Tokens registrados en las últimas 24 h (cota inferior, ver sección 4c):**
```sql
select sum((extraccion_resumen->>'tokensEntrada')::int) as entrada, sum((extraccion_resumen->>'tokensSalida')::int) as salida
from mensajes_entrantes where actualizado_en > now() at time zone 'utc' - interval '1 day';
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
| `colgado` | Un ciclo lleva más de 5 min sin terminar (15 min con la extracción activa). |
| `obsoleto` | Sin ciclo OK hace más de `max(3 x POLL_INTERVAL_MS, 5 min)`. |

**Logs a buscar** (JSON de Fastify/pino; filtrá por `requiere_atencion`):
- `requiere_atencion: true` + `evento: "gmail_auth_invalida"` (msg igual): credenciales vencidas o revocadas, o 401/403 de Gmail (sección 3). Se loguea en cada ciclo fallido y por mensaje; nada se pierde mientras tanto.
- `requiere_atencion: true` + `evento: "anthropic_auth_invalida"`: Anthropic respondió 401/403 (clave inválida, revocada o sin permiso). Es distinto de `gmail_auth_invalida`. Es transitorio: no cuenta intentos y se reintenta hasta que corrijas `ANTHROPIC_API_KEY`.
- `requiere_atencion: true` + `evento: "anthropic_cuenta_invalida"`: Anthropic informó un problema de facturación (402 / `billing_error`, o un 400 que avisa de saldo insuficiente). También transitorio: cargá crédito y se reintenta solo.
- `requiere_atencion: true` + `evento: "anthropic_config_invalida"`: Anthropic respondió 404 (casi siempre un `ANTHROPIC_MODEL` inexistente o sin acceso). Transitorio: no quema intentos de los mails; corregí la variable y reiniciá.
- `requiere_atencion: true` + `evento: "anthropic_request_invalida"`: 5 o más adjuntos de mails DISTINTOS rechazados por Anthropic con un error permanente (400/413/422...) en 15 min (se avisa una vez cada 15 min). Un documento malo es normal; varios seguidos apuntan a un bug en la forma del request o en la config, no a los documentos. Mirá los warn `extraccion_adjunto_fallido` (solo traen `gmailMessageId` y `razon`).
- Info `evento: "extraccion_resumen"` (uno por mail aceptado con extracción activa): `{ gmailMessageId, resultado, adjuntos, elegidos, omitidosPorRazon, fallosPorRazon, comprobantes, noComprobantes, facturasInsertadas, duplicadas, yaPersistido, tokensEntrada, tokensSalida }`. Solo contadores.
- Warn `extraccion_adjunto_fallido`: un adjunto falló de forma definitiva (`razon` estable). El mail sigue su camino.
- Al arrancar: info `extraccion: ON (modelo X, maxAdjuntos N, maxBytes M)` (sin la clave) u `extraccion: OFF`; y un warn si `EXTRACCION_ENABLED=true` con `GMAIL_POLLING_ENABLED=false`.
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

1. **Contexto (30 s).** "Todos los proveedores mandan facturas a un solo mail. Antes de gastar IA en leer nada, el sistema pregunta: ¿este remitente está autorizado?". Mostrá el CSV del maestro y el `select ... from autorizaciones`. Para el video necesitás tres cuentas (receptora, emisora autorizada, emisora NO autorizada) o dos con el truco de SQL de la sección 5.
2. **Arranque.** Levantá el servidor con `BOUNCE_DRY_RUN=true` y mostrá el log del dry-run. Aclará que nada sale hacia afuera todavía.
3. **Mail autorizado.** Mandá desde la cuenta emisora autorizada. En la tabla `mensajes_entrantes`: `aceptado`, sin respuesta.
4. **Mail no autorizado, dry-run.** Mandá desde la tercera cuenta (la emisora NO autorizada; con dos cuentas, sacala antes del maestro con el `delete` de la sección 5). Mostrá `ignorado / dry_run / remitente_no_autorizado`: "decidió rebotar pero no envió".
5. **Modo vivo.** Cambiá a `BOUNCE_DRY_RUN=false`, reiniciá, mandá otro no autorizado: mostrá el rebote llegando en el mismo hilo y la fila `rebotado`. Mandá un segundo mail: `cooldown_rebote`, no se vuelve a contestar. El caso de spoofing (`remitente_no_verificado`, jamás se contesta) no se muestra en vivo: se menciona y se señalan los tests.
6. **Cierre y alcance.** Mostrá `GET /health`. Decí explícitamente, y con honestidad: **no hay conexión a CQR**. CQR todavía no nos entregó las credenciales de la réplica: las IPs se enviaron el 28/9 y CQR se comprometió a activar la réplica entre el 27 y el 28/10; seguimos esperando. Mientras tanto el conector se desarrolla contra mocks y este flujo no depende de CQR, porque el control de identidad se resuelve antes de leer ninguna factura. Si activaste la extracción, mostrá la query de facturas de la sección 6: cada PDF de un mail aceptado terminó como `en_espera` o `rechazada` con su checklist, y ninguna como `autorizada` porque eso requiere CQR. Lo próximo: la lectura de CQR (proveedores, topes) y la carga.

## 8. Límites conocidos y troubleshooting

- **Mails indexados tarde:** la ventana de búsqueda arranca 300 s antes del cursor. Un mail cuyo `internalDate` sea más viejo que eso respecto del cursor (menos el desfase de reloj local vs Gmail) no se recupera.
- **`internalDate` retroactivo** (importaciones IMAP, mails restaurados) anterior a `cursor - 300 s`: NO se procesa.
- **Mensaje veneno:** si procesar un mail falla de forma permanente, se cuentan intentos; tras 10 queda en `error` (con el texto en la columna `error` y un log `requiere_atencion`) y el poller sigue con los demás. Los fallos transitorios NO cuentan intentos: se reintenta con backoff indefinidamente. Son transitorios: red y sockets (`E*`, `UND_ERR_*`, `ERR_SOCKET_*`, `ERR_HTTP2_*`, `ERR_STREAM_*`, en general cualquier código con forma de constante salvo los bugs de programación: `ERR_INVALID_ARG_TYPE`, `ERR_INVALID_ARG_VALUE`, `ERR_STRING_TOO_LONG`, `ERR_OUT_OF_RANGE`, `ERR_BUFFER_OUT_OF_BOUNDS`, `ERR_INVALID_URL`, `ERR_UNHANDLED_ERROR`, `ERR_ASSERTION`, `MODULE_NOT_FOUND`, `ERR_MODULE_NOT_FOUND`, `ERR_REQUIRE_ESM`, `ERR_UNKNOWN_BUILTIN_MODULE`, `ERR_INVALID_RETURN_VALUE`, `ERR_MISSING_ARGS` y `ERR_UNKNOWN_ENCODING`), 5xx/408/429, cuotas de Gmail, credenciales (401/403/OAuth), TLS y errores de configuración de la DB. Son permanentes (cuentan intentos): un 4xx explícito (400/404/410/422...), errores de datos de Postgres (clases 22 y 23) y errores sin ninguna señal de red/DB/HTTP.
- **Mails con `List-Unsubscribe` o `List-Id` se ignoran** (`motivo_ignorado=lista_distribucion`), aunque el remitente esté autorizado. Una factura de un proveedor enviada desde una plataforma de facturación o mailing con esos headers cae acá. Es visible en la tabla; si pasa con un proveedor real, hay que verlo con el equipo antes de relajar la regla.
- **Otras reglas que ignoran:** `Auto-Submitted` distinto de `no`, `Precedence: bulk/list/junk`, `Return-Path: <>`, remitentes `mailer-daemon/postmaster/no-reply/do-not-reply`, y nuestra propia casilla.
- **Un único buzón por instalación** (`GMAIL_USER`). `gmail_message_id` es único global (no por tenant): hay que revisarlo antes de pasar a multi-casilla.
- **Solo INBOX.** En el PRIMER arranque (sin cursor guardado) no se mira el historial: solo cuentan los mails que lleguen después. En los arranques siguientes el cursor persiste y se procesan también los mails recibidos mientras el servidor estuvo apagado (con el margen de 300 s). Si estuvo apagado muchísimo tiempo, la ventana a recorrer puede superar el tope de slices por llamada y el ciclo falla de forma ruidosa.
- **El camino "aceptado" depende de que Gmail estampe `Authentication-Results: mx.google.com; ... dmarc=pass`** en los mails entre cuentas Gmail. El e2e usa mensajes simulados y no puede probarlo: el PRIMER mail autorizado real es la prueba. Si en vez de `aceptado` sale `ignorado` + `remitente_no_verificado`, verificalo así: (1) corré la query de "Últimos 20 mensajes" de la sección 6 y confirmá estado y causal; (2) en Gmail abrí ese mail en la casilla receptora, menú de los tres puntos > **Mostrar original**, y buscá el header `Authentication-Results`. Tiene que empezar con `mx.google.com` (si empieza con otro authserv-id, ajustá `GMAIL_AUTHSERV_ID`) y traer `dmarc=pass`. Si dice `dmarc=fail` o no hay `dmarc=`, el comportamiento del sistema es el correcto.
- **Todo falla con `invalid_grant`:** sección 3, "Renovar".
- **Arranca y dice que falta el tenant:** corré `npm run seed`.
- **Todo sale como "no autorizado":** el maestro está vacío (`select count(*) from autorizaciones`) o el From no coincide exactamente (se compara en minúsculas; puntos y `+alias` de Gmail no se normalizan). Si importaste `autorizaciones.ejemplo.csv` tal cual, solo están las cuentas `example.com`.
- **Un mail legítimo sale `remitente_no_verificado`:** Gmail no lo certificó con DMARC (reenvío, dominio sin DMARC). Ver el header `Authentication-Results` del original.

## 9. Tests contra Postgres real (opcional)

`npx vitest run` no necesita ninguna base de datos: la suite del repositorio de facturas corre contra una implementación en memoria. Si querés correr ESA MISMA suite contra un Postgres de verdad (recomendado antes de tocar el SQL de `src/facturas/`), definí `TEST_DATABASE_URL` apuntando a una base **descartable** (nunca la de trabajo ni producción):

```
TEST_DATABASE_URL=postgres://usuario:clave@localhost:5432/rochester_test npx vitest run src/facturas/repo-pg.contract.test.ts
```

- Al arrancar aplica las migraciones de `drizzle/` a esa base (es idempotente: podés repetirlo).
- Cada test crea sus propios tenants, empresas y mensajes con uuids nuevos y al final borra solo esas filas.
- Para un Postgres por socket unix agregá el directorio como `?host=`: `postgres://usuario@localhost/rochester_test?host=/ruta/al/dir`.
- Sin la variable, el archivo se saltea en silencio.
