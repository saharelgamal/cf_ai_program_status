import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { parseReport } from "../src/report";
import { buildReportPdf, pdfFileName } from "../src/pdf";
import { demoProgram } from "../src/demo";
import { computeHealth } from "../src/status";
import { mockReport } from "../src/llm";
import type { Report } from "../src/program";

const SAMPLE = `Overall: RED

Status by component:
**Network (AMBER):** The canary rollout is done. The backbone upgrade is at risk,
waiting on optics.
DC ops (AMBER): The rack install slipped 36 days.

Overall against the original plan:
7 of 11 milestones are on their original dates.

Top risks:
- Hardware: Optics shortage, owner Lena, mitigation: second supplier.
* DC ops: Rack vendor capacity, owner Marco.
Asks: - None
Needs an update:
- Milestone "Penetration test of new PoPs" (owner: Sofia)`;

describe("parseReport", () => {
  const doc = parseReport(SAMPLE);

  it("reads the overall colour and the sections in order", () => {
    expect(doc.overall).toBe("RED");
    expect(doc.sections.map((s) => s.title)).toEqual(["Status by component", "Overall against the original plan", "Top risks", "Asks", "Needs an update"]);
  });

  it("turns component lines into labelled paragraphs, joining wrapped lines", () => {
    const blocks = doc.sections[0].blocks;
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ kind: "paragraph", label: "Network", rag: "AMBER", text: "The canary rollout is done. The backbone upgrade is at risk, waiting on optics." });
    expect(blocks[1]).toMatchObject({ label: "DC ops", rag: "AMBER" });
  });

  it("collects bullets, whatever marker the model used, including after a heading on the same line", () => {
    expect(doc.sections[2].blocks).toEqual([{ kind: "bullets", items: ["Hardware: Optics shortage, owner Lena, mitigation: second supplier.", "DC ops: Rack vendor capacity, owner Marco."] }]);
    expect(doc.sections[3].blocks).toEqual([{ kind: "bullets", items: ["None"] }]);
  });

  it("handles the offline report too", () => {
    const p = demoProgram(new Date("2026-11-24T17:00:00Z"));
    const parsed = parseReport(mockReport(p, computeHealth(p, new Date("2026-11-24T17:00:00Z"))));
    expect(parsed.overall).toBe("RED");
    expect(parsed.sections[0].title).toBe("Status by component");
  });
});

describe("buildReportPdf", () => {
  const now = new Date("2026-11-30T03:00:00Z");
  const p = demoProgram(now);
  const health = computeHealth(p, now);
  const report: Report = {
    id: "r1", trigger: "manual", status: "approved", health, draft: SAMPLE, final: `${SAMPLE}\nNote: FRA–AMS moved → Dec 23 ✅`,
    reviewer: "Sahar", reviewNote: "", snapshot: p, createdAt: now.toISOString(), updatedAt: now.toISOString(),
  };

  it("makes a real PDF with the report and the tracker tables", async () => {
    const bytes = await buildReportPdf(p.name, report);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
    expect(doc.getTitle()).toBe("Europe Edge Capacity Expansion: weekly status report");
  });

  it("still works for an old report with no tracker snapshot or health", async () => {
    const bytes = await buildReportPdf(p.name, { ...report, snapshot: undefined, health: null, status: "awaiting_approval" });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });

  it("names the file after the program and the date", () => {
    expect(pdfFileName(p.name, report)).toBe("europe-edge-capacity-expansion-weekly-report-2026-11-30.pdf");
  });
});
