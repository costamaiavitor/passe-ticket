// Menu do celular do cabeçalho (carregado à parte, só para quem está logado).
import { Link } from "@tanstack/react-router";
import { CalendarPlus, LogOut, Menu, ScanLine, ShieldCheck, Ticket, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { hasRole } from "@/services/session";
import type { AuthUser } from "@/types";

export default function HeaderMenu({ user, onLogout }: { user: AuthUser; onLogout: () => Promise<void> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Menu"><Menu /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link to="/ingressos"><Ticket />Meus ingressos</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link to="/organizador"><CalendarPlus />{hasRole(user, "organizer") ? "Meus eventos" : "Criar evento"}</Link></DropdownMenuItem>
        {hasRole(user, "staff", "organizer") && (
          <DropdownMenuItem asChild><Link to="/portaria"><ScanLine />Portaria</Link></DropdownMenuItem>
        )}
        {user.roles.includes("admin") && (
          <DropdownMenuItem asChild><Link to="/admin"><ShieldCheck />Admin</Link></DropdownMenuItem>
        )}
        <DropdownMenuItem asChild><Link to="/conta"><UserRound />Minha conta</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void onLogout()}><LogOut />Sair</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
