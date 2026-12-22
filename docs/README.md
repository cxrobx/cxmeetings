# CXMeetings Documentation

## Quick Links

| Document | Description |
|----------|-------------|
| [CLAUDE.md](../CLAUDE.md) | Overview, status, commands |
| [CHANGELOG.md](../CHANGELOG.md) | Version history |

### Rule Files

| Document | Scope |
|----------|-------|
| [architecture.md](../.claude/rules/architecture.md) | Always loaded — system patterns, invariants |
| [gotchas.md](../.claude/rules/gotchas.md) | Always loaded — index of known issues |
| [gotchas-app.md](../.claude/rules/gotchas-app.md), [gotchas-server.md](../.claude/rules/gotchas-server.md), [gotchas-ship.md](../.claude/rules/gotchas-ship.md) | Path-scoped — the full entries |
| [swift-app.md](../.claude/rules/swift-app.md) | Path-scoped (`app/**`) — SwiftUI app patterns |
| [backend.md](../.claude/rules/backend.md) | Path-scoped (`server/**`) — Node.js server patterns |

### Reference Docs

| Document | Description |
|----------|-------------|
| [api.md](./api.md) | WebSocket & REST API reference |
| [setup.md](./setup.md) | Environment & deployment |
| [recovery-playbook.md](./recovery-playbook.md) | What to do when it is down |
| [learnings.md](./learnings.md) | Dated findings and measurements |
| [updates.md](./updates.md) | Distribution (self-contained app), hardened signing, Sparkle updates, releasing, the real-update test |
| [e2e-reliability-latency-plan.md](./e2e-reliability-latency-plan.md) | End-to-end performance, reliability, privacy, and model upgrade plan |
| [quality-plan.md](./quality-plan.md) | Dashboard out of the TypeScript string, a ship-gating end-to-end test, and measuring what the live meeting asks of your attention |

## Contributing

Run `/documenter` after development sessions to keep docs current.
