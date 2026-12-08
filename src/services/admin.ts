// Área do admin do BooTickets: aprovar eventos e registrar repasses aos organizadores.
import { queryOptions } from "@tanstack/react-query";
import type { PayoutRow, RefundsOverview, ReviewEvent } from "@/types";
import { http } from "./http";

export const reviewEventsQuery = () =>
  queryOptions({ queryKey: ["admin-review"], queryFn: () => http<ReviewEvent[]>("/admin/events/review") });

export const approveEvent = (id: string) =>
  http<{ ok: true }>(`/admin/events/${encodeURIComponent(id)}/approve`, { method: "POST" });

export const rejectEvent = (id: string, reason: string) =>
  http<{ ok: true }>(`/admin/events/${encodeURIComponent(id)}/reject`, { method: "POST", body: JSON.stringify({ reason }) });

export const refundsQuery = () =>
  queryOptions({ queryKey: ["admin-refunds"], queryFn: () => http<RefundsOverview>("/admin/refunds"), refetchInterval: 60_000 });
export const retryRefund = (d: { orderId: string; paymentId: string | null }) =>
  http<{ ok: true }>("/admin/refunds/retry", { method: "POST", body: JSON.stringify(d) });
export const markRefundManual = (d: { orderId: string; paymentId: string | null }) =>
  http<{ ok: true }>("/admin/refunds/manual", { method: "POST", body: JSON.stringify(d) });

export const markRefundedOutside = (eventId: string) =>
  http<{ ok: true; orders: number }>(`/admin/events/${encodeURIComponent(eventId)}/mark-refunded`, { method: "POST" });

export interface AdminEvent {
  id: string; slug: string; title: string; status: string; startsAt: string; city: string; coverUrl: string; visibility: string;
  organizer: { name: string; email: string }; sold: number; revenue: number;
}
/** Apaga de vez um evento cancelado sem pagamento. */
/** Excluir festa: sem vendas apaga; com vendas cancela e estorna os compradores. */
export const adminRemoveEvent = (id: string) =>
  http<{ deleted: boolean; refunded: number; refundFailed: number; errors: string[] }>(`/admin/events/${encodeURIComponent(id)}/remove`, { method: "POST" });
export const purgeEvent =(id: string) => http<{ ok: true }>(`/admin/events/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Situação da conta Mercado Pago de cada organizador (split só vale para quem está conectado). */
export interface MpAccountRow {
  id: string; name: string; email: string; events: number;
  status: "connected" | "disconnected" | "problem" | "never";
  mpUserId: string | null; connectedAt: string | null; disconnectedAt: string | null;
  /** Vendas pagas direto na conta do organizador x pela conta do BooTickets (depois de conectar). */
  salesDirect: number; salesPlatform: number;
  /** Último erro do Mercado Pago (renovação do acesso ou venda que não pôde ser dividida). */
  lastError: string | null;
  /** A conta conectada é a do próprio BooTickets (nenhuma venda é dividida) / é a mesma de outro organizador. */
  samePlatform: boolean; sharedAccount: boolean;
}
/** Testa a conta de verdade: Pix de R$ 1,00 gerado na conta do organizador e cancelado na hora. */
export const testMpAccount = (userId: string) =>
  http<{ ok: boolean; mpUserId: string | null; message: string }>(`/admin/mp-accounts/${encodeURIComponent(userId)}/test`, { method: "POST" });
export const mpAccountsQuery = () => queryOptions({ queryKey: ["admin-mp"], queryFn: () => http<MpAccountRow[]>("/admin/mp-accounts"), refetchInterval: 30_000 });

export const allEventsQuery = () => queryOptions({ queryKey: ["admin-events"], queryFn: () => http<AdminEvent[]>("/admin/events") });

export interface Withdrawal { id: string; amount: number; note: string; createdAt: string }
/** Dinheiro do BooTickets que saiu da conta do Mercado Pago (saque, Pix para fora). */
export const withdrawalsQuery = () => queryOptions({ queryKey: ["admin-withdrawals"], queryFn: () => http<Withdrawal[]>("/admin/withdrawals") });
export const addWithdrawal = (d: { amount: number; note: string }) =>
  http<{ id: string }>("/admin/withdrawals", { method: "POST", body: JSON.stringify(d) });
export const deleteWithdrawal = (id: string) => http<{ ok: true }>(`/admin/withdrawals/${encodeURIComponent(id)}`, { method: "DELETE" });

export const payoutsQuery = () => queryOptions({ queryKey: ["admin-payouts"], queryFn: () => http<PayoutRow[]>("/admin/payouts") });

export const registerPayout = (d: { eventId: string; amount: number; note: string }) =>
  http<{ ok: true }>("/admin/payouts", { method: "POST", body: JSON.stringify(d) });
