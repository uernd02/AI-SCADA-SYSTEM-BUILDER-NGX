import {createHash} from 'node:crypto';
import {aliases,normalizeHeader} from '../communication/mappingRows.mjs';

const common=['name','pointCode','dataType','unit','scale','divideRawBy','offset','access','readAllowed','writeAllowed','enabled','pollingMs','writeMin','writeMax','confirmationRequired','safeTest','notes'];
const address={key:'address',label:'Address / identifier',type:'string',aliases:[...aliases.address,'identifier','tag_address','node_id']};
const slmpFields=[
 {...address,required:true},
 {key:'slmpProfile',label:'SLMP profile',type:'object',aliases:['slmp_profile']},
 {key:'addressFormat',type:'string'}, {key:'addressing',type:'string'},
 {key:'registerCount',type:'integer',min:1}, {key:'wordOrder',type:'string'},
 {key:'disableOnError',type:'boolean'}
];
const failure=message=>Object.assign(new Error(message),{status:400});
const own=(object,key)=>Object.hasOwn(object,key);

const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function checkKeys(obj,allowed,label){
 if(!isObject(obj)||Object.keys(obj).some(k=>!allowed.includes(k)))throw failure('Unsupported or invalid '+label+' options.');
}
function driverFields(source){
 checkKeys(source,['type','properties','required','additionalProperties','title','description'],'driver schema');
 if(source.type!=='object'||source.additionalProperties===true||!isObject(source.properties))throw failure('Driver schema must describe a closed object.');
 const required=source.required??[];
 if(!Array.isArray(required)||!required.every(k=>own(source.properties,k))||new Set(required).size!==required.length)throw failure('Invalid required driver fields.');
 return Object.entries(source.properties).map(([key,spec])=>{
  checkKeys(spec,['type','title','description','minimum','maximum','minLength','maxLength','enum','default'],'driver field '+key);
  const {title,minimum,maximum,...rest}=spec;
  return {key,...rest,required:required.includes(key),...(title!==undefined?{label:title}:{}),...(minimum!==undefined?{min:minimum}:{}),...(maximum!==undefined?{max:maximum}:{})};
 });
}
function allowedScalar(field,v){
 if(field.type==='integer'?!Number.isSafeInteger(v):field.type==='number'?!Number.isFinite(v):typeof v!==field.type)return false;
 if(typeof v==='string'&&(v.length<(field.minLength??0)||v.length>(field.maxLength??20000)))return false;
 if(typeof v==='number'&&(v<field.min||v>field.max||Number.isInteger(v)&&!Number.isSafeInteger(v)))return false;
 return ['string','number','boolean'].includes(typeof v);
}
export function validateProtocolSchema(definition){
 checkKeys(definition,['fields','identityFields','mappingSchema','dataTypes'],'mapping schema');
 if(own(definition,'dataTypes')&&(!Array.isArray(definition.dataTypes)||!definition.dataTypes.length||!definition.dataTypes.every(t=>typeof t==='string'&&t.trim()===t&&t.length&&t.length<=160)||new Set(definition.dataTypes).size!==definition.dataTypes.length))throw failure('Invalid catalog dataTypes list.');
 if(own(definition,'fields')===own(definition,'mappingSchema'))throw failure('Supply either catalog fields or a driver mappingSchema.');
 const fields=definition.fields??driverFields(definition.mappingSchema),identityFields=definition.identityFields;
 if(!Array.isArray(fields)||!fields.length||fields.length>80||!Array.isArray(identityFields)||!identityFields.length)throw failure('Registered mapping schema needs fields and identityFields.');
 const names=new Map();
 function claim(alias,key){
  if(typeof alias!=='string'||!normalizeHeader(alias)||alias.length>160)throw failure('Invalid mapping alias for '+key+'.');
  const normalized=normalizeHeader(alias);
  if(names.has(normalized)&&names.get(normalized)!==key)throw failure('Mapping alias '+alias+' conflicts with '+names.get(normalized)+'.');
  names.set(normalized,key);
 }
 for(const key of common)for(const alias of [key,...aliases[key]])claim(alias,key);
 const keys=new Set();
 for(const field of fields){
  checkKeys(field,['key','label','description','type','aliases','required','enum','min','max','minLength','maxLength','default'],'mapping field');
  if(typeof field.key!=='string'||!/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(field.key)||common.includes(field.key)||keys.has(field.key)||field.key in Object.prototype||field.key==='prototype')throw failure('Invalid or duplicate registered mapping key.');
  if(!['string','number','integer','boolean','object'].includes(field.type))throw failure('Unknown registered field type for '+field.key+'.');
  if(field.aliases!==undefined&&!Array.isArray(field.aliases))throw failure('Invalid aliases for '+field.key+'.');
  for(const alias of [field.key,...(own(aliases,field.key)?aliases[field.key]:[]),...(field.aliases||[])])claim(alias,field.key);
  if(field.required!==undefined&&typeof field.required!=='boolean'||field.label!==undefined&&typeof field.label!=='string'||field.description!==undefined&&typeof field.description!=='string')throw failure('Invalid metadata for '+field.key+'.');
  for(const bound of ['min','max'])if(own(field,bound)&&(!['integer','number'].includes(field.type)||!Number.isFinite(field[bound])))throw failure('Invalid numeric bound for '+field.key+'.');
  for(const bound of ['minLength','maxLength'])if(own(field,bound)&&(field.type!=='string'||!Number.isSafeInteger(field[bound])||field[bound]<0||field[bound]>20000))throw failure('Invalid length bound for '+field.key+'.');
  if(field.min>field.max||field.minLength>field.maxLength)throw failure('Reversed bounds for '+field.key+'.');
  if(own(field,'enum')&&(!Array.isArray(field.enum)||!field.enum.length||new Set(field.enum).size!==field.enum.length||!field.enum.every(v=>allowedScalar(field,v))))throw failure('Invalid enum for '+field.key+'.');
  if(own(field,'default')&&(!allowedScalar(field,field.default)||field.enum&&!field.enum.includes(field.default)))throw failure('Invalid default for '+field.key+'.');
  keys.add(field.key);
 }
 if(new Set(identityFields).size!==identityFields.length||!identityFields.every(key=>keys.has(key)&&fields.find(f=>f.key===key).type!=='object'))throw failure('Registered identity fields must identify distinct scalar fields.');
 return {fields,identityFields,...(definition.dataTypes?{dataTypes:definition.dataTypes}:{})};
}

