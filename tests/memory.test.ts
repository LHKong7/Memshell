import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { MemoryStore } from "../src/memory.js";

let tmpDir: string;
let store: MemoryStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-test-"));
  store = new MemoryStore(tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("MemoryStore.read", () => {
  it("returns empty array when no entries exist", () => {
    expect(store.read("notes")).toEqual([]);
  });

  it("returns entries after adding", () => {
    store.add("notes", "First fact");
    const entries = store.read("notes");
    expect(entries).toEqual(["First fact"]);
  });
});

describe("MemoryStore.readRaw", () => {
  it("returns (empty) when no file exists", () => {
    expect(store.readRaw("notes")).toBe("(empty)");
  });
});

describe("MemoryStore.add", () => {
  it("adds an entry", () => {
    const result = store.add("notes", "User prefers TypeScript");
    expect(result.success).toBe(true);
    expect(store.read("notes")).toEqual(["User prefers TypeScript"]);
  });

  it("adds multiple entries with delimiter", () => {
    store.add("notes", "Fact 1");
    store.add("notes", "Fact 2");
    const entries = store.read("notes");
    expect(entries).toEqual(["Fact 1", "Fact 2"]);
  });

  it("rejects duplicate entries", () => {
    store.add("notes", "Same fact");
    const result = store.add("notes", "Same fact");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Duplicate");
  });

  it("rejects empty content", () => {
    const result = store.add("notes", "  ");
    expect(result.success).toBe(false);
    expect(result.error).toContain("empty");
  });

  it("enforces character limit", () => {
    // notes limit is 2200
    const longContent = "x".repeat(2100);
    store.add("notes", longContent);
    const result = store.add("notes", "x".repeat(200));
    expect(result.success).toBe(false);
    expect(result.error).toContain("character limit");
  });

  it("works with user target", () => {
    const result = store.add("user", "Prefers dark mode");
    expect(result.success).toBe(true);
    expect(store.read("user")).toEqual(["Prefers dark mode"]);
  });
});

describe("MemoryStore.replace", () => {
  it("replaces an entry by substring match", () => {
    store.add("notes", "User uses Node 18");
    const result = store.replace("notes", "Node 18", "User uses Node 22");
    expect(result.success).toBe(true);
    expect(store.read("notes")).toEqual(["User uses Node 22"]);
  });

  it("fails when substring not found", () => {
    store.add("notes", "Some fact");
    const result = store.replace("notes", "nonexistent", "new fact");
    expect(result.success).toBe(false);
    expect(result.error).toContain("No entry found");
  });

  it("fails on ambiguous match", () => {
    store.add("notes", "Uses Node");
    store.add("notes", "Also uses Node");
    const result = store.replace("notes", "Node", "new");
    expect(result.success).toBe(false);
    expect(result.error).toContain("2 entries");
  });
});

describe("MemoryStore.remove", () => {
  it("removes an entry by substring match", () => {
    store.add("notes", "Outdated fact");
    store.add("notes", "Valid fact");
    const result = store.remove("notes", "Outdated");
    expect(result.success).toBe(true);
    expect(store.read("notes")).toEqual(["Valid fact"]);
  });

  it("fails when substring not found", () => {
    const result = store.remove("notes", "nonexistent");
    expect(result.success).toBe(false);
    expect(result.error).toContain("No entry found");
  });

  it("fails on ambiguous match", () => {
    store.add("notes", "Fact A");
    store.add("notes", "Fact B");
    const result = store.remove("notes", "Fact");
    expect(result.success).toBe(false);
    expect(result.error).toContain("2 entries");
  });
});
