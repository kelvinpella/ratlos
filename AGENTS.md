## Agent skills

### Issue tracker

Issues and specs live as GitHub issues (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.

## Runtime and review boundaries

- After testing or debugging, stop every process, service, watcher, or tunnel started for the task and verify it has exited and released its ports. Track the exact processes you start; distinguish them from pre-existing or user-owned processes, and never stop those as cleanup.
- Leave code changes uncommitted and pull requests unmerged for user review. Commit or merge only after the user explicitly instructs you to do so.
