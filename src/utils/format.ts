export const PLATFORM_FEE_RATE = 0.08;
/** Categorias com taxa própria (as outras usam a padrão). Mude junto com categoryFeeRate em backend/src/config.ts. */
const CATEGORY_FEE_RATE: Record<string, number> = { resenhas: 0.05 };
export const feeRateOf = (category: string) => CATEGORY_FEE_RATE[category] ?? PLATFORM_FEE_RATE;
/** "8%" ou "5%", para os textos. */
export const feePct = (category: string) => `${Math.round(feeRateOf(category) * 100)}%`;
export const MAX_TICKETS_PER_CPF = 2;
/** Resenha: máximo de ingressos somando todos os lotes. Mude junto com resenhaMaxTickets em backend/src/config.ts. */
export const RESENHA_MAX_TICKETS = 200;

export const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Taxa (centavos) somada ao valor do comprador. Valor definitivo vem do backend. */
export const platformFee = (subtotalCents: number, category: string) => Math.round(subtotalCents * feeRateOf(category));

export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short", timeZone: "America/Fortaleza" });
export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Fortaleza" });

export const categoryLabel: Record<string, string> = {
  shows: "Shows", festas: "Festas", resenhas: "Resenhas", conferencias: "Conferências", teatro: "Teatro", esportes: "Esportes",
};
