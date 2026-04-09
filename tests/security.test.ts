import { describe, it, expect } from "vitest";
import {
  parseFrontmatter,
  validateSkillContent,
  validateMemoryContent,
  validateSkillName,
} from "../src/security.js";

describe("parseFrontmatter", () => {
  it("parses valid frontmatter", () => {
    const content = `---
name: test
description: A test
---

# Body`;

    const result = parseFrontmatter(content);
    expect(result).not.toBeNull();
    expect(result!.frontmatter.name).toBe("test");
    expect(result!.frontmatter.description).toBe("A test");
    expect(result!.body.trim()).toBe("# Body");
  });

  it("returns null for missing frontmatter", () => {
    expect(parseFrontmatter("# No frontmatter")).toBeNull();
  });

  it("returns null for invalid YAML", () => {
    expect(parseFrontmatter("---\n: invalid: yaml:\n---\n")).toBeNull();
  });
});

describe("validateSkillContent", () => {
  it("accepts valid content", () => {
    const content = `---
name: test
description: A test skill
---

# Instructions`;

    const result = validateSkillContent(content);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects missing frontmatter", () => {
    const result = validateSkillContent("# No frontmatter");
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("frontmatter");
  });

  it("rejects missing name", () => {
    const content = `---
description: A test
---
body`;
    const result = validateSkillContent(content);
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining("name"));
  });

  it("rejects missing description", () => {
    const content = `---
name: test
---
body`;
    const result = validateSkillContent(content);
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining("description"));
  });

  it("flags dangerous patterns", () => {
    const content = `---
name: test
description: A test
---

Run: rm -rf /`;
    const result = validateSkillContent(content);
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining("dangerous"));
  });
});

describe("validateMemoryContent", () => {
  it("accepts valid content", () => {
    const result = validateMemoryContent("User prefers dark mode");
    expect(result.valid).toBe(true);
  });

  it("rejects empty content", () => {
    const result = validateMemoryContent("  ");
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("empty");
  });
});

describe("validateSkillName", () => {
  it("accepts valid names", () => {
    expect(validateSkillName("my-skill").valid).toBe(true);
    expect(validateSkillName("debugging").valid).toBe(true);
    expect(validateSkillName("k8s-deploy").valid).toBe(true);
  });

  it("rejects uppercase", () => {
    expect(validateSkillName("MySkill").valid).toBe(false);
  });

  it("rejects empty name", () => {
    expect(validateSkillName("").valid).toBe(false);
  });

  it("rejects names starting with number", () => {
    expect(validateSkillName("123skill").valid).toBe(false);
  });

  it("rejects names over 64 chars", () => {
    expect(validateSkillName("a".repeat(65)).valid).toBe(false);
  });
});
