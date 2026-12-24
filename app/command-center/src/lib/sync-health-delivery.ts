import {isActiveSyncComponent} from './sync-scope';
// A provider acceptance without a durable acknowledgement remains a failed delivery.
//
// One Sentry event per incident: Sentry already groups an incident's events into one
// issue (fingerprint = component), and the alert rules fire on first-seen/regression,
// so repeats of an incident that Sentry already holds add nothing but quota use. They
// are acknowledged in the outbox without a send ("coalesced"). An incident with no id
// is always sent.
//
// A 429 from Sentry (org quota or rate limit) stops the batch: every later send in the
// same run would be refused too. Before this, a refused batch stayed pending, the relay
// retried the same 20 rows every minute, and the relay's own failure added a new
// outbox row each minute, so Sentry refused ~30,000 events a day and the org quota
// stayed exhausted for every project (2026-12-10 onward).
type SendOutcome=boolean|'ok'|'rate_limited'|'failed';
const outcome=(r:SendOutcome)=>r===true?'ok':r===false?'failed':r;
export async function deliverSyncHealth(events:any[],client:any,send:(e:any)=>Promise<SendOutcome>,now=Date.now(),maxSends=20){
 let delivered=0,sends=0,failed=0,coalesced=0,rateLimited=false;
 const active=events.filter(e=>isActiveSyncComponent(e.component_key));
 const reported=await reportedIncidents(client,active);
 if(reported===null)failed++;
 const coalesceIds:string[]=[];
 for(const e of active){
  const incident=e.incident_id??null;
  if(incident!==null&&reported?.has(incident)){coalesceIds.push(e.event_id);continue;}
  if(Date.now()-now>40000){failed++;break;}
  if(sends>=maxSends)continue;
  sends++;
  const r=outcome(await send(e));
  if(r==='rate_limited'){rateLimited=true;break;}
  if(r!=='ok'){failed++;continue;}
  const {error}=await client.from('integration_sync_events').update({delivered_at:new Date().toISOString()}).eq('event_id',e.event_id);
  if(error)failed++;else{delivered++;if(incident!==null)reported?.add(incident);}
 }
 // Chunked so the filter stays well inside PostgREST's URL length limit.
 for(let i=0;i<coalesceIds.length;i+=100){
  const chunk=coalesceIds.slice(i,i+100);
  const {error}=await client.from('integration_sync_events').update({delivered_at:new Date().toISOString()}).in('event_id',chunk);
  if(error){failed++;break;}
  coalesced+=chunk.length;
 }
 const {data,error}=await client.rpc('sync_health_delivery_status');
 if(error)return {delivered,coalesced,failed:failed+1,rateLimited,pending:null,oldestPendingAt:null,healthy:false};
 const age=data?.oldestPendingAt?Date.now()-Date.parse(data.oldestPendingAt):0;
 return {delivered,coalesced,failed,rateLimited,pending:data?.pending??0,oldestPendingAt:data?.oldestPendingAt??null,healthy:failed===0&&!rateLimited&&Number.isFinite(age)&&age<600000};
}
// Incidents in this batch that already have a delivered event. null = lookup failed,
// in which case nothing is coalesced and every event is sent as before.
async function reportedIncidents(client:any,events:any[]):Promise<Set<string>|null>{
 const ids=[...new Set(events.map(e=>e.incident_id).filter((x:any)=>typeof x==='string'&&x))];
 if(!ids.length)return new Set();
 const out=new Set<string>();
 for(let i=0;i<ids.length;i+=100){
  const {data,error}=await client.from('integration_sync_events').select('incident_id').in('incident_id',ids.slice(i,i+100)).not('delivered_at','is',null);
  if(error)return null;
  for(const r of data??[])out.add(r.incident_id);
 }
 return out;
}
