import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { all, now, one, run, tx } from "../db.js";
import { toEventDetail, type EventRow } from "../domain/events.js";
import { markRefunded, purgeCancelledEvent, removeEvent, splitFee } from "../domain/orders.js";
import { config } from "../config.js";
import { listConnections, testSplit } from "../domain/mpaccounts.js";
import { doneRefunds, markRefundedManually, pendingRefunds, refundWindow, retryRefund } from "../domain/refunds.js";
import { eventReviewedEmail, payoutEmail, sendEmail } from "../lib/email.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { parse, requireRole, user } from "../lib/http.js";

export const adminRouter = Router();
adminRouter.use(requireRole("admin"));

/** Configuração que o servidor está usando de verdade (taxa, versão dos Termos), para conferir depois de mudar. */
adminRouter.get("/config", (_req, res) => {
  res.json({ feeRate: config.feeRate, categoryFeeRate: config.categoryFeeRate, termsVersion: config.termsVersion, organizerTermsVersion: config.organizerTermsVersion,
    mpPixFeeRate: config.mpPixFeeRate, mpCardFeeRate: config.mpCardFeeRate, paymentProvider: config.paymentProvider });
});

adminRouter.get("/users", async (req, res) => {
  const q = typeof req.query["q"] === "string" ? `%${req.query["q"]}%` : "%";
  const rows = await all<{ id: string; name: string; email: string; roles: string; created_at: string }>(
    "SELECT id, name, email, roles, created_at FROM users WHERE email ILIKE ? OR name ILIKE ? ORDER BY created_at DESC LIMIT 100", q, q,
  );
  res.json(rows.map((u) => ({ ...u, roles: JSON.parse(u.roles) })));
});

adminRouter.patch("/users/:id/roles", async (req, res) => {
  // "admin" não se dá por aqui: só o e-mail em ADMIN_EMAILS (confirmado pelo Google) é admin.
  const { roles } = parse(z.object({ roles: z.array(z.enum(["buyer", "organizer", "staff"])).min(1) }), req.body);
  const cur = await one<{ roles: string }>("SELECT roles FROM users WHERE id = ?", String(req.params.id));
  if (!cur) throw notFound("Usuário não encontrado.");
  const keepAdmin = (JSON.parse(cur.roles) as string[]).includes("admin");
  await run("UPDATE users SET roles = ? WHERE id = ?", JSON.stringify([...new Set([...roles, ...(keepAdmin ? ["admin"] : [])])]), String(req.params.id));
  res.json({ ok: true });
});

// ---------------- Aprovação de eventos ----------------
interface ReviewRow extends EventRow { organizer_name: string; organizer_email: string }

/** Eventos aguardando aprovação (mais antigos primeiro). */
/** Todos os eventos do site, de qualquer organizador (o admin abre o painel/edição de cada um). */
adminRouter.get("/events", async (_req, res) => {
  const rows = await all<{ id: string; slug: string; title: string; status: string; starts_at: string; city: string; cover_url: string;
    visibility: string; organizer_name: string; organizer_email: string; sold: number; revenue: number }>(
    `SELECT e.id, e.slug, e.title, e.status, e.starts_at, e.city, e.cover_url, e.visibility, u.name organizer_name, u.email organizer_email,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status IN ('valid','used')) sold,
       COALESCE((SELECT SUM(subtotal) FROM orders o WHERE o.event_id = e.id AND o.status = 'paid'), 0) revenue
     FROM events e JOIN users u ON u.id = e.organizer_id ORDER BY e.starts_at DESC`);
  res.json(rows.map((r) => ({
    id: r.id, slug: r.slug, title: r.title, status: r.status, startsAt: r.starts_at, city: r.city, coverUrl: r.cover_url,
    visibility: r.visibility, organizer: { name: r.organizer_name, email: r.organizer_email }, sold: Number(r.sold), revenue: Number(r.revenue),
  })));
});

/**
 * Excluir festa (admin, de qualquer organizador). Igual ao "Remover evento" do organizador: sem vendas,
 * apaga de vez; com vendas, cancela, estorna todos os compradores e os ingressos deixam de valer.
 */
