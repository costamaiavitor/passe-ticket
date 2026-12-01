// Dono sai do evento passando a direção para um co-organizador.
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
const C: Record<string, string> = { org: cpf("620200300"), adm: cpf("620200301"), ana: cpf("620200302"), bia: cpf("620200303") };

async function user(key: string, roles = '["buyer"]') {
  await run("INSERT INTO users (id, name, email, cpf, password_hash, roles, created_at) VALUES (?,?,?,?,?,?,?)",
    key, `Pessoa ${key}`, `${key}@t.dev`, C[key]!, await hashPassword(PW), roles, now());
  T[key] = (await api("/auth/login", { body: { email: `${key}@t.dev`, password: PW } })).body.accessToken;
}

const future = (days = 10) => new Date(Date.now() + days * 86400_000).toISOString();
const lot = () => ({
  name: "Pista — 1º lote", ticketType: "Pista", price: 10000, total: 10, salesStart: new Date(Date.now() - 1000).toISOString(), salesEnd: future(),
});
async function event(title: string) {
  const r = await api("/organizer/events", { token: T["org"], body: {
    title, category: "festas", startsAt: future(), venue: "Galpão", city: "Fortaleza", maxTicketsPerCpf: 4, batches: [lot()],
  } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await api(`/admin/events/${r.body.id}/approve`, { method: "POST", token: T["adm"] })).status, 200);
  return r.body;
}
async function buyPaid(key: string, ev: any) {
  const o = await api("/orders", { token: T[key], body: { eventId: ev.id, batchId: ev.batches[0].id, holders: [{ name: "Pessoa Teste", cpf: C[key]! }] } });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  assert.equal((await api(`/orders/${o.body.id}/simulate-payment`, { method: "POST", token: T[key] })).status, 200);
  return o.body.id as string;
}

describe("Sair do evento passando a direção", () => {
  before(async () => {
    await user("org", '["buyer","organizer"]');
    await user("adm", '["buyer","admin"]');
    await user("ana");
    await user("bia");
  });
  const transfer = (key: string, evId: string, newOwnerId: string) => api(`/organizer/events/${evId}/transfer`, { token: T[key], body: { newOwnerId } });

  it("sem outro organizador o dono não consegue sair", async () => {
    const ev = await event("Festa Sozinho");
    const r = await transfer("org", ev.id, "bia");
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "NOT_CO_ORGANIZER");
  });

  it("quem assume precisa ter aceitado os Termos do Organizador; depois vira dono e o antigo sai", async () => {
    const ev = await event("Festa Passada");
    assert.equal((await api(`/organizer/events/${ev.id}/organizers`, { token: T["org"], body: { email: "bia@t.dev" } })).status, 201);
    // Login novo: a sessão passa a ter o papel de organizadora (o site renova sozinho a cada 15 min).
    T["bia"] = (await api("/auth/login", { body: { email: "bia@t.dev", password: PW } })).body.accessToken;
    // co-organizador não pode passar a direção
    assert.equal((await transfer("bia", ev.id, "bia")).status, 403);
    const no = await transfer("org", ev.id, "bia");
    assert.equal(no.status, 409);
    assert.equal(no.body.code, "NEW_OWNER_TERMS");
    assert.equal((await api("/auth/organizer-terms", { token: T["bia"], body: { accept: true } })).status, 200);
    const ok = await transfer("org", ev.id, "bia");
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await one<any>("SELECT organizer_id FROM events WHERE id = ?", ev.id))!.organizer_id, "bia");
    assert.equal(await one("SELECT 1 FROM event_organizers WHERE event_id = ? AND user_id IN ('bia','org')", ev.id), undefined);
    // o antigo dono perde o acesso; a nova dona vê e edita
    assert.equal((await api(`/organizer/events/${ev.id}`, { token: T["org"] })).status, 403);
    assert.equal((await api(`/organizer/events/${ev.id}`, { token: T["bia"] })).status, 200);
    const list = await api("/organizer/events", { token: T["org"] });
    assert.ok(!list.body.some((e: any) => e.id === ev.id), "evento some de Meus eventos do antigo dono");
  });

  it("com repasse pendente para o dono atual não deixa passar a direção", async () => {
    const ev = await event("Festa com Venda");
    await buyPaid("ana", ev); // sem Mercado Pago conectado: o dinheiro fica com o BooTickets para repassar
    await api(`/organizer/events/${ev.id}/organizers`, { token: T["org"], body: { email: "bia@t.dev" } });
    const r = await transfer("org", ev.id, "bia");
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "PAYOUT_PENDING");
    assert.match(r.body.message, /R\$/);
  });

  it("admin troca o dono com motivo, mesmo sem ser co-organizador e com repasse pendente", async () => {
    const ev = await event("Festa Que Mudou de Dono");
    await buyPaid("ana", ev);
    await api("/auth/organizer-terms", { token: T["bia"], body: { accept: true } });
    // sem motivo: valem as regras normais
    assert.equal((await transfer("adm", ev.id, "bia")).status, 400);
    // organizador comum não usa o atalho de admin
    const comum = await api(`/organizer/events/${ev.id}/transfer`, { token: T["org"], body: { newOwnerId: "bia", adminReason: "o dono saiu da festa" } });
    assert.equal(comum.status, 400);
    const ok = await api(`/organizer/events/${ev.id}/transfer`, { token: T["adm"], body: { newOwnerId: "bia", adminReason: "O dono saiu da organização; quem organiza agora é a Bia." } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.pendingPayoutMoved > 0);
    assert.equal((await one<any>("SELECT organizer_id FROM events WHERE id = ?", ev.id))!.organizer_id, "bia");
  });
});
