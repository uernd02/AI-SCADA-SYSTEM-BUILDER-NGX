import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {Pool} from 'pg';
import {databaseConfig} from '../postgresConfig.mjs';
import {assertMainTarget, transaction, verifySchema} from './catalog.mjs';
import {nativeColumns, nativePoint, nativeSchema} from './nativeImport.mjs';
import {configurationProposal, mappingOptions} from '../device-config/mappingWorkflow.mjs';
import {seedRow as row} from './seedRow.mjs';

const filename = 'industrial-models.json';
const source = (await readFile(new URL('./sources/' + filename, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const digest = createHash('sha256').update(source).digest('hex');
export const models = JSON.parse(source);
const profileCode = 'INDUSTRIAL_READOUT';
const code = text => text.toUpperCase().replaceAll('&', ' AND ').replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
const ports = {'RS-232':'RS232', 'RS-485':'RS485', Ethernet:'ETHERNET', 'TTL UART':'TTL_UART'};

export function sourceRow(model, point) {
  const fields = point.mapping ?? {[model.field]:point.value};
  return {name:point.name, pointCode:point.code, dataType:point.dataType, unit:point.unit ?? '', scale:'1',
    access:point.access??'R', enabled:String(point.enabled??false), notes:point.notes,
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value)]))};
}

export async function seedReadoutProfile(client, mode, model, totals, provenance) {
  const {filename, digest, profileCode, profileVersion=1, driverVersion='1.0.0'} = provenance;
  const identityFields = model.identityFields ?? [model.field];
  const pkg = (await client.query(
    `SELECT p.id, p.code, p.protocol_family, v.manifest FROM public.ngx_protocol_packages v
     JOIN device_catalog.protocols p ON p.id=v.protocol_id
     JOIN public.ngx_driver_artifacts a ON (a.adapter_id,a.version)=(v.adapter_id,v.version)
     WHERE v.adapter_id=$1 AND v.version=$2 AND v.selectable AND p.is_active FOR SHARE OF p,v,a`, [model.protocol,driverVersion])).rows[0];
  assert.ok(pkg, 'Install and enable ' + model.protocol + ' ' + driverVersion + ' before seeding.');
  assert.equal(pkg.code, code(model.protocol));
  const type = await row(client, mode, 'device_types', {code:code(model.type)}, {name:model.type, is_active:true});
  const brand = await row(client, mode, 'device_brands', {code:code(model.brand)}, {name:model.brand, is_active:true});
  const port = await row(client, mode, 'physical_interfaces', {code:ports[model.port]}, {name:model.port, is_active:true});
  const typeBrand = await row(client, mode, 'device_type_brands', {device_type_id:type.id, device_brand_id:brand.id});
  const modelCode = code(model.model);
  // A matching user-created model cannot silently be adopted by a source-backed profile.
  const collisions = (await client.query(
    `SELECT m.id, EXISTS (SELECT FROM device_catalog.device_protocol_support s
      JOIN device_catalog.device_model_profiles f ON f.device_protocol_support_id=s.id
      WHERE s.device_model_id=m.id AND s.protocol_id=$3 AND f.profile_code=$4 AND f.source_file=$5) AS owned
     FROM device_catalog.device_models m JOIN device_catalog.device_type_brands b ON b.id=m.device_type_brand_id
     WHERE b.device_brand_id=$1 AND (m.model_code=$2 OR lower(m.model_name)=lower($6))`,
    [brand.id, modelCode, pkg.id, profileCode, filename, model.model])).rows;
  assert.ok(collisions.length <= 1 && collisions.every(r => r.owned), 'Existing model conflicts with ' + model.brand + ' ' + model.model);
  const device = await row(client, mode, 'device_models', {device_type_brand_id:typeBrand.id, model_code:modelCode}, {model_name:model.model, is_active:true});
  const support = await row(client, mode, 'device_protocol_support',
    {device_model_id:device.id, protocol_id:pkg.id, physical_interface_id:port.id}, {notes:model.setup});
  const definition = {mappingSchema:pkg.manifest.mappingSchema, identityFields, dataTypes:pkg.manifest.dataTypes};
  const registered = await row(client, mode, 'protocol_import_schemas',
    {protocol_id:pkg.id, device_protocol_support_id:support.id, version:profileVersion}, {schema_definition:definition});
  const schema = nativeSchema(pkg, registered);
  const f = await row(client, mode, 'device_model_profiles', {device_protocol_support_id:support.id, profile_code:profileCode, version:profileVersion},
    {name:provenance.name??(model.brand + ' ' + model.model + ' readouts'), source_file:filename, source_sha256:digest, source_row_count:model.points.length,
      mapping_schema:schema, hardware_writes_enabled:false});
  const points = [];
  for (const [i, point] of model.points.entries()) {
    const original = sourceRow(model, point);
    const columns = nativeColumns(Object.keys(original), undefined, schema);
    const parsed = nativePoint(original, columns, i, schema, identityFields);
    assert.deepEqual(parsed.errors, [], model.model + ' ' + point.code + ': ' + parsed.errors.join(' '));
    const n = parsed.normalized;
    const {point_code, ...pointData} = n.point;
    const stored = await row(client, mode, 'device_profile_points', {device_model_profile_id:f.id, point_code},
      {...pointData, scaling_status:'source_defined'});
    const mapping = await row(client, mode, 'protocol_point_mappings', {device_profile_point_id:stored.id}, n.mapping);
    await row(client, mode, 'native_point_mappings', {protocol_point_mapping_id:mapping.id}, n.nativeMapping);
    await row(client, mode, 'device_profile_point_defaults', {device_profile_point_id:stored.id}, n.defaults);
    points.push(stored);
    totals.points++;
  }
  const evidence = points.map(p => ({row:p.source_row_number, field:'notes', text:p.notes}));
  let reference;
  for (const [i, item] of model.sources.entries()) {
    reference = await row(client, mode, 'device_profile_sources', {device_model_profile_id:f.id, source_code:'REFERENCE_' + (i + 1)},
      {source_kind:'manual_reference', title:item.name, url:item.url, evidence_filename:filename, evidence_sha256:digest, evidence,
        notes:'References document the model and protocol. SHA-256 identifies the local UTF-8/LF seed file. Evidence rows are numbered within this model.'});
    totals.sources++;
  }
  for (const [i, point] of model.points.entries()) {
    for (const flag of point.flags ?? []) {
      await row(client, mode, 'device_point_value_definitions', {device_profile_point_id:points[i].id, definition_code:flag.code},
        {definition_kind:'bit', raw_value:1, bit_offset:flag.bit, bit_width:1, meaning:flag.meaning, source_id:reference.id,
          source_row_number:i+1, source_field:'notes', evidence_text:flag.evidence, source_usage:'documented'});
      totals.values++;
    }
  }
  totals.models++;
  return support.id;
}

