---
name: test-driven-development
description: Use when implementing new features or fixing bugs. Write tests first, then make them pass.
---

# Test-Driven Development

## Core Principle
Write the test BEFORE writing the implementation.

## Workflow

### Step 1: Red — Write a Failing Test
1. Understand the requirement or bug
2. Write a test that describes the expected behavior
3. Run the test — confirm it fails for the right reason

### Step 2: Green — Make It Pass
1. Write the minimal code to make the test pass
2. Don't over-engineer — just make it work
3. Run the test — confirm it passes

### Step 3: Refactor
1. Clean up the implementation (remove duplication, improve naming)
2. Run all tests — confirm nothing broke
3. Commit

## When to Use
- New feature: write tests for the API/interface first
- Bug fix: write a test that reproduces the bug first
- Refactoring: ensure tests exist before changing code

## Pitfalls
- Don't write too many tests at once — one at a time
- Don't skip the refactor step
- Don't test implementation details — test behavior
