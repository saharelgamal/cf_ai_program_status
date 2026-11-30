// Builds the weekly report as a PDF file in the Worker, with pdf-lib (pure JavaScript, no
// API keys, no paid service). The text stays real text, so it can be searched and copied.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { parseReport } from "./report";
import type { Report } from "./program";
import type { Rag } from "./status";

const PAGE_W = 612; // US Letter
const PAGE_H = 792;
const MARGIN = 54;
const WIDTH = PAGE_W - MARGIN * 2;

const INK = rgb(0.13, 0.15, 0.19);
const MUTED = rgb(0.42, 0.45, 0.5);
const LINE = rgb(0.85, 0.87, 0.9);
const SOFT = rgb(0.96, 0.97, 0.98);
const RAG_COLOUR: Record<Rag, RGB> = {
  GREEN: rgb(0.12, 0.52, 0.29),
  AMBER: rgb(0.8, 0.5, 0.05),
  RED: rgb(0.75, 0.22, 0.17),
};
const STATUS_WORDS: Record<string, string> = {
  on_track: "On track", ahead: "Ahead", at_risk: "At risk", off_track: "Off track", done: "Done",
};

function formatDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function dueText(due: string, baseline: string): string {
  if (!due) return "No date";
  if (!baseline || baseline === due) return formatDate(due);
  const d = daysBetween(baseline, due);
  return `${formatDate(due)} (${d > 0 ? "+" : ""}${d}d vs plan)`;
}

/** A file name like "europe-edge-capacity-expansion-weekly-report-2026-11-30.pdf". */
export function pdfFileName(programName: string, report: Report): string {
  const slug = programName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "program";
  return `${slug}-weekly-report-${report.createdAt.slice(0, 10)}.pdf`;
}

class Writer {
  private page!: PDFPage;
  private y = 0;
  private readonly pages: PDFPage[] = [];
  private readonly supported: Set<number>;

  constructor(private readonly pdf: PDFDocument, private readonly font: PDFFont, private readonly bold: PDFFont) {
    this.supported = new Set(font.getCharacterSet());
    this.newPage();
  }

  /** The standard PDF fonts only cover Western European characters: swap or drop the rest. */
  safe(text: string): string {
    let out = "";
    for (const ch of text.replace(/→/g, "->").replace(/[≥]/g, ">=").replace(/[≤]/g, "<=").replace(/\t/g, " ")) {
      if (this.supported.has(ch.codePointAt(0)!)) out += ch;
      else {
        const base = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
        out += base && [...base].every((c) => this.supported.has(c.codePointAt(0)!)) ? base : "?";
      }
    }
    return out;
  }

  newPage() {
    this.page = this.pdf.addPage([PAGE_W, PAGE_H]);
    this.pages.push(this.page);
    this.y = PAGE_H - MARGIN;
  }

  room(height: number) {
    if (this.y - height < MARGIN + 20) this.newPage();
  }

  gap(h: number) {
    this.y -= h;
  }

  wrap(text: string, size: number, width: number, font = this.font): string[] {
    const lines: string[] = [];
    for (const para of this.safe(text).split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) <= width) line = next;
        else {
          if (line) lines.push(line);
          // A single word longer than the line: cut it.
          let w = word;
          while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
            let cut = w.length - 1;
            while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
            lines.push(w.slice(0, cut));
            w = w.slice(cut);
          }
          line = w;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  text(text: string, opts: { size?: number; bold?: boolean; colour?: RGB; x?: number; width?: number; lead?: number } = {}) {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    const x = opts.x ?? MARGIN;
    const lead = opts.lead ?? size * 1.4;
    for (const line of this.wrap(text, size, opts.width ?? WIDTH - (x - MARGIN), font)) {
      this.room(lead);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: opts.colour ?? INK });
      this.y -= lead;
    }
  }

  /** A coloured RAG label. Returns its width. */
  pill(rag: Rag, x: number, top: number, size = 8): number {
    const w = this.bold.widthOfTextAtSize(rag, size) + 10;
    this.page.drawRectangle({ x, y: top - size - 5, width: w, height: size + 6, color: RAG_COLOUR[rag] });
    this.page.drawText(rag, { x: x + 5, y: top - size - 2, size, font: this.bold, color: rgb(1, 1, 1) });
    return w;
  }

  heading(title: string) {
    this.room(40);
    this.gap(8);
    this.page.drawText(this.safe(title), { x: MARGIN, y: this.y - 12, size: 12, font: this.bold, color: INK });
    this.y -= 17;
    this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: PAGE_W - MARGIN, y: this.y }, thickness: 0.75, color: LINE });
    this.y -= 8;
  }

  /** A paragraph that starts with a bold label and a RAG pill, like "Network (AMBER):". */
  labelled(label: string, rag: Rag | undefined, body: string) {
    this.room(32);
    const size = 10;
    const name = this.safe(label);
    this.page.drawText(name, { x: MARGIN, y: this.y - size, size, font: this.bold, color: INK });
    if (rag) this.pill(rag, MARGIN + this.bold.widthOfTextAtSize(name, size) + 6, this.y + 1);
    this.y -= size * 1.6;
    if (body) this.text(body);
    this.gap(4);
  }

  bullets(items: string[]) {
    for (const item of items) {
      this.room(14);
      this.page.drawText("•", { x: MARGIN + 4, y: this.y - 10, size: 10, font: this.font, color: MUTED });
      this.text(item, { x: MARGIN + 16 });
    }
    this.gap(4);
  }

  table(headers: string[], rows: string[][], widths: number[], colourCol?: number) {
    const size = 8.5;
    const lead = 11;
    const pad = 4;
    const cols = widths.map((w) => (w / widths.reduce((a, b) => a + b, 0)) * WIDTH);
    const drawRow = (cells: string[], header: boolean) => {
      const wrapped = cells.map((c, i) => this.wrap(c, size, cols[i] - pad * 2, header ? this.bold : this.font));
      const h = Math.max(...wrapped.map((l) => l.length)) * lead + pad * 2;
      if (this.y - h < MARGIN + 20) {
        this.newPage();
        if (!header) drawRow(headers, true);
      }
      if (header) this.page.drawRectangle({ x: MARGIN, y: this.y - h, width: WIDTH, height: h, color: SOFT });
      let x = MARGIN;
      wrapped.forEach((lines, i) => {
        const rag = !header && i === colourCol && (cells[i] as Rag) in RAG_COLOUR ? (cells[i] as Rag) : null;
        if (rag) this.pill(rag, x + pad, this.y - pad + 2);
        else
          lines.forEach((line, j) =>
            this.page.drawText(line, { x: x + pad, y: this.y - pad - size - j * lead + 1, size, font: header ? this.bold : this.font, color: header ? MUTED : INK }),
          );
        x += cols[i];
      });
      this.y -= h;
      this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: PAGE_W - MARGIN, y: this.y }, thickness: 0.5, color: LINE });
    };
    drawRow(headers, true);
    for (const r of rows) drawRow(r, false);
    this.gap(10);
  }

  footer(programName: string) {
    this.pages.forEach((p, i) => {
      const text = this.safe(`${programName} · Weekly status report · Page ${i + 1} of ${this.pages.length}`);
      p.drawText(text, { x: MARGIN, y: MARGIN - 24, size: 8, font: this.font, color: MUTED });
    });
  }

  header(title: string, subtitle: string, status: string, overall: Rag | null) {
    const pillW = overall ? this.bold.widthOfTextAtSize(overall, 11) + 10 : 0;
    this.text(title, { size: 20, bold: true, width: WIDTH - pillW - 80, lead: 25 });
    if (overall) {
      const x = PAGE_W - MARGIN - pillW;
      this.pill(overall, x, PAGE_H - MARGIN - 2, 11);
      const label = "Overall health";
      this.page.drawText(label, { x: x - this.font.widthOfTextAtSize(label, 8) - 6, y: PAGE_H - MARGIN - 13, size: 8, font: this.font, color: MUTED });
    }
    this.text(subtitle, { size: 11, colour: MUTED });
    this.text(status, { size: 10, colour: MUTED });
    this.gap(6);
  }
}