export function nativeSchema(protocol,registered){
 const base={id:protocol.code,version:1};
 if(registered)return {...base,...validateProtocolSchema(registered.schema_definition),version:registered.version,status:'defined'};
 const slmp=[protocol.code,protocol.protocol_family].some(v=>/(?:^|_)SLMP(?:_|$)/i.test(v||''));
 return slmp?{...base,status:'defined',format:'slmp',fields:slmpFields,identityFields:['address']}:{...base,status:'draft',fields:[address],identityFields:['address']};
}

export function nativeImportFields(schema){return [...common,...schema.fields.map(f=>f.key)];}

export function nativeColumns(headers,mapping,schema,fields=nativeImportFields(schema)){
 if(mapping!==undefined&&(!mapping||typeof mapping!=='object'||Array.isArray(mapping)))throw failure('Column mapping must be an object.');
 const result={};
 for(const key of Object.keys(mapping||{}))if(!fields.includes(key))throw failure('Unknown mapping field: '+key);
 for(const key of fields){
  if(own(mapping||{},key)){
   const header=mapping[key];
   if(header===null||header==='')continue;
   if(!headers.includes(header))throw failure('Mapped column is missing: '+key);
   result[key]=header;
  }else{
   const names=[key,...(own(aliases,key)?aliases[key]:[]),...(schema.fields.find(f=>f.key===key)?.aliases||[])].map(normalizeHeader);
   const matches=headers.filter(h=>names.includes(normalizeHeader(h)));
   if(matches.length>1)throw failure('Multiple columns match '+key+'; select one explicitly.');
   if(matches.length)result[key]=matches[0];
  }
 }
 return result;
}

export function identityColumns(headers,chosen,schema,columns){
 if(chosen===undefined||Array.isArray(chosen)&&chosen.length===0){
  const selected=schema.identityFields.map(key=>columns[key]??null),present=selected.filter(h=>h!==null);
  if(new Set(present).size!==present.length)throw failure('Each composite identifier field must map to a distinct source column.');
  return selected;
 }
 if(schema.status!=='draft'||!Array.isArray(chosen)||chosen.length>80||new Set(chosen).size!==chosen.length||chosen.some(h=>!headers.includes(h)))throw failure('Choose distinct identifier columns present in this draft file.');
 return chosen;
}

const rawTcpBlockHeaders=new Set(['block','blockname','datablock','datablocknumber','datablockid','db','dbnumber','dbid','dbblock']);
const trimSource=value=>String(value??'').trim();
const decimalOffset=value=>trimSource(value).replace(/^0+(?=\d)/,'');

