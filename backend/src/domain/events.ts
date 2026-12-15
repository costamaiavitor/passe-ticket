import { config } from "../config.js";
import { all, one, run, tx } from "../db.js";
import { conflict, notFound } from "../lib/errors.js";

export interface EventRow {
  id: string; slug: string; organizer_id: string; title: string; category: string; cover_url: string;
  starts_at: string; venue: string; city: string; address: string; description: string; important_info: string;
  refund_policy: string; max_transfers: number; transfer_deadline: string | null; max_per_cpf: number;
  featured: number; status: string; created_at: string; review_note?: string;
  visibility: "public" | "unlisted"; access_code: string;
  lot_mode?: LotMode;
}

/** Virada de lote: cada tipo de ingresso vira sozinho, ou todos os tipos viram juntos (1º lote de todos, depois 2º…). */
export type LotMode = "per_type" | "together";

/** Palavra-senha comparada sem diferenciar maiúsculas, acentos e espaços nas pontas. */
export const normalizeCode = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
export interface BatchRow {
  id: string; event_id: string; name: string; price: number; total: number; sold: number; reserved: number;
  sales_start: string; sales_end: string; status: "active" | "paused" | "closed"; position: number;
  ticket_type: string | null;
}

export type PublicBatchStatus = "active" | "paused" | "closed" | "soldout" | "upcoming";

/** Status público do lote, como o frontend espera. */
export function batchStatus(b: BatchRow, at = new Date().toISOString()) {
  if (b.sold + b.reserved >= b.total) return "soldout" as const;
  if (b.status !== "active") return b.status;
  if (at < b.sales_start) return "paused" as const;
  if (at > b.sales_end) return "closed" as const;
  return "active" as const;
}

/**
 * Categoria do lote (Pista, Feminino, VIP…): o tipo de ingresso; se o lote não tem tipo, o nome sem o
 * "1º lote"/"2º lote" (assim "1º Lote" e "2º Lote" são a mesma categoria e "VIP" é outra).
 */
export function categoryOf(b: Pick<BatchRow, "ticket_type" | "name">) {
  const t = b.ticket_type?.trim();
  if (t) return t.toLowerCase();
  const rest = b.name.toLowerCase().replace(/\d+\s*[ºo°ª]?\s*lote/g, "").replace(/\blote\b/g, "").replace(/[—–\-·|:()]/g, " ").replace(/\s+/g, " ").trim();
  return rest || "lote";
}

/**
 * Virada automática de lote: dentro da mesma categoria, na ordem de cadastro, um lote só abre
 * depois que todos os anteriores esgotaram ou encerraram. Os seguintes ficam "upcoming" (em breve).
 */
export function batchStatuses(batches: BatchRow[], at = new Date().toISOString(), mode: LotMode = "per_type") {
  const result = new Map<string, PublicBatchStatus>();
  if (mode === "together") {
    const { groups, round, base, pool } = lotRounds(batches, at);
    const cur = pool(round);
    for (const g of groups) {
      // Tipo de lote único (ex.: VIP) fica de fora da virada. Tipo com menos lotes que os outros:
      // o último lote dele segue valendo nas rodadas seguintes.
      if (g.length < 2) { result.set(g[0]!.id, base.get(g[0]!.id)!); continue; }
      const r = Math.min(round, g.length - 1);
      g.forEach((b, i) => {
        const st = base.get(b.id)!;
        result.set(b.id, i < r ? (st === "soldout" ? "soldout" : "closed")
          : i > r && (st === "active" || st === "paused") ? "upcoming"
          // Limite do lote (somando os tipos) atingido no último lote: esgotado para todos.
          : cur.ids.has(b.id) && cur.left <= 0 ? "soldout" : st);
      });
    }
    return result;
  }
  const blocked = new Set<string>();
  for (const b of [...batches].sort((x, y) => x.position - y.position)) {
    const base = batchStatus(b, at);
    const group = categoryOf(b);
    const st: PublicBatchStatus = blocked.has(group) && (base === "active" || base === "paused") ? "upcoming" : base;
    result.set(b.id, st);
    if (base !== "soldout" && base !== "closed") blocked.add(group);
  }
  return result;
}

