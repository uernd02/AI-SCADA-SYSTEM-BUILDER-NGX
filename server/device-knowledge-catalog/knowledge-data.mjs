// Curated facts from the six hash-pinned CSVs. No regex-to-command generation,
// hardware execution, inferred command values, or invented sequence timings.
export function buildKnowledgePlan(layer2Plan){
 const plans=layer2Plan.profiles.map(p=>({...p,sources:[],definitions:[],commands:[],unresolved:[]}));
 const byBrand=brand=>{const p=plans.find(p=>p.source.brandCode===brand);if(!p)throw new Error('Unknown source brand');return p;};
 const at=(brand,address,area='holding_register')=>{const p=byBrand(brand).points.find(p=>p.modbus.wire_address===address&&p.modbus.memory_area===area);if(!p)throw new Error(`Missing source point ${brand}/${area}/${address}`);return p;};
 const evidence=(p,field)=>{
  field ||= p.point.notes?'notes':Object.hasOwn(p.point.source_record,'name')?'name':'register_name';
  const text=p.point.source_record[field];if(!text)throw new Error('Missing source evidence');
  return {source_code:'CSV',source_row_number:p.point.source_row_number,source_field:field,evidence_text:text};
 };
 const define=(brand,address,code,raw,meaning,options={})=>{
  const p=at(brand,address,options.area),kind=options.kind||'exact';
  byBrand(brand).definitions.push({point_code:p.point.point_code,definition_code:code,definition_kind:kind,raw_value:raw,bit_offset:options.offset??null,bit_width:kind==='bit'?1:options.width??null,meaning,source_usage:options.excluded?'excluded':'documented',...evidence(p,options.field),verification_status:'unverified',notes:options.notes??null});
 };
 const fixed=(p,definition,instruction,options={})=>({point_code:p.point.point_code,definition_code:definition,step_kind:'write_value',parameter_name:null,value_domain:'raw',instruction,...evidence(options.evidencePoint||p,options.field)});
 const parameter=(p,name,domain,instruction)=>({point_code:p.point.point_code,definition_code:null,step_kind:'write_parameter',parameter_name:name,value_domain:domain,instruction,...evidence(p)});
 const read=(p,definition,instruction,evidencePoint=p)=>({point_code:p.point.point_code,definition_code:definition,step_kind:'read_check',parameter_name:null,value_domain:null,instruction,...evidence(evidencePoint)});
 const review=(p,instruction)=>({point_code:p.point.point_code,definition_code:null,step_kind:'review_requirement',parameter_name:null,value_domain:null,instruction,...evidence(p)});
 const command=(brand,p,code,name,steps,options={})=>{
  for(const condition of options.preconditions||[])if(!Object.values(p.point.source_record).some(value=>value.includes(condition)))throw new Error('Precondition is not present in the pinned source: '+condition);
  byBrand(brand).commands.push({command_code:code,name,description:options.description||name+' — source description only; execution disabled.',source_completeness:options.incomplete?'incomplete':'source_described',preconditions:options.preconditions||[],execution_enabled:false,verification_status:'unverified',...evidence(p,options.field),notes:options.notes??null,steps:steps.map((s,i)=>({...s,step_number:i+1}))});
 };
 for(const p of plans){
  p.sources.push({source_code:'CSV',source_kind:'csv',title:p.source.file,document_identifier:null,revision:null,pages:null,url:null,evidence_filename:p.source.file,evidence_sha256:p.source.sha256,evidence:p.points.map(x=>{const e=evidence(x);return {row:e.source_row_number,field:e.source_field,text:e.evidence_text};}),verification_status:'unverified',notes:'User-supplied CSV. Identity and protocol assignment follow the approved project requirements. No physical-device testing is claimed.'});
 }
 const manual=(brand,code,title,identifier,revision,pages,indices)=>{
  const p=byBrand(brand);
  p.sources.push({source_code:code,source_kind:'manual_reference',title,document_identifier:identifier,revision,pages,url:null,evidence_filename:p.source.file,evidence_sha256:p.source.sha256,evidence:indices.map(i=>({row:i,field:'notes',text:p.points[i-1].point.notes})),verification_status:'unverified',notes:'Reference transcribed from the supplied CSV. The manual was not independently retrieved or verified; the hash identifies the CSV evidence, not a PDF.'});
 };
 manual('HOLIP','MANUAL_SUPPLIED','HLP-C100 supplied manual',null,null,'Printed pp.79–86; pp.41–43; pp.85–86',[1,2,3,5,6]);
 manual('HOLIP','MANUAL_2015_01','HLP-C100 official manual',null,'V2015-01','p.99',[2]);
 manual('ABB','FIRMWARE_MANUAL','ABB ACS380 firmware manual','3AXD50000029275','Rev J','pp.557–570',[1,2,3,4]);
 manual('DELTA','MANUAL_SUPPLIED','Delta VFD-L supplied manual',null,null,'PDF pp.66–67; printed 5-48 to 5-49',[1]);
 manual('SINEE','USER_MANUAL','EM730UserManual',null,'V100','pp.120–121, 129, 134, 137, 328–330',[1,3,6,7,8]);

 // Missing Siemens/Kinco run/stop values are explicitly unresolved, not assumed 0/1.
 for(const [brand,address] of [['SIEMENS',0x63],['KINCO',0x7000]]){
  const p=at(brand,address);
  command(brand,p,'RUN_STOP_UNRESOLVED','Run/stop values require a source',[review(p,'The source names a run/stop register but does not supply its command values. No write value is defined.')],{incomplete:true});
  byBrand(brand).unresolved.push({point_code:p.point.point_code,field:'command_values',reason:'No run/stop values supplied; no fixed write commands created.'});
  byBrand(brand).unresolved.push({field:'manufacturer_reference',reason:'The CSV supplies no manual title, document identifier, revision, page, or URL.'});
 }
 let p=at('SIEMENS',0x64);
 command('SIEMENS',p,'SET_FREQUENCY_REFERENCE','Set raw frequency reference',[parameter(p,'reference_raw','raw','Reference is a raw integer. Actual P2000 is needed for any Hz conversion; no conversion is executed.')],{incomplete:true,preconditions:['This row accepts raw values, not Hz.']});
 p=at('KINCO',0x7010);
 command('KINCO',p,'SET_FREQUENCY_REFERENCE','Set percentage frequency reference',[parameter(p,'reference_percent','engineering','Reference is a percentage, not Hz. Use the supplied point scale; actual F01.11 is needed for Hz interpretation.')],{incomplete:true});

 // HOLIP: scalar meanings only where the name/notes explicitly provide them.
 define('HOLIP',6,'START',1,'Start',{area:'coil',field:'name'});define('HOLIP',6,'RAMP_STOP',0,'Ramp stop',{area:'coil',field:'name'});
 define('HOLIP',0x2b,'RUNNING',1,'Running',{area:'coil',field:'name'});define('HOLIP',0x2b,'STOPPED',0,'Stopped',{area:'coil',field:'name'});
 define('HOLIP',8,'INDEX_ZERO',0,'Select preset array index 0');
 define('HOLIP',0x40,'RAM_MODE',0,'RAM parameter-write mode',{area:'coil'});define('HOLIP',0x40,'EEPROM_MODE',1,'EEPROM mode excluded from the supplied test profile',{area:'coil',excluded:true});
 for(const [address,pairs] of [[2,[['DC_BRAKE',0,'DC brake'],['NO_DC_BRAKE',1,'No DC brake']]],[3,[['COAST_STOP',0,'Coast stop'],['NO_COAST_STOP',1,'No coast stop']]],[5,[['FREEZE_FREQUENCY',0,'Freeze frequency'],['NO_FREQUENCY_FREEZE',1,'No frequency freeze']]],[10,[['DATA_INVALID',0,'Control data invalid'],['DATA_VALID',1,'Control data valid']]]])for(const [code,value,meaning] of pairs)define('HOLIP',address,code,value,meaning,{area:'coil'});
 define('HOLIP',15,'FORWARD',0,'No reversing / forward direction',{area:'coil'});define('HOLIP',15,'REVERSE_EXCLUDED',1,'Reverse excluded from the supplied forward-only profile',{area:'coil',excluded:true});
 for(const [address,code,meaning] of [[8,'JOG_OFF','No jog'],[7,'RESET_OFF','No reset'],[0,'PRESET_BIT0_ZERO','Preset select bit 0 is zero'],[1,'PRESET_BIT1_ZERO','Preset select bit 1 is zero']])define('HOLIP',address,code,0,meaning,{area:'coil'});
 p=at('HOLIP',6,'coil');
 command('HOLIP',p,'START','Start (preparation unresolved)',[fixed(p,'START','Source describes coil 6 = 1. Full preparation order is not established by this CSV.')],{incomplete:true,field:'name',preconditions:['Requires configured control source and preparation bits.']});
 command('HOLIP',p,'RAMP_STOP','Ramp stop',[fixed(p,'RAMP_STOP','Source describes coil 6 = 0 for ramp stop.',{field:'name'})],{field:'name'});
 const preparations=[[8,'holding_register','INDEX_ZERO','SELECT_INDEX_ZERO'],[0x40,'coil','RAM_MODE','SELECT_RAM_MODE'],[2,'coil','NO_DC_BRAKE','PREPARE_NO_DC_BRAKE'],[3,'coil','NO_COAST_STOP','PREPARE_NO_COAST_STOP'],[5,'coil','NO_FREQUENCY_FREEZE','PREPARE_NO_FREEZE'],[10,'coil','DATA_VALID','MARK_CONTROL_DATA_VALID'],[15,'coil','FORWARD','SELECT_FORWARD'],[8,'coil','JOG_OFF','SELECT_JOG_OFF'],[7,'coil','RESET_OFF','SELECT_RESET_OFF'],[0,'coil','PRESET_BIT0_ZERO','CLEAR_PRESET_BIT0'],[1,'coil','PRESET_BIT1_ZERO','CLEAR_PRESET_BIT1']];
 for(const [address,area,value,code] of preparations){p=at('HOLIP',address,area);command('HOLIP',p,code,p.point.name,[fixed(p,value,'Standalone source-described preparation value. Ordering and operating conditions require review.')],{incomplete:true,notes:'Atomic description only; this list does not define the order of a complete startup sequence.'});}
 p=at('HOLIP',0xc1b);
 command('HOLIP',p,'SET_PRESET_REFERENCE','Set preset 0 percentage reference',[
  fixed(at('HOLIP',8),'INDEX_ZERO','Select parameter array index 0 before this preset access.'),
  parameter(p,'reference_percent','engineering','Supply preset 0 as percent, not Hz. No automatic scaling or hardware write is performed.')
 ],{incomplete:true,preconditions:['Other references must not contribute.'],notes:'Only the explicit index-before-access order is represented. Global index concurrency, actual maximum reference and full drive preparation require review.'});
 byBrand('HOLIP').unresolved.push({field:'complete_startup_sequence',reason:'Preparation values are documented but a complete total order, readiness conditions and timing are not supplied.'});

 // ABB: four exact control values and five explicitly named status bits.
 for(const [code,value,meaning] of [['PREPARE',1142,'Prepare'],['READY',1143,'Ready'],['RUN',1151,'Run'],['RAMP_STOP',1150,'Ramp stop']])define('ABB',0,code,value,meaning,{field:'name'});
 for(const [offset,code,meaning] of [[0,'READY_TO_SWITCH_ON','Ready to switch on'],[1,'READY_TO_OPERATE','Ready to operate'],[2,'OPERATION_ENABLED','Operation enabled; this alone does not prove motor rotation'],[3,'FAULT','Fault'],[9,'REMOTE','Remote']])define('ABB',3,code,1,meaning,{kind:'bit',offset});
 const cw=at('ABB',0),sw=at('ABB',3);
 command('ABB',cw,'START_SEQUENCE','ABB Drives source-described start sequence',[
  fixed(cw,'PREPARE','Control word 1142 (0476h).'),
  read(sw,'READY_TO_SWITCH_ON','Wait for status word bit 0 = 1. No timeout or additional readiness transition is invented.',cw),
  fixed(cw,'READY','Control word 1143 (0477h).'),
  fixed(cw,'RUN','Control word 1151 (047Fh).')
 ],{incomplete:true,preconditions:['Profile 58.25=ABB Drives; verify drive I/O mapping before use.','Status and physical drive readiness must be checked; no automatic sequence is performed.'],notes:'Only the order stated in the source is stored. This is not an executable or hardware-validated startup routine.'});
 command('ABB',cw,'RAMP_STOP','Ramp stop',[fixed(cw,'RAMP_STOP','Control word 1150 (047Eh), as documented.')],{preconditions:['Profile 58.25=ABB Drives; verify drive I/O mapping before use.']});
 p=at('ABB',1);command('ABB',p,'SET_FREQUENCY_REFERENCE','Set raw reference 1',[parameter(p,'reference_raw','raw','Source uses a raw integer 0–20000; actual 46.02 and configured mappings are required for any Hz interpretation.')],{incomplete:true,preconditions:['58.26=Frequency and active frequency control required.']});
 byBrand('ABB').unresolved.push({field:'readiness_and_timing',reason:'No timeout, retry, full readiness validation or executable conditions supplied. Range 1142–1151 is not a command whitelist.'});

 // Delta: exact commands, state field and asserted communication bits.
 for(const [code,value,meaning] of [['STOP',1,'Stop'],['RUN_FORWARD',18,'Run forward'],['RUN_REVERSE',34,'Run reverse']])define('DELTA',0x2000,code,value,meaning);
 define('DELTA',0x2002,'FAULT_RESET',2,'Reset fault after resolving its cause');define('DELTA',0x2002,'EXTERNAL_FAULT_EXCLUDED',1,'Triggers external fault; excluded by the supplied reset limits',{excluded:true});define('DELTA',0x2100,'NO_FAULT',0,'No fault');
 for(const [value,meaning] of [[0,'RUN off / STOP on'],[1,'RUN blinking / STOP on'],[2,'RUN on / STOP blinking'],[3,'RUN on / STOP off']])define('DELTA',0x2101,'STATE_'+value,value,meaning,{kind:'field',offset:0,width:2});
 define('DELTA',0x2101,'FREQUENCY_VIA_COMMUNICATION',1,'Frequency via communication',{kind:'bit',offset:8});define('DELTA',0x2101,'OPERATION_VIA_COMMUNICATION',1,'Operation via communication',{kind:'bit',offset:10});
 for(const code of ['STOP','RUN_FORWARD','RUN_REVERSE']){p=at('DELTA',0x2000);command('DELTA',p,code,code.replaceAll('_',' '),[fixed(p,code,'Use only this exact source-described command value, not other values inside the min/max range.')],{preconditions:['Stop mode follows Pr2-02.']});}
 p=at('DELTA',0x2002);command('DELTA',p,'FAULT_RESET','Fault reset',[fixed(p,'FAULT_RESET','Source documents value 2 only; value 1 is not used.')],{preconditions:['Write 2 only after resolving the fault cause.']});
 p=at('DELTA',0x2001);command('DELTA',p,'SET_FREQUENCY_REFERENCE','Set frequency reference in Hz',[parameter(p,'reference_hz','engineering','Source input is Hz with scale 0.01; the 0–50 Hz cap is an application limit, not the drive rating.')],{incomplete:true,preconditions:['Requires Pr2-00=4.']});
 byBrand('DELTA').unresolved.push({point_code:at('DELTA',0x2100).point.point_code,field:'other_fault_codes',reason:'Only no-fault value 0 is stated; remaining fault meanings require the referenced manual.'});

 // SINEE: explicit command values, low-byte states and high-byte normal code.
 const sCommands=[['FORWARD',1,'Forward'],['REVERSE',2,'Reverse'],['FORWARD_JOG',3,'Forward jog'],['REVERSE_JOG',4,'Reverse jog'],['DECELERATION_STOP',5,'Deceleration stop'],['QUICK_STOP',6,'Quick stop'],['FREE_STOP',7,'Free stop'],['PROTECTION_RESET',8,'Protection reset']];
 for(const [code,value,meaning] of sCommands){define('SINEE',0x7000,code,value,meaning);p=at('SINEE',0x7000);command('SINEE',p,code,meaning,[fixed(p,code,'Exact command value from the supplied CSV; no write is performed.')],{preconditions:code==='PROTECTION_RESET'?['F00.02=2 for communication control.','Reset only after resolving the cause.']:['F00.02=2 for communication control.']});}
 for(const [code,value,meaning] of [['RUNNING',1,'Running'],['STOPPED',4,'Stopped'],['PROTECTION',6,'Protection']])define('SINEE',0x7200,code,value,meaning,{kind:'field',offset:0,width:8});
 define('SINEE',0x7200,'NORMAL_PROTECTION_CODE',0,'Normal protection code',{kind:'field',offset:8,width:8});
 p=at('SINEE',0x7015);command('SINEE',p,'SET_FREQUENCY_REFERENCE','Set direct Hz frequency reference',[parameter(p,'reference_hz','engineering','Source input is Hz with scale 0.01. Respect the stated source-parameter prerequisites and motor limits.')],{incomplete:true,preconditions:['Direct Hz source: F00.04=7; F10.05=0; F00.06=0 selects main source A.']});
 byBrand('SINEE').unresolved.push({point_code:at('SINEE',0x1206).point.point_code,field:'current_scaling',reason:'Actual motor rating is unknown. Retain raw current; no per-device ampere conversion is invented.'},{point_code:at('SINEE',0x7200).point.point_code,field:'other_protection_codes',reason:'Only high-byte 0 is defined as normal; other protection codes are absent.'});

 // Validate every authored link and source quotation before allowing a seed plan.
 for(const plan of plans){
  const points=new Map(plan.points.map(p=>[p.point.point_code,p]));
  const validate=e=>{const p=plan.points.find(p=>p.point.source_row_number===e.source_row_number);if(!p||!p.point.source_record[e.source_field]?.includes(e.evidence_text))throw new Error('Untraceable knowledge evidence');};
  for(const d of plan.definitions){if(!points.has(d.point_code))throw new Error('Unknown definition point');validate(d);}
  for(const c of plan.commands){validate(c);for(const s of c.steps){if(!points.has(s.point_code))throw new Error('Unknown step point');validate(s);if(s.definition_code&&!plan.definitions.some(d=>d.point_code===s.point_code&&d.definition_code===s.definition_code))throw new Error('Unknown step value definition');}}
  for(const source of plan.sources)for(const e of source.evidence)validate({source_row_number:e.row,source_field:e.field,evidence_text:e.text});
 }
 const profiles=plans.map(({source,profile,sources,definitions,commands,unresolved})=>({source,profile,sources,definitions,commands,unresolved}));
 const counts={sources:0,valueDefinitions:0,commands:0,steps:0};for(const p of profiles){counts.sources+=p.sources.length;counts.valueDefinitions+=p.definitions.length;counts.commands+=p.commands.length;counts.steps+=p.commands.reduce((n,c)=>n+c.steps.length,0);}
 return {profiles,counts,executionEnabled:false,hardwareVerified:false};
}
