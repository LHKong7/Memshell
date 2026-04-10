import yaml from "js-yaml";
import type { SkillFrontmatter, ValidationResult } from "./types.js";

const DANGEROUS_PATTERNS = [
  /rm\s+-rf\s+\//,
  /sudo\s+/,
  /eval\s*\(/,
  /exec\s*\(/,
  /child_process/,
  /\bspawn\s*\(/,
  /process\.env\.\w+/,
  /fs\.(unlink|rmdir|rm)Sync/,
  /require\s*\(\s*['"]child_process['"]\s*\)/,
  /__import__/,
  /os\.system\s*\(/,
  /subprocess\.(run|call|Popen)/,
];

export function parseFrontmatter(
  content: string
): { frontmatter: SkillFrontmatter; body: string } | null {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return null;

  try {
    const parsed = yaml.load(match[1]);
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      frontmatter: parsed as SkillFrontmatter,
      body: match[2],
    };
  } catch {
    return null;
  }
}

export function validateSkillContent(content: string): ValidationResult {
  const errors: string[] = [];

  const parsed = parseFrontmatter(content);
  if (!parsed) {
    errors.push(
      "Content must start with YAML frontmatter (---) containing name and description"
    );
    return { valid: false, errors };
  }

  const { frontmatter } = parsed;

  if (!frontmatter.name || typeof frontmatter.name !== "string") {
    errors.push("Frontmatter must include a 'name' field (string)");
  }

  if (!frontmatter.description || typeof frontmatter.description !== "string") {
    errors.push("Frontmatter must include a 'description' field (string)");
  }

  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(content)) {
      errors.push(`Content contains potentially dangerous pattern: ${pattern}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateMemoryContent(content: string): ValidationResult {
  const errors: string[] = [];

  if (!content.trim()) {
    errors.push("Memory content cannot be empty");
  }

  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(content)) {
      errors.push(`Content contains potentially dangerous pattern: ${pattern}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateSkillName(name: string): ValidationResult {
  const errors: string[] = [];

  if (!name) {
    errors.push("Skill name cannot be empty");
  } else if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    errors.push(
      "Skill name must be lowercase, start with a letter, and contain only letters, numbers, and hyphens"
    );
  } else if (name.length > 64) {
    errors.push("Skill name must be 64 characters or fewer");
  }

  return { valid: errors.length === 0, errors };
}
