// Turns the weekly report text into a structured document: sections, component paragraphs
// with their colour, and bullet lists. The dashboard and the PDF both draw from this, so the
// report looks the same on screen and on paper. The text itself stays plain, so a reviewer
// can still edit it in a text box before approving.

import type { Rag } from "./status";

export type ReportBlock =
  | { kind: "paragraph"; text: string; label?: string; rag?: Rag }
  | { kind: "bullets"; items: string[] };

export interface ReportSection {
  title: string;
  blocks: ReportBlock[];
}

export interface ReportDocument {
  overall: Rag | null;
  sections: ReportSection[];
}

const KNOWN_HEADINGS =
  /^(status by component|overall against the original plan|against the original plan|top risks|risks|asks|needs an update|why this colou?r|summary|dependencies|next steps)\s*:\s*(.*)$/i;
const OVERALL = /^overall(?: health)?\s*:\s*(red|amber|green)\b[.\s]*(.*)$/i;
const COMPONENT = /^([^():]{1,40}?)\s*\((red|amber|green)\)\s*:?\s*(.*)$/i;
const BULLET = /^(?:[-*•]|\d+[.)])\s+(.*)$/;

/** Removes markdown the model sometimes adds (bold, headings), so the text reads cleanly. */
function clean(line: string): string {
  return line.replace(/\*\*|__/g, "").replace(/^#{1,6}\s+/, "").trim();
}

export function parseReport(text: string): ReportDocument {
  const doc: ReportDocument = { overall: null, sections: [] };
  let section: ReportSection | null = null;
  let open = false; // whether the next plain line continues the last paragraph

  const current = (): ReportSection => {
    if (!section) {
      section = { title: "", blocks: [] };
      doc.sections.push(section);
    }
    return section;
  };
  const startSection = (title: string) => {
    section = { title, blocks: [] };
    doc.sections.push(section);
    open = false;
  };

  const addLine = (line: string) => {
    const s = current();
    const last = s.blocks[s.blocks.length - 1];
    const bullet = line.match(BULLET);
    if (bullet) {
      if (last?.kind === "bullets") last.items.push(bullet[1]);
      else s.blocks.push({ kind: "bullets", items: [bullet[1]] });
      open = false;
      return;
    }
    const comp = line.match(COMPONENT);
    if (comp) {
      s.blocks.push({ kind: "paragraph", label: comp[1].trim(), rag: comp[2].toUpperCase() as Rag, text: comp[3] });
      open = true;
      return;
    }
    if (open && last?.kind === "paragraph") last.text = `${last.text} ${line}`.trim();
    else s.blocks.push({ kind: "paragraph", text: line });
    open = true;
  };

  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = clean(raw);
    if (!line) {
      open = false;
      continue;
    }
    const overall = line.match(OVERALL);
    if (overall && !doc.overall) {
      doc.overall = overall[1].toUpperCase() as Rag;
      if (overall[2]) addLine(overall[2]);
      continue;
    }
    const known = line.match(KNOWN_HEADINGS);
    if (known) {
      startSection(known[1].charAt(0).toUpperCase() + known[1].slice(1));
      if (known[2]) addLine(known[2]);
      continue;
    }
    // Any other short line that ends with a colon is a heading too.
    if (line.length <= 48 && line.endsWith(":") && !COMPONENT.test(line) && !BULLET.test(line)) {
      startSection(line.slice(0, -1).trim());
      continue;
    }
    addLine(line);
  }
  doc.sections = doc.sections.filter((s) => s.blocks.length);
  return doc;
}
