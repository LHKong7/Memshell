# From Stored Text to Evaluated Memory: Making "Improving" Real

## The Problem You're Pointing At

Hermes's memory system stores flat text entries and dumps them into the system prompt. That's it. There is:

- No tracking of whether a memory entry was useful
- No scoring or ranking of entries by quality
- No feedback loop from task outcomes to memory curation
- No consolidation of related memories into higher-level insights
- No decay or expiration for stale entries
- No measurement of whether the agent actually performed better because of a memory

The "improvement" is entirely implicit: if the LLM happens to read "user prefers Python 3.12" and then uses Python 3.12, that's considered "better." But nobody measured it.

**Storing text is not improving. Improving requires a feedback signal.**

Here's what an actual evaluable self-improving memory system looks like.

---

## What Hermes Actually Does (The Baseline)

```
Write:   Agent saves "User prefers concise responses" → appended to MEMORY.md
Read:    Entire MEMORY.md dumped into system prompt every turn
Curate:  Agent manually replaces/removes entries when it hits the 2200 char limit
Evaluate: (nothing)
```

The only quality signal is **the char limit itself** — when memory is full, the agent must decide what to keep and what to discard. This forces curation, but the curation is done by the same LLM with no data about what's actually been useful.

The external providers (Honcho, Hindsight, Mem0) add semantic search and retrieval, but still don't close the evaluation loop. Honcho's `honcho_context` does LLM-based dialectic Q&A over stored facts, and Hindsight has a knowledge graph — but neither tracks "did this memory lead to a better outcome?"

---

## What "Evaluated Memory" Means

An evaluated memory system needs three things Hermes doesn't have:

### 1. Feedback Signal — Did It Help?

You need to know whether a memory entry contributed to a good outcome. Possible signals:

| Signal | How to detect | Strength |
|--------|--------------|----------|
| User explicitly approves | User says "good", "correct", "perfect" | Strong positive |
| User corrects the agent | User says "no", "wrong", "actually..." | Strong negative |
| Task completes without correction | No negative signals in the turn | Weak positive |
| Memory gets replaced | Agent calls `memory_replace` on this entry | Negative (it was outdated) |
| Memory gets removed | Agent calls `memory_remove` on this entry | Negative (it was wrong) |
| Memory survives many sessions | Entry persists across N sessions without replacement | Positive (still relevant) |
| Memory is referenced in tool calls | Agent's behavior visibly changes based on reading this entry | Positive (it was actionable) |

### 2. Quality Score — Which Memories Matter Most?

Each memory entry gets a score based on accumulated feedback signals. Higher-scored entries are prioritized when context is limited.

### 3. Lifecycle Management — Entries Evolve Over Time

Entries don't just sit as static text. They go through stages:

```
Created → Active → Validated → Consolidated → (or) Decayed → Removed
```

---

## Architecture: Evaluated Memory as an MCP Server

Build this as your MCP server's memory backend. Instead of flat text files, use a structured store where each entry has metadata.

### Data Model

```python
@dataclass
class MemoryEntry:
    id: str                          # unique identifier
    content: str                     # the actual text
    target: str                      # "notes" or "user"
    created_at: datetime             # when created
    updated_at: datetime             # last modified
    
    # Evaluation metadata
    access_count: int = 0            # how many sessions loaded this entry
    positive_signals: int = 0        # times associated with good outcomes
    negative_signals: int = 0        # times associated with corrections
    last_accessed: datetime = None   # last session that read this entry
    source: str = ""                 # "agent", "review", "flush", "user-requested"
    
    # Lifecycle
    status: str = "active"           # active, validated, consolidated, decayed
    confidence: float = 0.5          # 0.0 to 1.0, updated by feedback
    parent_id: str = None            # if this was consolidated from other entries
```

### Storage: SQLite Instead of Flat Files

