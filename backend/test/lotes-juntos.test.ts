// Virada de lote: cada tipo vira sozinho (padrão) ou todos os tipos viram juntos.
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
const C: Record<string, string> = { org: cpf("740200300"), adm: cpf("740200301"), ana: cpf("740200302"), bia: cpf("740200303") };
async function user(key: string, roles = '["buyer"]') {
  await run("INSERT INTO users (id, name, email, cpf, password_hash, roles, created_at) VALUES (?,?,?,?,?,?,?)",
    `lj-${key}`, `Pessoa ${key}`, `lj-${key}@t.dev`, C[key]!, await hashPassword(PW), roles, now());
  T[key] = (await api("/auth/login", { body: { email: `lj-${key}@t.dev`, password: PW } })).body.accessToken;
}
const future = (days = 10) => new Date(Date.now() + days * 86400_000).toISOString();
const lot = (name: string, ticketType: string, price: number, total: number) =>
  ({ name, ticketType, price, total, salesStart: new Date(Date.now() - 1000).toISOString(), salesEnd: future() });

async function event(title: string, lotMode?: "per_type" | "together") {
  const r = await api("/organizer/events", { token: T["org"], body: {
    title, category: "festas", startsAt: future(), venue: "Casa", city: "Fortaleza", maxTicketsPerCpf: 10,
    ...(lotMode ? { lotMode } : {}),
    batches: [
      // No modo "todos juntos" a tela grava o mesmo limite em todos os lotes da rodada: 1º lote = 4 somando os tipos.
      lot("Masculino — 1º lote", "Masculino", 5000, 4), lot("Masculino — 2º lote", "Masculino", 7000, 10),
      lot("Feminino — 1º lote", "Feminino", 3000, 4), lot("Feminino — 2º lote", "Feminino", 4000, 10),
      lot("VIP", "VIP", 15000, 1),
    ],
  } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await api(`/admin/events/${r.body.id}/approve`, { method: "POST", token: T["adm"] })).status, 200);
  return r.body;
}
async function statuses(id: string) {
  const ev = (await api(`/events/${id}`)).body;
  return Object.fromEntries(ev.batches.map((b: any) => [b.name, b.status])) as Record<string, string>;
}
const idOf = (ev: any, name: string) => ev.batches.find((b: any) => b.name === name).id as string;
const buy = (ev: any, name: string, n: number, who = "ana") => api("/orders", { token: T[who], body: {
  eventId: ev.id, batchId: idOf(ev, name), holders: Array.from({ length: n }, () => ({ name: `Pessoa ${who}`, cpf: C[who]! })) } });

