import { Loading } from "@/components/motion";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";
import type { AuthUser } from "@/types";
import { hasRole, useSession } from "@/services/session";

/** Páginas privadas: espera a sessão ser restaurada e manda para o login se necessário. */
export function RequireAuth({ roles, children }: { roles?: AuthUser["roles"]; children: (user: AuthUser) => ReactNode }) {
  const { user, ready } = useSession();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // Manda para o login UMA vez. (Com <Navigate> a cada renderização, a animação de troca de página
  // reiniciava o redirecionamento sem parar e a página travava para quem não estava logado.)
  const sent = useRef(false);
  useEffect(() => {
    if (!ready || user || sent.current) return;
    sent.current = true;
    void navigate({ to: "/entrar", search: { redirect: pathname }, replace: true, viewTransition: false });
  }, [ready, user, pathname, navigate]);

  if (!ready || !user) return <Loading className="mx-auto mt-10 max-w-xl" />;
  if (roles && !hasRole(user, ...roles))
    return <div className="grid min-h-[50vh] place-items-center text-sm text-muted-foreground">Você não tem acesso a esta área.</div>;
  return <>{children(user)}</>;
}