/**
 * Modo "todos juntos": os lotes de cada tipo, em ordem, formam rodadas (1º lote de todos os tipos, 2º lote…).
 * Cada rodada tem UM limite somando todos os tipos (o maior "total" entre os lotes dela; a tela grava o mesmo
 * número em todos). Ex.: 1º lote com 50 → vendeu 25 Masculino + 25 Feminino, todos viram para o 2º lote.
 * A rodada também vira quando um lote dela encerra (por data ou virada manual).
 * Tipos de lote único (ex.: VIP) ficam de fora: não contam no limite nem puxam a virada.
 */
export function lotRounds(batches: BatchRow[], at = new Date().toISOString()) {
  const byType = new Map<string, BatchRow[]>();
  for (const b of [...batches].sort((x, y) => x.position - y.position || x.price - y.price))
    byType.set(categoryOf(b), [...(byType.get(categoryOf(b)) ?? []), b]);
  const groups = [...byType.values()];
  const multi = groups.filter((g) => g.length > 1);
  const base = new Map(batches.map((b) => [b.id, batchStatus(b, at)]));
  /** Lotes da rodada r, limite somado, quanto já foi (vendido + reservado) e quanto sobra. */
  const pool = (r: number) => {
    const lots = multi.filter((g) => r < g.length).map((g) => g[r]!);
    const limit = Math.max(0, ...lots.map((b) => b.total));
    const used = lots.reduce((s, b) => s + b.sold + b.reserved, 0);
    return { lots, ids: new Set(lots.map((b) => b.id)), limit, used, left: Math.max(0, limit - used) };
  };
  const last = Math.max(0, ...multi.map((g) => g.length - 1));
  const done = (r: number) => {
    const p = pool(r);
    return p.left <= 0 || multi.some((g) => r < g.length - 1 && ["soldout", "closed"].includes(base.get(g[r]!.id)!));
  };
  let round = 0;
  while (round < last && done(round)) round++;
  return { groups, multi, round, last, base, pool };
}

type LotSize = Pick<BatchRow, "name" | "ticket_type" | "total">;

/**
 * Quantos ingressos o evento pode vender, somando os lotes (na ordem de cadastro). No modo "todos juntos", os tipos
 * com mais de um lote dividem um limite só por rodada; os de lote único (VIP) somam por fora.
 * partial = o evento está no meio de uma edição (lotes salvos um por um): no modo "juntos", um tipo pode estar com um
 * lote só por enquanto, então ele conta dentro da rodada em vez de somar por fora (não barra uma edição válida).
 */
export function eventCapacity(batches: LotSize[], mode: LotMode = "per_type", partial = false) {
  if (mode !== "together") return batches.reduce((s, b) => s + b.total, 0);
  const groups = new Map<string, number[]>();
  for (const b of batches) groups.set(categoryOf(b), [...(groups.get(categoryOf(b)) ?? []), b.total]);
  const rounds: number[] = [];
  let single = 0;
  for (const g of groups.values()) {
    if (g.length < 2 && !partial) single += g[0]!;
    else g.forEach((t, i) => { rounds[i] = Math.max(rounds[i] ?? 0, t); });
  }
  return single + rounds.reduce((s, t) => s + t, 0);
}

/** Resenha tem no máximo 200 ingressos; acima disso o evento precisa ser de outra categoria (Festas). */
export function assertResenhaSize(category: string, batches: LotSize[], mode: LotMode = "per_type", partial = false) {
  const max = config.resenhaMaxTickets;
  const n = category === "resenhas" ? eventCapacity(batches, mode, partial) : 0;
  if (n > max)
    throw conflict("RESENHA_LIMIT", `Resenha pode ter no máximo ${max} ingressos, somando todos os lotes (este evento tem ${n}). Para mais que isso, escolha a categoria Festas.`);
}

/** Trava final na emissão (compra ou cortesia): uma resenha nunca passa de 200 ingressos vendidos + reservados. */
export function assertResenhaRoom(category: string, batches: Pick<BatchRow, "sold" | "reserved">[], qty: number) {
  if (category !== "resenhas") return;
  const left = config.resenhaMaxTickets - batches.reduce((s, b) => s + b.sold + b.reserved, 0);
  if (qty > left)
    throw conflict("NOT_ENOUGH_STOCK", left > 0 ? `Só restam ${left} ingresso(s) neste evento. Tente uma quantidade menor.` : "Os ingressos deste evento esgotaram.");
}

