import {readFile} from 'node:fs/promises';
import {auditSources,parseCsv,sources,sha256} from './datasets.mjs';
import {verifySchema,verifySeeds,layer2Tables} from './catalog.mjs';

const profileCode='CSV_BASELINE';
const profileVersion=1;
const nullableNumber=value=>value===undefined||value===''?null:Number(value);

// Reviewed annotations of the pinned source rows, not executable interpretations of notes.
function review(source,row,legacy,area,address,writeAllowed) {
 const issues=['SOURCE_NOT_HARDWARE_VERIFIED'];
 if(legacy)issues.push('OFFSET_NOT_SUPPLIED','WORD_ORDER_NOT_SUPPLIED');
 if(writeAllowed) {
  issues.push('HARDWARE_WRITES_DISABLED');
  if(legacy&&row.write_min===undefined)issues.push('WRITE_LIMITS_NOT_SUPPLIED');
  if(['code','word','bit','index'].includes(row.unit))issues.push('COMMAND_SEMANTICS_REQUIRE_REVIEW');
  if(source.brandCode==='HOLIP')issues.push('ORDERED_OPERATIONS_REQUIRE_REVIEW');
  if(source.brandCode==='ABB'&&address===0)issues.push('ORDERED_OPERATIONS_REQUIRE_REVIEW','DISCRETE_COMMAND_VALUES_NOT_ENFORCED_BY_RANGE');
  if(source.brandCode==='DELTA'&&address===0x2000)issues.push('DISCRETE_COMMAND_VALUES_NOT_ENFORCED_BY_RANGE');
 }
 let scalingStatus='source_defined';
 if(source.brandCode==='KINCO'&&[0x6000,0x6004,0x6005,0x6006,0x6007].includes(address)) {
  scalingStatus='unconfirmed';issues.push('MEASUREMENT_SCALING_UNCONFIRMED');
 }
 const dependent=(source.brandCode==='SIEMENS'&&address===0x64)||
  (source.brandCode==='KINCO'&&address===0x7010)||
  (source.brandCode==='HOLIP'&&area==='holding_register'&&address===0x0c1b)||
  (source.brandCode==='ABB'&&[1,4].includes(address))||
  (source.brandCode==='SINEE'&&address===0x1206);
 if(dependent){scalingStatus='parameter_dependent';issues.push('ENGINEERING_CONVERSION_REQUIRES_DEVICE_PARAMETERS');}
 return {scalingStatus,issues};
}
export function normalizeRow(source,row,index) {
 const legacy=Object.hasOwn(row,'register_name'),pick=(snake,camel)=>row[legacy?snake:camel];
 const readAllowed=legacy?row.access==='read':row.readAllowed==='true';
 const writeAllowed=legacy?row.access==='write':row.writeAllowed==='true';
 const readFc=legacy?(readAllowed?row.function_code:''):row.functionCode;
 const writeFc=legacy?(writeAllowed?row.function_code:''):row.writeFunctionCode;
 const area=[1,2].includes(Number(readFc))||[5,15].includes(Number(writeFc))?'coil':'holding_register';
 const address=parseInt(row.address,16),type=pick('data_type','dataType');
 const {scalingStatus,issues}=review(source,row,legacy,area,address,writeAllowed);
 const scale=legacy?1/Number(row.divide_raw_by):Number(row.scale);
 if(!Number.isFinite(scale)||scale<=0)throw new Error('Invalid source scale/divisor');
 // Input contracts are validated and content hashes checked before normalization.
 return {
  point:{point_code:`MODBUS_${area.toUpperCase()}_${address.toString(16).toUpperCase().padStart(4,'0')}`,
   name:pick('register_name','name'),data_type:({U16:'UINT16',S16:'INT16'})[type]||type,
   unit:row.unit,scale,value_offset:legacy?null:Number(row.offset),scaling_status:scalingStatus,
   review_issues:issues,source_row_number:index+1,source_record:{...row},notes:row.notes},
  mapping:{read_allowed:readAllowed,write_allowed:writeAllowed},
  modbus:{memory_area:area,wire_address:address,original_address:row.address,
   original_address_format:pick('address_format','addressFormat'),original_addressing:row.addressing,
   address_format:'hex',address_convention:'zero_based',read_function_code:nullableNumber(readFc),
   write_function_code:nullableNumber(writeFc),register_count:Number(pick('register_count','registerCount')),
   word_order:legacy?null:row.wordOrder},
  defaults:{enabled_default:row.enabled==='true',polling_ms:Number(pick('polling_ms','pollingMs')),
   write_min:nullableNumber(pick('write_min','writeMin')),write_max:nullableNumber(pick('write_max','writeMax')),
   confirmation_required:pick('write_requires_confirmation','confirmationRequired')==='true',
   safe_test:pick('safe_test','safeTest')==='true'}
 };
}
export async function planLayer2() {
 await auditSources();
 const profiles=[];
 for(const source of sources){
  const bytes=await readFile(new URL('./sources/'+encodeURIComponent(source.file),import.meta.url));
  if(sha256(bytes)!==source.sha256)throw new Error(source.file+': source changed during planning');
  const {rows}=parseCsv(bytes.toString('utf8'));
  profiles.push({source,profile:{profile_code:profileCode,version:profileVersion,name:`${source.brand} ${source.model} supplied CSV baseline`,verification_status:'unverified',hardware_writes_enabled:false,source_file:source.file,source_sha256:source.sha256,source_row_count:source.rows},points:rows.map((row,i)=>normalizeRow(source,row,i))});
 }
 return {profiles,totalPoints:profiles.reduce((sum,p)=>sum+p.points.length,0),hardwareWritesEnabled:false};
}