export async function industrialCatalog(client, mode) {
  assert.ok(['apply','verify'].includes(mode));
  assert.equal((await verifySchema(client)).version, 4, 'Native catalog schema v4 required');
  const totals = {models:0,points:0,sources:0,values:0};
  const supportIds = [];
  for (const model of models) supportIds.push(await seedReadoutProfile(client, mode, model, totals, {filename, digest, profileCode}));
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  return {totals, supportIds};
}

export async function verifyConfigurationProposals(client, supportIds) {
  const options = await mappingOptions(client);
  const project = {id:randomUUID(),revision:1,state:{}};
  for (const [i, model] of models.entries()) {
    const selected = options.filter(o=>o.supportId===supportIds[i] && o.model===model.model &&
      o.brand===model.brand && o.protocol===model.protocol && o.version==='1.0.0' &&
      o.profile===model.brand + ' ' + model.model + ' readouts');
    assert.equal(selected.length,1,'Expected one selectable profile for ' + model.model);
    const option = selected[0];
    // Proposal validation has no transport side effects. Use an unattached project.
    const connection = option.manifest.transport==='tcp' ? {host:'localhost'} : {serialPath:'COM39'};
    const result = await configurationProposal(client, project, {...option,connection,deviceId:randomUUID(),name:'CatalogTest'});
    assert.deepEqual(result.errors,[],model.model + ': ' + result.errors.join(', '));
    assert.equal(result.added,model.points.length);
    assert.deepEqual(result.rows.map(r=>r.driverFields),model.points.map(p=>({[model.field]:p.value})));
    for (const [j, mapping] of result.rows.entries()) {
      assert.equal(mapping.type,model.points[j].dataType);
      assert.equal(mapping.unit || null,model.points[j].unit || null);
      assert.equal(mapping.access,'read');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, option, target, ...extra] = process.argv.slice(2);
  assert.ok(['apply','verify'].includes(mode) && option==='--database' && target && !extra.length,
    'Usage: node server/device-knowledge-catalog/industrial-seed.mjs apply|verify --database EXACT_DB_NAME');
  const config = databaseConfig(), pool = new Pool({...config, max:1});
  try {
    const result = await transaction(pool, async client => {
      await assertMainTarget(client, config, target);
      const first = await industrialCatalog(client, mode);
      if (mode === 'apply') assert.deepEqual(await industrialCatalog(client, 'verify'), first);
      await verifyConfigurationProposals(client, first.supportIds);
      return first.totals;
    });
    console.log(JSON.stringify({mode,...result}));
  } finally {
    await pool.end();
  }
}
