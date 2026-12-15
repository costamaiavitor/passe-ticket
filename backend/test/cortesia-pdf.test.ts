// Cortesia em PDF: ingresso ao portador, sem CPF, com QR próprio que vale uma entrada.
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
const C: Record<string, string> = { org: cpf("660200300"), org2: cpf("660200301"), adm: cpf("660200302") };
async function user(key: string, roles: string) {
  await run("INSERT INTO users (id, name, email, cpf, password_hash, roles, created_at) VALUES (?,?,?,?,?,?,?)",
    `cp-${key}`, `Pessoa ${key}`, `cp-${key}@t.dev`, C[key]!, await hashPassword(PW), roles, now());
  T[key] = (await api("/auth/login", { body: { email: `cp-${key}@t.dev`, password: PW } })).body.accessToken;
}
const future = (days = 10) => new Date(Date.now() + days * 86400_000).toISOString();
async function event(total: number, category = "festas") {
  const r = await api("/organizer/events", { token: T["org"], body: {
    title: "Festa do PDF", category, startsAt: future(), venue: "Casa", city: "Fortaleza",
    batches: [{ name: "Pista", ticketType: "Pista", price: 5000, total, salesStart: new Date(Date.now() - 1000).toISOString(), salesEnd: future() }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await api(`/admin/events/${r.body.id}/approve`, { method: "POST", token: T["adm"] });
  return { id: r.body.id as string, batchId: r.body.batches[0].id as string };
}
const give = (ev: { id: string; batchId: string }, quantity: number, names: string[] = [], who = "org") =>
  api(`/organizer/events/${ev.id}/vouchers`, { token: T[who], body: { batchId: ev.batchId, quantity, names } });
const scan = (ev: { id: string }, code: string) => api("/checkin/scan", { token: T["org"], body: { eventId: ev.id, code } });

describe("Cortesia em PDF", () => {
  before(async () => {
    await user("org", '["buyer","organizer"]');
    await user("org2", '["buyer","organizer"]');
    await user("adm", '["buyer","admin"]');
  });

  it("gera vários de uma vez, sem CPF, cada um com QR próprio que entra uma vez só", async () => {
    const ev = await event(10);
    const r = await give(ev, 3, ["Maria", ""]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.map((v: any) => v.name).sort(), ["", "", "Maria"]);
    assert.equal(new Set(r.body.map((v: any) => v.qrPayload)).size, 3);
    const first = await scan(ev, r.body[0].qrPayload);
    assert.equal(first.body.result, "ok", JSON.stringify(first.body));
    assert.equal(first.body.ticket.holderCpf, "");
    assert.equal((await scan(ev, r.body[0].qrPayload)).body.result, "already_used");
    // o que já entrou sai da lista de PDFs; os outros continuam para baixar de novo
    assert.equal((await api(`/organizer/events/${ev.id}/vouchers`, { token: T["org"] })).body.length, 2);
    const list = (await api(`/organizer/events/${ev.id}/courtesies`, { token: T["org"] })).body;
    assert.deepEqual(list.map((c: any) => c.state).sort(), ["pdf", "pdf", "used"]);
    // não aparece como ingresso do organizador nem dá para transferir
    assert.equal((await api("/tickets", { token: T["org"] })).body.filter((t: any) => t.event.id === ev.id).length, 0);
    assert.equal((await api(`/tickets/${r.body[1].id}/transfer`, { token: T["org"], body: { cpf: C["org2"] } })).status, 404);
  });

  it("cancelar uma invalida só o QR dela e devolve a vaga", async () => {
    const ev = await event(2);
    const r = await give(ev, 2);
    assert.equal((await give(ev, 1)).status, 409, "lote cheio");
    assert.equal((await api(`/organizer/courtesies/${r.body[0].id}`, { method: "DELETE", token: T["org"] })).status, 200);
    assert.equal((await scan(ev, r.body[0].qrPayload)).body.result, "cancelled");
    assert.equal((await give(ev, 1)).status, 201);
    assert.equal((await scan(ev, r.body[1].qrPayload)).body.result, "ok");
  });

  it("não passa do lote, do limite da resenha, e só o organizador do evento gera", async () => {
    const ev = await event(5);
    assert.equal((await give(ev, 6)).status, 409);
    assert.equal((await give(ev, 0)).status, 400);
    assert.equal((await give(ev, 101)).status, 400);
    assert.equal((await give(ev, 1, [], "org2")).status, 403);
    assert.equal((await api(`/organizer/events/${ev.id}/vouchers`, { token: T["org2"] })).status, 403);
    assert.equal((await api(`/organizer/events/${ev.id}/vouchers`)).status, 401);
    const re = await event(200, "resenhas");
    await run("UPDATE batches SET total = 500, sold = 199 WHERE id = ?", re.batchId);
    assert.equal((await give(re, 2)).status, 409);
  });
});
