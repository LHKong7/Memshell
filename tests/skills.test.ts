import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { SkillStore } from "../src/skills.js";

let tmpDir: string;
let store: SkillStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-test-"));
  store = new SkillStore(tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const VALID_SKILL = `---
name: test-skill
description: A test skill
---

# Test Skill

Step 1: Do something
`;

describe("SkillStore.list", () => {
  it("returns empty array when no skills exist", () => {
    expect(store.list()).toEqual([]);
  });

  it("lists uncategorized skills", () => {
    store.create("my-skill", VALID_SKILL);
    const skills = store.list();
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("test-skill");
    expect(skills[0].description).toBe("A test skill");
  });

  it("lists categorized skills", () => {
    store.create("my-skill", VALID_SKILL, "devops");
    const skills = store.list();
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("test-skill");
    expect(skills[0].category).toBe("devops");
  });

  it("sorts skills by name", () => {
    const skillA = VALID_SKILL.replace("test-skill", "alpha-skill");
    const skillZ = VALID_SKILL.replace("test-skill", "zeta-skill");
    store.create("alpha-skill", skillA);
    store.create("zeta-skill", skillZ);
    const skills = store.list();
    expect(skills[0].name).toBe("alpha-skill");
    expect(skills[1].name).toBe("zeta-skill");
  });
});

describe("SkillStore.index", () => {
  it("returns placeholder when no skills", () => {
    expect(store.index()).toBe("(no skills available)");
  });

  it("returns formatted index", () => {
    store.create("my-skill", VALID_SKILL);
    expect(store.index()).toContain("- test-skill: A test skill");
  });
});

describe("SkillStore.view", () => {
  it("returns null for non-existent skill", () => {
    expect(store.view("nonexistent")).toBeNull();
  });

  it("returns skill content", () => {
    store.create("my-skill", VALID_SKILL);
    const content = store.view("my-skill");
    expect(content).toBe(VALID_SKILL);
  });
});

describe("SkillStore.create", () => {
  it("creates a skill successfully", () => {
    const result = store.create("my-skill", VALID_SKILL);
    expect(result.success).toBe(true);
    expect(store.view("my-skill")).toBe(VALID_SKILL);
  });

  it("rejects invalid name", () => {
    const result = store.create("INVALID", VALID_SKILL);
    expect(result.success).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("rejects missing frontmatter", () => {
    const result = store.create("my-skill", "# No frontmatter");
    expect(result.success).toBe(false);
    expect(result.error).toContain("frontmatter");
  });

  it("rejects duplicate skill", () => {
    store.create("my-skill", VALID_SKILL);
    const result = store.create("my-skill", VALID_SKILL);
    expect(result.success).toBe(false);
    expect(result.error).toContain("already exists");
  });

  it("creates categorized skill", () => {
    const result = store.create("my-skill", VALID_SKILL, "devops");
    expect(result.success).toBe(true);

    const skillPath = path.join(tmpDir, "devops", "my-skill", "SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
  });
});

describe("SkillStore.patch", () => {
  it("patches skill content", () => {
    store.create("my-skill", VALID_SKILL);
    const result = store.patch("my-skill", "Step 1: Do something", "Step 1: Do something better");
    expect(result.success).toBe(true);
    expect(store.view("my-skill")).toContain("Do something better");
  });

  it("fails for non-existent skill", () => {
    const result = store.patch("nonexistent", "old", "new");
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
  });

  it("fails when old_string not found", () => {
    store.create("my-skill", VALID_SKILL);
    const result = store.patch("my-skill", "nonexistent text", "new");
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
  });
});

describe("SkillStore.delete", () => {
  it("deletes a skill", () => {
    store.create("my-skill", VALID_SKILL);
    const result = store.delete("my-skill");
    expect(result.success).toBe(true);
    expect(store.view("my-skill")).toBeNull();
  });

  it("fails for non-existent skill", () => {
    const result = store.delete("nonexistent");
    expect(result.success).toBe(false);
    expect(result.error).toContain("not found");
  });
});