/** Quanto ainda dá para vender de cada lote, já contando o limite somado da rodada no modo "todos juntos". */
export function lotsLeft(batches: BatchRow[], mode: LotMode = "per_type", at = new Date().toISOString()) {
  const left = new Map(batches.map((b) => [b.id, Math.max(0, b.total - b.sold - b.reserved)]));
  if (mode === "together") {
    const { pool, round } = lotRounds(batches, at);
    const p = pool(round);
    for (const b of p.lots) left.set(b.id, Math.min(left.get(b.id)!, p.left));
  }
  return left;
}

export function toBatch(b: BatchRow, status: PublicBatchStatus = batchStatus(b), left?: number) {
  return {
    id: b.id, name: b.name, price: b.price, total: b.total, ticketType: b.ticket_type, category: categoryOf(b),
    // "sold" público inclui reservas em andamento: é o que não está mais disponível
    // (no modo "todos juntos", o que sobra é o do limite somado da rodada).
    sold: left === undefined ? b.sold + b.reserved : b.total - left,
    salesStart: b.sales_start, salesEnd: b.sales_end, status,
  };
}

/**
 * Virada manual de lote numa categoria (ex.: Feminino): encerra o lote que está aberto e abre o seguinte,
 * mesmo que o atual ainda tenha ingressos. "back" desfaz: reabre o último lote encerrado e o atual volta a "em breve".
 */
export async function switchBatch(eventId: string, category: string, direction: "next" | "back") {
  return tx(async () => {
    const all_ = await all<BatchRow>("SELECT * FROM batches WHERE event_id = ? ORDER BY position, price FOR UPDATE", eventId);
    const ev = await one<{ starts_at: string; lot_mode: LotMode }>("SELECT starts_at, lot_mode FROM events WHERE id = ?", eventId);
    if (ev?.lot_mode === "together") return switchRound(all_, direction, ev.starts_at);
    const group = all_.filter((b) => categoryOf(b) === category.trim().toLowerCase());
    if (!group.length) throw notFound("Tipo de ingresso não encontrado neste evento.");
    const at = new Date().toISOString();
    // O lote "da vez": o primeiro da fila que não esgotou nem encerrou.
    const cur = group.findIndex((b) => !["soldout", "closed"].includes(batchStatus(b, at)));
    if (direction === "next") {
      if (cur < 0) throw conflict("NO_OPEN_BATCH", "Todos os lotes deste tipo já esgotaram ou encerraram.");
      const next = group.slice(cur + 1).find((b) => b.status !== "closed" && b.sold + b.reserved < b.total);
      if (!next) throw conflict("LAST_BATCH", "Este já é o último lote deste tipo. Crie um novo lote para virar.");
      await run("UPDATE batches SET status = 'closed' WHERE id = ?", group[cur]!.id);
      // O lote seguinte abre na hora, mesmo que estivesse pausado ou marcado para começar depois.
      await run("UPDATE batches SET status = 'active', sales_start = CASE WHEN sales_start > ? THEN ? ELSE sales_start END WHERE id = ?", at, at, next.id);
      return { closed: group[cur]!.name, opened: next.name };
    }
    const upto = cur < 0 ? group.length : cur;
    const prev = [...group.slice(0, upto)].reverse().find((b) => b.status === "closed" && b.sold + b.reserved < b.total);
    if (!prev) throw conflict("NO_PREVIOUS_BATCH", "Não há lote anterior encerrado para reabrir.");
    await run("UPDATE batches SET status = 'active', sales_end = CASE WHEN sales_end < ? THEN ? ELSE sales_end END WHERE id = ?",
      at, ev?.starts_at ?? at, prev.id);
    return { reopened: prev.name };
  });
}

/** Virada manual no modo "todos juntos": encerra o lote atual de todos os tipos e abre o seguinte de cada um (ou desfaz). */
async function switchRound(batches: BatchRow[], direction: "next" | "back", startsAt: string) {
  const at = new Date().toISOString();
  const { multi: groups, round, last, pool } = lotRounds(batches, at);
  if (!groups.length) throw notFound("Este evento não tem tipo de ingresso com mais de um lote para virar.");
  const names = (bs: BatchRow[]) => bs.map((b) => b.name).join(", ");
  if (direction === "next") {
    if (round >= last) throw conflict("LAST_BATCH", "Este já é o último lote. Crie novos lotes para virar.");
    const closing = groups.filter((g) => round < g.length - 1).map((g) => g[round]!);
    const opening = groups.filter((g) => round + 1 < g.length).map((g) => g[round + 1]!);
    for (const b of closing) if (b.status !== "closed") await run("UPDATE batches SET status = 'closed' WHERE id = ?", b.id);
    for (const b of opening) await run(
      "UPDATE batches SET status = 'active', sales_start = CASE WHEN sales_start > ? THEN ? ELSE sales_start END WHERE id = ?", at, at, b.id);
    return { closed: names(closing), opened: names(opening) };
  }
  if (round === 0) throw conflict("NO_PREVIOUS_BATCH", "Não há lote anterior para reabrir.");
  const prev = groups.filter((g) => round - 1 < g.length - 1).map((g) => g[round - 1]!);
  if (pool(round - 1).left <= 0)
    throw conflict("PREVIOUS_SOLD_OUT", "O lote anterior esgotou, então não dá para voltar.");
  for (const b of prev) await run(
    "UPDATE batches SET status = 'active', sales_end = CASE WHEN sales_end < ? THEN ? ELSE sales_end END WHERE id = ?", at, startsAt, b.id);
  return { reopened: names(prev) };
}

