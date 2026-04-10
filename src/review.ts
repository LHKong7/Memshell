import type { SkillInfo, ReviewSuggestion } from "./types.js";

const COMPLEXITY_SIGNALS = [
  "trial and error",
  "tried multiple",
  "eventually worked",
  "the fix was",
  "the solution was",
  "figured out",
  "non-obvious",
  "workaround",
  "the trick is",
  "after several attempts",
  "root cause was",
  "debugging",
  "unexpected behavior",
];

const MEMORY_SIGNALS = [
  "user prefers",
  "user wants",
  "user corrected",
  "user asked me to",
  "the user said",
  "convention is",
  "always use",
  "never use",
  "environment uses",
  "running on",
  "configured with",
];

export function sessionReview(
  conversationSummary: string,
  existingSkills: SkillInfo[]
): ReviewSuggestion[] {
  const suggestions: ReviewSuggestion[] = [];
  const lower = conversationSummary.toLowerCase();

  // Check if any existing skill was mentioned/used
  for (const skill of existingSkills) {
    if (lower.includes(skill.name.toLowerCase())) {
      suggestions.push({
        type: "skill_update",
        skill: skill.name,
        reason: `Skill '${skill.name}' was referenced — review if it needs updates based on this session`,
      });
    }
  }

  // Check for patterns suggesting a new skill should be created
  const matchedComplexity = COMPLEXITY_SIGNALS.filter((s) =>
    lower.includes(s)
  );
  if (matchedComplexity.length > 0) {
    suggestions.push({
      type: "skill_create",
      reason: `Complex approach detected (signals: ${matchedComplexity.join(", ")}). Consider saving the successful approach as a reusable skill with skill_create.`,
    });
  }

  // Check for patterns suggesting memory should be saved
  const matchedMemory = MEMORY_SIGNALS.filter((s) => lower.includes(s));
  if (matchedMemory.length > 0) {
    suggestions.push({
      type: "memory_save",
      reason: `User preferences or environment details detected (signals: ${matchedMemory.join(", ")}). Consider saving to memory with memory_add.`,
    });
  }

  return suggestions;
}
