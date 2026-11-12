// Helper de tests: imita el error de drizzle.
/** Imita DrizzleQueryError (0.44.7): message con el SQL y los params, más `query`/`params`/`cause`. */
export class FalsoDrizzleQueryError extends Error {
  constructor(
    readonly query: string,
    readonly params: unknown[],
    readonly cause?: Error,
  ) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`);
    this.name = "DrizzleQueryError";
  }
}