```sql
CREATE TABLE memory_entries (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    target TEXT NOT NULL,            -- 'notes' or 'user'
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    access_count INTEGER DEFAULT 0,
    positive_signals INTEGER DEFAULT 0,
    negative_signals INTEGER DEFAULT 0,
    last_accessed TEXT,
    source TEXT DEFAULT 'agent',
    status TEXT DEFAULT 'active',
    confidence REAL DEFAULT 0.5,
    parent_id TEXT,
    FOREIGN KEY (parent_id) REFERENCES memory_entries(id)
);

CREATE TABLE feedback_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL,
    signal_type TEXT NOT NULL,       -- 'positive', 'negative', 'access', 'replaced', 'removed'
    signal_source TEXT,              -- what triggered it: 'user_approval', 'correction', 'session_end', etc.
    context TEXT,                    -- optional: the conversation context when signal occurred
    created_at TEXT NOT NULL,
    FOREIGN KEY (entry_id) REFERENCES memory_entries(id)
);
```

### Feedback Collection

The MCP server collects feedback through tool calls and inference:

```python
@mcp.tool()
def memory_add(target: str, content: str, context: str = "") -> str:
    """Save a new fact to persistent memory.
    
    Args:
        target: "notes" or "user"
        content: The fact to remember
        context: Why you're saving this (helps evaluate later)
    """
    entry = MemoryEntry(
        id=generate_id(),
        content=content,
        target=target,
        created_at=now(),
        updated_at=now(),
        source="agent",
        confidence=0.5,  # starts neutral
    )
    db.save(entry)
    # Log the creation signal
    db.log_feedback(entry.id, "created", context=context)
    return json.dumps({"success": True, "id": entry.id})


@mcp.tool()
def memory_feedback(entry_id: str, signal: str, reason: str = "") -> str:
    """Record feedback on a memory entry.
    
    Call this when:
    - A memory entry helped you complete a task correctly → signal="positive"
    - A memory entry was wrong or misleading → signal="negative"
    - The user corrected something a memory told you → signal="correction"
    
    Args:
        entry_id: The memory entry ID
        signal: "positive", "negative", or "correction"
        reason: Brief explanation
    """
    entry = db.get(entry_id)
    if not entry:
        return json.dumps({"error": "Entry not found"})
    
    if signal == "positive":
        entry.positive_signals += 1
        entry.confidence = min(1.0, entry.confidence + 0.1)
    elif signal in ("negative", "correction"):
        entry.negative_signals += 1
        entry.confidence = max(0.0, entry.confidence - 0.15)
    
    entry.updated_at = now()
    db.save(entry)
    db.log_feedback(entry.id, signal, context=reason)
    
    return json.dumps({"success": True, "new_confidence": entry.confidence})
```

### Implicit Feedback Detection

Beyond explicit `memory_feedback` calls, detect signals implicitly:

```python
@mcp.tool()
def memory_replace(target: str, old_text: str, new_content: str) -> str:
    """Update an existing memory entry. 
    This counts as negative feedback on the old content."""
    entry = find_entry_by_substring(target, old_text)
    if entry:
        # Log negative signal on the old content
        db.log_feedback(entry.id, "replaced", context=f"Replaced with: {new_content[:100]}")
        entry.negative_signals += 1
        entry.confidence = max(0.0, entry.confidence - 0.1)
        
        # Update content
        entry.content = new_content
        entry.updated_at = now()
        db.save(entry)
    ...


@mcp.tool()
def memory_remove(target: str, old_text: str) -> str:
    """Remove a memory entry. 
    This is strong negative feedback — the entry was wrong."""
    entry = find_entry_by_substring(target, old_text)
    if entry:
        db.log_feedback(entry.id, "removed")
        entry.status = "removed"
        db.save(entry)  # soft delete — keep for analysis
    ...
```

### Scored Retrieval

When the agent reads memory, return entries ranked by confidence:

