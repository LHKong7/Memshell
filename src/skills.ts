import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  parseFrontmatter,
  validateSkillContent,
  validateSkillName,
} from "./security.js";
import type { SkillInfo } from "./types.js";

export class SkillStore {
  private skillsDir: string;

  constructor(skillsDir: string) {
    this.skillsDir = skillsDir;
    fs.mkdirSync(skillsDir, { recursive: true });
  }

  list(): SkillInfo[] {
    const skills: SkillInfo[] = [];
    if (!fs.existsSync(this.skillsDir)) return skills;

    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      // Check if this directory has a SKILL.md directly (uncategorized)
      const directSkill = path.join(this.skillsDir, entry.name, "SKILL.md");
      if (fs.existsSync(directSkill)) {
        const info = this.parseSkillFile(directSkill, "");
        if (info) skills.push(info);
        continue;
      }

      // Otherwise, treat as category directory
      const category = entry.name;
      const categoryDir = path.join(this.skillsDir, category);
      const subEntries = fs.readdirSync(categoryDir, { withFileTypes: true });
      for (const sub of subEntries) {
        if (!sub.isDirectory()) continue;
        const skillFile = path.join(categoryDir, sub.name, "SKILL.md");
        if (fs.existsSync(skillFile)) {
          const info = this.parseSkillFile(skillFile, category);
          if (info) skills.push(info);
        }
      }
    }

    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  index(): string {
    const skills = this.list();
    if (skills.length === 0) return "(no skills available)";
    return skills.map((s) => `- ${s.name}: ${s.description}`).join("\n");
  }

  view(name: string): string | null {
    const skillPath = this.findSkill(name);
    if (!skillPath) return null;
    return fs.readFileSync(skillPath, "utf-8");
  }

  create(
    name: string,
    content: string,
    category: string = ""
  ): { success: boolean; error?: string } {
    const nameValidation = validateSkillName(name);
    if (!nameValidation.valid) {
      return { success: false, error: nameValidation.errors.join("; ") };
    }

    const contentValidation = validateSkillContent(content);
    if (!contentValidation.valid) {
      return { success: false, error: contentValidation.errors.join("; ") };
    }

    if (this.findSkill(name)) {
      return {
        success: false,
        error: `Skill '${name}' already exists. Use skill_patch to update it.`,
      };
    }

    const skillDir = category
      ? path.join(this.skillsDir, category, name)
      : path.join(this.skillsDir, name);

    fs.mkdirSync(skillDir, { recursive: true });

    const skillPath = path.join(skillDir, "SKILL.md");
    this.atomicWrite(skillPath, content);

    return { success: true };
  }

  patch(
    name: string,
    oldString: string,
    newString: string
  ): { success: boolean; error?: string } {
    const skillPath = this.findSkill(name);
    if (!skillPath) {
      return { success: false, error: `Skill '${name}' not found` };
    }

    const content = fs.readFileSync(skillPath, "utf-8");
    if (!content.includes(oldString)) {
      return {
        success: false,
        error: "old_string not found in skill content",
      };
    }

    const occurrences = content.split(oldString).length - 1;
    if (occurrences > 1) {
      return {
        success: false,
        error: `old_string found ${occurrences} times — must be unique. Provide more context.`,
      };
    }

    const newContent = content.replace(oldString, newString);

    const validation = validateSkillContent(newContent);
    if (!validation.valid) {
      return { success: false, error: validation.errors.join("; ") };
    }

    this.atomicWrite(skillPath, newContent);
    return { success: true };
  }

  delete(name: string): { success: boolean; error?: string } {
    const skillPath = this.findSkill(name);
    if (!skillPath) {
      return { success: false, error: `Skill '${name}' not found` };
    }

    const skillDir = path.dirname(skillPath);
    fs.rmSync(skillDir, { recursive: true, force: true });
    return { success: true };
  }

  private findSkill(name: string): string | null {
    if (!fs.existsSync(this.skillsDir)) return null;

    // Direct: skills/<name>/SKILL.md
    const direct = path.join(this.skillsDir, name, "SKILL.md");
    if (fs.existsSync(direct)) return direct;

    // Categorized: skills/<category>/<name>/SKILL.md
    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const categorized = path.join(
        this.skillsDir,
        entry.name,
        name,
        "SKILL.md"
      );
      if (fs.existsSync(categorized)) return categorized;
    }

    return null;
  }

  private parseSkillFile(filePath: string, category: string): SkillInfo | null {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      const parsed = parseFrontmatter(content);
      if (!parsed) return null;

      const dirName = path.basename(path.dirname(filePath));
      return {
        name: parsed.frontmatter.name || dirName,
        description: parsed.frontmatter.description || "",
        category,
      };
    } catch {
      return null;
    }
  }

  private atomicWrite(filePath: string, content: string): void {
    const dir = path.dirname(filePath);
    const tmpPath = path.join(dir, `.SKILL.md.tmp.${process.pid}`);
    fs.writeFileSync(tmpPath, content, "utf-8");
    fs.renameSync(tmpPath, filePath);
  }
}
