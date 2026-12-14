const TOKEN_MIN = 16;

export type ConfigGrupos =
  | { habilitado: false; token: null }
  | { habilitado: true; token: string };

/**
 * Los endpoints de Grupos mueven datos de pasajeros. Sin auth de producto definida,
 * quedan apagados salvo GRUPOS_API_ENABLED=true y un token propio (no se reutiliza otro secreto).
 */
export function cargarConfigGrupos(env: Record<string, string | undefined>): ConfigGrupos {
  const flag = (env.GRUPOS_API_ENABLED ?? "").trim();
  if (flag === "" || flag === "false") return { habilitado: false, token: null };
  if (flag !== "true") {
    throw new Error("Configuración de grupos inválida -> GRUPOS_API_ENABLED debe ser true o false");
  }
  const token = (env.GRUPOS_API_TOKEN ?? "").trim();
  if (token.length < TOKEN_MIN) {
    throw new Error(
      `Configuración de grupos inválida -> con GRUPOS_API_ENABLED=true hace falta GRUPOS_API_TOKEN de al menos ${TOKEN_MIN} caracteres`,
    );
  }
  return { habilitado: true, token };
}
