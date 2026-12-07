"""Read-only provenance and explicit candidate allowlist. Never stage, commit or reset."""
import csv
import hashlib
import json
import subprocess
from pathlib import Path
from collections import Counter
ROOT=Path(__file__).resolve().parents[4]
OUT=ROOT/'docs/reports/artifacts/2026-12-07-notification-r2'
PREFIX='docs/reports/artifacts/2026-12-07-notification-r2/'
SQL='docs/reports/proposals/0035_payment_notification_attempts_r2.sql'
REPORT='docs/reports/2026-12-07-notification-r2-review-package.md'
INTEGRATION='docs/reports/proposals/notification-r2-application-integration.md'
FLOW='docs/reports/2026-12-07-merchant-project-flow.md'
KNOWN=json.loads((ROOT/'docs/reports/artifacts/2026-12-07-phase2-final/changed-files.json').read_text())
def git(*args):return subprocess.check_output(['git','-C',str(ROOT),*args])
def exists(ref,path):return subprocess.run(['git','-C',str(ROOT),'cat-file','-e',ref+':'+path],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
original='aead8b6'
original_sha=git('rev-parse',original).decode().strip()
head=git('rev-parse','HEAD').decode().strip()
committed=git('diff','--name-only',original,'HEAD').decode().splitlines()
provenance={'last_committed_code_baseline':original_sha,'head':head,'committed_since_baseline':committed,
 'only_documentation_committed_since_baseline':all(p.startswith('docs/') for p in committed),
 'pilot_paths_in_baseline':git('ls-tree','-r','--name-only',original,'apps','modules','packages','db/pilot-migrations').decode().splitlines(),
 'reflog_read_only':git('reflog','-10','--date=iso').decode().splitlines(),
 'limitation':'Original COMMITTED baseline identified. Original untracked TypeScript implementation is not in that commit. Partial checkpoints are not a complete original baseline.'}
(OUT/'baseline-provenance.json').write_text(json.dumps(provenance,indent=2)+'\n')
parts=git('status','--porcelain=v1','--untracked-files=all','-z').split(b'\0');rows=[];i=0
start_lines=set((OUT/'git-status-start.txt').read_text().splitlines())
while i<len(parts):
 x=parts[i];i+=1
 if not x:continue
 state=x[:2].decode();path=x[3:].decode();old=None
 if 'R' in state or 'C' in state:old=parts[i].decode();i+=1
 new_review=path.startswith((PREFIX,'scripts/review/notification-attempts/r2/')) or path in [SQL,REPORT,INTEGRATION,FLOW]
 if new_review:group='R2 review-package preparation only; no production edits'
 elif path in KNOWN:group='Previously reported Phase2-related MIXED source; hunk attribution required'
 elif path.startswith(('docs/','scripts/')):group='Pre-existing report/tool baseline; excluded from this package'
 else:group='Pre-existing or unattributed application baseline; excluded'
 row={'path':path,'index_status':state[0],'worktree_status':state[1],'classification':group,'existed_at_turn_start':state+' '+path in start_lines}
 if old:row['original_path']=old
 p=ROOT/path
 if p.is_file() and not path.startswith(PREFIX):row['sha256']=sha(p)
 rows.append(row)
(OUT/'changed-file-inventory.json').write_text(json.dumps({'head':head,'entries':rows},indent=2)+'\n')
with (OUT/'changed-file-inventory.csv').open('w') as f:
 w=csv.DictWriter(f,fieldnames=['path','index_status','worktree_status','classification','existed_at_turn_start','original_path','sha256']);w.writeheader();w.writerows(rows)
(OUT/'git-status-final.txt').write_bytes(git('status','--porcelain=v1','--untracked-files=all'))
candidates=[]
for p in KNOWN:
 checkpoints=[str((base/p).relative_to(ROOT)) for base in [ROOT/'docs/reports/artifacts/2026-12-07-phase2/rollback-source',ROOT/'docs/reports/artifacts/2026-12-07-phase2-final/before'] if (base/p).is_file()]
 candidates.append({'path':p,'in_committed_baseline':exists(original,p),'available_partial_checkpoints':checkpoints,'whole_file_staging_allowed':False,'hunk_selection_status':'BLOCKED_PENDING_BASELINE_ATTRIBUTION','reason':'Prior Phase2 report path; whole file may include Phase1/Priority1/KYC/Disputes or earlier code.'})
future=[('modules/control/src/application/service.ts','queueEvent conflict comparison; delivery functions; tenant history DTO'),('apps/worker/src/main.ts','invoke recovery before delivery'),('apps/api/src/app.ts','business/technical history routes with backend permissions'),('backend/src/routes/engine.ts','exact BFF history path and permission rules'),('packages/contracts/openapi.yaml','history response and cursor contracts'),('packages/contracts/src/api.generated.ts','existing generator output only'),('packages/contracts/src/document.generated.ts','existing generator output only'),('frontend/src/pages/EngineWorkspace.tsx','existing webhook history panel'),('apps/api/test/sandbox.test.ts','actual lifecycle/role/integration regressions'),('backend/test/engine.test.ts','BFF allowlist/authorization regressions; confirm filename before editing')]
allowlist={'status':'PROPOSED_ALLOWLIST_ONLY; NO STAGING OR COMMITS AUTHORIZED','safe_whole_file_application_commit_allowlist':[],
 'phase2_hunk_candidate_allowlist':candidates,
 'future_notification_integration_candidates':[{'path':p,'intended_delta':why,'implemented':False,'whole_file_staging_allowed':False} for p,why in future],
 'current_review_package_only_allowlist':[r['path'] for r in rows if r['classification'].startswith('R2 review')],
 'explicit_exclusions':['All other current inventory entries','db/pilot-migrations/* until exact revision separately approved','KYC/KYB evidence, decisions, holds and provider modules','Dispute processing','Pre-existing baseline content in any mixed candidate file','.env, credentials, node_modules and generated build output'],
 'commit_rule':'After future separate authorization only: reconstruct each intended hunk against a trusted snapshot, review cached diff, reject any path outside reviewed exact list. Never git add ., directory staging, reset or clean.'}
(OUT/'phase2-commit-allowlist.json').write_text(json.dumps(allowlist,indent=2)+'\n')
summary={'entries':len(rows),'states':dict(Counter(r['index_status']+r['worktree_status'] for r in rows)), 'categories':dict(Counter(r['classification'] for r in rows)), 'staged_entries':sum(r['index_status'] not in [' ','?'] for r in rows),'phase2_candidate_paths':len(candidates),'safe_whole_file_application_paths':0}
(OUT/'inventory-summary.json').write_text(json.dumps(summary,indent=2)+'\n');print(json.dumps(summary,indent=2))
