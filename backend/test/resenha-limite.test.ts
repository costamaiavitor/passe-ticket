// Resenha: limite de 200 ingressos por evento (criar, editar, compra e cortesia).
process.env["NODE_ENV"] = "test";
process.env["PAYMENT_PROVIDER"] = "mock";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

const { createApp } = await import("../src/app.js");
const { run, now } = await import("../src/db.js");
const { hashPassword } = await import("../src/lib/crypto.js");

let base = "";
const server = createApp().listen(0);
before(() => { base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`; });
after(() => server.close());

async function api<T = any>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}) {
  const res = await fetch(base + path, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(path === "/orders" && opts.body && typeof opts.body === "object" && !("acceptTerms" in opts.body) ? { acceptTerms: true, ...opts.body } : path === "/organizer/events" && opts.body && typeof opts.body === "object" && !("acceptOrganizerTerms" in opts.body) ? { acceptOrganizerTerms: true, ...opts.body } : opts.body) : null,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

/** Gera um CPF válido a partir de 9 dígitos. */
function cpf(nine: string) {
  const d = nine.split("").map(Number);
  for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i]! * (n + 1 - i); d.push((s * 10) % 11 % 10); }
  return d.join("");
}
const PW = "senha12345";
const T: Record<string, string> = {};
const C: Record<string, string> = { org: cpf("550200300"), adm: cpf("550200301"), ana: cpf("550200302") };
async function user(key: string, roles = '["buyer"]') {
  await run("INSERT INTO users (id, name, email, cpf, password_hash, roles, created_at) VALUES (?,?,?,?,?,?,?)",
    `rl-${key}`, `Pessoa ${key}`, `rl-${key}@t.dev`, C[key]!, await hashPassword(PW), roles, now());
  T[key] = (await api("/auth/login", { body: { email: `rl-${key}@t.dev`, password: PW } })).body.accessToken;
}
const future = (days = 10) => new Date(Date.now() + days * 86400_000).toISOString();
const lot = (ticketType: string, n: number, total: number) =>
  ({ name: `${ticketType} — ${n}º lote`, ticketType, price: 5000, total, salesStart: new Date(Date.now() - 1000).toISOString(), salesEnd: future() });
const create = (category: string, batches: unknown[], lotMode = "per_type") => api("/organizer/events", { token: T["org"], body: {
  title: "Evento Limite", category, startsAt: future(), venue: "Casa", city: "Fortaleza", maxTicketsPerCpf: 10, lotMode, batches } });
const patch = (path: string, body: unknown) => api(path, { method: "PATCH", token: T["org"], body });
const blocked = (r: { status: number; body: any }) => {
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(JSON.stringify(r.body), /RESENHA_LIMIT/);
  assert.match(JSON.stringify(r.body), /no máximo 200 ingressos/);
};

describe("Resenha: no máximo 200 ingressos", () => {
  before(async () => {
    await user("org", '["buyer","organizer"]');
    await user("adm", '["buyer","admin"]');
    await user("ana");
  });

  it("criar: 200 passa, 201 não (somando lotes e tipos); festa não tem limite", async () => {
    assert.equal((await create("resenhas", [lot("Pista", 1, 200)])).status, 201);
    assert.equal((await create("resenhas", [lot("Pista", 1, 100), lot("Pista", 2, 50), lot("VIP", 1, 50)])).status, 201);
    blocked(await create("resenhas", [lot("Pista", 1, 201)]));
    blocked(await create("resenhas", [lot("Pista", 1, 100), lot("Pista", 2, 100), lot("VIP", 1, 1)]));
    assert.equal((await create("festas", [lot("Pista", 1, 5000)])).status, 201);
  });

  it("lotes que viram juntos: o limite somado da rodada conta uma vez só", async () => {
    const lots = (second: number, vip: number) => [lot("Masc", 1, 100), lot("Masc", 2, second), lot("Fem", 1, 100), lot("Fem", 2, second), lot("VIP", 1, vip)];
    assert.equal((await create("resenhas", lots(80, 20), "together")).status, 201);
    blocked(await create("resenhas", lots(80, 21), "together"));
    blocked(await create("resenhas", lots(80, 20), "per_type"));
  });

  it("editar: não aumenta, não adiciona lote e não vira resenha acima de 200", async () => {
    const r = (await create("resenhas", [lot("Pista", 1, 150)])).body;
    const b = r.batches[0].id;
    blocked(await patch(`/organizer/batches/${b}`, { total: 201 }));
    blocked(await api(`/organizer/events/${r.id}/batches`, { token: T["org"], body: lot("VIP", 1, 51) }));
    assert.equal((await api(`/organizer/events/${r.id}/batches`, { token: T["org"], body: lot("VIP", 1, 50) })).status, 201);
    blocked(await patch(`/organizer/batches/${b}`, { total: 151 }));
    assert.equal((await patch(`/organizer/batches/${b}`, { total: 100 })).status, 200);
    // vira festa: aí pode crescer; e não volta para resenha enquanto passar de 200
    assert.equal((await patch(`/organizer/events/${r.id}`, { category: "festas" })).status, 200);
    assert.equal((await patch(`/organizer/batches/${b}`, { total: 900 })).status, 200);
    blocked(await patch(`/organizer/events/${r.id}`, { category: "resenhas" }));
    assert.equal((await patch(`/organizer/batches/${b}`, { total: 150 })).status, 200);
    assert.equal((await patch(`/organizer/events/${r.id}`, { category: "resenhas" })).status, 200);
  });

  it("trava final: compra e cortesia nunca passam de 200 emitidos", async () => {
    const r = (await create("resenhas", [lot("Pista", 1, 200)])).body;
    await api(`/admin/events/${r.id}/approve`, { method: "POST", token: T["adm"] });
    const b = r.batches[0].id;
    await run("UPDATE batches SET total = 500, sold = 198 WHERE id = ?", b);
    const buy = (n: number) => api("/orders", { token: T["ana"], body: { eventId: r.id, batchId: b, holders: Array.from({ length: n }, () => ({ name: "Pessoa Ana", cpf: C["ana"]! })) } });
    assert.equal((await buy(3)).status, 409);
    assert.equal((await buy(2)).status, 201);
    const c = await api(`/organizer/events/${r.id}/courtesies`, { token: T["org"], body: { batchId: b, name: "Pessoa Cortesia", cpf: cpf("550200309") } });
    assert.equal(c.status, 409, JSON.stringify(c.body));
  });
});
