import {assertEquals} from 'jsr:@std/assert';
import {impactWriteAction,writeImpactReport} from './impact.ts';

const queued={recon_marker_report_id:6410748693,has_pdf:false,report_url:null};
const finished={recon_marker_report_id:6410748693,has_pdf:true,report_url:null};

Deno.test('a new report id is inserted',()=>{assertEquals(impactWriteAction(null,queued),'insert');});
Deno.test('the finished report replaces the queued notification',()=>{assertEquals(impactWriteAction(queued,finished),'update');});
Deno.test('a late queued notification never overwrites a finished report',()=>{assertEquals(impactWriteAction(finished,queued),'skip');});
Deno.test('a report URL alone counts as finished',()=>{assertEquals(impactWriteAction(queued,{...queued,report_url:'https://x'}),'update');});

// Fake PostgREST client: records calls, and fails any upsert the way the
// partial unique index does in production, so a regression to upsert is caught.
function fake(existing:unknown){
 const calls:string[]=[];
 const chain=(op:string)=>({throwOnError:async()=>{calls.push(op);}});
 return {calls,from:()=>({
  select:()=>({eq:()=>({limit:()=>({maybeSingle:async()=>({data:existing,error:null})})})}),
  insert:()=>chain('insert'),
  update:()=>({eq:()=>chain('update')}),
  upsert:()=>({throwOnError:async()=>{throw new Error('no unique or exclusion constraint matching the ON CONFLICT specification');}}),
 })};
}
Deno.test('writes a queued notification without ON CONFLICT',async()=>{
 const sb=fake(null);assertEquals(await writeImpactReport(sb,queued),'insert');assertEquals(sb.calls,['insert']);
});
Deno.test('updates the queued row when the finished report arrives',async()=>{
 const sb=fake(queued);assertEquals(await writeImpactReport(sb,finished),'update');assertEquals(sb.calls,['update']);
});
