import { describe, expect, it } from "vitest";
import { totalTickets } from "./lot-pool";

const l = (type: string, total: string) => ({ type, total });
describe("totalTickets", () => {
  it("cada tipo sozinho: soma tudo", () => {
    expect(totalTickets([l("Pista", "100"), l("Pista", "50"), l("VIP", "")], "per_type")).toBe(150);
  });
  it("todos juntos: cada rodada conta uma vez e o lote único soma por fora", () => {
    const list = [l("Masc", "100"), l("Masc", "80"), l("Fem", "100"), l("Fem", "80"), l("VIP", "20")];
    expect(totalTickets(list, "together")).toBe(200);
    expect(totalTickets(list, "per_type")).toBe(380);
  });
});
