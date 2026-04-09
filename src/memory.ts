import fs from "node:fs";
import path from "node:path";
import { validateMemoryContent } from "./security.js";
import {
  ENTRY_DELIMITER,
  MEMORY_FILES,
  MEMORY_LIMITS,
  type MemoryTarget,
} from "./types.js";

export class MemoryStore {
  private memoriesDir: string;

  constructor(memoriesDir: string) {
    this.memoriesDir = memoriesDir;
    fs.mkdirSync(memoriesDir, { recursive: true });
  }

  read(target: MemoryTarget): string[] {
    const filePath = this.getFilePath(target);
    if (!fs.existsSync(filePath)) return [];

    const content = fs.readFileSync(filePath, "utf-8").trim();
    if (!content) return [];

    return content.split(ENTRY_DELIMITER).filter((e) => e.trim());
  }

  readRaw(target: MemoryTarget): string {
    const filePath = this.getFilePath(target);
    if (!fs.existsSync(filePath)) return "(empty)";

    const content = fs.readFileSync(filePath, "utf-8").trim();
    return content || "(empty)";
  }

  add(
    target: MemoryTarget,
    content: string
  ): { success: boolean; error?: string } {
    const validation = validateMemoryContent(content);
    if (!validation.valid) {
      return { success: false, error: validation.errors.join("; ") };
    }

    const entries = this.read(target);

    // Check for duplicates
    const normalized = content.trim().toLowerCase();
    for (const entry of entries) {
      if (entry.trim().toLowerCase() === normalized) {
        return { success: false, error: "Duplicate entry already exists" };
      }
    }

    entries.push(content.trim());
    const newContent = entries.join(ENTRY_DELIMITER);

    const limit = MEMORY_LIMITS[target];
    if (newContent.length > limit) {
      return {
        success: false,
        error: `Adding this entry would exceed the ${limit} character limit for ${target}. Current: ${newContent.length} chars. Consider removing old entries first.`,
      };
    }

    this.writeEntries(target, entries);
    return { success: true };
  }

  replace(
    target: MemoryTarget,
    oldText: string,
    newContent: string
  ): { success: boolean; error?: string } {
    const validation = validateMemoryContent(newContent);
    if (!validation.valid) {
      return { success: false, error: validation.errors.join("; ") };
    }

    const entries = this.read(target);
    const matchIdx = entries.findIndex((e) => e.includes(oldText));

    if (matchIdx === -1) {
      return {
        success: false,
        error: `No entry found containing: "${oldText}"`,
      };
    }

    // Ensure unique match
    const matchCount = entries.filter((e) => e.includes(oldText)).length;
    if (matchCount > 1) {
      return {
        success: false,
        error: `Found ${matchCount} entries matching "${oldText}" — provide a more specific substring`,
      };
    }

    entries[matchIdx] = newContent.trim();
    const joined = entries.join(ENTRY_DELIMITER);

    const limit = MEMORY_LIMITS[target];
    if (joined.length > limit) {
      return {
        success: false,
        error: `Replacement would exceed the ${limit} character limit for ${target}`,
      };
    }

    this.writeEntries(target, entries);
    return { success: true };
  }

  remove(
    target: MemoryTarget,
    oldText: string
  ): { success: boolean; error?: string } {
    const entries = this.read(target);
    const matchIdx = entries.findIndex((e) => e.includes(oldText));

    if (matchIdx === -1) {
      return {
        success: false,
        error: `No entry found containing: "${oldText}"`,
      };
    }

    const matchCount = entries.filter((e) => e.includes(oldText)).length;
    if (matchCount > 1) {
      return {
        success: false,
        error: `Found ${matchCount} entries matching "${oldText}" — provide a more specific substring`,
      };
    }

    entries.splice(matchIdx, 1);
    this.writeEntries(target, entries);
    return { success: true };
  }

  private getFilePath(target: MemoryTarget): string {
    return path.join(this.memoriesDir, MEMORY_FILES[target]);
  }

  private writeEntries(target: MemoryTarget, entries: string[]): void {
    const filePath = this.getFilePath(target);
    const content =
      entries.length > 0 ? entries.join(ENTRY_DELIMITER) + "\n" : "";
    this.atomicWrite(filePath, content);
  }

  private atomicWrite(filePath: string, content: string): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(
      dir,
      `.${path.basename(filePath)}.tmp.${process.pid}`
    );
    fs.writeFileSync(tmpPath, content, "utf-8");
    fs.renameSync(tmpPath, filePath);
  }
}
