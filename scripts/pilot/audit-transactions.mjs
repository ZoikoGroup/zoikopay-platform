import {spawnSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
const sql=`
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH totals AS (
 SELECT i.id,i.tenant_id,i.status,i.amount_minor,i.amount_captured_minor,i.amount_refunded_minor,i.under_review,i.created_at,
 COALESCE(sum(o.amount_minor) FILTER(WHERE o.kind='CHARGE' AND o.outcome='SUCCEEDED'),0) AS proven_captured,
 COALESCE(sum(o.amount_minor) FILTER(WHERE o.kind='REFUND' AND o.outcome='SUCCEEDED'),0) AS proven_refunded,
 COALESCE(sum(o.amount_minor) FILTER(WHERE o.kind='REFUND' AND o.outcome IN ('PENDING','UNKNOWN')),0) AS reserved_refund
 FROM execution.payment_intents i LEFT JOIN execution.operations o ON o.intent_id=i.id AND o.tenant_id=i.tenant_id GROUP BY i.id
), settlement AS (
 SELECT i.id,CASE WHEN i.status<>'SUCCEEDED' THEN 'NOT_CAPTURED'
 WHEN EXISTS(SELECT 1 FROM execution.operations o JOIN execution.provider_attempts a ON a.operation_id=o.id AND a.tenant_id=o.tenant_id LEFT JOIN finance.matches m ON m.tenant_id=o.tenant_id AND m.level='PSP' AND m.left_ref=a.provider_attempt_ref WHERE o.intent_id=i.id AND o.tenant_id=i.tenant_id AND o.outcome='SUCCEEDED' AND NOT o.conflicted AND m.id IS NULL) THEN 'UNSETTLED'
 WHEN EXISTS(SELECT 1 FROM execution.operations o JOIN execution.provider_attempts a ON a.operation_id=o.id AND a.tenant_id=o.tenant_id JOIN finance.matches m ON m.tenant_id=o.tenant_id AND m.level='PSP' AND m.left_ref=a.provider_attempt_ref JOIN finance.settlement_lines s ON s.id=m.right_ref AND s.tenant_id=o.tenant_id LEFT JOIN finance.matches b ON b.tenant_id=o.tenant_id AND b.level='BANK' AND b.left_ref=s.payout_batch_id WHERE o.intent_id=i.id AND o.tenant_id=i.tenant_id AND o.outcome='SUCCEEDED' AND NOT o.conflicted AND b.id IS NULL) THEN 'PSP_SETTLED'
 ELSE 'BANK_RECEIVED' END AS settlement_status FROM totals i
), checks AS (
 SELECT 'duplicate_charge_operations' AS name,count(*)::int AS failures FROM (SELECT tenant_id,intent_id FROM execution.operations WHERE kind='CHARGE' GROUP BY tenant_id,intent_id HAVING count(*)>1) q
 UNION ALL SELECT 'invalid_refund_totals',count(*)::int FROM totals WHERE amount_refunded_minor+reserved_refund>amount_captured_minor
 UNION ALL SELECT 'payment_totals_disagree_with_operations',count(*)::int FROM totals WHERE amount_captured_minor<>proven_captured OR amount_refunded_minor<>proven_refunded
 UNION ALL SELECT 'final_operations_without_matching_evidence',count(*)::int FROM execution.operations o WHERE outcome IN ('SUCCEEDED','FAILED') AND NOT EXISTS(SELECT 1 FROM execution.provider_evidence e WHERE e.tenant_id=o.tenant_id AND e.operation_id=o.id AND e.signature_valid AND e.payload_raw->>'outcome'=o.outcome AND e.payload_raw->>'amount_minor'=o.amount_minor::text AND e.payload_raw->>'currency'=o.currency)
 UNION ALL SELECT 'provider_outcome_mismatch',count(*)::int FROM execution.operations o LEFT JOIN execution.provider_attempts a ON a.operation_id=o.id AND a.tenant_id=o.tenant_id LEFT JOIN simulator.effects s ON s.attempt_ref=a.provider_attempt_ref AND s.tenant_id=o.tenant_id WHERE o.outcome IN ('SUCCEEDED','FAILED') AND (s.attempt_ref IS NULL OR s.outcome<>o.outcome OR s.amount_minor<>o.amount_minor OR s.currency<>o.currency)
 UNION ALL SELECT 'unbalanced_or_incomplete_journals',count(*)::int FROM (SELECT j.id FROM finance.journals j LEFT JOIN finance.journal_entries e ON e.journal_id=j.id AND e.tenant_id=j.tenant_id GROUP BY j.id HAVING count(e.id)<2 OR COALESCE(sum(CASE e.direction WHEN 'DEBIT' THEN e.amount_minor ELSE -e.amount_minor END),0)<>0) q
 UNION ALL SELECT 'successful_operations_without_journals',count(*)::int FROM execution.operations o WHERE o.outcome='SUCCEEDED' AND NOT EXISTS(SELECT 1 FROM finance.journals j WHERE j.tenant_id=o.tenant_id AND j.effect_key=o.effect_key)
 UNION ALL SELECT 'journals_without_proven_operations',count(*)::int FROM finance.journals j LEFT JOIN execution.operations o ON o.tenant_id=j.tenant_id AND o.effect_key=j.effect_key WHERE j.effect_key ~ '^(capture:|refund:)' AND (o.id IS NULL OR o.outcome<>'SUCCEEDED')
 UNION ALL SELECT 'duplicate_journal_effects',count(*)::int FROM (SELECT tenant_id,effect_key FROM finance.journals GROUP BY tenant_id,effect_key HAVING count(*)>1) q
 UNION ALL SELECT 'invalid_export_approval',count(*)::int FROM finance.corex_batches WHERE status IN ('APPROVED','ACKNOWLEDGED') AND (approved_by IS NULL OR approved_by=created_by)
 UNION ALL SELECT 'export_acknowledgement_mismatch',count(*)::int FROM finance.corex_batches b LEFT JOIN corex_stub.batches s ON s.id=b.id AND s.tenant_id=b.tenant_id WHERE b.status='ACKNOWLEDGED' AND (s.id IS NULL OR s.ack_ref<>b.ack_ref)
 UNION ALL SELECT 'cross_tenant_operation_links',count(*)::int FROM execution.operations o JOIN execution.payment_intents i ON i.id=o.intent_id WHERE o.tenant_id<>i.tenant_id
 UNION ALL SELECT 'invalid_secret_key_hashes',count(*)::int FROM control.api_keys WHERE key_hash !~ '^[a-f0-9]{64}$'
)
SELECT jsonb_build_object(
 'checked_at',now(),'mode','sandbox','checks',(SELECT jsonb_object_agg(name,failures) FROM checks),
 'summary',jsonb_build_object(
 'stored_payment_intents',(SELECT count(*) FROM totals),'read_only_fixtures',(SELECT count(*) FROM totals WHERE id IN ('pi_demo_stage1','pi_negative_stage1')),
 'succeeded_payments',(SELECT count(*) FROM totals WHERE status='SUCCEEDED'),'failed_payments',(SELECT count(*) FROM totals WHERE status='FAILED'),
 'pending_or_authentication_payments',(SELECT count(*) FROM totals WHERE status IN ('PROCESSING','REQUIRES_CUSTOMER_ACTION')),
 'under_review_payments',(SELECT count(*) FROM totals WHERE under_review),
 'bank_received_payments',(SELECT count(*) FROM settlement WHERE settlement_status='BANK_RECEIVED'),'unsettled_payments',(SELECT count(*) FROM settlement WHERE settlement_status IN ('UNSETTLED','PSP_SETTLED')),
 'succeeded_refunds',(SELECT count(*) FROM execution.operations WHERE kind='REFUND' AND outcome='SUCCEEDED'),
 'captured_minor',(SELECT COALESCE(sum(amount_captured_minor),0)::text FROM totals),'refunded_minor',(SELECT COALESCE(sum(amount_refunded_minor),0)::text FROM totals),
 'journals',(SELECT count(*) FROM finance.journals),'acknowledged_exports',(SELECT count(*) FROM finance.corex_batches WHERE status='ACKNOWLEDGED'),
 'active_key_records',(SELECT count(*) FROM control.api_keys WHERE revoked_at IS NULL)),
 'queues',jsonb_build_object('unpublished_control_events',(SELECT count(*) FROM control.outbox WHERE published_at IS NULL),'unpublished_payment_events',(SELECT count(*) FROM execution.outbox WHERE published_at IS NULL),'unprocessed_provider_events',(SELECT count(*) FROM execution.webhook_inbox WHERE signature_valid AND processed_at IS NULL),'failed_merchant_deliveries',(SELECT count(*) FROM control.webhook_deliveries WHERE status='FAILED'),'open_review_cases',(SELECT count(*) FROM governance.cases WHERE status<>'RESOLVED'),'open_reconciliation_exceptions',(SELECT count(*) FROM finance.recon_exceptions WHERE status<>'RESOLVED')),
 'transactions',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'tenant_id',tenant_id,'status',status,'amount_minor',amount_minor::text,'captured_minor',amount_captured_minor::text,'refunded_minor',amount_refunded_minor::text,'reserved_refund_minor',reserved_refund::text,'under_review',under_review,'settlement_status',(SELECT settlement_status FROM settlement s WHERE s.id=totals.id),'created_at',created_at) ORDER BY created_at,id),'[]'::jsonb) FROM totals)
)::text;
COMMIT;
`;
function snapshot(){
 const result=spawnSync('docker',['compose','-f','infra/pilot/compose.yaml','exec','-T','postgres','psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','pilot_admin','-d','zoikopay_pilot'],{input:sql,encoding:'utf8',maxBuffer:20*1024*1024});
 if(result.status!==0)throw new Error('Unable to read the local sandbox audit snapshot; check sandbox services');
 return JSON.parse(result.stdout.trim());
}
let report;
for(let attempt=0;attempt<20;attempt++){
 report=snapshot();if(!report.queues.unpublished_payment_events&&!report.queues.unpublished_control_events&&!report.queues.unprocessed_provider_events)break;
 await new Promise(resolve=>setTimeout(resolve,250));
}
report.passed=Object.values(report.checks).every(count=>count===0);
await mkdir('.sandbox',{recursive:true,mode:0o700});await writeFile('.sandbox/transaction-audit.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});
console.info(JSON.stringify({passed:report.passed,summary:report.summary,checks:report.checks,queues:report.queues},null,2));
console.info('Complete per-transaction snapshot: .sandbox/transaction-audit.json');
if(!report.passed)process.exitCode=1;
