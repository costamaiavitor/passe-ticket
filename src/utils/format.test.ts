import { describe, expect, it } from "vitest";
import { categoryLabel, feePct, platformFee, MAX_TICKETS_PER_CPF } from "./format";

describe("regras de compra", () => {
  it("Resenhas tem taxa de 5%; as outras categorias, 8%", () => {
    expect(platformFee(10000, "resenhas")).toBe(500);
    expect(feePct("resenhas")).toBe("5%");
    for (const c of Object.keys(categoryLabel).filter((x) => x !== "resenhas")) expect(feePct(c)).toBe("8%");
  });
  it("taxa de 8% sobre R$100 é R$8 (total R$108)", () => {
    expect(platformFee(10000, "festas")).toBe(800);
    expect(10000 + platformFee(10000, "festas")).toBe(10800);
  });
  it("limite de 2 ingressos por CPF", () => {
    expect(MAX_TICKETS_PER_CPF).toBe(2);
  });
});
