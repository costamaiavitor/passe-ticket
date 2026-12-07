// Admin exclui a festa de qualquer organizador: sem vendas apaga; com vendas cancela e estorna.
process.env["NODE_ENV"] = "test";
process.env["PAYMENT_PROVIDER"] = "mock";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

const { createApp } = await import("../src/app.js");
const { run, one, now } = await import("../src/db.js");
const { hashPassword } = await import("../src/lib/crypto.js");

let base = "";
const server = createApp().listen(0);
before(() => { base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`; });
after(() => server.close());

async function api<T = any>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}) {
  const body = path === "/orders" ? { acceptTerms: true, ...(opts.body as object) }
    : path === "/organizer/events" ? { acceptOrganizerTerms: true, ...(opts.body as object) } : opts.body;
  const res = await fetch(base + path, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(body) : null,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

function cpf(nine: string) {
  const d = nine.split("").map(Number);
  for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i]! * (n + 1 - i); d.push((s * 10) % 11 % 10); }
  return d.join("");
}
const PW = "senha12345";
const T: Record<string, string> = {};
const C: Record<string, string> = { org: cpf("730200300"), adm: cpf("730200301"), ana: cpf("730200302") };
async function user(key: string, roles = '["buyer"]') {
  await run("INSERT INTO users (id, name, email, cpf, password_hash, roles, created_at) VALUES (?,?,?,?,?,?,?)",
    `x-${key}`, `Pessoa ${key}`, `x-${key}@t.dev`, C[key]!, await hashPassword(PW), roles, now());
  T[key] = (await api("/auth/login", { body: { email: `x-${key}@t.dev`, password: PW } })).body.accessToken;
}
const future = (days = 10) => new Date(Date.now() + days * 86400_000).toISOString();
async function event(title: string) {
  const r = await api("/organizer/events", { token: T["org"], body: {
    title, category: "festas", startsAt: future(), venue: "Casa", city: "Fortaleza", maxTicketsPerCpf: 4,
    batches: [{ name: "Pista — 1º lote", ticketType: "Pista", price: 5000, total: 10, salesStart: new Date(Date.now() - 1000).toISOString(), salesEnd: future() }],
  } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await api(`/admin/events/${r.body.id}/approve`, { method: "POST", token: T["adm"] })).status, 200);
  return r.body;
}

describe("admin: excluir festa", () => {
  before(async () => {
    await user("org", '["buyer","organizer"]');
    await user("adm", '["buyer","admin"]');
    await user("ana");
  });

  it("só admin pode excluir a festa de outro", async () => {
    const ev = await event("Festa Alheia");
    assert.equal((await api(`/admin/events/${ev.id}/remove`, { method: "POST", token: T["ana"] })).status, 403);
    assert.ok(await one("SELECT 1 FROM events WHERE id = ?", ev.id));
  });

  it("sem vendas: apaga de vez", async () => {
    const ev = await event("Festa Sem Venda");
    const r = await api(`/admin/events/${ev.id}/remove`, { method: "POST", token: T["adm"] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deleted, true);
    assert.equal(await one("SELECT 1 FROM events WHERE id = ?", ev.id), undefined);
  });

  it("com vendas: cancela, estorna e o ingresso deixa de valer", async () => {
    const ev = await event("Festa Com Venda");
    const o = await api("/orders", { token: T["ana"], body: { eventId: ev.id, batchId: ev.batches[0].id, holders: [{ name: "Ana Teste", cpf: C["ana"]! }] } });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    assert.equal((await api(`/orders/${o.body.id}/simulate-payment`, { method: "POST", token: T["ana"] })).status, 200);
    const r = await api(`/admin/events/${ev.id}/remove`, { method: "POST", token: T["adm"] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deleted, false);
    assert.equal(r.body.refunded, 1);
    assert.equal((await one<{ status: string }>("SELECT status FROM events WHERE id = ?", ev.id))?.status, "cancelled");
    assert.equal((await one<{ status: string }>("SELECT status FROM orders WHERE id = ?", o.body.id))?.status, "refunded");
  });
});
