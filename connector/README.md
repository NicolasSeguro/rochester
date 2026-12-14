# Conector CQR (solo lectura)

Servicio que corre en Railway. Expone el chequeo de salud y, si hay token, dos lecturas de grupos de **RH Concept** (`rochecon`). No escribe en CQR.

## Endpoints

| Método | Ruta | Auth | Respuesta |
|---|---|---|---|
| GET | `/` y `/health` | no | `{ ok: true, service: "cqr-connector" }` |
| GET | `/grupos/lista?desde=YYYY-MM-DD&hasta=YYYY-MM-DD` | Bearer | Bloqueos y reservas de grupo en ese rango de entrada. Máximo 200 filas y 400 días. |
| GET | `/grupos/reserva/:numero` | Bearer | Cabecera, habitaciones y pasajeros de esa reserva o bloqueo. |

Sin `GRUPOS_LECTURA_TOKEN` de al menos 24 caracteres, las rutas `/grupos` responden 503 (`deshabilitado`). Token incorrecto: 401. Fechas o rango inválidos: 400. Número inexistente: 404. Fallo de la base: 502.

Las consultas son `SELECT` fijos y parametrizados, con sesión `READ ONLY` y timeout de 10 segundos. No se loguean filas ni datos de pasajeros.

## Variables

Definirlas en Railway. No van en el repo.

| Variable | Uso |
|---|---|
| `PORT` | Puerto HTTP. Si falta, 3000. |
| `GRUPOS_LECTURA_TOKEN` | Bearer de las rutas `/grupos`. Con menos de 24 caracteres quedan apagadas. |
| `CQR_DB_HOST` | Host de la réplica MySQL. |
| `CQR_DB_PORT` | Puerto. Si falta, 3306. |
| `CQR_DB_USER` | Usuario de solo lectura. |
| `CQR_DB_PASSWORD` | Contraseña de ese usuario. |

La base está fija en el código: `rochecon`.
