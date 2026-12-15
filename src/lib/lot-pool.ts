// Modo "todos os tipos viram juntos": o 1º lote de todos os tipos tem UM limite só, somando os tipos
// (ex.: 1º lote = 50 → 25 Masculino + 25 Feminino e todos viram para o 2º lote). O mesmo número fica
// gravado em todos os lotes daquela rodada; o servidor conta a soma. Tipo de lote único (VIP) fica de fora.
import type { LotMode } from "@/types";

interface Row { type: string; total: string }
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Número do lote dentro do tipo (1º, 2º…), pela ordem da lista. */
export const lotNumber = <T extends Row>(list: T[], item: T) =>
  list.slice(0, list.indexOf(item) + 1).filter((x) => same(x.type, item.type)).length;

/** O lote entra no limite somado? (modo "juntos" e o tipo tem mais de um lote) */
export const isPooled = <T extends Row>(list: T[], item: T, mode: LotMode) =>
  mode === "together" && !!item.type.trim() && list.filter((x) => same(x.type, item.type)).length > 1;

/** Muda o limite de uma rodada: vale para o mesmo nº de lote de todos os tipos. */
export function setLotTotal<T extends Row>(list: T[], item: T, total: string, mode: LotMode): T[] {
  if (!isPooled(list, item, mode)) return list.map((x) => (x === item ? { ...x, total } : x));
  const n = lotNumber(list, item);
  return list.map((x) => (isPooled(list, x, mode) && lotNumber(list, x) === n ? { ...x, total } : x));
}

/** Deixa o mesmo limite em todos os lotes de cada rodada (o maior que estiver preenchido). */
export function syncLotTotals<T extends Row>(list: T[], mode: LotMode): T[] {
  if (mode !== "together") return list;
  const best = new Map<number, string>();
  for (const x of list) if (isPooled(list, x, mode)) {
    const n = lotNumber(list, x);
    if (Number(x.total) > Number(best.get(n) ?? 0)) best.set(n, x.total);
  }
  return list.map((x) => (isPooled(list, x, mode) && best.has(lotNumber(list, x)) ? { ...x, total: best.get(lotNumber(list, x))! } : x));
}

/** Total de ingressos do evento: soma os lotes; no modo "juntos", cada rodada conta o limite dela uma vez só. */
export function totalTickets<T extends Row>(list: T[], mode: LotMode) {
  const synced = syncLotTotals(list, mode);
  const rounds = new Map<number, number>();
  let sum = 0;
  for (const x of synced) {
    const n = Number(x.total) || 0;
    if (isPooled(synced, x, mode)) rounds.set(lotNumber(synced, x), n);
    else sum += n;
  }
  return sum + [...rounds.values()].reduce((s, n) => s + n, 0);
}
