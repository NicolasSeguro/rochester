import { describe, expect, it } from "vitest";
import {
  SCOPES_GMAIL,
  construirUrlConsentimiento,
  generarState,
  interpretarCallback,
} from "./gmail-auth-flow.js";

describe("SCOPES_GMAIL", () => {
  it("son exactamente readonly + send (sin modify)", () => {
    expect([...SCOPES_GMAIL]).toEqual([
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.send",
    ]);
  });
});

describe("generarState", () => {
  it("usa base64url de 32 bytes y es distinto en cada llamada", () => {
    const a = generarState();
    const b = generarState();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it("deriva de los bytes inyectados", () => {
    const s = generarState(() => new Uint8Array(32).fill(0xff));
    expect(s).toBe("_".repeat(42) + "8");
  });
});

describe("construirUrlConsentimiento", () => {
  const url = new URL(
    construirUrlConsentimiento({
      clientId: "cid.apps.googleusercontent.com",
      redirectUri: "http://127.0.0.1:53682/callback",
      state: "abc_123",
    }),
  );

  it("apunta al endpoint de consentimiento de Google", () => {
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  });

  it("incluye todos los parámetros requeridos", () => {
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid.apps.googleusercontent.com",
      redirect_uri: "http://127.0.0.1:53682/callback",
      response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
      access_type: "offline",
      prompt: "consent",
      state: "abc_123",
    });
  });
});

describe("interpretarCallback", () => {
  it("ok con code y state válido", () => {
    expect(interpretarCallback("/callback?code=4%2Fabc&state=S1", "S1")).toEqual({ tipo: "ok", code: "4/abc" });
  });

  it("state distinto -> state_invalido (aunque venga code)", () => {
    expect(interpretarCallback("/callback?code=x&state=OTRO", "S1")).toEqual({ tipo: "state_invalido" });
  });

  it("state ausente -> state_invalido", () => {
    expect(interpretarCallback("/callback?code=x", "S1")).toEqual({ tipo: "state_invalido" });
  });

  it("state de distinto largo -> state_invalido sin tirar", () => {
    expect(interpretarCallback("/callback?code=x&state=S", "S1")).toEqual({ tipo: "state_invalido" });
  });

  it("error de Google con state válido", () => {
    expect(interpretarCallback("/callback?error=access_denied&state=S1", "S1")).toEqual({
      tipo: "error_google",
      error: "access_denied",
    });
  });

  it("error de Google con state inválido NO se confía: state_invalido", () => {
    expect(interpretarCallback("/callback?error=access_denied&state=X", "S1")).toEqual({ tipo: "state_invalido" });
  });

  it("state válido pero sin code ni error -> sin_code", () => {
    expect(interpretarCallback("/callback?state=S1", "S1")).toEqual({ tipo: "sin_code" });
  });

  it("otra ruta (favicon) -> ruta_desconocida", () => {
    expect(interpretarCallback("/favicon.ico", "S1")).toEqual({ tipo: "ruta_desconocida" });
  });
});
