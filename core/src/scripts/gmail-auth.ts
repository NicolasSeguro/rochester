/**
 * Obtiene un GMAIL_REFRESH_TOKEN mediante OAuth local (loopback). Se corre UNA vez a mano.
 *
 *   npm run gmail:auth [-- --port 53682]
 *
 * Requisitos previos (Google Cloud Console):
 *  - Crear una app OAuth (tipo "Desktop" o "Web") y habilitar la Gmail API.
 *  - Si es "Web", registrar como redirect URI exacto: http://127.0.0.1:<puerto>/callback
 *    (default del puerto: 53682).
 *  - Con publishing status "Testing", el refresh token VENCE A LOS 7 DÍAS y hay que
 *    agregar la casilla como "test user". Para producción: publicar la app o usar Workspace interno.
 *
 * Env (core/.env o entorno): GMAIL_CLIENT_ID y GMAIL_CLIENT_SECRET.
 * Salida: imprime el refresh token UNA vez por stdout. NO lo escribe a ningún archivo.
 * Guardalo como GMAIL_REFRESH_TOKEN en las variables de Railway (y en core/.env local).
 * Las demás variables que usará el poller (agregar a .env.example): GMAIL_CLIENT_ID,
 * GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_USER.
 *
 * Scopes: gmail.readonly + gmail.send (sin gmail.modify). La lógica pura vive en gmail-auth-flow.ts.
 */
import { createServer, type ServerResponse } from "node:http";
import { google } from "googleapis";
import {
  TIMEOUT_FLUJO_MS,
  construirUrlConsentimiento,
  generarState,
  interpretarCallback,
  mensajeErrorServidor,
} from "./gmail-auth-flow.js";

try {
  process.loadEnvFile(".env");
} catch {
  // sin .env: puede que las variables ya estén en el entorno
}

const PUERTO_DEFAULT = 53682;
const args = process.argv.slice(2);
const iPort = args.indexOf("--port");
const puerto = iPort >= 0 ? Number(args[iPort + 1]) : PUERTO_DEFAULT;
if (!Number.isInteger(puerto) || puerto < 1024 || puerto > 65535) {
  console.error("Puerto inválido. Uso: npm run gmail:auth [-- --port 53682]");
  process.exit(1);
}

const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Faltan GMAIL_CLIENT_ID y/o GMAIL_CLIENT_SECRET (core/.env o entorno).");
  process.exit(1);
}

const redirectUri = `http://127.0.0.1:${puerto}/callback`;
const state = generarState();
const oauth = new google.auth.OAuth2(clientId, clientSecret, redirectUri);

// Solo el PRIMER callback válido se procesa: uno concurrente no puede cerrar el proceso antes de imprimir el token.
let manejado = false;

const server = createServer((req, res) => {
  const r = interpretarCallback(req.url ?? "/", state);

  if (r.tipo === "ruta_desconocida") return responder(res, 404, "No encontrado");
  if (r.tipo === "request_invalida") return responder(res, 400, "Request inválida");
  if (r.tipo === "state_invalido") return responder(res, 400, "State inválido. Esta request no pertenece al flujo en curso.");
  if (r.tipo === "sin_code") return responder(res, 400, "Falta el parámetro code.");
  if (r.tipo === "error_google" || r.tipo === "ok") {
    if (manejado) return responder(res, 409, "Este flujo ya fue procesado.");
    manejado = true;
  }
  if (r.tipo === "error_google") {
    console.error(`Autorización rechazada por Google: ${r.error}`);
    return responder(res, 400, `Google devolvió un error: ${r.error}. Podés cerrar esta pestaña.`, 1);
  }

  oauth
    .getToken(r.code)
    .then(({ tokens }) => {
      if (!tokens.refresh_token) {
        console.error(
          "Google no devolvió refresh_token. Revocá el acceso previo de la app en https://myaccount.google.com/permissions y reintentá.",
        );
        return responder(res, 500, "Google no devolvió refresh_token. Volvé a la terminal.", 1);
      }
      console.log("\nGMAIL_REFRESH_TOKEN (se muestra una sola vez; no se guardó en ningún archivo):\n");
      console.log(tokens.refresh_token);
      console.log("\nGuardalo como variable GMAIL_REFRESH_TOKEN en Railway y en core/.env local.");
      responder(res, 200, "Listo. Volvé a la terminal y cerrá esta pestaña.", 0);
    })
    .catch((e: unknown) => {
      console.error(`Falló el intercambio del code: ${e instanceof Error ? e.message : "error desconocido"}`);
      responder(res, 500, "Falló el intercambio del code. Volvé a la terminal.", 1);
    });
});

/** Responde y, si se pasa `salida`, cierra el server y termina el proceso recién cuando la respuesta se envió. */
function responder(res: ServerResponse, status: number, texto: string, salida?: number): void {
  if (salida !== undefined) {
    res.on("finish", () => {
      clearTimeout(timeout);
      server.close(() => process.exit(salida));
      server.closeAllConnections();
    });
  }
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" });
  res.end(texto);
}

server.on("error", (err) => {
  console.error(mensajeErrorServidor(err, puerto));
  process.exit(1);
});

const timeout = setTimeout(() => {
  console.error("Tiempo agotado (5 min) sin completar la autorización. Volvé a correr npm run gmail:auth.");
  server.close();
  server.closeAllConnections();
  process.exit(1);
}, TIMEOUT_FLUJO_MS);

// Solo loopback: nada fuera de esta máquina puede alcanzar el callback.
server.listen(puerto, "127.0.0.1", () => {
  console.log("Abrí esta URL en el navegador y autorizá con la casilla receptora:\n");
  console.log(construirUrlConsentimiento({ clientId, redirectUri, state }));
  console.log(`\nEsperando callback en ${redirectUri} (timeout 5 min) ...`);
});
