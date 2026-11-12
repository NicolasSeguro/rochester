import { describe, expect, it } from "vitest";
import { nombreDeTenant } from "./nombre-tenant.js";

describe("nombreDeTenant", () => {
  it("mantiene 'Rochester' para el slug rochester", () => {
    expect(nombreDeTenant("rochester")).toBe("Rochester");
  });

  it("deriva un nombre legible de otros slugs", () => {
    expect(nombreDeTenant("hotel-demo")).toBe("Hotel Demo");
    expect(nombreDeTenant("acme_corp")).toBe("Acme Corp");
  });
});