/** The report as a PDF: header, components at a glance, the report text, then the tracker as tables. */
export async function buildReportPdf(programName: string, report: Report): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${programName}: weekly status report`);
  pdf.setProducer("Program Status Agent");
  pdf.setCreationDate(new Date(report.createdAt));
  const w = new Writer(pdf, await pdf.embedFont(StandardFonts.Helvetica), await pdf.embedFont(StandardFonts.HelveticaBold));

  const text = report.final ?? report.draft ?? "";
  const doc = parseReport(text);
  const overall = report.health?.overall ?? doc.overall;
  const status =
    report.status === "approved"
      ? `Approved by ${report.reviewer ?? "a reviewer"} on ${formatDate(report.updatedAt)}`
      : report.status === "awaiting_approval"
        ? "Draft, waiting for a reviewer's approval"
        : `Not approved (${report.status.replace("_", " ")})`;
  w.header(programName, `Weekly status report · ${formatDate(report.createdAt)}`, status, overall);

  const health = report.health;
  if (health?.components.length) {
    w.heading("Components at a glance");
    w.table(
      ["Component", "Health", "Milestones done", "Slipped vs plan"],
      health.components.map((c) => [c.name, c.rag, c.milestones ? `${c.done} of ${c.milestones}` : "None yet", String(c.slipped)]),
      [3, 1.4, 2, 2],
      1,
    );
  }

  for (const section of doc.sections) {
    if (section.title) w.heading(section.title);
    for (const block of section.blocks) {
      if (block.kind === "bullets") w.bullets(block.items);
      else if (block.label) w.labelled(block.label, block.rag, block.text);
      else {
        w.text(block.text);
        w.gap(4);
      }
    }
  }

  const snap = report.snapshot;
  if (snap?.milestones.length) {
    w.heading("Milestones");
    w.table(
      ["Milestone", "Component", "Owner", "Due", "Status"],
      snap.milestones.map((m) => [m.name, m.component, m.owner || "-", dueText(m.due, m.baselineDue), STATUS_WORDS[m.status] ?? m.status]),
      [3.2, 1.5, 1.2, 2.2, 1.2],
    );
  }
  const risks = snap?.risks.filter((r) => r.status === "open") ?? [];
  if (risks.length) {
    w.heading("Open risks");
    const order = { high: 0, medium: 1, low: 2 };
    w.table(
      ["Risk", "Severity", "Owner", "Mitigation"],
      [...risks].sort((a, b) => order[a.severity] - order[b.severity]).map((r) => [r.description, r.severity.charAt(0).toUpperCase() + r.severity.slice(1), r.owner || "-", r.mitigation || "None yet"]),
      [3.4, 1, 1.2, 3.4],
    );
  }
  if (snap?.dependencies.length) {
    w.heading("Dependencies");
    w.table(
      ["Needed from", "What", "Needed by", "State"],
      snap.dependencies.map((d) => [d.team || "-", d.description, d.neededBy ? formatDate(d.neededBy) : "No date", d.status === "resolved" ? "Resolved" : "Open"]),
      [1.6, 4, 1.4, 1],
    );
  }

  w.footer(programName);
  return pdf.save();
}
