import { describe, expect, it } from "vitest";
import { cargarConfig, tamanoLoteEfectivo } from "./config.js";

describe("tamanoLoteEfectivo", () => {
  it("sin extracción respeta POLL_BATCH_SIZE", () => {
    expect(tamanoLoteEfectivo(50, false)).toBe(50);
    expect(tamanoLoteEfectivo(500, false)).toBe(500);
  });
  it("con extracción lo topea en 10 (el ciclo con IA es lento) pero no lo sube", () => {
    expect(tamanoLoteEfectivo(50, true)).toBe(10);
    expect(tamanoLoteEfectivo(10, true)).toBe(10);
    expect(tamanoLoteEfectivo(3, true)).toBe(3);
  });
});

const base = { DATABASE_URL: "postgresql://u:p@localhost:5432/rochester" };

const gmail = {
  GMAIL_CLIENT_ID: "id",
  GMAIL_CLIENT_SECRET: "secret",
  GMAIL_REFRESH_TOKEN: "refresh",
  GMAIL_USER: "proveedores@rochester-hotel.com",
};

describe("cargarConfig", () => {
  it("aplica defaults y deja el polling apagado", () => {
    const c = cargarConfig(base);
    expect(c.port).toBe(3001);
    expect(c.tenantSlug).toBe("rochester");
    expect(c.pollIntervalMs).toBe(60_000);
    expect(c.bounceCooldownHours).toBe(24);
    expect(c.gmail).toBeNull();
  });

  it("falla si falta DATABASE_URL", () => {
    expect(() => cargarConfig({})).toThrow(/DATABASE_URL/);
  });

  it("con polling apagado no exige credenciales de Gmail", () => {
    expect(() => cargarConfig({ ...base, GMAIL_POLLING_ENABLED: "false" })).not.toThrow();
  });

  it("con polling encendido exige TODAS las credenciales de Gmail", () => {
    expect(() => cargarConfig({ ...base, GMAIL_POLLING_ENABLED: "true" })).toThrow(/GMAIL_CLIENT_ID/);
    const { GMAIL_REFRESH_TOKEN: _omitido, ...incompleto } = gmail;
    expect(() => cargarConfig({ ...base, GMAIL_POLLING_ENABLED: "true", ...incompleto })).toThrow(
      /GMAIL_REFRESH_TOKEN/,
    );
  });

  it("con polling encendido y credenciales completas arma el bloque gmail", () => {
    const c = cargarConfig({ ...base, ...gmail, GMAIL_POLLING_ENABLED: "true" });
    expect(c.gmail).toEqual({
      clientId: "id",
      clientSecret: "secret",
      refreshToken: "refresh",
      user: "proveedores@rochester-hotel.com",
      authservId: "mx.google.com",
    });
  });

  it("rechaza un intervalo de polling demasiado agresivo", () => {
    expect(() => cargarConfig({ ...base, POLL_INTERVAL_MS: "500" })).toThrow(/POLL_INTERVAL_MS/);
  });

  it("convierte strings numéricos de env a número", () => {
    const c = cargarConfig({ ...base, PORT: "8080", POLL_INTERVAL_MS: "30000", BOUNCE_COOLDOWN_HOURS: "12" });
    expect(c.port).toBe(8080);
    expect(c.pollIntervalMs).toBe(30_000);
    expect(c.bounceCooldownHours).toBe(12);
  });

  it("BOUNCE_DRY_RUN es true por defecto (seguro: no envía rebotes sin pedirlo)", () => {
    expect(cargarConfig(base).bounceDryRun).toBe(true);
    expect(cargarConfig({ ...base, BOUNCE_DRY_RUN: "true" }).bounceDryRun).toBe(true);
  });

  it("BOUNCE_DRY_RUN=false desactiva el dry-run; cualquier otro valor falla fuerte, no activa el envío real por accidente", () => {
    expect(cargarConfig({ ...base, BOUNCE_DRY_RUN: "false" }).bounceDryRun).toBe(false);
    for (const v of ["FALSE", "0", "no"]) {
      expect(() => cargarConfig({ ...base, BOUNCE_DRY_RUN: v }), v).toThrow(/BOUNCE_DRY_RUN/);
    }
  });

  it("POLL_BATCH_SIZE: default 50, entero entre 1 y 500", () => {
    expect(cargarConfig(base).pollBatchSize).toBe(50);
    expect(cargarConfig({ ...base, POLL_BATCH_SIZE: "200" }).pollBatchSize).toBe(200);
    for (const v of ["0", "501", "1.5", "abc"]) {
      expect(() => cargarConfig({ ...base, POLL_BATCH_SIZE: v }), v).toThrow(/POLL_BATCH_SIZE/);
    }
  });

  describe("valores en blanco = no definidos", () => {
    it("BOUNCE_DRY_RUN= en blanco => default true (el dry-run NUNCA se apaga por un blanco)", () => {
      expect(cargarConfig({ ...base, BOUNCE_DRY_RUN: "" }).bounceDryRun).toBe(true);
    });

    it("GMAIL_POLLING_ENABLED= y EXTRACCION_ENABLED= en blanco => apagados", () => {
      const c = cargarConfig({ ...base, GMAIL_POLLING_ENABLED: "", EXTRACCION_ENABLED: "" });
      expect(c.gmail).toBeNull();
      expect(c.extraccion).toBeNull();
    });

    it("DATABASE_URL= en blanco sigue fallando, con mensaje claro", () => {
      expect(() => cargarConfig({ DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
      expect(() => cargarConfig({ DATABASE_URL: "   " })).toThrow(/DATABASE_URL/);
    });

    it("GMAIL_USER= en blanco con el polling apagado => ok", () => {
      expect(() => cargarConfig({ ...base, GMAIL_USER: "" })).not.toThrow();
    });

    it("GMAIL_USER= en blanco con el polling encendido => falla listando GMAIL_USER", () => {
      expect(() => cargarConfig({ ...base, ...gmail, GMAIL_USER: "", GMAIL_POLLING_ENABLED: "true" })).toThrow(
        /faltan: GMAIL_USER/,
      );
    });

    it("GMAIL_REFRESH_TOKEN= en blanco con el polling encendido => falla nombrándolo", () => {
      expect(() => cargarConfig({ ...base, ...gmail, GMAIL_REFRESH_TOKEN: "", GMAIL_POLLING_ENABLED: "true" })).toThrow(
        /GMAIL_REFRESH_TOKEN/,
      );
    });

    it("PORT= en blanco => default", () => {
      expect(cargarConfig({ ...base, PORT: "" }).port).toBe(3001);
    });

    it("solo espacios se comporta como blanco; un valor real no se recorta", () => {
      expect(cargarConfig({ ...base, PORT: "   ", BOUNCE_DRY_RUN: " \t" }).port).toBe(3001);
      expect(cargarConfig({ ...base, TENANT_SLUG: " x " }).tenantSlug).toBe(" x ");
    });

    it("el bloque de pegado de la sección 4 del RUNBOOK (todo en blanco, polling apagado) es válido", () => {
      const env = {
        DATABASE_URL: "postgres://postgres:postgres@localhost:5432/rochester",
        PORT: "3001",
        TENANT_SLUG: "rochester",
        GMAIL_POLLING_ENABLED: "false",
        GMAIL_CLIENT_ID: "",
        GMAIL_CLIENT_SECRET: "",
        GMAIL_REFRESH_TOKEN: "",
        GMAIL_USER: "",
        GMAIL_AUTHSERV_ID: "mx.google.com",
        POLL_INTERVAL_MS: "60000",
        POLL_BATCH_SIZE: "50",
        BOUNCE_COOLDOWN_HOURS: "24",
        BOUNCE_DRY_RUN: "true",
        EXTRACCION_ENABLED: "false",
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_MODEL: "claude-sonnet-5-5",
        EXTRACCION_MAX_ADJUNTOS: "10",
        EXTRACCION_MAX_BYTES: "10485760",
      };
      const c = cargarConfig(env);
      expect(c.gmail).toBeNull();
      expect(c.extraccion).toBeNull();
      expect(c.bounceDryRun).toBe(true);
    });
  });

  describe("extracción con IA", () => {
    const on = { ...base, EXTRACCION_ENABLED: "true", ANTHROPIC_API_KEY: "sk-ant-secreta" };

    it("apagada por defecto: extraccion es null y no exige API key", () => {
      expect(cargarConfig(base).extraccion).toBeNull();
      expect(cargarConfig({ ...base, EXTRACCION_ENABLED: "false" }).extraccion).toBeNull();
    });

    it("apagada con ANTHROPIC_API_KEY vacía (línea en blanco del .env) no falla", () => {
      expect(cargarConfig({ ...base, ANTHROPIC_API_KEY: "" }).extraccion).toBeNull();
    });

    it("apagada ignora una API key presente (no se expone)", () => {
      expect(cargarConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-secreta" }).extraccion).toBeNull();
    });

    it("encendida con key: defaults de modelo y límites", () => {
      expect(cargarConfig(on).extraccion).toEqual({
        apiKey: "sk-ant-secreta",
        modelo: "claude-sonnet-5-5",
        maxAdjuntos: 10,
        maxBytes: 10_485_760,
      });
    });

    it("encendida sin key (o vacía) falla con un mensaje claro que no contiene secretos", () => {
      expect(() => cargarConfig({ ...base, EXTRACCION_ENABLED: "true" })).toThrow(
        /con EXTRACCION_ENABLED=true falta: ANTHROPIC_API_KEY/,
      );
      expect(() => cargarConfig({ ...base, EXTRACCION_ENABLED: "true", ANTHROPIC_API_KEY: "" })).toThrow(/ANTHROPIC_API_KEY/);
    });

    it("EXTRACCION_ENABLED solo acepta el literal true o false", () => {
      for (const v of ["TRUE", "1", "yes"]) {
        expect(() => cargarConfig({ ...base, EXTRACCION_ENABLED: v }), v).toThrow(/EXTRACCION_ENABLED/);
      }
    });

    it("el modelo y los límites son configurables", () => {
      const c = cargarConfig({ ...on, ANTHROPIC_MODEL: "otro-modelo", EXTRACCION_MAX_ADJUNTOS: "3", EXTRACCION_MAX_BYTES: "20000" });
      expect(c.extraccion).toMatchObject({ modelo: "otro-modelo", maxAdjuntos: 3, maxBytes: 20_000 });
    });

    it("EXTRACCION_MAX_ADJUNTOS: entero 1..20", () => {
      expect(cargarConfig({ ...on, EXTRACCION_MAX_ADJUNTOS: "1" }).extraccion?.maxAdjuntos).toBe(1);
      expect(cargarConfig({ ...on, EXTRACCION_MAX_ADJUNTOS: "20" }).extraccion?.maxAdjuntos).toBe(20);
      for (const v of ["0", "21", "1.5", "abc"]) {
        expect(() => cargarConfig({ ...on, EXTRACCION_MAX_ADJUNTOS: v }), v).toThrow(/EXTRACCION_MAX_ADJUNTOS/);
      }
    });

    it("EXTRACCION_MAX_BYTES: entero 10240..24000000 (base64 infla 4/3 y el request de Anthropic tope 32 MB)", () => {
      expect(cargarConfig({ ...on, EXTRACCION_MAX_BYTES: "10240" }).extraccion?.maxBytes).toBe(10_240);
      expect(cargarConfig({ ...on, EXTRACCION_MAX_BYTES: "24000000" }).extraccion?.maxBytes).toBe(24_000_000);
      for (const v of ["10239", "24000001", "33554432", "1.5", "abc"]) {
        expect(() => cargarConfig({ ...on, EXTRACCION_MAX_BYTES: v }), v).toThrow(/EXTRACCION_MAX_BYTES/);
      }
    });

    it("la API key nunca aparece en un mensaje de error de configuración", () => {
      expect(() => cargarConfig({ ...on, EXTRACCION_MAX_BYTES: "1" })).toThrow(/EXTRACCION_MAX_BYTES/);
      try {
        cargarConfig({ ...on, EXTRACCION_MAX_BYTES: "1" });
      } catch (e) {
        expect(String(e)).not.toContain("sk-ant-secreta");
      }
    });
  });

  it("GMAIL_POLLING_ENABLED solo acepta 'true' o 'false': otro valor falla fuerte, no apaga en silencio", () => {
    expect(() => cargarConfig({ ...base, GMAIL_POLLING_ENABLED: "TRUE", ...gmail })).toThrow(
      /GMAIL_POLLING_ENABLED/,
    );
    expect(() => cargarConfig({ ...base, GMAIL_POLLING_ENABLED: "1", ...gmail })).toThrow(
      /GMAIL_POLLING_ENABLED/,
    );
  });
});