```python
@mcp.tool()
def memory_read(target: str = "notes", budget: int = 2200) -> str:
    """Read memory entries, ranked by confidence and recency.
    
    Higher-confidence entries appear first. Entries that have been 
    validated through positive feedback are prioritized.
    
    Args:
        target: "notes" or "user"
        budget: Character budget (entries ranked by quality until budget is filled)
    """
    entries = db.get_active_entries(target)
    
    # Score each entry
    scored = []
    for entry in entries:
        score = compute_score(entry)
        scored.append((score, entry))
    
    # Sort by score descending
    scored.sort(key=lambda x: x[0], reverse=True)
    
    # Fill up to budget
    result_entries = []
    chars_used = 0
    for score, entry in scored:
        entry_len = len(entry.content)
        if chars_used + entry_len > budget:
            continue
        result_entries.append({
            "id": entry.id,
            "content": entry.content,
            "confidence": round(entry.confidence, 2),
            "access_count": entry.access_count,
            "status": entry.status,
        })
        chars_used += entry_len
        
        # Track access
        entry.access_count += 1
        entry.last_accessed = now()
        db.save(entry)
    
    return json.dumps({
        "entries": result_entries,
        "total_entries": len(entries),
        "shown_entries": len(result_entries),
        "chars_used": chars_used,
        "budget": budget,
    })


def compute_score(entry: MemoryEntry) -> float:
    """Score a memory entry for ranking.
    
    Factors:
    1. Confidence (feedback-based)          — weight: 0.4
    2. Recency (newer = higher)             — weight: 0.3
    3. Access frequency (used more = higher) — weight: 0.2
    4. Source reliability                    — weight: 0.1
    """
    # Confidence: 0.0 to 1.0
    confidence_score = entry.confidence
    
    # Recency: decay over time (half-life of 30 days)
    age_days = (now() - entry.updated_at).days
    recency_score = 0.5 ** (age_days / 30)
    
    # Access frequency: logarithmic (diminishing returns)
    import math
    access_score = min(1.0, math.log1p(entry.access_count) / 5)
    
    # Source: user-requested > agent review > auto-flush
    source_scores = {
        "user-requested": 1.0,
        "agent": 0.7,
        "review": 0.6,
        "flush": 0.4,
    }
    source_score = source_scores.get(entry.source, 0.5)
    
    return (
        0.4 * confidence_score +
        0.3 * recency_score +
        0.2 * access_score +
        0.1 * source_score
    )
```

### Memory Lifecycle Management

Entries progress through lifecycle stages:

```python
def run_lifecycle_maintenance():
    """Run periodically (e.g., at session start) to manage memory lifecycle."""
    entries = db.get_all_entries()
    
    for entry in entries:
        # 1. Validate: entries with consistent positive signals
        if (entry.status == "active" 
            and entry.positive_signals >= 3 
            and entry.negative_signals == 0):
            entry.status = "validated"
            entry.confidence = min(1.0, entry.confidence + 0.1)
        
        # 2. Decay: entries not accessed in 60 days
        if (entry.last_accessed 
            and (now() - entry.last_accessed).days > 60
            and entry.status != "validated"):
            entry.status = "decayed"
            entry.confidence *= 0.5
        
        # 3. Auto-remove: decayed entries with very low confidence
        if entry.status == "decayed" and entry.confidence < 0.1:
            entry.status = "removed"
        
        db.save(entry)
```

### Memory Consolidation

When multiple entries say similar things, consolidate them:

