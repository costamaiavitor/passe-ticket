// Fotos dos eventos no tamanho certo para cada lugar (card, capa, miniatura), em WebP, pelo otimizador
// de imagens da Vercel. Fora da Vercel (testes, máquina local) usa a foto original.
declare const __VERCEL__: boolean;
const onVercel = typeof __VERCEL__ !== "undefined" && __VERCEL__;

/** Larguras liberadas no vercel.json ("images.sizes"). */
const SIZES = [256, 384, 640, 828, 1200, 1600];

/** Endereço da foto: as nossas (/api/v1/images/…) ficam no mesmo domínio e no tamanho pedido. */
export function img(url: string | null | undefined, width: number): string {
  if (!url) return "";
  const m = url.match(/\/api\/v1\/images\/[\w-]+/);
  if (!m) return url; // foto de fora (ou capa padrão): como está
  if (!onVercel) return m[0];
  const w = SIZES.find((s) => s >= width) ?? SIZES[SIZES.length - 1];
  return `/_vercel/image?url=${encodeURIComponent(m[0])}&w=${w}&q=70`;
}

/** srcSet para telas de alta densidade (2x). */
export function imgSet(url: string | null | undefined, width: number): string | undefined {
  if (!url || !onVercel || !/\/api\/v1\/images\//.test(url)) return undefined;
  return `${img(url, width)} 1x, ${img(url, width * 2)} 2x`;
}

/** Se a versão otimizada falhar, volta para a foto original (nunca fica imagem quebrada). */
export function imgFallback(url: string | null | undefined) {
  return (e: { currentTarget: HTMLImageElement }) => {
    const el = e.currentTarget;
    const original = url?.match(/\/api\/v1\/images\/[\w-]+/)?.[0] ?? url;
    if (!original || el.dataset["fallback"] === "1") return;
    el.dataset["fallback"] = "1";
    el.removeAttribute("srcset");
    el.src = original;
  };
}
