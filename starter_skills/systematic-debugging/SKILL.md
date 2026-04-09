---
name: systematic-debugging
description: Use when encountering any bug, test failure, or unexpected behavior. 4-phase root cause investigation.
---

# Systematic Debugging

## Core Principle
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST.

## Phase 1: Reproduce
1. Get the exact error message and stack trace
2. Find the minimal reproduction case
3. Confirm: can you trigger it reliably?

## Phase 2: Investigate
1. Read the code at the error location
2. Trace the data flow backwards from the error
3. Check recent changes: git log --oneline -20
4. Form a hypothesis about the root cause

## Phase 3: Fix
1. Write a test that reproduces the bug FIRST
2. Make the minimal change that fixes the root cause
3. Verify the test passes

## Phase 4: Verify
1. Run the full test suite
2. Check for regressions
3. Confirm the original error is gone

## Pitfalls
- Don't guess-and-check — understand before fixing
- Don't fix symptoms — find the root cause
- Don't skip the reproduction step
