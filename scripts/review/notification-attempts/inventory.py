"""Read-only Git inventory; writes review artifacts only. Never stages or commits."""
import csv
import hashlib
import json
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'docs/reports/artifacts/2026-12-07-phase2-migration-review'
KNOWN = json.loads((ROOT / 'docs/reports/artifacts/2026-12-07-phase2-final/changed-files.json').read_text())

def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args])

parts = git('status', '--porcelain=v1', '--untracked-files=all', '-z').split(b'\0')
rows = []
i = 0
while i < len(parts):
    item = parts[i]
    i += 1
    if not item:
        continue
    state, path = item[:2].decode(), item[3:].decode()
    old = None
    if 'R' in state or 'C' in state:
        old = parts[i].decode()
        i += 1
    if path in KNOWN:
        group = 'Phase 2-related mixed source: whole-file staging unsafe'
    elif 'phase2-migration-review' in path or path.startswith('scripts/review/notification-attempts/') or path == 'docs/reports/2026-12-07-notification-migration-independent-review.md':
        group = 'Current review preparation only'
    elif path.startswith(('docs/', 'scripts/')):
        group = 'Pre-existing report/tool baseline or unattributed; review individually'
    else:
        group = 'Pre-existing/mixed/unattributed application baseline; not authorized for staging'
    row = dict(path=path, index_status=state[0], worktree_status=state[1], classification=group)
    if old:
        row['original_path'] = old
    # Do not hash generated inventory files into themselves; other artifacts remain content-pinned.
    target = ROOT / path
    if target.is_file() and target.parent != OUT:
        row['sha256'] = hashlib.sha256(target.read_bytes()).hexdigest()
    rows.append(row)
summary = dict(entries=len(rows), git_states=dict(Counter(r['index_status'] + r['worktree_status'] for r in rows)),
               classifications=dict(Counter(r['classification'] for r in rows)),
               staged_entries=sum(r['index_status'] not in [' ', '?'] for r in rows), phase2_source_paths=list(KNOWN))
(OUT / 'application-change-inventory.json').write_text(json.dumps(dict(head=git('rev-parse', 'HEAD').decode().strip(), entries=rows,
    note='Path attribution is not hunk attribution. Missing complete pre-Phase2 baseline prevents safe whole-file ownership claims.'), indent=2) + '\n')
with (OUT / 'application-change-inventory.csv').open('w') as f:
    w = csv.DictWriter(f, fieldnames=['path', 'index_status', 'worktree_status', 'classification', 'original_path', 'sha256'])
    w.writeheader()
    w.writerows(rows)
(OUT / 'git-status-current.txt').write_bytes(git('status', '--porcelain=v1', '--untracked-files=all'))
(OUT / 'inventory-summary.json').write_text(json.dumps(summary, indent=2) + '\n')
print(json.dumps({k: v for k, v in summary.items() if k != 'phase2_source_paths'}, indent=2))
