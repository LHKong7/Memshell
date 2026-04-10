import { describe, it, expect } from "vitest";
import { sessionReview } from "../src/review.js";
import type { SkillInfo } from "../src/types.js";

describe("sessionReview", () => {
  it("returns empty suggestions for simple conversations", () => {
    const suggestions = sessionReview("Added a button to the UI", []);
    expect(suggestions).toEqual([]);
  });

  it("suggests skill creation on complexity signals", () => {
    const summary =
      "Tried multiple approaches to fix the deployment. Eventually worked by adjusting the PV config.";
    const suggestions = sessionReview(summary, []);
    expect(suggestions.some((s) => s.type === "skill_create")).toBe(true);
  });

  it("suggests skill update when existing skill is mentioned", () => {
    const existingSkills: SkillInfo[] = [
      { name: "k8s-deploy", description: "Deploy to K8s", category: "devops" },
    ];
    const summary = "Used the k8s-deploy skill but had to adjust the namespace config.";
    const suggestions = sessionReview(summary, existingSkills);
    expect(suggestions.some((s) => s.type === "skill_update" && s.skill === "k8s-deploy")).toBe(true);
  });

  it("suggests memory save when user preferences detected", () => {
    const summary = "The user prefers to use pnpm instead of npm for package management.";
    const suggestions = sessionReview(summary, []);
    expect(suggestions.some((s) => s.type === "memory_save")).toBe(true);
  });

  it("can return multiple suggestions", () => {
    const summary =
      "User corrected my approach. Tried multiple workarounds. The user said to always use ESM modules.";
    const suggestions = sessionReview(summary, []);
    expect(suggestions.length).toBeGreaterThanOrEqual(2);
  });
});
