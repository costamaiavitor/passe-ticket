// Quando publicamos uma versão nova, os arquivos da versão antiga somem do servidor. Quem estava com o site
// aberto desde antes (aba do Safari "dormindo", app na tela de início) tenta baixar um pedaço antigo e dá
// "A página não carregou". Nesse caso basta recarregar a página uma vez para pegar a versão nova.
import { API_BASE } from "@/services/http";

const KEY = "bt-reload-versao";

/** Erro de "não achei um pedaço do site" (cada navegador escreve de um jeito). */
export function isStaleVersionError(error: unknown) {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch dynamically|Loading chunk|ChunkLoadError|Unable to preload CSS|module script.*MIME/i.test(msg);
}

/** Recarrega uma vez (no máximo a cada 30 s, para nunca entrar em loop). Devolve true se vai recarregar. */
export function reloadForNewVersion() {
  if (typeof window === "undefined") return false;
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch { /* sem armazenamento: recarrega mesmo assim */ }
  window.location.reload();
  return true;
}

/** Chamado ao abrir o site: o Vite avisa quando não consegue baixar um pedaço antigo. */
export function listenForStaleVersion() {
  if (typeof window === "undefined") return;
  window.addEventListener("vite:preloadError", (e) => { if (reloadForNewVersion()) e.preventDefault(); });
}

/** Manda o erro que travou a tela para o servidor (aparece nos logs), para a gente achar a causa. */
export function reportClientError(error: unknown) {
  if (typeof window === "undefined" || !API_BASE) return;
  const e = error instanceof Error ? error : new Error(String(error));
  const body = JSON.stringify({
    message: `${e.name}: ${e.message}`.slice(0, 500),
    stack: e.stack?.slice(0, 2000),
    url: window.location.pathname.slice(0, 300),
    ua: navigator.userAgent.slice(0, 300),
  });
  try {
    void fetch(`${API_BASE}/api/v1/app/client-error`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
  } catch { /* nada a fazer */ }
}
