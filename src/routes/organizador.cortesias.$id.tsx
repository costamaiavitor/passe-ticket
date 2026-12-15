import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Loading } from "@/components/motion";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { RequireAuth } from "@/components/require-auth";
import { CourtesiesManager } from "@/components/event-promos";
import { eventPanelQuery } from "@/services/organizer";
import { fmtDate, fmtTime } from "@/utils/format";

export const Route = createFileRoute("/organizador/cortesias/$id")({
  head: () => ({ meta: [{ title: "Cortesias — BooTickets" }, { name: "robots", content: "noindex" }] }),
  component: () => {
    const { id } = Route.useParams();
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="container-page px-5 pb-16 pt-6 md:pt-10">
          <RequireAuth>{() => <Courtesies id={id} />}</RequireAuth>
        </main>
        <SiteFooter />
      </div>
    );
  },
});

function Courtesies({ id }: { id: string }) {
  const { data: ev, isLoading, error } = useQuery(eventPanelQuery(id));
  if (isLoading) return <Loading rows={4} />;
  if (!ev) return <p className="text-sm text-destructive">{error?.message ?? "Evento não encontrado."}</p>;
  return (
    <div className="mx-auto max-w-5xl">
      <Link to="/organizador" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Meus eventos</Link>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight md:text-3xl">Cortesias</h1>
      <p className="mt-1 text-sm text-muted-foreground">{ev.title} · {fmtDate(ev.startsAt)} · {fmtTime(ev.startsAt)}</p>
      {ev.status === "cancelled"
        ? <p className="mt-6 rounded-md border p-4 text-sm text-muted-foreground">Este evento foi cancelado e não dá mais para gerar cortesias.</p>
        : <CourtesiesManager eventId={ev.id} event={{ title: ev.title, startsAt: ev.startsAt, venue: ev.venue, city: ev.city, coverUrl: ev.coverUrl, organizerName: ev.organizer.name }}
            batches={ev.salesByBatch.map((b) => ({ id: b.id, name: b.name }))} />}
    </div>
  );
}
