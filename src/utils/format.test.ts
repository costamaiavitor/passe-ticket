import { describe, expect, it } from "vitest";
import { platformFee, MAX_TICKETS_PER_CPF } from "./format";

describe("regras de compra", () => {
  it("taxa de 8% sobre R$100 é R$8 (total R$108)", () => {
    expect(platformFee(10000)).toBe(800);
    expect(10000 + platformFee(10000)).toBe(10800);
  });
  it("limite de 2 ingressos por CPF", () => {
    expect(MAX_TICKETS_PER_CPF).toBe(2);
  });
});
