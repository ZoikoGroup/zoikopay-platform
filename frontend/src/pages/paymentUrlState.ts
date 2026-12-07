const statuses=['REQUIRES_PAYMENT_METHOD','REQUIRES_CONFIRMATION','PROCESSING','REQUIRES_CUSTOMER_ACTION','SUCCEEDED','FAILED','CANCELED'];
export function paymentUrlState(search:string){
 const params=new URLSearchParams(search),filters={q:'',merchant:'',status:'',currency:'USD',from:'',to:'',unknown:'',attention:'',sort:'created_at',direction:'desc',limit:'25'};
 let error='';
 for(const key of Object.keys(filters) as (keyof typeof filters)[]){if(params.has(key))filters[key]=params.get(key)??'';if(params.getAll(key).length>1)error='Duplicate '+key+' filter';}
 const date=(value:string)=>!value||/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number(value.slice(0,4))>=1&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
 if(filters.q.length>200||filters.merchant.length>200||filters.currency&&filters.currency!=='USD'||filters.status&&!statuses.includes(filters.status)||!['created_at','updated_at','amount_minor'].includes(filters.sort)||!['asc','desc'].includes(filters.direction)||! /^[1-9]\d{0,2}$/.test(filters.limit)||Number(filters.limit)<1||Number(filters.limit)>100||!date(filters.from)||!date(filters.to)||filters.from&&filters.to&&filters.from>filters.to)error='Invalid payment filters. Review the URL or reset filters.';
 for(const key of ['unknown','attention'] as const){if(!['','true','false'].includes(filters[key]))error='Invalid '+key+' filter';if(filters[key]==='false')filters[key]='';}
 const cursor=params.get('cursor')??'';if(cursor.length>1024||params.getAll('cursor').length>1)error='Invalid pagination cursor';
 return {filters,cursor,error};
}