describe("virada de lote", () => {
  before(async () => {
    await user("org", '["buyer","organizer"]');
    await user("adm", '["buyer","admin"]');
    await user("ana");
    await user("bia");
  });

  it("padrão: cada tipo vira sozinho", async () => {
    const ev = await event("Festa Por Tipo");
    assert.equal(ev.lotMode, "per_type");
    assert.equal((await buy(ev, "Masculino — 1º lote", 4)).status, 201);
    const st = await statuses(ev.id);
    assert.equal(st["Masculino — 1º lote"], "soldout");
    assert.equal(st["Masculino — 2º lote"], "active");
    assert.equal(st["Feminino — 1º lote"], "active");
    assert.equal(st["Feminino — 2º lote"], "upcoming");
  });

  it("todos juntos: o limite do lote soma os tipos; bateu o limite, todos viram (lote único segue)", async () => {
    const ev = await event("Festa Juntos", "together");
    assert.equal(ev.lotMode, "together");
    let st = await statuses(ev.id);
    assert.deepEqual([st["Masculino — 1º lote"], st["Masculino — 2º lote"], st["Feminino — 1º lote"], st["Feminino — 2º lote"], st["VIP"]],
      ["active", "upcoming", "active", "upcoming", "active"]);
    assert.equal((await buy(ev, "Masculino — 1º lote", 2)).status, 201);
    // 2 de 4 vendidos: ninguém virou ainda, e o que sobra (2) aparece para os dois tipos.
    const mid = (await api(`/events/${ev.id}`)).body.batches;
    const leftOf = (n: string) => { const b = mid.find((x: any) => x.name === n); return b.total - b.sold; };
    assert.equal(leftOf("Masculino — 1º lote"), 2);
    assert.equal(leftOf("Feminino — 1º lote"), 2);
    assert.equal((await statuses(ev.id))["Feminino — 2º lote"], "upcoming");
    // Pedir 3 femininos passa do limite somado.
    const over = await buy(ev, "Feminino — 1º lote", 3, "bia");
    assert.equal(over.status, 409);
    assert.match(over.body.message ?? over.body.error?.message ?? JSON.stringify(over.body), /Só restam 2/);
    assert.equal((await buy(ev, "Feminino — 1º lote", 2, "bia")).status, 201);
    st = await statuses(ev.id);
    assert.deepEqual([st["Masculino — 1º lote"], st["Masculino — 2º lote"], st["Feminino — 1º lote"], st["Feminino — 2º lote"], st["VIP"]],
      ["closed", "active", "closed", "active", "active"]);
    assert.equal((await buy(ev, "Feminino — 1º lote", 1, "bia")).status, 409);
    assert.equal((await buy(ev, "Feminino — 2º lote", 1, "bia")).status, 201);
  });

  it("todos juntos: VIP de lote único esgotado não vira os outros", async () => {
    const ev = await event("Festa VIP", "together");
    assert.equal((await buy(ev, "VIP", 1)).status, 201);
    const st = await statuses(ev.id);
    assert.equal(st["VIP"], "soldout");
    assert.equal(st["Masculino — 1º lote"], "active");
    assert.equal(st["Feminino — 2º lote"], "upcoming");
  });

  it("todos juntos: virada manual vira todos os tipos e o desfazer volta todos", async () => {
    const ev = await event("Festa Manual", "together");
    const sw = (direction: string) => api(`/organizer/events/${ev.id}/batches/switch`, { token: T["org"], body: { category: "qualquer", direction } });
    const r = await sw("next");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let st = await statuses(ev.id);
    assert.deepEqual([st["Masculino — 1º lote"], st["Masculino — 2º lote"], st["Feminino — 1º lote"], st["Feminino — 2º lote"], st["VIP"]],
      ["closed", "active", "closed", "active", "active"]);
    assert.equal((await sw("next")).status, 409); // já está no último lote
    assert.equal((await sw("back")).status, 200);
    st = await statuses(ev.id);
    assert.deepEqual([st["Masculino — 1º lote"], st["Masculino — 2º lote"], st["Feminino — 1º lote"], st["Feminino — 2º lote"]],
      ["active", "upcoming", "active", "upcoming"]);
  });

  it("dá para trocar o modo ao editar o evento", async () => {
    const ev = await event("Festa Troca");
    assert.equal((await buy(ev, "Masculino — 1º lote", 4)).status, 201);
    assert.equal((await statuses(ev.id))["Feminino — 1º lote"], "active");
    const r = await api(`/organizer/events/${ev.id}`, { method: "PATCH", token: T["org"], body: { lotMode: "together" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.lotMode, "together");
    assert.equal((await statuses(ev.id))["Feminino — 1º lote"], "closed");
    assert.equal((await api(`/organizer/events/${ev.id}`, { method: "PATCH", token: T["org"], body: { lotMode: "x" } })).status, 400);
  });
});

describe("virada de lote: pedido que vira o lote", () => {
  it("todos juntos: levar o que sobra do lote + do próximo no mesmo pedido", async () => {
    const ev = await event("Festa Virada No Pedido", "together");
    assert.equal((await buy(ev, "Masculino — 1º lote", 3)).status, 201);
    // Sobra 1 no 1º lote (somando os tipos): só dá para pegar o 2º lote levando esse 1 junto.
    const fem2 = { batchId: idOf(ev, "Feminino — 2º lote"), holders: [{ name: "Pessoa bia", cpf: C["bia"]! }] };
    assert.equal((await api("/orders", { token: T["bia"], body: { eventId: ev.id, items: [fem2] } })).status, 409);
    const ok = await api("/orders", { token: T["bia"], body: { eventId: ev.id, items: [
      { batchId: idOf(ev, "Feminino — 1º lote"), holders: [{ name: "Pessoa bia", cpf: C["bia"]! }] }, fem2] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const st = await statuses(ev.id);
    assert.equal(st["Masculino — 2º lote"], "active");
    assert.equal(st["Masculino — 1º lote"], "closed");
  });
});