function rawTcpBlock(value,fromName){
 const text=trimSource(value);
 const db=fromName?text.match(/^DB(\d+)(?=$|[\s.:/_-]|\[)/i):text.match(/^(?:DB)?(\d+)$/i);
 return db?'DB'+decimalOffset(db[1]):fromName?null:text||null;
}

export function detectRawTcpBlockIdentity(schema,columns,headers,records){
 if(schema?.id!=='RAW_TCP'||schema.status!=='draft'||!columns.address)return null;
 const addressIndex=headers.indexOf(columns.address);
 const offsets=records.map(cells=>trimSource(cells[addressIndex]));
 // Keep address-only identity for files that already have distinct offsets.
 if(!offsets.every(offset=>/^\d+$/.test(offset))||new Set(offsets.map(decimalOffset)).size===offsets.length)return null;
 const blockHeaders=headers.filter(header=>rawTcpBlockHeaders.has(normalizeHeader(header)));
 if(blockHeaders.length>1)return null;
 const blockColumn=blockHeaders[0]??columns.name;
 if(!blockColumn||blockColumn===columns.address)return null;
 const fromName=blockHeaders.length===0,blockIndex=headers.indexOf(blockColumn);
 if(!records.every(cells=>rawTcpBlock(cells[blockIndex],fromName)!==null))return null;
 return {blockColumn,addressColumn:columns.address,fromName};
}

function fieldValue(value,spec,errors){
 if(value===null||value===undefined||value===''){
  if(own(spec,'default'))return spec.default;
  if(spec.required)errors.push(spec.key+' is required.');
  return null;
 }
 if(spec.type==='object'){
  try{const obj=JSON.parse(value);if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error();return obj;}
  catch{errors.push(spec.key+' must contain a JSON object.');return null;}
 }
 let parsed=value;
 if(spec.type==='boolean'){
  if(/^(true|yes|1)$/i.test(value))parsed=true;
  else if(/^(false|no|0)$/i.test(value))parsed=false;
  else{errors.push(spec.key+' must be true or false.');return null;}
 }
 if(spec.type==='integer'||spec.type==='number'){
  parsed=Number(value);
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)||!Number.isFinite(parsed)||Number.isInteger(parsed)&&!Number.isSafeInteger(parsed)||spec.type==='integer'&&!Number.isSafeInteger(parsed)||parsed<spec.min||parsed>spec.max){errors.push(spec.key+' is outside its numeric range or precision.');return null;}
 }
 if(typeof parsed==='string'&&(parsed.length<spec.minLength||parsed.length>spec.maxLength))errors.push(spec.key+' has invalid length.');
 if(spec.enum&&!spec.enum.includes(parsed))errors.push(spec.key+' is outside its registered values.');
 return parsed;
}