function conflict(report,label,message) {
 const detail=`${label}: ${message}`;report.conflicts.push(detail);
 const error=new Error('Layer 2 seed conflict: '+detail);error.report=report;throw error;
}
// PostgreSQL compares typed values, including exact numerics, arrays and JSONB.
// No existing row is ever updated; a changed source requires a reviewed new profile version.
async function ensure(client,name,key,values,report,mode='seed') {
 if(!layer2Tables.includes(name))throw new Error('Unknown Layer 2 table');
 const label=`${name} ${JSON.stringify(key)}`,fields={...key,...values},entries=Object.entries(fields),keyEntries=Object.entries(key);
 // Keep parameter numbering dense even when verification status admits an existing verified value.
 const match=entries.map(([field],i)=>field==='verification_status'?`($${i+1}::text='unverified' AND verification_status IN ('unverified','verified'))`:`${field} IS NOT DISTINCT FROM $${i+1}`).join(' AND ');
 const where=keyEntries.map(([field],i)=>`${field}=$${entries.length+i+1}`).join(' AND ');
 let row=(await client.query(`SELECT *,(${match}) AS seed_matches FROM device_catalog.${name} WHERE ${where}`,[...entries.map(([,v])=>v),...keyEntries.map(([,v])=>v)])).rows[0];
 let result='reused';
 if(row&&!row.seed_matches)conflict(report,label,'existing values differ from the approved source; preserved without overwrite');
 if(!row){
  if(mode==='verify')conflict(report,label,'required record is missing');
  const columns=entries.map(([field])=>field);
  row=(await client.query(`INSERT INTO device_catalog.${name} (${columns.join(',')}) VALUES (${columns.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`,entries.map(([,v])=>v))).rows[0];
  result='inserted';
 }
 report[result]++;
 report.records.push({table:name,key,id:row.id??row.protocol_point_mapping_id??row.device_profile_point_id,result});
 return row;
}
async function resolveSupport(client,source) {
 const rows=(await client.query(`SELECT s.id FROM device_catalog.device_protocol_support s
 JOIN device_catalog.device_models m ON m.id=s.device_model_id
 JOIN device_catalog.device_type_brands tb ON tb.id=m.device_type_brand_id
 JOIN device_catalog.device_types t ON t.id=tb.device_type_id
 JOIN device_catalog.device_brands b ON b.id=tb.device_brand_id
 JOIN device_catalog.protocols p ON p.id=s.protocol_id
 JOIN device_catalog.physical_interfaces i ON i.id=s.physical_interface_id
 WHERE t.code='VFD' AND b.code=$1 AND m.model_code=$2 AND p.code='MODBUS_RTU' AND i.code='RS485'`,[source.brandCode,source.modelCode])).rows;
 if(rows.length!==1)throw new Error(`Layer 1 support is unresolved for ${source.brand} ${source.model}`);
 return rows[0].id;
}
async function processPlan(client,plan,mode) {
 if((await verifySchema(client)).version<2)throw new Error('Apply migration 002 before importing Layer 2');
 await verifySeeds(client);
 if(mode==='seed')await client.query(`LOCK TABLE ${layer2Tables.map(t=>'device_catalog.'+t).join(',')} IN SHARE ROW EXCLUSIVE MODE`);
 const report={inserted:0,reused:0,skipped:0,conflicts:[],records:[],profiles:[],sourceRows:plan.totalPoints,hardwareWritesEnabled:false};
 try {
  for(const item of plan.profiles){
   const supportId=await resolveSupport(client,item.source);
   const {profile_code,version,...metadata}=item.profile;
   const profile=await ensure(client,'device_model_profiles',{device_protocol_support_id:supportId,profile_code,version},metadata,report,mode);
   for(const itemPoint of item.points){
    const {point_code,...values}=itemPoint.point;
    const point=await ensure(client,'device_profile_points',{device_model_profile_id:profile.id,point_code},values,report,mode);
    const mapping=await ensure(client,'protocol_point_mappings',{device_profile_point_id:point.id},itemPoint.mapping,report,mode);
    await ensure(client,'modbus_point_mappings',{protocol_point_mapping_id:mapping.id},itemPoint.modbus,report,mode);
    await ensure(client,'device_profile_point_defaults',{device_profile_point_id:point.id},itemPoint.defaults,report,mode);
   }
   const count=Number((await client.query('SELECT count(*) AS count FROM device_catalog.device_profile_points WHERE device_model_profile_id=$1',[profile.id])).rows[0].count);
   if(count!==item.points.length)conflict(report,item.source.file,'profile has unexpected extra/missing points');
   report.profiles.push({id:profile.id,brand:item.source.brand,model:item.source.model,profileCode:profile_code,version,points:count,status:profile.verification_status,hardwareWritesEnabled:profile.hardware_writes_enabled,source:item.source.file});
  }
  if(mode==='seed')await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  return report;
 } catch(error) {
  if(!error.report){report.conflicts.push(error.message);error.report=report;}
  throw error;
 }
}
export async function seedLayer2(client){return processPlan(client,await planLayer2(),'seed');}
export async function verifyLayer2(client){
 const report=await processPlan(client,await planLayer2(),'verify'),counts={};
 for(const name of layer2Tables)counts[name]=Number((await client.query(`SELECT count(*) AS count FROM device_catalog.${name}`)).rows[0].count);
 return {profiles:report.profiles,points:report.sourceRows,comparedRecords:report.reused,counts,hardwareWritesEnabled:false,conflicts:report.conflicts};
}
// Persistent catalog read: no CSV file is read here and no hardware is contacted.
export async function readProfile(client,profileId){
 const profile=(await client.query('SELECT * FROM device_catalog.device_model_profiles WHERE id=$1',[profileId])).rows[0];
 if(!profile)return null;
 // The profile column was added in migration 004; earlier schemas remain readable.
 const native=profile.mapping_schema!=null;
 const addressProjection=native?'to_jsonb(n) AS "nativeMapping",n.display_address AS "displayAddress"':'NULL AS "nativeMapping",m.wire_address::text AS "displayAddress"';
 const points=(await client.query(`SELECT to_jsonb(p) AS point,to_jsonb(g) AS mapping,to_jsonb(m) AS modbus,to_jsonb(d) AS defaults,${addressProjection}
 FROM device_catalog.device_profile_points p
 LEFT JOIN device_catalog.protocol_point_mappings g ON g.device_profile_point_id=p.id
 LEFT JOIN device_catalog.modbus_point_mappings m ON m.protocol_point_mapping_id=g.id
 ${native?'LEFT JOIN device_catalog.native_point_mappings n ON n.protocol_point_mapping_id=g.id':''}
 LEFT JOIN device_catalog.device_profile_point_defaults d ON d.device_profile_point_id=p.id
 WHERE p.device_model_profile_id=$1 ORDER BY p.source_row_number NULLS LAST,p.id`,[profileId])).rows;
 return {profile,points};
}
