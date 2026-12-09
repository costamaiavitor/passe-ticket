// Saídas da conta do BooTickets: só admin registra, lista e apaga.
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
    body: opts.body !== undefined ? JSON.stringify(opts.body) : null,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}
function cpf(nine: string) {
  const d = nine.split("").map(Number);
  for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i]! * (n + 1 - i); d.push((s * 10) % 11 % 10); }
  return d.join("");
}
const T: Record<string, string> = {};
async function user(key: string, roles: string, nine: string) {
  await run("INSERT INTO users (id, name, email, cpf, password_hash, roles, created_at) VALUES (?,?,?,?,?,?,?)",
    `sc-${key}`, `Pessoa ${key}`, `sc-${key}@t.dev`, cpf(nine), await hashPassword("senha12345"), roles, now());
  T[key] = (await api("/auth/login", { body: { email: `sc-${key}@t.dev`, password: "senha12345" } })).body.accessToken;
}

describe("saídas da conta", () => {
  before(async () => { await user("adm", '["buyer","admin"]', "750200301"); await user("ana", '["buyer"]', "750200302"); });

  it("só admin registra", async () => {
    assert.equal((await api("/admin/withdrawals", { token: T["ana"], body: { amount: 100 } })).status, 403);
  });

  it("registra, lista e apaga", async () => {
    const r = await api("/admin/withdrawals", { token: T["adm"], body: { amount: 4340, note: "saque" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const list = (await api("/admin/withdrawals", { token: T["adm"] })).body;
    assert.ok(list.some((w: any) => w.id === r.body.id && w.amount === 4340 && w.note === "saque"));
    assert.equal((await api("/admin/withdrawals", { token: T["adm"], body: { amount: 0 } })).status, 400);
    assert.equal((await api(`/admin/withdrawals/${r.body.id}`, { method: "DELETE", token: T["adm"] })).status, 200);
    assert.ok(!(await api("/admin/withdrawals", { token: T["adm"] })).body.some((w: any) => w.id === r.body.id));
  });
});

describe("admin: configuração em uso", () => {
  it("mostra a taxa em uso só para admin", async () => {
    const r = await api("/admin/config", { token: T["adm"] });
    assert.equal(r.status, 200);
    assert.equal(r.body.feeRate, 0.08);
    assert.equal((await api("/admin/config", { token: T["ana"] })).status, 403);
  });
});
