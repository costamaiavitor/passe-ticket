// PDF das cortesias, com a cara do BooTickets: uma página A4 por ingresso, com QR próprio.
// Carregado só na hora de gerar (jsPDF e as fontes não pesam no resto do site).
import type { jsPDF } from "jspdf";
import type { Voucher } from "@/types";
import { isNativeApp } from "@/lib/native-app";

export interface VoucherEvent { title: string; startsAt: string; venue: string; city: string; coverUrl: string; organizerName: string }

const BG = "#090B0F", CARD = "#171A21", TEXT = "#F5F7FA", MUTED = "#9BA2B0", PURPLE = "#A03DFD", INK = "#12051F";
const W = 210, MID = W / 2;
const COVER_H = 100;

const bufferToBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
async function asset(path: string) {
  const r = await fetch(path);
  if (!r.ok) throw new Error("Não foi possível montar o PDF. Verifique a internet e tente de novo.");
  return bufferToBase64(await r.arrayBuffer());
}

/** A fonte do PDF não tem emoji: tira para não virar quadradinho. */
const clean = (s: string) => s.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}‍️]/gu, "").replace(/\s+/g, " ").trim();

/** Foto do evento cortada no topo da página e escurecendo até o fundo. Sem foto (ou se ela não abrir), um brilho roxo. */
async function coverImage(url: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 1260; canvas.height = Math.round((1260 * COVER_H) / W);
  const c = canvas.getContext("2d")!;
  const { width: w, height: h } = canvas;
  c.fillStyle = BG; c.fillRect(0, 0, w, h);
  try {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const k = Math.max(w / bmp.width, h / bmp.height);
    c.drawImage(bmp, (w - bmp.width * k) / 2, (h - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  } catch {
    const glow = c.createRadialGradient(w / 2, 0, 0, w / 2, 0, w * 0.6);
    glow.addColorStop(0, "rgba(160,61,253,.75)"); glow.addColorStop(1, "rgba(160,61,253,0)");
    c.fillStyle = glow; c.fillRect(0, 0, w, h);
  }
  const fade = c.createLinearGradient(0, 0, 0, h);
  fade.addColorStop(0, "rgba(9,11,15,.6)"); fade.addColorStop(0.35, "rgba(9,11,15,.35)"); fade.addColorStop(1, BG);
  c.fillStyle = fade; c.fillRect(0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** Texto centralizado que diminui até caber em no máximo `lines` linhas. Devolve o y depois dele. */
function fitText(doc: jsPDF, text: string, y: number, o: { max: number; min: number; width: number; lines: number }) {
  let size = o.max;
  let out: string[];
  do { doc.setFontSize(size); out = doc.splitTextToSize(text, o.width) as string[]; } while (out.length > o.lines && --size >= o.min);
  if (out.length > o.lines) { out = out.slice(0, o.lines); out[o.lines - 1] = `${out[o.lines - 1]!.replace(/.{1}$/, "")}…`; }
  const lh = doc.getFontSize() * 0.3528 * 1.12;
  out.forEach((l, i) => doc.text(l, MID, y + i * lh, { align: "center" }));
  return y + out.length * lh;
}

const whenText = (iso: string) => {
  const d = new Date(iso);
  const date = d.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "America/Fortaleza" });
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Fortaleza" }).replace(":", "h");
  return `${date[0]!.toUpperCase()}${date.slice(1)} às ${time}`;
};

export async function buildVoucherPdf(ev: VoucherEvent, vouchers: Voucher[]) {
  const [{ jsPDF }, QRCode, regular, bold, ghost, cover] = await Promise.all([
    import("jspdf"), import("qrcode").then((m) => m.default),
    asset("/fonts/Geist-Regular.ttf"), asset("/fonts/Geist-Bold.ttf"), asset("/ghost.png"), coverImage(ev.coverUrl),
  ]);
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  doc.addFileToVFS("Geist-Regular.ttf", regular); doc.addFont("Geist-Regular.ttf", "Geist", "normal");
  doc.addFileToVFS("Geist-Bold.ttf", bold); doc.addFont("Geist-Bold.ttf", "Geist", "bold");
  doc.setProperties({ title: `Cortesia · ${clean(ev.title)}`, creator: "BooTickets" });
  const font = (style: "normal" | "bold", size: number, color: string) => { doc.setFont("Geist", style); doc.setFontSize(size); doc.setTextColor(color); };

  vouchers.forEach((v, i) => {
    if (i) doc.addPage();
    doc.setFillColor(BG); doc.rect(-1, -1, W + 2, 300, "F");
    doc.addImage(cover, "JPEG", -0.5, -0.5, W + 1, COVER_H + 0.5, "cover");

    // Marca e etiqueta
    doc.addImage(`data:image/png;base64,${ghost}`, "PNG", 14, 11.5, 12.8, 11, "ghost");
    font("bold", 17, TEXT); doc.text("Boo", 29, 19.2);
    const boo = doc.getTextWidth("Boo");
    doc.setTextColor("#B566FF"); doc.text("Tickets", 29 + boo, 19.2);
    doc.setFillColor(PURPLE); doc.roundedRect(W - 14 - 31, 12, 31, 9.5, 4.75, 4.75, "F");
    font("bold", 10, "#FFFFFF"); doc.text("CORTESIA", W - 14 - 15.5, 18, { align: "center" });

    // Evento
    font("bold", 30, TEXT);
    let y = fitText(doc, clean(ev.title), 50, { max: 30, min: 18, width: 178, lines: 2 }) + 0.5;
    font("normal", 13, TEXT); doc.text(whenText(ev.startsAt), MID, y, { align: "center" }); y += 6.8;
    font("normal", 11, MUTED); y = fitText(doc, clean(`${ev.venue}, ${ev.city}`), y, { max: 11, min: 9, width: 170, lines: 1 }) + 1.4;
    doc.setFontSize(10); fitText(doc, `Produzido por ${clean(ev.organizerName)}`, y, { max: 10, min: 8, width: 170, lines: 1 });

    // Ingresso: corpo roxo com bordas recortadas, QR no branco e canhoto
    const tw = 98, tx = MID - tw / 2, ty = 93, body = 103, stub = 34, th = body + stub;
    doc.setFillColor(PURPLE); doc.rect(tx, ty, tw, th, "F");
    doc.setFillColor(BG);
    for (let n = 0; n < 8; n++) {
      const cx = tx + (tw / 8) * (n + 0.5);
      doc.circle(cx, ty, 3.4, "F"); doc.circle(cx, ty + th, 3.4, "F");
    }
    doc.circle(tx, ty + body, 4.6, "F"); doc.circle(tx + tw, ty + body, 4.6, "F");
    doc.setDrawColor("#FFFFFF"); doc.setLineWidth(0.5); doc.setLineDashPattern([2.2, 2.2], 0);
    doc.line(tx + 8, ty + body, tx + tw - 8, ty + body); doc.setLineDashPattern([], 0);

    const box = 78, bx = MID - box / 2, by = ty + 9;
    doc.setFillColor("#FFFFFF"); doc.roundedRect(bx, by, box, box, 4, 4, "F");
    const qr = QRCode.create(v.qrPayload, { errorCorrectionLevel: "M" }).modules;
    const margin = 6, cell = (box - margin * 2) / qr.size;
    doc.setFillColor(INK);
    // Quadrados vizinhos viram uma faixa só (arquivo menor e sem riscos brancos entre eles).
    for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) {
      if (!qr.get(r, c)) continue;
      let run = 1;
      while (c + run < qr.size && qr.get(r, c + run)) run++;
      doc.rect(bx + margin + c * cell, by + margin + r * cell, run * cell + 0.06, cell + 0.06, "F");
      c += run - 1;
    }
    font("bold", 13, "#FFFFFF"); doc.text(v.code, MID, by + box + 8.6, { align: "center" });

    font("bold", 16, "#FFFFFF");
    const sy = fitText(doc, clean(v.batchName) || "Ingresso", ty + body + 13.5, { max: 16, min: 11, width: tw - 16, lines: v.name ? 1 : 2 });
    if (clean(v.name)) { font("normal", 12, "#FFFFFF"); fitText(doc, clean(v.name), sy + 0.5, { max: 12, min: 8, width: tw - 16, lines: 1 }); }

    // Avisos
    doc.setFillColor(CARD); doc.roundedRect(14, 240, W - 28, 37, 4, 4, "F");
    font("bold", 10.5, "#B566FF"); doc.text("Importante", 21, 248.5);
    font("normal", 9.5, TEXT);
    ["Este ingresso vale uma entrada só. Depois de lido na portaria, o QR Code não funciona de novo.",
      "Não poste nem repasse este PDF: quem apresentar o QR Code primeiro é quem entra.",
      "Esta cortesia não pode ser vendida. O evento é de responsabilidade dos organizadores."]
      .forEach((t, n) => { const ly = 255.5 + n * 6.6; doc.setFillColor(PURPLE); doc.circle(22, ly - 1.1, 0.7, "F"); doc.text(t, 25, ly); });

    font("normal", 9, MUTED); doc.text("bootickets.com.br", 14, 287);
    if (vouchers.length > 1) doc.text(`${i + 1} de ${vouchers.length}`, W - 14, 287, { align: "right" });
  });
  return doc;
}

const slug = (s: string) => clean(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 50) || "evento";

/** Gera e baixa o PDF. No app das lojas (que não baixa arquivos) abre o compartilhar do celular. */
export async function downloadVoucherPdf(ev: VoucherEvent, vouchers: Voucher[]) {
  if (!vouchers.length) return;
  const doc = await buildVoucherPdf(ev, vouchers);
  const only = vouchers.length === 1 ? vouchers[0]! : null;
  const name = `cortesia${only ? "" : "s"}-${slug(ev.title)}${only ? `-${only.name ? slug(only.name) : only.code.slice(1)}` : ""}.pdf`;
  if (isNativeApp()) {
    const file = new File([doc.output("blob")], name, { type: "application/pdf" });
    if (!navigator.canShare?.({ files: [file] })) throw new Error("O app não consegue baixar PDF neste celular. Abra bootickets.com.br no navegador e baixe por lá.");
    await navigator.share({ files: [file] }).catch((e: unknown) => { if (!(e instanceof DOMException && e.name === "AbortError")) throw e; });
    return;
  }
  doc.save(name);
}