```python
@mcp.tool()
def memory_consolidate(target: str = "notes") -> str:
    """Review memory entries and suggest consolidations.
    
    Call this when memory is getting full. Returns groups of similar 
    entries that could be merged into single, more precise entries.
    
    Args:
        target: "notes" or "user"
    """
    entries = db.get_active_entries(target)
    
    # Simple approach: group by substring overlap
    # (For production: use embeddings + clustering)
    groups = find_similar_groups(entries, threshold=0.6)
    
    suggestions = []
    for group in groups:
        if len(group) < 2:
            continue
        suggestions.append({
            "entries": [{"id": e.id, "content": e.content} for e in group],
            "suggestion": "These entries cover similar ground. Consider merging into one.",
        })
    
    return json.dumps({
        "consolidation_groups": suggestions,
        "total_entries": len(entries),
        "potential_savings": sum(
            sum(len(e.content) for e in g[1:])
            for g in groups if len(g) >= 2
        ),
    })
```

---

## The Evaluation Loop: How You Actually Know It's Improving

### Metric 1: Memory Precision (Are saved memories accurate?)

```
precision = entries_never_replaced_or_removed / total_entries_created
```

Track over time. If precision rises, the agent is getting better at deciding WHAT to save.

### Metric 2: Memory Utility (Are saved memories used?)

```
utility = entries_accessed_at_least_once / total_active_entries
```

If most entries are never accessed, the agent is saving noise. If most entries are accessed, they're relevant.

### Metric 3: Correction Rate (Does the user correct the agent less over time?)

```
correction_rate_session_N = negative_signals_in_session / total_interactions
```

Track across sessions. A decreasing correction rate means the agent is learning from the user's preferences.

### Metric 4: Skill Reuse Rate (Are skills actually followed?)

```
skill_reuse_rate = skill_view_calls / total_tasks_matching_skill_descriptions
```

If skills are created but never loaded, the skill creation criteria are wrong.

### Metric 5: Confidence Distribution

```
Plot: histogram of entry.confidence across all active entries
```

A healthy system has most entries at high confidence (validated) with a few at low confidence (recently created, not yet validated). A sick system has everything clustered at 0.5 (no feedback flowing).

### Exposing Metrics via MCP

```python
@mcp.tool()
def memory_stats() -> str:
    """Get memory system health metrics.
    
    Shows precision, utility, confidence distribution, and lifecycle stats.
    Useful for understanding whether the self-improving system is working.
    """
    entries = db.get_all_entries()
    active = [e for e in entries if e.status == "active"]
    validated = [e for e in entries if e.status == "validated"]
    removed = [e for e in entries if e.status == "removed"]
    
    total_created = len(entries)
    never_replaced = len([e for e in entries if e.negative_signals == 0])
    accessed = len([e for e in active if e.access_count > 0])
    
    return json.dumps({
        "total_entries": total_created,
        "active": len(active),
        "validated": len(validated),
        "decayed": len([e for e in entries if e.status == "decayed"]),
        "removed": len(removed),
        "precision": round(never_replaced / max(total_created, 1), 2),
        "utility": round(accessed / max(len(active), 1), 2),
        "avg_confidence": round(
            sum(e.confidence for e in active) / max(len(active), 1), 2
        ),
        "feedback_signals": {
            "total_positive": sum(e.positive_signals for e in entries),
            "total_negative": sum(e.negative_signals for e in entries),
        },
    })


@mcp.resource("memory://stats")
def get_memory_stats_resource() -> str:
    """Memory health metrics as an MCP resource."""
    return memory_stats()
```

---

## Applying the Same Pattern to Skills

Skills get the same treatment. Track which skills are loaded, followed, patched, and whether the user needed corrections after following them:

