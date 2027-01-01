import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const sources = JSON.parse(await readFile(new URL('./sources/manifest.json', import.meta.url), 'utf8'));

// Strict CSV reader: quoted commas/newlines, escaped quotes, BOM and CRLF.
// All cells remain strings. No source notes or missing values are rewritten.
export function parseCsv(text) {
 const records = []; let row = [], field = '', quoted = false, closed = false;
 text = text.replace(/^\uFEFF/, '');
 const cell = () => { row.push(field); field = ''; closed = false; };
 const line = () => { cell(); if (row.length !== 1 || row[0] !== '') records.push(row); row = []; };
 for (let i = 0; i < text.length; i++) {
  const ch = text[i];
  if (quoted) {
   if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; closed = true; } }
   else field += ch;
  } else if (ch === ',') cell();
  else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; line(); }
  else if (closed) throw new Error('Unexpected character after closing CSV quote');
  else if (ch === '"') { if (field) throw new Error('Unexpected CSV quote'); quoted = true; }
  else field += ch;
 }
 if (quoted) throw new Error('Unterminated CSV quote');
 if (field || row.length || closed) line();
 const headers = records.shift();
 if (!headers?.length || headers.some(h => !h) || new Set(headers).size !== headers.length) throw new Error('Missing or duplicate CSV headers');
 const rows = records.map((values, i) => {
  if (values.length !== headers.length) throw new Error(`CSV record ${i + 2}: expected ${headers.length} cells, found ${values.length}`);
  return Object.fromEntries(headers.map((h, j) => [h, values[j]]));
 });
 return {headers, rows};
}
const snake = 'register_name,address,address_format,addressing,function_code,data_type,register_count,divide_raw_by,unit,access,enabled,polling_ms,write_requires_confirmation,safe_test,notes'.split(',');
const camel = 'name,address,addressFormat,addressing,functionCode,writeFunctionCode,dataType,registerCount,wordOrder,scale,offset,unit,readAllowed,writeAllowed,enabled,pollingMs,writeMin,writeMax,confirmationRequired,safeTest,notes'.split(',');
export function validateDataset(text, source) {
 const {headers, rows} = parseCsv(text), legacy = headers.includes('register_name');
 const required = legacy ? snake : camel;
 const allowed = [...required, ...(legacy ? ['write_min', 'write_max'] : [])];
 if (required.some(h => !headers.includes(h)) || headers.some(h => !allowed.includes(h))) throw new Error(`${source.file}: unexpected header contract`);
 if (rows.length !== source.rows) throw new Error(`${source.file}: expected ${source.rows} rows, found ${rows.length}`);
 const types = new Set(), functions = new Set(), areas = new Set(), seen = new Set();
 rows.forEach((r, index) => {
  const fail = message => { throw new Error(`${source.file} record ${index + 2}: ${message}`); };
  const pick = (a, b) => r[legacy ? a : b];
  const number = (value, label, integer = false) => {
   if (value === undefined || value === '' || !Number.isFinite(Number(value)) || (integer && !Number.isInteger(Number(value)))) fail(`invalid ${label}`);
   return Number(value);
  };
  const bool = key => { if (!['true','false'].includes(r[key])) fail(`invalid boolean ${key}`); return r[key] === 'true'; };
  if (!pick('register_name', 'name').trim()) fail('empty name');
  if (pick('address_format','addressFormat').toLowerCase() !== 'hex' || !/^[0-9a-f]+$/i.test(r.address) || parseInt(r.address,16) > 65535) fail('invalid hexadecimal address');
  if (r.addressing !== (legacy ? 'wire_zero_based' : 'zero')) fail('unknown address convention');
  const type = pick('data_type','dataType');
  if (!['U16','S16','UINT16','INT16','UINT32','BOOL'].includes(type)) fail('unknown data type');
  types.add(type);
  const count = number(pick('register_count','registerCount'),'register count',true);
  if (count !== (type === 'UINT32' ? 2 : 1)) fail('unexpected register count');
  const scale = number(pick('divide_raw_by','scale'),'scale/divisor'); if (scale <= 0) fail('nonpositive scale/divisor');
  if (!legacy) { number(r.offset,'offset'); if (r.wordOrder !== 'BE') fail('unknown word order'); }
  if (number(pick('polling_ms','pollingMs'),'poll interval',true) <= 0) fail('nonpositive poll interval');
  bool('enabled'); bool(legacy ? 'write_requires_confirmation' : 'confirmationRequired'); bool(legacy ? 'safe_test' : 'safeTest');
  if (legacy && !['read','write'].includes(r.access)) fail('unknown access');
  const read = legacy ? r.access === 'read' : bool('readAllowed');
  const write = legacy ? r.access === 'write' : bool('writeAllowed');
  const readFc = legacy ? (read ? r.function_code : '') : r.functionCode;
  const writeFc = legacy ? (write ? r.function_code : '') : r.writeFunctionCode;
  if (!read && !write) fail('no access permission');
  if (read ? !['1','3','01','03'].includes(readFc) : readFc !== '') fail('read function mismatch');
  if (write ? !['5','6','16','05','06'].includes(writeFc) : writeFc !== '') fail('write function mismatch');
  for (const fc of [readFc,writeFc].filter(Boolean)) functions.add(fc);
  const area = type === 'BOOL' ? 'coil' : 'holding_register'; areas.add(area);
  if ((read && Number(readFc) !== (type === 'BOOL' ? 1 : 3)) || (write && (type === 'BOOL' ? Number(writeFc) !== 5 : ![6,16].includes(Number(writeFc))))) fail('memory area/function mismatch');
  const key = `${area}:${parseInt(r.address,16)}`;
  if (seen.has(key)) fail('duplicate memory area/address'); seen.add(key);
  const min = pick('write_min','writeMin'), max = pick('write_max','writeMax');
  if (min !== undefined && min !== '') number(min,'write minimum');
  if (max !== undefined && max !== '') number(max,'write maximum');
  if (min !== undefined && min !== '' && max !== undefined && max !== '' && Number(min) > Number(max)) fail('inverted write limits');
 });
 return {file:source.file,brand:source.brand,model:source.model,rows:rows.length,headers,format:legacy?'snake_case/divisor':'camelCase/scale',addressConvention:'explicit zero-based hexadecimal wire address',dataTypes:[...types],functionCodes:[...functions],memoryAreas:[...areas],notesPresent:rows.filter(r=>r.notes !== '').length,validated:true};
}
export async function auditSources(directory = new URL('./sources/', import.meta.url)) {
 const datasets = [];
 for (const source of sources) {
  const bytes = await readFile(new URL(encodeURIComponent(source.file), directory));
  if (sha256(bytes) !== source.sha256) throw new Error(`${source.file}: SHA-256 differs from approved source`);
  datasets.push({...validateDataset(bytes.toString('utf8'),source),sha256:source.sha256});
 }
 return {datasets,totalRows:datasets.reduce((sum,d)=>sum+d.rows,0),hardwareVerified:false,registerRowsImported:0};
}
