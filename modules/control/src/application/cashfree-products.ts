import type {VerificationRequest} from './verification-sandbox.js';
export interface CaptureImage {mime:string;bytes:Buffer}
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.trim().toUpperCase()===b.trim().toUpperCase();
const obj=(v:unknown)=>v!==null&&typeof v==='object'?v as Record<string,unknown>:{};
export function cashfreeProduct(r:VerificationRequest):{route:string;body:BodyInit;json:boolean}|undefined{
 const f=r.fields;let route:string,payload:Record<string,string>;
 if(r.kind==='PAN'){route='/pan';payload={pan:f.pan??'',name:f.name??''};}
 else if(r.kind==='GST'){route='/gstin';payload={GSTIN:f.gstin??'',business_name:f.name??''};}
 else if(r.kind==='BANK'){route='/bank-account/sync';payload={bank_account:f.account??'',ifsc:f.ifsc??'',name:f.name??''};}
 else if(r.kind==='BUSINESS'){route=f.registration_type==='UDYAM'?'/udyam':'/cin';payload={verification_id:r.requestId,...(route==='/cin'?{cin:f.cin??''}:{udyam:f.udyam??''})};}
 else if(r.kind==='IDENTITY'){
  if(f.identity_type==='VOTER_ID'){route='/voter-id';payload={verification_id:r.requestId,epic_number:f.reference??'',name:f.name??''};}
  else if(f.identity_type==='DRIVING_LICENSE'){route='/driving-license';payload={verification_id:r.requestId,dl_number:f.reference??'',dob:f.dob??''};}
  else if(f.identity_type==='PASSPORT'){route='/passport';payload={verification_id:r.requestId,file_number:f.file_number??'',dob:f.dob??'',name:f.name??''};}
  else return;
 }else if(r.kind==='LIVENESS'||r.kind==='FACE_MATCH'){
  const first=r.capture,second=r.comparison;
  if(!first||!['image/png','image/jpeg'].includes(first.mime)||first.bytes.length>2097152||!first.bytes.length||r.kind==='FACE_MATCH'&&(!second||!['image/png','image/jpeg'].includes(second.mime)||!second.bytes.length||second.bytes.length>2097152))return;
  const form=new FormData();form.append('verification_id',r.requestId);
  const blob=(c:CaptureImage)=>new Blob([new Uint8Array(c.bytes)],{type:c.mime});
  if(r.kind==='LIVENESS')form.append('image',blob(first),'capture.'+(first.mime==='image/png'?'png':'jpg'));
  else{form.append('first_image',blob(first),'selfie.jpg');form.append('second_image',blob(second!),'identity.jpg');form.append('threshold','0.85');}
  return {route:r.kind==='LIVENESS'?'/face-liveness':'/face-match',body:form,json:false};
 }else return;
 if(Object.values(payload).some(v=>!v.trim()||v.length>200))return;
 return {route,body:JSON.stringify(payload),json:true};
}
export function mapCashfreeProduct(r:VerificationRequest,d:Record<string,unknown>){
 const f=r.fields;let match=false,noMatch=false;
 if(r.kind==='PAN'){match=d.valid===true&&d.pan_status==='VALID'&&same(d.pan,f.pan)&&same(d.registered_name,f.name)&&d.name_match_result==='DIRECT_MATCH'&&(!f.expected_type||d.type===f.expected_type);noMatch=d.valid===false&&same(d.pan,f.pan);}
 if(r.kind==='GST'){match=d.valid===true&&d.gst_in_status==='Active'&&same(d.GSTIN,f.gstin)&&same(d.legal_name_of_business,f.name);noMatch=d.valid===false&&same(d.GSTIN,f.gstin);}
 if(r.kind==='BUSINESS'){
  if(f.registration_type==='UDYAM'){match=d.status==='SUCCESS'&&d.verification_id===r.requestId&&same(d.udyam_number,f.udyam)&&same(d.enterprise_name,f.name);noMatch=['UDYAM_NOT_FOUND','UDYAM_IS_CANCELLED'].includes(String(d.status))&&d.verification_id===r.requestId;}
  else{match=d.status==='VALID'&&d.cin_status==='ACTIVE'&&same(d.cin,f.cin)&&d.verification_id===r.requestId&&same(d.company_name,f.name);noMatch=d.status==='INVALID'&&d.verification_id===r.requestId;}
 }
 if(r.kind==='BANK'){match=d.account_status==='VALID'&&d.account_status_code==='ACCOUNT_IS_VALID'&&d.name_match_result==='DIRECT_MATCH'&&same(d.name_at_bank,f.name);noMatch=d.account_status==='INVALID';}
 if(r.kind==='IDENTITY'){
  const bound=d.verification_id===r.requestId;
  if(f.identity_type==='VOTER_ID')match=bound&&d.status==='VALID'&&same(d.epic_number,f.reference)&&same(d.name,f.name);
  if(f.identity_type==='DRIVING_LICENSE')match=bound&&d.status==='VALID'&&same(d.dl_number,f.reference)&&d.dob===f.dob&&same(obj(d.details_of_driving_licence).name,f.name);
  if(f.identity_type==='PASSPORT')match=bound&&d.status==='VALID'&&same(d.file_number,f.file_number)&&d.dob===f.dob&&same(d.name,f.name);
  noMatch=bound&&d.status==='INVALID';
 }
 if(r.kind==='LIVENESS'){match=d.verification_id===r.requestId&&d.status==='SUCCESS'&&d.liveness===true&&typeof d.liveness_score==='number'&&d.liveness_score>=0.9&&d.liveness_score<=1;noMatch=d.verification_id===r.requestId&&['REAL_FACE_NOT_DETECTED','MULTIPLE_FACES_DETECTED','FACE_NOT_DETECTED'].includes(String(d.status));}
 if(r.kind==='FACE_MATCH'){match=d.verification_id===r.requestId&&d.status==='SUCCESS'&&d.face_match_result==='YES'&&typeof d.face_match_score==='number'&&d.face_match_score>=0.85&&d.face_match_score<=1;noMatch=d.verification_id===r.requestId&&d.status==='SUCCESS'&&d.face_match_result==='NO';}
 const reference=String(d.reference_id??d.ref_id??'');
 return {reference,providerOutcome:! /^[a-zA-Z0-9_-]{1,100}$/.test(reference)?'REVIEW':match?'MATCH':noMatch?'NO_MATCH':'REVIEW'} as {reference:string;providerOutcome:'MATCH'|'NO_MATCH'|'REVIEW'};
}
