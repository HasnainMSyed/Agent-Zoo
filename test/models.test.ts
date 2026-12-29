import { expect, it } from "vitest";
import { effortsFor, groupLevels, matchModel } from "../src/shared/models";

const gemini = groupLevels([
  { id: "gemini-4-neon-high", label: "Gemini Neon (High)" }, { id: "gemini-4-neon-low", label: "Gemini Neon (Low)" },
  { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" }, { id: "gemini-4-carbon-low", label: "Gemini Carbon (Low)" },
  { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
]);

it("joins a model's levels into one entry", () => {
  expect(gemini[0]).toEqual({ id: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "high"] });
  expect(gemini[2]).toEqual({ id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: [] });
});

it("finds the model an agent meant", () => {
  expect(matchModel("gemini", gemini, "gemini-4-neon-high")).toEqual({ model: "gemini-4-neon", effort: "high" });
  expect(matchModel("gemini", gemini, "gemini neon", "LOW")).toEqual({ model: "gemini-4-neon", effort: "low" });
  expect(matchModel("claude", [{ id: "sonnet", label: "Sonnet", efforts: ["low"] }], "claude-sonnet-5-6", "low")).toEqual({ model: "claude-sonnet-5-6", effort: "low" });
  expect(matchModel("codex", [], "anything")).toEqual({ model: "anything", effort: undefined });
});

it("refuses names and efforts that don't exist, and says which do", () => {
  expect(() => matchModel("gemini", gemini, "gemini-9")).toThrow(/gemini-4-neon, gemini-4-carbon/);
  expect(() => matchModel("gemini", gemini, "gemini-4-carbon", "high")).toThrow(/low, medium/);
  expect(() => matchModel("gemini", gemini, "gemini-pro-orchestrator", "high")).toThrow(/no effort levels/);
});

it("offers only safe efforts for the default model", () => expect(effortsFor(gemini)).toEqual(["low"]));
