import {sql,hash,canonical,id,Problem,notFound,type Database,type RequestContext} from '@zoiko/shared-kernel';
type Row=Record<string,unknown>;
export function recoveryReviewer(ctx:RequestContext){if(ctx.actor.credential!=='oidc'||!['payops_approver','finance_approver'].includes(ctx.actor.role))throw new Problem(403,'recovery_review_forbidden','A human payment or finance approver is required');}
export async function recoveryState(tx:Database,ctx:RequestContext,operation:string){
 const op=(await tx.execute(sql`SELECT id FROM execution.operations WHERE id=${operation}`)).rows[0];if(!op)throw notFound();
 return {operation_id:operation,decisions:(await tx.execute(sql`SELECT id,action,proposal_id,proof_id,actor,reason,created_at FROM execution.recovery_resolutions WHERE operation_id=${operation} ORDER BY created_at,id`)).rows,resolved:Boolean((await tx.execute(sql`SELECT execution.recovery_resolved(${ctx.actor.tenantId},${operation}) AS resolved`)).rows[0]?.resolved),environment:'sandbox',provider:'SIM',livemode:false};
}
export async function recoveryDecision(tx:Database,ctx:RequestContext,operation:string,input:{action:string;proposal_id?:string;reason:string}){
 const op=(await tx.execute(sql`SELECT o.id,o.intent_id,o.requested_by,o.kind,o.amount_minor::text,o.currency,o.outcome,o.conflicted,o.recovery_escalated,p.status,p.under_review,p.amount_captured_minor::text,p.amount_refunded_minor::text,a.provider_attempt_ref FROM execution.operations o JOIN execution.payment_intents p ON p.id=o.intent_id AND p.tenant_id=o.tenant_id JOIN execution.provider_attempts a ON a.operation_id=o.id AND a.tenant_id=o.tenant_id WHERE o.id=${operation} FOR UPDATE OF p,o`)).rows[0];if(!op)throw notFound();
 if(op.requested_by===ctx.actor.sub)throw new Problem(403,'independent_recovery_required','The payment maker cannot propose or approve its recovery resolution');
 const proposals=(await tx.execute(sql`SELECT * FROM execution.recovery_resolutions WHERE id=${input.proposal_id??''} AND operation_id=${operation} AND action='PROPOSED'`)).rows;
 let proposal:Row|undefined,proof:string;
 if(input.action==='approve'){
  proposal=proposals[0];if(!proposal)throw new Problem(409,'recovery_proposal_missing','Choose a current recovery proposal');
  if(proposal.actor===ctx.actor.sub)throw new Problem(403,'independent_recovery_required','A different approver must review this proposal');proof=String(proposal.proof_id);
 }else{
  proof=String((await tx.execute(sql`SELECT e.id FROM execution.provider_evidence e WHERE e.operation_id=${operation} AND execution.recovery_evidence_valid(${ctx.actor.tenantId},${operation},e.id) ORDER BY e.received_at DESC,e.id DESC LIMIT 1`)).rows[0]?.id??'');
 }
 if(!proof||!(await tx.execute(sql`SELECT execution.recovery_evidence_valid(${ctx.actor.tenantId},${operation},${proof}) AS valid`)).rows[0]?.valid)throw new Problem(409,'recovery_confirmation_required','Recovery needs matching successful sandbox inquiry or verified callback evidence and no review/conflict hold');
 // Totals can change legitimately after a partial refund. A proposal must be reviewed again then.
 const basis=hash(canonical({...op,proof_id:proof,environment:'sandbox',provider:'SIM'}));
 if(proposal&&proposal.basis_hash!==basis)throw new Problem(409,'recovery_basis_changed','Payment facts changed; request a new independent recovery review');
 const old=(await tx.execute(sql`SELECT id,action,proposal_id,proof_id FROM execution.recovery_resolutions WHERE operation_id=${operation} AND action='APPROVED'`)).rows[0];
 if(old)return {receipt:old,intent_id:String(op.intent_id),created:false};
 const decision={id:id('rrv'),action:input.action==='propose'?'PROPOSED':'APPROVED',proposal_id:proposal?.id??null,proof_id:proof};
 await tx.execute(sql`INSERT INTO execution.recovery_resolutions(id,tenant_id,operation_id,action,proposal_id,proof_id,basis_hash,actor,reason,trace_id) VALUES(${decision.id},${ctx.actor.tenantId},${operation},${decision.action},${decision.proposal_id as string|null},${proof},${basis},${ctx.actor.sub},${input.reason},${ctx.traceId})`);
 return {receipt:decision,intent_id:String(op.intent_id),created:true};
}
