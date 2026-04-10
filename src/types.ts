export interface SkillInfo {
  name: string;
  description: string;
  category: string;
}

export interface SkillFrontmatter {
  name: string;
  description: string;
  [key: string]: unknown;
}

export type MemoryTarget = "notes" | "user";

export interface ReviewSuggestion {
  type: "skill_create" | "skill_update" | "memory_save";
  skill?: string;
  reason: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export const ENTRY_DELIMITER = "\n§\n";

export const MEMORY_LIMITS: Record<MemoryTarget, number> = {
  notes: 2200,
  user: 1375,
};

export const MEMORY_FILES: Record<MemoryTarget, string> = {
  notes: "NOTES.md",
  user: "USER.md",
};