adminRouter.post("/events/:id/remove", async (req, res) => {
  const id = String(req.params.id);
  const ev = await one<{ title: string }>("SELECT title FROM events WHERE id = ?", id);
  if (!ev) throw notFound("Evento não encontrado.");
  const r = await removeEvent(id);
  console.warn(`Admin ${user(req).id} excluiu o evento "${ev.title}" (${id}): ${r.deleted ? "apagado" : `cancelado, ${r.refunded} estorno(s), ${r.refundFailed} falha(s)`}.`);
  res.json(r);
});

/** Apaga de vez um evento cancelado que não teve pagamento (some do site e do painel). */
adminRouter.delete("/events/:id", async (req, res) => {
  await purgeCancelledEvent(String(req.params.id));
  console.warn(`Admin ${user(req).id} apagou de vez o evento cancelado ${String(req.params.id)}.`);
  res.json({ ok: true });
});

/** Quem conectou (ou desconectou) a conta Mercado Pago — o split só vale para quem está conectado. */
adminRouter.get("/mp-accounts", async (_req, res) => { res.json(await listConnections()); });
// Testa de verdade a conta de um organizador (Pix de R$ 1,00 cancelado na hora) e diz o motivo se o Mercado Pago recusar.
adminRouter.post("/mp-accounts/:userId/test", async (req, res) => { res.json(await testSplit(req.params.userId)); });

adminRouter.get("/events/review", async (_req, res) => {
  const rows = await all<ReviewRow>(
    `SELECT e.*, u.name organizer_name, u.email organizer_email FROM events e JOIN users u ON u.id = e.organizer_id
     WHERE e.status = 'review' ORDER BY e.created_at`,
  );
  res.json(await Promise.all(rows.map(async (e) => ({
    ...(await toEventDetail(e)),
    createdAt: e.created_at,
    organizerEmail: e.organizer_email,
    organizer: { id: e.organizer_id, name: e.organizer_name },
  }))));
});

async function reviewEvent(eventId: string, approved: boolean, reason: string) {
  const e = await one<ReviewRow>(
    "SELECT e.*, u.name organizer_name, u.email organizer_email FROM events e JOIN users u ON u.id = e.organizer_id WHERE e.id = ?", eventId);
  if (!e) throw notFound("Evento não encontrado.");
  if (e.status !== "review") throw conflict("NOT_IN_REVIEW", "Este evento não está aguardando aprovação.");
  await run("UPDATE events SET status = ?, review_note = ? WHERE id = ?", approved ? "published" : "rejected", reason, e.id);
  await sendEmail(eventReviewedEmail(e.organizer_email, e.organizer_name, e.title, approved, reason, e.slug));
}

adminRouter.post("/events/:id/approve", async (req, res) => {
  await reviewEvent(String(req.params.id), true, "");
  res.json({ ok: true });
});

adminRouter.post("/events/:id/reject", async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
  await reviewEvent(String(req.params.id), false, reason);
  res.json({ ok: true });
});

// ---------------- Repasses aos organizadores ----------------
interface PayoutRow {
  event_id: string; title: string; slug: string; starts_at: string; status: string;
  organizer_id: string; organizer_name: string; organizer_email: string; payout_pix_key: string | null; payout_holder: string | null;
  revenue: number; direct: number; fees: number; paid_out: number; tickets: number;
}

interface FeeOrderRow {
  event_id: string; fee: number; total: number; seller_id: string | null; application_fee: number; paid_at: string | null; method: string | null;
}

/**
 * Quanto da taxa fica de verdade com o BooTickets, por evento, e quanto ainda não caiu na conta.
 * - Venda que caiu na conta do BooTickets: a taxa menos a tarifa do Mercado Pago (Pix ou cartão).
 * - Venda dividida (split): o application_fee, que o Mercado Pago só libera alguns dias depois
 *   (14 dias no extrato real); até lá conta como "a liberar".
 */
export function feeNet(orders: FeeOrderRow[], at = Date.now()) {
  const releaseMs = config.mpSplitReleaseDays * 86400_000;
  const out = new Map<string, { net: number; toRelease: number; until: string | null }>();
  for (const o of orders) {
    const e = out.get(o.event_id) ?? { net: 0, toRelease: 0, until: null };
    if (o.seller_id) {
      const fee = o.application_fee > 0 ? o.application_fee : splitFee(o, o.method === "card" ? "card" : "pix");
      e.net += fee;
      const release = o.paid_at ? Date.parse(o.paid_at) + releaseMs : 0;
      if (release > at) {
        e.toRelease += fee;
        const day = new Date(release).toISOString();
        if (!e.until || day > e.until) e.until = day;
      }
    } else {
      const rate = o.method === "card" ? config.mpCardFeeRate : config.mpPixFeeRate;
      e.net += o.fee - Math.round(o.total * rate);
    }
    out.set(o.event_id, e);
  }
  return out;
}