```python
@dataclass 
class SkillMetadata:
    name: str
    created_at: datetime
    view_count: int = 0           # times loaded via skill_view
    patch_count: int = 0          # times patched (indicates initial quality issues)
    follow_success: int = 0       # times followed without user correction
    follow_correction: int = 0    # times user corrected after following
    confidence: float = 0.5


@mcp.tool()
def skill_view(name: str) -> str:
    """Load a skill and track that it was accessed."""
    skill = find_skill(name)
    if not skill:
        return json.dumps({"error": f"Skill '{name}' not found"})
    
    # Track access
    meta = get_skill_metadata(name)
    meta.view_count += 1
    save_skill_metadata(meta)
    
    return json.dumps({
        "content": skill.read_text(),
        "metadata": {
            "confidence": meta.confidence,
            "times_used": meta.view_count,
            "times_patched": meta.patch_count,
        }
    })


@mcp.tool()
def skill_feedback(name: str, signal: str, reason: str = "") -> str:
    """Record feedback after following a skill.
    
    Args:
        name: Skill name
        signal: "success" (worked as written) or "correction" (needed fixes)
        reason: What went wrong or what to improve
    """
    meta = get_skill_metadata(name)
    if signal == "success":
        meta.follow_success += 1
        meta.confidence = min(1.0, meta.confidence + 0.1)
    elif signal == "correction":
        meta.follow_correction += 1
        meta.confidence = max(0.0, meta.confidence - 0.15)
    save_skill_metadata(meta)
    
    return json.dumps({
        "success": True,
        "new_confidence": meta.confidence,
        "suggestion": (
            f"Consider patching skill '{name}' to fix: {reason}"
            if signal == "correction" else None
        ),
    })
```

---

## Comparison: Flat Memory vs. Evaluated Memory

| Aspect | Hermes (flat) | Evaluated Memory |
|--------|--------------|-----------------|
| Storage | Plain text files (MEMORY.md) | SQLite with metadata per entry |
| Retrieval | Dump everything into prompt | Ranked by confidence score, budget-limited |
| Feedback | None | Explicit (`memory_feedback`) + implicit (replace/remove = negative) |
| Scoring | None | `confidence` field: 0.0 - 1.0, updated by feedback signals |
| Lifecycle | Manual curation when limit hit | Automatic: active → validated → decayed → removed |
| Consolidation | None | `memory_consolidate` tool groups similar entries |
| Metrics | None | Precision, utility, correction rate, confidence distribution |
| "Improving" | Implicit (LLM reads text, maybe uses it) | Measurable (tracked signals show whether memories lead to better outcomes) |
| Portability | Flat files, easy to read | SQLite, queryable, exportable |

---

## Implementation for Your MCP Server

Update the architecture from the previous doc. Replace the flat `MemoryStore` with:

```
self_improving_toolkit/
├── server.py            # FastMCP server
├── skills.py            # Skill CRUD + metadata tracking
├── memory.py            # MemoryEntry model + scored retrieval
├── feedback.py          # Feedback collection + confidence updates
├── lifecycle.py         # Decay, validation, consolidation
├── metrics.py           # Precision, utility, correction rate
├── security.py          # Content scanning
├── db.py                # SQLite backend
└── __main__.py          # Entry point
```

### The Rules File Addition

Tell the host agent to provide feedback:

```markdown
## Memory Feedback

After completing a task where you used information from memory:
- If a memory entry helped → call `memory_feedback(entry_id, "positive")`
- If a memory entry was wrong → call `memory_feedback(entry_id, "negative", reason="...")`
- If you had to patch a skill → call `skill_feedback(name, "correction", reason="...")`
- If a skill worked perfectly → call `skill_feedback(name, "success")`

Periodically (every few sessions), call `memory_stats` to check if the 
self-improving system is actually working.
```

### The Honest Limitation

Even with all this, the feedback loop depends on the host agent **actually calling the feedback tools**. The agent might forget. The rules file helps, but it's not guaranteed.

The strongest feedback signals are the **implicit ones** — replacements and removals — because those happen naturally when the agent curates memory. The explicit `memory_feedback` and `skill_feedback` calls are bonus signals that improve the system when they happen, but the system works without them.

The lifecycle maintenance (decay, validation) provides a baseline improvement that doesn't require any agent cooperation — entries that are never accessed decay automatically, and entries that survive many sessions are promoted. This is the floor: even if the agent never calls `memory_feedback`, the system still gets better over time through passive signals.
