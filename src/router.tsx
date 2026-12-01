import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Troca de página suave (View Transitions) só no computador: no celular a "foto" da tela inteira a cada
    // clique atrasa a resposta ao toque. Quem pede menos movimento recebe a troca normal (CSS).
    defaultViewTransition: typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine) and (min-width: 1024px)").matches,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
