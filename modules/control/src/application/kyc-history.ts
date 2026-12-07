/** Mask structured identifiers in notes; do not mutate historic evidence. */
export function redactNote(value:string){return value.replace(/[A-Z]{5}[0-9]{4}[A-Z]/gi,'[PAN REDACTED]').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[EMAIL REDACTED]').replace(/\b(?:[0-9][ -]?){9,19}[0-9]\b/g,'[NUMBER REDACTED]').replace(/[0-9]{6,}/g,'[NUMBER REDACTED]');}
export function safeHistory(value:unknown):unknown{
 if(value instanceof Date)return value.toISOString();
 if(Array.isArray(value))return value.map(safeHistory);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,['reason','note','notes'].includes(key)&&typeof v==='string'?redactNote(v):safeHistory(v)]));
 return value;
}