/**
 * Quanto cada organizador tem a receber, por evento. O organizador recebe o valor cheio dos ingressos
 * (subtotal dos pedidos pagos); a taxa (8%, ou 5% em Resenhas) fica com o BooTickets e cobre as tarifas do Mercado Pago.
 */
adminRouter.get("/payouts", async (_req, res) => {
  const rows = await all<PayoutRow>(
    `SELECT e.id event_id, e.title, e.slug, e.starts_at, e.status, u.id organizer_id, u.name organizer_name, u.email organizer_email,
            u.payout_pix_key, u.payout_holder,
            COALESCE((SELECT SUM(subtotal) FROM orders WHERE event_id = e.id AND status = 'paid'), 0) revenue,
            COALESCE((SELECT SUM(subtotal) FROM orders WHERE event_id = e.id AND status = 'paid' AND seller_id IS NOT NULL), 0) direct,
            COALESCE((SELECT SUM(fee) FROM orders WHERE event_id = e.id AND status = 'paid'), 0) fees,
            COALESCE((SELECT SUM(amount) FROM organizer_payouts WHERE event_id = e.id), 0) paid_out,
            (SELECT COUNT(*) FROM tickets WHERE event_id = e.id AND status IN ('valid','used')) tickets
     FROM events e JOIN users u ON u.id = e.organizer_id
     WHERE EXISTS (SELECT 1 FROM orders WHERE event_id = e.id AND status = 'paid')
        OR EXISTS (SELECT 1 FROM organizer_payouts WHERE event_id = e.id)
     ORDER BY e.starts_at`,
  );
  const history = await all<{ id: string; event_id: string; amount: number; note: string; paid_at: string }>(
    "SELECT id, event_id, amount, note, paid_at FROM organizer_payouts ORDER BY paid_at DESC",
  );
  const paidOrders = await all<FeeOrderRow>(
    `SELECT o.event_id, o.fee, o.total, o.seller_id, o.application_fee, o.paid_at, op.method
     FROM orders o LEFT JOIN order_payments op ON op.id = o.paid_payment_id
     WHERE o.status = 'paid' AND o.fee > 0`,
  );
  const net = feeNet(paidOrders);
  res.json(rows.map((r) => ({
    feesNet: net.get(r.event_id)?.net ?? 0, feesToRelease: net.get(r.event_id)?.toRelease ?? 0,
    feesReleaseUntil: net.get(r.event_id)?.until ?? null,
    eventId: r.event_id, title: r.title, slug: r.slug, startsAt: r.starts_at, status: r.status, tickets: r.tickets,
    organizer: { id: r.organizer_id, name: r.organizer_name, email: r.organizer_email, pixKey: r.payout_pix_key ?? "", holder: r.payout_holder ?? "" },
    // direct = vendas que já caíram na conta Mercado Pago do organizador (split): não entram no repasse manual.
    revenue: r.revenue, direct: Number(r.direct), platformFees: r.fees, paidOut: r.paid_out, balance: r.revenue - Number(r.direct) - r.paid_out,
    history: history.filter((h) => h.event_id === r.event_id).map((h) => ({ id: h.id, amount: h.amount, note: h.note, paidAt: h.paid_at })),
  })));
});

/**
 * Evento cancelado cujas compras não puderam ser estornadas pelo Mercado Pago (ex.: sem saldo na conta):
 * marca como devolvidas por fora (Pix direto, ou compra de teste). Não movimenta dinheiro nenhum —
 * só cancela os ingressos e zera o saldo a repassar.
 */
adminRouter.post("/events/:id/mark-refunded", async (req, res) => {
  const id = String(req.params.id);
  const e = await one<{ status: string }>("SELECT status FROM events WHERE id = ?", id);
  if (!e) throw notFound("Evento não encontrado.");
  if (e.status !== "cancelled") throw conflict("NOT_CANCELLED", "Só dá para fazer isso em evento cancelado.");
  const paid = await all<{ id: string }>("SELECT id FROM orders WHERE event_id = ? AND status = 'paid'", id);
  for (const o of paid) await markRefunded(o.id);
  console.warn(`Admin ${user(req).id} marcou ${paid.length} compra(s) do evento ${id} como devolvidas por fora.`);
  res.json({ ok: true, orders: paid.length });
});