export function nativePoint(original,columns,index,schema,identifiers){
 const errors=[],warnings=[];
 const text=key=>columns[key]===undefined?null:String(original[columns[key]]??'').trim()||null;
 const typed=(key,type,opts={})=>fieldValue(text(key),{key,type,...opts},errors);
 const values=Object.fromEntries(schema.fields.map(spec=>[spec.key,fieldValue(text(spec.key),spec,errors)]).filter(([,v])=>v!==null));
 const automatic=schema.automaticIdentifier;
 const identity=schema.status==='draft'?identifiers.map(h=>h===null?null:trimSource(original[h])||null):schema.identityFields.map(key=>values[key]??null);
 if(automatic){
  identity[0]=rawTcpBlock(original[automatic.blockColumn],automatic.fromName);
  identity[1]=decimalOffset(original[automatic.addressColumn]);
 }
 if(identity.some(v=>v===null||v===''))errors.push('Supply a value for each address / identifier column.');
 const display=automatic?String(original[automatic.addressColumn]??''):identity.map(String).join(' / ');
 if(display.length>2048)errors.push('Display address must be at most 2048 characters.');
 if(schema.format==='slmp'&&values.address){
  const raw=values.address.toUpperCase(),base=values.slmpProfile?.addressBase;
  // D-word numbers are decimal by default. Keep the supplied notation for display.
  const d=raw.match(/^D([0-9A-F]+)(?:\.([0-9]+))?$/);
  if(d){
   if(base!=='hex'&&base!=='hexadecimal'&&!/^[0-9]+$/.test(d[1]))errors.push('D-device address must contain decimal digits for this addressBase.');
   identity[0]='D'+d[1].replace(/^0+(?=.)/,'')+(d[2]===undefined?'':'.'+d[2].replace(/^0+(?=.)/,''));
  }else{
   const decimal=/^[A-Z]+[0-9]+(?:\.[0-9]+)?$/;
   const mixed=/^[A-Z]+[0-9][0-9A-F]*(?:\.[0-9]+)?$/;
   const hexOnly=/^[BWXY][A-F]+(?:\.[0-9]+)?$/;
   if(base==='decimal'?!decimal.test(raw):!mixed.test(raw)&&!hexOnly.test(raw))errors.push('Supply a native SLMP device address (for example D0).');
   identity[0]=raw;
  }
 }
 const identityKey=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
 const name=text('name');
 if(!name||name.length>500)errors.push('name is required and must be at most 500 characters.');
 const code=text('pointCode')||'POINT_'+identityKey.slice(0,32).toUpperCase();
 if(!/^[A-Z][A-Z0-9_]*$/.test(code)||code.length>160)errors.push('pointCode must be an uppercase identifier up to 160 characters.');
 const dataType=text('dataType')||'UNSPECIFIED';
 if(schema.dataTypes&&!schema.dataTypes.includes(dataType))errors.push('dataType must match one of the registered protocol data types.');
 if(dataType.length>160)errors.push('dataType may contain up to 160 characters.');
 const mode=text('access')?.toUpperCase().replace(/[^A-Z]/g,'');
 const directions={R:[true,false],RO:[true,false],READ:[true,false],READONLY:[true,false],W:[false,true],WO:[false,true],WRITE:[false,true],WRITEONLY:[false,true],RW:[true,true],READWRITE:[true,true]};
 if(mode&&!own(directions,mode))errors.push('access must be R, W or RW.');
 const declared=directions[mode],readFlag=typed('readAllowed','boolean'),writeFlag=typed('writeAllowed','boolean');
 const read=readFlag??declared?.[0]??(writeFlag!==true),write=writeFlag??declared?.[1]??false;
 if(!read&&!write)errors.push('At least one access direction is required.');
 if(declared&&(read!==declared[0]||write!==declared[1]))errors.push('access conflicts with explicit access flags.');
 const inputScale=typed('scale','number',{min:Number.MIN_VALUE}),divisor=typed('divideRawBy','number',{min:Number.MIN_VALUE});
 const scale=inputScale??(divisor===null?1:1/divisor);
 if(!Number.isFinite(scale)||divisor!==null&&Math.abs(scale-1/divisor)>Number.EPSILON*Math.max(1,scale))errors.push('scale conflicts with divideRawBy or is outside its range.');
 const writeMin=typed('writeMin','number'),writeMax=typed('writeMax','number'),safe=typed('safeTest','boolean')??false;
 if(writeMin!==null&&writeMax!==null&&writeMin>writeMax)errors.push('writeMin must be no greater than writeMax.');
 if(safe&&write)errors.push('safeTest=true is only allowed for read-only points.');
 const review=['SOURCE_NOT_HARDWARE_VERIFIED'];
 if(schema.status==='draft')review.push('PROTOCOL_MAPPING_UNVALIDATED');
 if(write)review.push('HARDWARE_WRITES_DISABLED');
 const rawIdentity=Object.fromEntries(identifiers.filter(h=>h!==null).map(h=>[h,original[h]]));
 const nativeMapping={display_address:display,identity_key:identityKey,mapping_fields:schema.status==='draft'?rawIdentity:values};
 const isS7=schema.id==='SIEMENS_S7';
 const enabled=typed('enabled','boolean');
 // Preserve an explicit polling choice even when the user maps a custom CSV header.
 if(isS7&&enabled!==null)nativeMapping.mapping_fields.pollingEnabled=enabled;
 return {errors,warnings,normalized:{displayAddress:display,nativeMapping,...(automatic?{identifierBlock:identity[0]}:{}),
  point:{point_code:code,name:name||'',data_type:dataType,unit:text('unit'),scale,value_offset:typed('offset','number'),scaling_status:'unconfirmed',review_issues:review,source_row_number:index+1,source_record:original,notes:text('notes')},
  mapping:{read_allowed:read,write_allowed:write},
  defaults:{enabled_default:enabled??(isS7&&read),polling_ms:typed('pollingMs','integer',{min:1,max:2147483647})??1000,write_min:writeMin,write_max:writeMax,confirmation_required:typed('confirmationRequired','boolean')??true,safe_test:safe}
 }};
}
