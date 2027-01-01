import {planLayer2,verifyLayer2,readProfile} from './profiles.mjs';
import {verifySchema,layer3Tables} from './catalog.mjs';
import {buildKnowledgePlan} from './knowledge-data.mjs';
export async function planLayer3(){return buildKnowledgePlan(await planLayer2());}
function conflict(report,label,message){const detail=`${label}: ${message}`;report.conflicts.push(detail);const error=new Error('Layer 3 seed conflict: '+detail);error.report=report;throw error;}
async function ensure(client,name,key,values,report,mode){
 if(!layer3Tables.includes(name))throw new Error('Unknown Layer 3 table');
 const fields={...key,...values},entries=Object.entries(fields),keys=Object.entries(key),label=name+' '+JSON.stringify(key);
 const match=entries.map(([field],i)=>field==='verification_status'?`($${i+1}::text='unverified' AND verification_status IN ('unverified','verified'))`:`${field} IS NOT DISTINCT FROM $${i+1}`).join(' AND ');
 const where=keys.map(([field],i)=>`${field}=$${entries.length+i+1}`).join(' AND ');
 const parameters=entries.map(([field,value])=>field==='evidence'?JSON.stringify(value):value);
 let row=(await client.query(`SELECT *,(${match}) AS seed_matches FROM device_catalog.${name} WHERE ${where}`,[...parameters,...keys.map(([,v])=>v)])).rows[0];
 let result='reused';
 if(row&&!row.seed_matches)conflict(report,label,'existing content differs; no overwrite performed');
 if(!row){if(mode==='verify')conflict(report,label,'required record missing');row=(await client.query(`INSERT INTO device_catalog.${name} (${entries.map(([field])=>field).join(',')}) VALUES (${entries.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`,parameters)).rows[0];result='inserted';}
 report[result]++;report.records.push({table:name,key,id:row.id,result});return row;
}
async function processPlan(client,plan,mode){
 if((await verifySchema(client)).version<3)throw new Error('Apply migration 003 before Layer 3 seeding');
 const lower=await verifyLayer2(client);
 if(mode==='seed')await client.query(`LOCK TABLE ${layer3Tables.map(t=>'device_catalog.'+t).join(',')} IN SHARE ROW EXCLUSIVE MODE`);
 const report={inserted:0,reused:0,skipped:0,conflicts:[],records:[],profiles:[],counts:plan.counts,executionEnabled:false,hardwareVerified:false};
 try{
  for(const item of plan.profiles){
   const identity=lower.profiles.find(p=>p.brand===item.source.brand&&p.model===item.source.model);
   if(!identity)conflict(report,item.source.file,'profile identity unresolved');
   const profileId=identity.id;
   const points=new Map((await client.query('SELECT id,point_code FROM device_catalog.device_profile_points WHERE device_model_profile_id=$1',[profileId])).rows.map(p=>[p.point_code,p.id]));
   const sourceIds=new Map(),definitionIds=new Map();
   for(const source of item.sources){const {source_code,...values}=source;const row=await ensure(client,'device_profile_sources',{device_model_profile_id:profileId,source_code},values,report,mode);sourceIds.set(source_code,row.id);}
   for(const definition of item.definitions){const {point_code,definition_code,source_code,...values}=definition;const row=await ensure(client,'device_point_value_definitions',{device_profile_point_id:points.get(point_code),definition_code},{...values,source_id:sourceIds.get(source_code)},report,mode);definitionIds.set(point_code+'/'+definition_code,row.id);}
   for(const command of item.commands){
    const {command_code,source_code,steps,...values}=command;
    const row=await ensure(client,'device_profile_commands',{device_model_profile_id:profileId,command_code},{...values,source_id:sourceIds.get(source_code)},report,mode);
    for(const step of steps){const {point_code,definition_code,source_code,step_number,...values}=step;await ensure(client,'device_profile_command_steps',{device_profile_command_id:row.id,step_number},{...values,device_profile_point_id:points.get(point_code),value_definition_id:definition_code?definitionIds.get(point_code+'/'+definition_code):null,source_id:sourceIds.get(source_code)},report,mode);}
    const count=Number((await client.query('SELECT count(*) AS n FROM device_catalog.device_profile_command_steps WHERE device_profile_command_id=$1',[row.id])).rows[0].n);
    if(count!==steps.length)conflict(report,command_code,'unexpected extra/missing command steps');
   }
   const counts=(await client.query(`SELECT
    (SELECT count(*)::int FROM device_catalog.device_profile_sources WHERE device_model_profile_id=$1) AS sources,
    (SELECT count(*)::int FROM device_catalog.device_profile_commands WHERE device_model_profile_id=$1) AS commands,
    (SELECT count(*)::int FROM device_catalog.device_point_value_definitions v JOIN device_catalog.device_profile_points p ON p.id=v.device_profile_point_id WHERE p.device_model_profile_id=$1) AS definitions`,[profileId])).rows[0];
   if(counts.sources!==item.sources.length||counts.commands!==item.commands.length||counts.definitions!==item.definitions.length)conflict(report,item.source.model,'unexpected extra/missing knowledge records');
   report.profiles.push({id:profileId,brand:item.source.brand,model:item.source.model,...counts,steps:item.commands.reduce((n,c)=>n+c.steps.length,0),unresolved:item.unresolved,executionEnabled:false});
  }
  if(mode==='seed')await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  return report;
 }catch(error){if(!error.report){report.conflicts.push(error.message);error.report=report;}throw error;}
}
export async function seedLayer3(client){return processPlan(client,await planLayer3(),'seed');}
export async function verifyLayer3(client){const report=await processPlan(client,await planLayer3(),'verify');return {profiles:report.profiles,counts:report.counts,comparedRecords:report.reused,executionEnabled:false,hardwareVerified:false,conflicts:report.conflicts};}
// Database-only retrieval; neither source CSV reads nor command execution occur here.
export async function readKnowledgeProfile(client,profileId){
 const profile=await readProfile(client,profileId);if(!profile)return null;
 const sources=(await client.query('SELECT * FROM device_catalog.device_profile_sources WHERE device_model_profile_id=$1 ORDER BY source_code',[profileId])).rows;
 const values=(await client.query('SELECT v.* FROM device_catalog.device_point_value_definitions v JOIN device_catalog.device_profile_points p ON p.id=v.device_profile_point_id WHERE p.device_model_profile_id=$1 ORDER BY p.point_code,v.definition_code',[profileId])).rows;
 const commands=(await client.query('SELECT * FROM device_catalog.device_profile_commands WHERE device_model_profile_id=$1 ORDER BY command_code',[profileId])).rows;
 const steps=(await client.query('SELECT s.* FROM device_catalog.device_profile_command_steps s JOIN device_catalog.device_profile_commands c ON c.id=s.device_profile_command_id WHERE c.device_model_profile_id=$1 ORDER BY c.command_code,s.step_number',[profileId])).rows;
 return {...profile,sources,values,commands:commands.map(c=>({...c,steps:steps.filter(s=>s.device_profile_command_id===c.id)})),executionAllowed:false};
}
