import { describe, expect, it } from "vitest";
import { idFor, missedRisks, mockTurn, reconcileTurn, reportPrompt, sanitizeTurn } from "../src/llm";
import { computeHealth } from "../src/status";

describe("sanitizeTurn (model output is never trusted as-is)", () => {
  it("keeps the ahead status", () => {
    const t = sanitizeTurn({ reply: "ok", milestones: [{ name: "Backbone upgrade", status: "ahead", due: "2026-12-04" }] });
    expect(t.milestones[0].status).toBe("ahead");
  });

  it("keeps valid fields and drops bad values", () => {
    const t = sanitizeTurn({
      reply: "Got it.",
      milestones: [
        { name: "EU rollout", status: "at_risk", due: "2026-12-12", owner: "Priya" },
        { name: "Bad", status: "exploded", due: "next week" },
        { status: "done" },
      ],
      risks: [{ description: "Vendor delay", severity: "catastrophic" }],
      dependencies: "not a list",
    });
    expect(t.reply).toBe("Got it.");
    expect(t.milestones).toHaveLength(2);
    expect(t.milestones[0]).toMatchObject({ name: "EU rollout", status: "at_risk", due: "2026-12-12" });
    expect(t.milestones[1]).toMatchObject({ name: "Bad", status: undefined, due: undefined });
    expect(t.risks[0].severity).toBeUndefined();
    expect(t.dependencies).toEqual([]);
  });

  it("falls back to a polite reply when the model returns nothing useful", () => {
    expect(sanitizeTurn(null).reply).toMatch(/couldn't process/);
  });
});

describe("idFor", () => {
  it("prefers the id the model gave, else slugifies the name", () => {
    expect(idFor({ id: "eu-rollout", name: "whatever" })).toBe("eu-rollout");
    expect(idFor({ name: "EU Rollout" })).toBe("eu-rollout");
    expect(idFor({ description: "Vendor delay on optics" })).toBe("vendor-delay-on-optics");
  });
});

describe("mockTurn (offline mode)", () => {
  it("extracts a slipping milestone, a risk and a dependency, and asks follow-ups", () => {
    const t = mockTurn(
      "Canary rollout: done in 3 PoPs. EU racks: delayed by vendor. Risk: optics shortage could block Q1. Waiting on DC ops for power.",
      "Priya",
      "2026-11-21",
    );
    expect(t.milestones.map((m) => [m.name, m.status])).toEqual([
      ["Canary rollout", "done"],
      ["EU racks", "at_risk"],
    ]);
    expect(t.risks[0]).toMatchObject({ severity: "medium", owner: "Priya" });
    expect(t.dependencies).toHaveLength(1);
    expect(t.reply).toContain("due date");
  });

  it("reads the component and the original date", () => {
    const t = mockTurn(
      "DC ops - FRA rack install: slipping to 2027-01-20, originally 2026-12-15, because of a vendor delay. Hardware - New risk: optics shortage, high, mitigated by a second supplier.",
      "Marco",
      "2026-11-21",
    );
    expect(t.milestones[0]).toMatchObject({
      name: "FRA rack install",
      component: "DC ops",
      due: "2027-01-20",
      originalDue: "2026-12-15",
      status: "at_risk",
    });
    expect(t.risks[0]).toMatchObject({ component: "Hardware", severity: "high" });
  });
});

describe("mockTurn with a known team", () => {
  it("doesn't ask for the team when the poster's team is already known", () => {
    const t = mockTurn("Backbone upgrade: due 2026-12-20.", "Priya", "2026-11-21", "Network");
    expect(t.reply).not.toContain("Which team");
  });
});

describe("sanitizeTurn: components and original dates", () => {
  it("keeps a component and a valid original date", () => {
    const t = sanitizeTurn({
      reply: "ok",
      milestones: [{ name: "Backbone", component: "Network", due: "2026-12-20", originalDue: "Dec 1" }],
      risks: [{ description: "Optics", component: "Hardware" }],
    });
    expect(t.milestones[0]).toMatchObject({ component: "Network", due: "2026-12-20", originalDue: undefined });
    expect(t.risks[0].component).toBe("Hardware");
  });
});

describe("reconcileTurn (ties the real model's output back to the tracker)", () => {
  const program = {
    name: "Demo",
    milestones: [
      { id: "backbone-upgrade-fra-ams", name: "Backbone upgrade FRA–AMS", component: "Network", owner: "Priya", due: "2026-12-23", baselineDue: "2026-12-16", status: "at_risk", note: "", updatedAt: "" },
      { id: "fra-rack-install-24-racks", name: "FRA rack install (24 racks)", component: "DC ops", owner: "Marco", due: "2027-01-14", baselineDue: "2026-12-09", status: "at_risk", note: "", updatedAt: "" },
    ],
    risks: [{ id: "rack-vendor-capacity-in-fra", description: "Rack vendor capacity in FRA", component: "DC ops", severity: "medium", owner: "Marco", mitigation: "", status: "open", updatedAt: "" }],
    dependencies: [],
  } as never;
  const TODAY = "2026-11-30";
  const turn = (milestones: unknown[], risks: unknown[] = []) => sanitizeTurn({ reply: "ok", milestones, risks }, TODAY);

  it.each([
    ["no id", { name: "Backbone upgrade FRA–AMS", status: "ahead" }],
    ["id in brackets", { id: "[backbone-upgrade-fra-ams]", name: "Backbone upgrade FRA-AMS", status: "ahead" }],
    ["made-up id", { id: "m3", name: "Backbone upgrade", status: "ahead" }],
    ["shorter name", { name: "backbone upgrade", status: "ahead" }],
  ])("matches an existing milestone with %s", (_label, m) => {
    const t = reconcileTurn(turn([m]), program, "good news on the backbone, we'll wrap it up by Dec 4", TODAY);
    expect(t.milestones[0]).toMatchObject({ id: "backbone-upgrade-fra-ams", status: "ahead", due: "2026-12-04" });
  });

  it("reads a due date the model wrote in words", () => {
    const t = reconcileTurn(turn([{ id: "backbone-upgrade-fra-ams", name: "Backbone upgrade FRA–AMS", due: "Dec 4" }]), program, "", TODAY);
    expect(t.milestones[0].due).toBe("2026-12-04");
  });

  it("keeps a genuinely new milestone new", () => {
    const t = reconcileTurn(turn([{ name: "AMS rack install", status: "on_track" }]), program, "AMS rack install starts, due Dec 20", TODAY);
    expect(t.milestones[0].id).toBeUndefined();
  });

  it("records a risk the model mentioned but left out", () => {
    const text = "bad news, the power feed work got bumped by the electrician, now looking at Dec 13. also worried customs paperwork on the last racks could add another week, we're pre-filing everything to get ahead of it";
    const t = reconcileTurn(turn([{ name: "Power feed upgrade FRA", due: "2026-12-13", status: "at_risk" }]), program, text, TODAY, "Marco");
    expect(t.risks).toHaveLength(1);
    expect(t.risks[0]).toMatchObject({
      description: "Customs paperwork on the last racks could add another week",
      severity: "medium", owner: "Marco", mitigation: "We're pre-filing everything to get ahead of it.",
    });
    expect(t.reply).toContain("Recorded a new risk");
  });

  it("adds no risk when the update has no worry in it, or the model already recorded one", () => {
    expect(missedRisks("FRA rack install is done", program, "Marco")).toEqual([]);
    const t = reconcileTurn(turn([], [{ description: "Customs paperwork delay", severity: "medium" }]), program, "worried customs paperwork could add a week", TODAY, "Marco");
    expect(t.risks).toHaveLength(1);
  });

  it("matches an existing risk by name", () => {
    const t = reconcileTurn(turn([], [{ description: "Rack vendor capacity in FRA", mitigation: "Second vendor booked." }]), program, "", TODAY);
    expect(t.risks[0].id).toBe("rack-vendor-capacity-in-fra");
  });
});

describe("reportPrompt", () => {
  it("lists each component's milestones by current status, so done and ahead can't be mixed up", () => {
    const p = {
      name: "Demo",
      milestones: [
        { id: "a", name: "Canary rollout", component: "Network", owner: "Priya", due: "2026-11-12", baselineDue: "2026-11-12", status: "done", note: "", updatedAt: "2026-11-27T00:00:00Z" },
        { id: "b", name: "Backbone upgrade", component: "Network", owner: "Priya", due: "2026-12-04", baselineDue: "2026-12-16", status: "ahead", note: "", updatedAt: "2026-11-30T00:00:00Z" },
        { id: "c", name: "Peering turn-up", component: "Network", owner: "Jonas", due: "2026-12-30", baselineDue: "2026-12-30", status: "done", note: "Ports ordered.", updatedAt: "2026-11-30T00:00:00Z" },
      ],
      risks: [],
      dependencies: [],
    } as never;
    const text = reportPrompt(p, computeHealth(p, new Date("2026-11-30T12:00:00Z")), [], "2026-11-30");
    expect(text).toContain("done: Canary rollout, Peering turn-up");
    expect(text).toContain("ahead of schedule: Backbone upgrade");
    expect(text).toMatch(/call a milestone done only if it is listed as done/);
  });
});

describe("reconcileTurn and slips", () => {
  const program = {
    name: "Demo",
    milestones: [{ id: "power-feed-upgrade-fra", name: "Power feed upgrade FRA", component: "DC ops", owner: "Marco", due: "2026-12-06", baselineDue: "2026-12-06", status: "on_track", note: "", updatedAt: "" }],
    risks: [], dependencies: [],
  } as never;
  const TODAY = "2026-11-30";
  const t = (m: unknown) => sanitizeTurn({ reply: "ok", milestones: [m] }, TODAY);

  it("marks a milestone at risk when its date moves later and the model left it on track", () => {
    const r = reconcileTurn(t({ id: "power-feed-upgrade-fra", name: "Power feed upgrade FRA", due: "2026-12-13", status: "on_track" }), program, "power feed got bumped to Dec 13", TODAY);
    expect(r.milestones[0].status).toBe("at_risk");
  });

  it("keeps it on track when the writer says it still is", () => {
    const r = reconcileTurn(t({ id: "power-feed-upgrade-fra", name: "Power feed upgrade FRA", due: "2026-12-13" }), program, "moved to Dec 13, still on track overall", TODAY);
    expect(r.milestones[0].status).toBeUndefined();
  });

  it("uses the writer's words as the note when the model gave none", () => {
    const r = reconcileTurn(t({ id: "power-feed-upgrade-fra", name: "Power feed upgrade FRA", due: "2026-12-13" }), program, "DC ops - electrician bumped us, now Dec 13", TODAY);
    expect(r.milestones[0].note).toBe("Electrician bumped us, now Dec 13");
  });

  it("never calls a slip ahead of plan in the reply", () => {
    const turn = sanitizeTurn({ reply: "Updated it to Dec 13, now ahead of its original date.", milestones: [{ id: "power-feed-upgrade-fra", name: "Power feed upgrade FRA", due: "2026-12-13" }] }, TODAY);
    const r = reconcileTurn(turn, program, "now finishing Dec 13", TODAY);
    expect(r.reply).not.toMatch(/ahead/);
    expect(r.reply).toMatch(/at risk/);
  });

  it("keeps the model's own note", () => {
    const r = reconcileTurn(t({ id: "power-feed-upgrade-fra", name: "Power feed upgrade FRA", due: "2026-12-13", note: "Electrician rebooked." }), program, "now Dec 13", TODAY);
    expect(r.milestones[0].note).toBe("Electrician rebooked.");
  });
});