// ---------------- Devoluções ----------------
/** O que falta devolver (e por quê), o que já foi devolvido e quanto ainda está no prazo de devolução. */
adminRouter.get("/refunds", async (_req, res) => {
  res.json({ pending: await pendingRefunds(), done: await doneRefunds(), window: await refundWindow() });
});
const refundTarget = z.object({ orderId: z.string().min(1), paymentId: z.string().min(1).nullable() });
/** Tenta o estorno de novo pelo Mercado Pago. */
adminRouter.post("/refunds/retry", async (req, res) => {
  const d = parse(refundTarget, req.body);
  res.json(await retryRefund(d.orderId, d.paymentId));
});
/** Você devolveu por fora (Pix direto): só registra. Não movimenta dinheiro. */
adminRouter.post("/refunds/manual", async (req, res) => {
  const d = parse(refundTarget, req.body);
  res.json(await markRefundedManually(d.orderId, d.paymentId, user(req).id));
});

/** Registra um repasse feito (o Pix em si é feito por você no app do banco). */
/** Saídas da conta do BooTickets no Mercado Pago: o painel mostra o que ganhou menos o que já saiu. */
adminRouter.get("/withdrawals", async (_req, res) => {
  const rows = await all<{ id: string; amount: number; note: string; created_at: string }>(
    "SELECT id, amount, note, created_at FROM platform_withdrawals ORDER BY created_at DESC");
  res.json(rows.map((r) => ({ id: r.id, amount: r.amount, note: r.note, createdAt: r.created_at })));
});

adminRouter.post("/withdrawals", async (req, res) => {
  const d = parse(z.object({ amount: z.number().int().min(1).max(100_000_000), note: z.string().trim().max(200).default("") }), req.body);
  const id = randomUUID();
  await run("INSERT INTO platform_withdrawals (id, amount, note, created_at, created_by) VALUES (?,?,?,?,?)", id, d.amount, d.note, now(), user(req).id);
  console.warn(`Saída da conta registrada por ${user(req).id}: ${d.amount} (${d.note})`);
  res.status(201).json({ id });
});

adminRouter.delete("/withdrawals/:id", async (req, res) => {
  await run("DELETE FROM platform_withdrawals WHERE id = ?", String(req.params.id));
  res.json({ ok: true });
});

adminRouter.post("/payouts", async (req, res) => {
  const d = parse(z.object({ eventId: z.string().min(1), amount: z.number().int().min(1), note: z.string().trim().max(300).default("") }), req.body);
  // Trava o evento: dois cliques seguidos não registram mais do que o saldo.
  const e = await tx(async () => {
    const ev = await one<{ id: string; title: string; organizer_id: string }>("SELECT id, title, organizer_id FROM events WHERE id = ? FOR UPDATE", d.eventId);
    if (!ev) throw notFound("Evento não encontrado.");
    const s = (await one<{ revenue: number; paid_out: number }>(
      `SELECT COALESCE((SELECT SUM(subtotal) FROM orders WHERE event_id = ? AND status = 'paid' AND seller_id IS NULL), 0) revenue,
              COALESCE((SELECT SUM(amount) FROM organizer_payouts WHERE event_id = ?), 0) paid_out`, ev.id, ev.id))!;
    if (d.amount > s.revenue - s.paid_out)
      throw badRequest("PAYOUT_TOO_HIGH", "O valor é maior do que o saldo a repassar deste evento.");
    await run(
      "INSERT INTO organizer_payouts (id, event_id, organizer_id, amount, note, paid_at, created_by) VALUES (?,?,?,?,?,?,?)",
      randomUUID(), ev.id, ev.organizer_id, d.amount, d.note, now(), user(req).id,
    );
    return ev;
  });
  const org = await one<{ email: string; name: string }>("SELECT email, name FROM users WHERE id = ?", e.organizer_id);
  if (org) await sendEmail(payoutEmail(org.email, org.name, e.title, d.amount, d.note));
  res.status(201).json({ ok: true });
});
