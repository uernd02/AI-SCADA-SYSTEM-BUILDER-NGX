import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {configurationProposal, mappingOptions} from '../device-config/mappingWorkflow.mjs';
import {verifySchema} from './catalog.mjs';
import {seedReadoutProfile} from './industrial-seed.mjs';
import {seedRow} from './seedRow.mjs';

const modelName = 'LMV-D3-MFT-RM';
const manual = 'https://pgtech.com.vn/upload/files/Operation_Manual_V2_2.pdf';
const datasheet = 'https://www.belimo.com/mam/general-documents/datasheets/en-us/belimo_LMV-D3-MFT_datasheet_en-us.pdf';

export async function belimoController(client, mode) {
  const filename = 'belimo-t24-v02bac.json';
  const source = (await readFile(new URL('./sources/' + filename, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const {objects, url, source:title} = JSON.parse(source);
  const model = {
    type:'VAV controller', brand:'BELIMO', model:'T24-V02BAC', port:'RS-485', protocol:'bacnet-mstp',
    identityFields:['objectType', 'objectInstance', 'propertyId'], sources:[{name:title, url}],
    setup:'The T24-V02BAC room controller is the BACnet MS/TP endpoint for connected BELIMO VAV-Compact devices, ' +
      'including LMV-D3-MFT-RM on MP-Bus. Slot 1 and slot 2 identify controller inputs. Confirm the installed ' +
      'actuator assigned to each slot during commissioning.',
    points:objects.map(({name, type, instance, unit, notes, access}) => ({
      name, code:name.toUpperCase(), dataType:[3, 5].includes(type) ? 'boolean' : 'number', unit, notes,
      access:access??'R', enabled:true, mapping:{objectType:type, objectInstance:instance, propertyId:85}
    }))
  };
  const totals = {models:0, points:0, sources:0, values:0};
  const digest = createHash('sha256').update(source).digest('hex');
  const name='BELIMO T24-V02BAC process points (v3)', driverVersion='1.1.1';
  const supportId = await seedReadoutProfile(client, mode, model, totals, {filename, digest, name, profileCode:'T24_BACNET_READOUT', profileVersion:3, driverVersion});
  const options = (await mappingOptions(client)).filter(o => o.supportId === supportId && o.version === driverVersion &&
    o.profile === name && o.protocol === model.protocol);
  assert.equal(options.length, 1, 'Expected the T24-V02BAC readout profile in the model picker');
  const option = options[0];
  const proposal = await configurationProposal(client, {id:randomUUID(), state:{}, revision:1}, {
    ...option, deviceId:randomUUID(), name:'Controller',
    connection:{serialPath:'COM40', baudRate:38400, localMac:0, targetMac:1, deviceInstance:264457}
  });
  assert.deepEqual(proposal.errors, []);
  assert.equal(proposal.added, model.points.length);
  for (const [i, row] of proposal.rows.entries()) {
    const point = model.points[i];
    assert.equal(row.access, point.access==='RW'?'read-write':'read');
    assert.equal(row.type, point.dataType);
    assert.equal(row.displayName, point.name);
    assert.deepEqual([row.driverFields.objectType, row.driverFields.objectInstance, row.driverFields.propertyId],
      [point.mapping.objectType, point.mapping.objectInstance, 85]);
  }
  return {model:option.model, modelId:option.modelId, supportId, profileId:option.profileId,
    protocol:option.protocol, version:option.version, readOnlyPoints:model.points.filter(p=>p.access==='R').length,
    readWritePoints:model.points.filter(p=>p.access==='RW').length};
}

export async function belimoVav(client, mode) {
  await verifySchema(client);
  const record = (table, identity, data) => seedRow(client, mode, table, identity, data);
  const type = await record('device_types', {code:'VAV_CONTROLLER'}, {name:'VAV controller', is_active:true});
  const brand = await record('device_brands', {code:'BELIMO'}, {name:'BELIMO', is_active:true});
  const association = await record('device_type_brands', {device_type_id:type.id, device_brand_id:brand.id});
  const model = await record('device_models', {device_type_brand_id:association.id, model_code:modelName}, {
    model_name:modelName, series:'VAV-Compact D3', is_active:true,
    description:'24 V AC/DC VAV controller with differential pressure sensor and 5 Nm damper actuator. ' +
      'The native digital interface is MP-Bus. For BACnet MS/TP, use the BACnet endpoint of a compatible ' +
      'gateway or room controller. See BELIMO Room Control Module Operation Manual v2.2, pp. 3–6: ' + manual
  });
  const protocol = await record('protocols', {code:'MP_BUS'}, {name:'MP-Bus', protocol_family:'MP_BUS', is_active:true});
  const physical = await record('physical_interfaces', {code:'MP_BUS'}, {name:'MP-Bus', is_active:true});
  const support = await record('device_protocol_support', {
    device_model_id:model.id, protocol_id:protocol.id, physical_interface_id:physical.id
  }, {
    notes:'The UK24BAC gateway and the T24-V42BAC/T24-V02BAC room controllers expose BACnet objects. ' +
      'Commission the BACnet MAC and device instance on the gateway or controller. Select process points ' +
      'from its object map for the connected MP-Bus address. See the model manual and BELIMO gateway listing: ' + datasheet
  });
  return {brandId:brand.id, modelId:model.id, model:model.model_name, nativeProtocol:protocol.name,
    supportId:support.id, hardwareStatus:support.support_status};
}
