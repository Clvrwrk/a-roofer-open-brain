import {isActiveSyncComponent} from './sync-scope';
// A provider acceptance without a durable acknowledgement remains a failed delivery.
export async function deliverSyncHealth(events:any[],client:any,send:(e:any)=>Promise<boolean>,now=Date.now()){
 let delivered=0,failed=0;
 const active=events.filter(e=>isActiveSyncComponent(e.component_key));
 // Keep the existing fetch limit and oldest-first batches. Bound simultaneous sends.
 for(let i=0;i<active.length;i+=4){
  if(Date.now()-now>40000){failed++;break;}
  const results=await Promise.all(active.slice(i,i+4).map(async e=>{
   if(!await send(e))return false;
   const {error}=await client.from('integration_sync_events').update({delivered_at:new Date().toISOString()}).eq('event_id',e.event_id);
   return !error;
  }));
  for(const ok of results)if(ok)delivered++;else failed++;
 }
 const {data,error}=await client.rpc('sync_health_delivery_status');
 if(error)return {delivered,failed:failed+1,pending:null,oldestPendingAt:null,healthy:false};
 const age=data?.oldestPendingAt?Date.now()-Date.parse(data.oldestPendingAt):0;
 return {delivered,failed,pending:data?.pending??0,oldestPendingAt:data?.oldestPendingAt??null,healthy:failed===0&&Number.isFinite(age)&&age<600000};
}
