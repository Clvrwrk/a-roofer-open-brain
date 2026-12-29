import {it,expect,vi} from 'vitest';
import {deliverSyncHealth} from './sync-health-delivery';
const events=[{event_id:'fixture'}];
// Minimal PostgREST double: records acknowledgements, answers the "already reported
// incidents" lookup from `reported`.
const mock=(ackError:any=null,pending:any={pending:0,oldestPendingAt:null},reported:string[]=[],lookupError:any=null)=>{
 const acked:string[]=[];
 const client={
  acked,
  from:()=>({
   update:()=>({
    eq:async(_c:string,id:string)=>{if(!ackError)acked.push(id);return {error:ackError};},
    in:async(_c:string,ids:string[])=>{if(!ackError)acked.push(...ids);return {error:ackError};},
   }),
   select:()=>({in:(_c:string,ids:string[])=>({not:async()=>lookupError?{data:null,error:lookupError}:{data:reported.filter(r=>ids.includes(r)).map(incident_id=>({incident_id})),error:null}})}),
  }),
  rpc:async()=>({data:pending,error:null}),
 };
 return client;
};
it('fails the relay when Sentry rejects delivery',async()=>{expect((await deliverSyncHealth(events,mock(),async()=>false)).healthy).toBe(false);});
it('fails when provider accepted but durable acknowledgement failed',async()=>{expect((await deliverSyncHealth(events,mock({message:'db'}),async()=>true)).healthy).toBe(false);});
it('fails an aged queue even if the current batch delivered',async()=>{expect((await deliverSyncHealth(events,mock(null,{pending:1,oldestPendingAt:new Date(Date.now()-700000).toISOString()}),async()=>true)).healthy).toBe(false);});
it('accepts provider plus acknowledgement and a drained queue',async()=>{expect((await deliverSyncHealth(events,mock(),async()=>true)).healthy).toBe(true);});

it('never sends retired event history',async()=>{
 const send=vi.fn().mockResolvedValue(true);
 expect((await deliverSyncHealth([{event_id:'old',component_key:'runtime:systemd.openbrain-maya-gate'}],mock(),send)).healthy).toBe(true);
 expect(send).not.toHaveBeenCalled();
});

it('sends one event per incident and acknowledges the repeats without sending',async()=>{
 const client=mock();
 const send=vi.fn().mockResolvedValue('ok');
 const batch=[{event_id:'a1',incident_id:'A'},{event_id:'a2',incident_id:'A'},{event_id:'b1',incident_id:'B'},{event_id:'a3',incident_id:'A'}];
 const r=await deliverSyncHealth(batch,client,send);
 expect(send.mock.calls.map(c=>c[0].event_id)).toEqual(['a1','b1']);
 expect(r).toMatchObject({delivered:2,coalesced:2,failed:0,healthy:true});
 expect(client.acked.sort()).toEqual(['a1','a2','a3','b1']);
});

it('does not resend an incident Sentry already holds from an earlier run',async()=>{
 const client=mock(null,undefined,['A']);
 const send=vi.fn().mockResolvedValue('ok');
 const r=await deliverSyncHealth([{event_id:'a9',incident_id:'A'}],client,send);
 expect(send).not.toHaveBeenCalled();
 expect(r).toMatchObject({delivered:0,coalesced:1,healthy:true});
 expect(client.acked).toEqual(['a9']);
});

it('stops the batch at the first 429 and leaves the rest pending',async()=>{
 const client=mock();
 const send=vi.fn().mockResolvedValue('rate_limited');
 const r=await deliverSyncHealth([{event_id:'a1',incident_id:'A'},{event_id:'b1',incident_id:'B'},{event_id:'c1',incident_id:'C'}],client,send);
 expect(send).toHaveBeenCalledTimes(1);
 expect(r).toMatchObject({rateLimited:true,delivered:0,healthy:false});
 expect(client.acked).toEqual([]);
});

it('caps Sentry sends per run while still acknowledging repeats',async()=>{
 const client=mock(null,undefined,['R']);
 const send=vi.fn().mockResolvedValue('ok');
 const batch=[...Array.from({length:30},(_,i)=>({event_id:`n${i}`,incident_id:`N${i}`})),{event_id:'r1',incident_id:'R'}];
 const r=await deliverSyncHealth(batch,client,send);
 expect(send).toHaveBeenCalledTimes(20);
 expect(r).toMatchObject({delivered:20,coalesced:1});
 expect(client.acked).toContain('r1');
 expect(client.acked).not.toContain('n25');
});

it('sends every event when the incident lookup fails, and reports the failure',async()=>{
 const client=mock(null,undefined,[],{message:'db'});
 const send=vi.fn().mockResolvedValue('ok');
 const r=await deliverSyncHealth([{event_id:'a1',incident_id:'A'}],client,send);
 expect(send).toHaveBeenCalledTimes(1);
 expect(r.healthy).toBe(false);
});

it('always sends events that carry no incident id',async()=>{
 const send=vi.fn().mockResolvedValue('ok');
 await deliverSyncHealth([{event_id:'x1'},{event_id:'x2'}],mock(),send);
 expect(send).toHaveBeenCalledTimes(2);
});