export const batchesOf = (eventId: string) =>
  all<BatchRow>("SELECT * FROM batches WHERE event_id = ? ORDER BY position, price", eventId);

function summary(e: EventRow, batches: BatchRow[]) {
  const statuses = batchStatuses(batches, undefined, e.lot_mode);
  const open = batches.filter((b) => statuses.get(b.id) === "active");
  // Modo "todos juntos": os lotes da rodada dividem um limite só, que conta uma vez.
  const cur = e.lot_mode === "together" ? (() => { const r = lotRounds(batches); return r.pool(r.round); })() : null;
  const solo = open.filter((b) => !cur?.ids.has(b.id));
  const shared = cur && open.some((b) => cur.ids.has(b.id));
  const left = solo.reduce((s, b) => s + b.total - b.sold - b.reserved, 0) + (shared ? cur.left : 0);
  const cap = solo.reduce((s, b) => s + b.total, 0) + (shared ? cur.limit : 0);
  const availability = left <= 0 ? "soldout" : left / cap <= 0.15 ? "few_left" : "available";
  const prices = (open.length ? open : batches).map((b) => b.price);
  return {
    id: e.id, slug: e.slug, title: e.title, category: e.category, coverUrl: e.cover_url, startsAt: e.starts_at,
    venue: e.venue, city: e.city, priceFrom: prices.length ? Math.min(...prices) : 0,
    availability: availability as "available" | "few_left" | "soldout",
    featured: !!e.featured,
    popularity: batches.reduce((s, b) => s + b.sold, 0),
  };
}

export async function toEventSummary(e: EventRow) {
  return summary(e, await batchesOf(e.id));
}

/** Vários eventos de uma vez: uma única consulta de lotes (em vez de uma por evento). */
export async function toEventSummaries(events: EventRow[]) {
  if (!events.length) return [];
  const rows = await all<BatchRow>(
    `SELECT * FROM batches WHERE event_id IN (${events.map(() => "?").join(",")}) ORDER BY position, price`, ...events.map((e) => e.id));
  const byEvent = new Map<string, BatchRow[]>();
  for (const b of rows) byEvent.set(b.event_id, [...(byEvent.get(b.event_id) ?? []), b]);
  return events.map((e) => summary(e, byEvent.get(e.id) ?? []));
}

export async function toEventDetail(e: EventRow) {
  const batches = await batchesOf(e.id);
  const org = await one<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ?", e.organizer_id);
  return {
    ...summary(e, batches),
    description: e.description,
    address: e.address,
    organizer: org ?? { id: e.organizer_id, name: "" },
    importantInfo: JSON.parse(e.important_info) as string[],
    transferPolicy: { maxTransfers: e.max_transfers, deadline: e.transfer_deadline ?? e.starts_at },
    refundPolicy: e.refund_policy,
    maxTicketsPerCpf: e.max_per_cpf,
    status: e.status,
    visibility: e.visibility ?? "public",
    // Só avisa que existe senha; a senha em si nunca sai para o público.
    requiresAccessCode: !!e.access_code,
    lotMode: e.lot_mode ?? "per_type",
    batches: (() => {
      const st = batchStatuses(batches, undefined, e.lot_mode);
      const left = e.lot_mode === "together" ? lotsLeft(batches, "together") : null;
      return batches.map((b) => toBatch(b, st.get(b.id), left?.get(b.id)));
    })(),
  };
}

export const findEvent = (idOrSlug: string) =>
  one<EventRow>("SELECT * FROM events WHERE id = ? OR slug = ?", idOrSlug, idOrSlug);
