import { describe, expect, it } from "vitest";
import { defaultLabel, effortsFor, groupLevels, matchModel, nameDefault } from "../src/shared/models";
import { modelRefusal } from "../src/shared/model-refused";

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

describe("the default model has a name", () => {
  const list = [{ id: "default", label: "Default (recommended)", description: "Opus 5.5 · Best for everyday tasks", fullName: "claude-opus-5-5" }, { id: "opus", label: "Opus 5.5", fullName: "claude-opus-5-5", efforts: ["low", "max"] }, { id: "haiku", label: "Haiku 5.5", fullName: "claude-haiku-5-5", efforts: [] }];
  it("marks the model that Claude's nameless entry stands for", () => {
    const named = nameDefault(list);
    expect(named.map((m) => [m.id, m.isDefault])).toEqual([["opus", true], ["haiku", undefined]]);
    expect(defaultLabel(named)).toBe("Default: Opus 5.5");
    expect(effortsFor(named)).toEqual(["low", "max"]);
    expect(matchModel("claude", named, "default").model).toBe("opus");
  });
  it("takes the name from the description when the model isn't listed by itself", () => {
    expect(nameDefault([list[0]!, list[2]!])[0]).toMatchObject({ id: "default", label: "Opus 5.5", description: "Best for everyday tasks", isDefault: true });
    expect(defaultLabel([])).toBe("Default model");
  });
});

describe("a model the provider won't run", () => {
  it("knows each agent's own words", () => {
    expect(modelRefusal("The 'gpt-5.3-codex' model is not supported when using Codex with a ChatGPT account.")).toEqual({ model: "gpt-5.3-codex", plan: true });
    expect(modelRefusal("There's an issue with the selected model (claude-opus-3-nope). It may not exist or you may not have access to it. Run --model to pick a different model.")).toEqual({ model: "claude-opus-3-nope", plan: false });
    expect(modelRefusal("Gemini didn't take the saved settings: Unknown model ID: gemini-9-none")).toEqual({ model: "gemini-9-none", plan: false });
  });
  it("leaves other errors alone", () => {
    for (const other of [undefined, "", "You've hit your limit for this model", "The data model is not supported", "Network error", "ENOENT: model.ts"]) expect(modelRefusal(other)).toBeUndefined();
  });
});
