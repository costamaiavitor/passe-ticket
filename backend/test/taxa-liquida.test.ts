// Quanto da taxa fica de fato com o BooTickets e quanto ainda está "a liberar" (números do extrato real de dez/2026).
process.env["NODE_ENV"] = "test";
process.env["PAYMENT_PROVIDER"] = "mock";
import { test } from "node:test";
import assert from "node:assert/strict";
import { feeNet } from "../src/routes/admin.js";

const day = 86400_000;
const now = Date.parse("2026-12-05T18:00:00Z");

test("venda na conta do BooTickets: taxa menos a tarifa do Pix (R$ 60 + 11% = R$ 66,60 → fica R$ 5,94)", () => {
  const r = feeNet([{ event_id: "e", fee: 660, total: 6660, seller_id: null, application_fee: 0, paid_at: "2026-12-03T22:00:00Z", method: "pix" }], now);
  assert.equal(r.get("e")?.net, 594);
  assert.equal(r.get("e")?.toRelease, 0);
});

test("venda no cartão desconta a tarifa do cartão", () => {
  const r = feeNet([{ event_id: "e", fee: 500, total: 5500, seller_id: null, application_fee: 0, paid_at: "2026-11-11T20:00:00Z", method: "card" }], now);
  assert.equal(r.get("e")?.net, 500 - Math.round(5500 * 0.0498));
});

test("venda dividida: fica o application_fee, preso por 14 dias depois do pagamento", () => {
  const orders = [
    // 18/11: já liberado em 02/12 (R$ 8,91 no extrato)
    { event_id: "bw", fee: 990, total: 9990, seller_id: "org", application_fee: 891, paid_at: "2026-11-18T18:57:00Z", method: "pix" },
    // 28/11: ainda a liberar em 05/12
    { event_id: "bw", fee: 660, total: 6660, seller_id: "org", application_fee: 594, paid_at: "2026-11-28T21:00:00Z", method: "pix" },
  ];
  const r = feeNet(orders, now).get("bw");
  assert.equal(r?.net, 891 + 594);
  assert.equal(r?.toRelease, 594);
  assert.equal(r?.until, new Date(Date.parse("2026-11-28T21:00:00Z") + 14 * day).toISOString());
});

test("pedido dividido antigo sem application_fee gravado usa o cálculo do split", () => {
  const r = feeNet([{ event_id: "e", fee: 440, total: 4440, seller_id: "org", application_fee: 0, paid_at: "2026-11-01T00:00:00Z", method: null }], now);
  assert.equal(r.get("e")?.net, 440 - Math.round(4440 * 0.0099));
  assert.equal(r.get("e")?.toRelease, 0);
});
