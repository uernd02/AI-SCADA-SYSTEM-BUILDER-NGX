import {isDeepStrictEqual} from 'node:util';
import {driverMetadata as metadata,matchDriverVersion,previewDriver,readDriverUpload,verifyReviewedDriver,verifyStoredDriver} from './driverReview.mjs';
import {driverFormat} from './pluginManifest.mjs';
import {readJsonRequest} from '../readJsonRequest.mjs';
import {resolvePackage,packageError} from './contract.mjs';
import {migrateCommunicationCatalog} from './migrate.mjs';

const usage=`SELECT DISTINCT p.id,p.name FROM public.ngx_builder_projects p
 JOIN public.communication_settings s ON s.scope=p.auth_scope
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.config::jsonb->'devices')='array' THEN s.config::jsonb->'devices' ELSE '[]'::jsonb END) AS d
 WHERE d->>'protocol'=$1 AND coalesce(d->>'protocolVersion','1.0.0')=$2
 UNION
 SELECT p.id,p.name FROM public.ngx_builder_projects p JOIN public.ngx_project_device_configs d ON d.project_id=p.id
 WHERE (d.protocol=$1 OR ($1='modbus-rtu' AND d.protocol='modbus-rtu-rs485')) AND (d.protocol_version=$2 OR
   (d.protocol_version IS NULL AND $1='modbus-rtu' AND $2='1.0.0'))
 ORDER BY name,id`;

export class ProtocolCatalog {
  constructor(pool){this.pool=pool;this.cache=new Map();}
  async verifyRow(row){
    return verifyStoredDriver(row,this.cache);
  }
  async installedPlugins(){
    const {rows}=await this.pool.query(`SELECT v.manifest,v.selectable,v.protocol_id AS "catalogId",a.archive,a.sha256,a.public_key
      FROM public.ngx_protocol_packages v LEFT JOIN public.ngx_driver_artifacts a USING(adapter_id,version)
      WHERE v.manifest->>'format'=$1 ORDER BY v.adapter_id,v.version`,[driverFormat]);
    // list() exposes a per-version error to the administrator. Healthy versions
    // remain discoverable even if another version cannot pass verification.
    const records=await Promise.allSettled(rows.map(row=>this.verifyRow(row)));
    return records.filter(record=>record.status==='fulfilled').map(record=>record.value);
  }
  async preview(archive){
    return previewDriver(archive);
  }
  async install(archive,sha256){
    const driver=await verifyReviewedDriver(archive,sha256);
    if(driver.registration){
      const installed=await this.register(driver.registration,driver);
      return {...metadata(driver),status:installed.status,catalogId:installed.catalogId,alreadyInstalled:installed.alreadyInstalled};
    }
    const {manifest,details}=driver;
    return this.mutate(manifest.protocolId,async c=>{
      const versions=(await c.query(`SELECT v.version,v.manifest->>'publisher' AS publisher,v.selectable,v.protocol_id AS "catalogId",a.sha256,a.public_key
        FROM public.ngx_protocol_packages v LEFT JOIN public.ngx_driver_artifacts a USING(adapter_id,version)
        WHERE v.adapter_id=$1`,[manifest.protocolId])).rows;
      const previous=matchDriverVersion(driver,versions);
      if(previous){
        return {...metadata(driver),status:previous.selectable?'ready':'disabled',catalogId:previous.catalogId,alreadyInstalled:true};
      }
      await c.query('INSERT INTO device_catalog.protocols(code,name,protocol_family) VALUES($1,$2,$3) ON CONFLICT(code) DO NOTHING',[details.code,manifest.displayName.trim(),details.family]);
      // Existing catalog codes keep their family, ID and device-model associations.
      const catalog=(await c.query('SELECT id FROM device_catalog.protocols WHERE code=$1',[details.code])).rows[0];
      await c.query('INSERT INTO public.ngx_protocol_packages(protocol_id,version,adapter_id,manifest) VALUES($1,$2,$3,$4)',[catalog.id,manifest.version,manifest.protocolId,manifest]);
      await c.query('INSERT INTO public.ngx_driver_artifacts(adapter_id,version,archive,sha256,public_key) VALUES($1,$2,$3,$4,$5)',[manifest.protocolId,manifest.version,driver.archive,driver.sha256,driver.publicKey]);
      return {...metadata(driver),status:'ready',catalogId:catalog.id,alreadyInstalled:false};
    });
  }
  async list(){
    const rows=(await this.pool.query(`SELECT p.id AS "catalogId",p.name,p.code,v.manifest,v.selectable,a.archive,a.sha256,a.public_key
      FROM device_catalog.protocols p LEFT JOIN public.ngx_protocol_packages v ON v.protocol_id=p.id
      LEFT JOIN public.ngx_driver_artifacts a ON a.adapter_id=v.adapter_id AND a.version=v.version ORDER BY p.name,v.version`)).rows;
    return Promise.all(rows.map(async record=>{
      const {archive,public_key,...row}=record;
      if(!row.manifest)return {...row,status:'unregistered',usage:[]};
      const projects=(await this.pool.query(usage,[row.manifest.protocolId,row.manifest.version])).rows;
      try{
        const info=row.manifest.format===driverFormat||archive?metadata(await this.verifyRow(record)):{details:await resolvePackage(row.manifest)};
        // Catalog consumers use the original built-in descriptor for native tag mappings.
        return {...row,...info,manifest:row.manifest,usage:projects,status:row.selectable?'ready':'disabled'};
      }
      catch(e){return {...row,usage:projects,status:'unavailable',error:e.message};}
    }));
  }
  async register(manifest,verifiedDriver){
    if(manifest?.format===driverFormat)throw packageError('Upload the signed .ngxdriver archive to install a driver.');
    const details=await resolvePackage(manifest);
    return this.mutate(manifest.protocolId,async c=>{
      await c.query('INSERT INTO device_catalog.protocols(code,name,protocol_family) VALUES($1,$2,$3) ON CONFLICT(code) DO NOTHING',
        [details.code,manifest.displayName.trim(),details.family]);
      const id=(await c.query('SELECT id,protocol_family FROM device_catalog.protocols WHERE code=$1',[details.code])).rows[0];
      if(id.protocol_family && id.protocol_family!==details.family)throw packageError('Catalog protocol family conflicts with this adapter.',409);
      const r=await c.query('INSERT INTO public.ngx_protocol_packages(protocol_id,version,adapter_id,manifest) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING version',[id.id,manifest.version,manifest.protocolId,manifest]);
      let selectable=true;
      let alreadyInstalled=false;
      if(!r.rowCount){
        if(!verifiedDriver)throw packageError('This protocol version is already registered.',409);
        const {rows:[existing]}=await c.query('SELECT manifest,selectable FROM public.ngx_protocol_packages WHERE adapter_id=$1 AND version=$2 AND protocol_id=$3',[manifest.protocolId,manifest.version,id.id]);
        if(!existing||!isDeepStrictEqual(existing.manifest,manifest))throw packageError('A different registration already exists for this protocol version.',409);
        selectable=existing.selectable;
      }
      if(verifiedDriver){
        const pin=await c.query('INSERT INTO public.ngx_driver_artifacts(adapter_id,version,archive,sha256,public_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [manifest.protocolId,manifest.version,verifiedDriver.archive,verifiedDriver.sha256,verifiedDriver.publicKey]);
        if(!pin.rowCount){
          const {rows:[stored]}=await c.query('SELECT sha256,public_key FROM public.ngx_driver_artifacts WHERE adapter_id=$1 AND version=$2',[manifest.protocolId,manifest.version]);
          if(stored.sha256!==verifiedDriver.sha256||stored.public_key!==verifiedDriver.publicKey)throw packageError('A different package already exists at this version.',409);
          alreadyInstalled=true;
        }
      }
      if(r.rowCount&&manifest.version==='1.0.0'){
        await c.query(`UPDATE public.communication_settings s SET config=jsonb_set(s.config::jsonb,'{devices}',(
          SELECT jsonb_agg(CASE WHEN d->>'protocol'=$1 AND NOT(d ? 'protocolVersion')
          THEN d||jsonb_build_object('protocolVersion',$2::text,'catalogProtocolId',$3::text) ELSE d END ORDER BY i)
          FROM jsonb_array_elements(s.config::jsonb->'devices') WITH ORDINALITY e(d,i)))::text
          WHERE (s.config::jsonb->'devices') @> jsonb_build_array(jsonb_build_object('protocol',$1::text))`,[manifest.protocolId,manifest.version,id.id]);
      }
      return {manifest,details,status:selectable?'ready':'disabled',catalogId:id.id,...(verifiedDriver?{alreadyInstalled}:{})};
    });
  }
  async change(id,version,action){
    if(!['enable','disable','remove'].includes(action))throw packageError('Unknown protocol action.');
    return this.mutate(id,async c=>{
      const row=(await c.query(`SELECT v.manifest,a.archive,a.sha256,a.public_key FROM public.ngx_protocol_packages v
        LEFT JOIN public.ngx_driver_artifacts a USING(adapter_id,version) WHERE v.adapter_id=$1 AND v.version=$2 FOR UPDATE OF v`,[id,version])).rows[0];
      if(!row)throw packageError('Protocol version not found.',404);
      if(action==='remove'){
        const projects=(await c.query(usage,[id,version])).rows;
        if(projects.length)throw packageError('Version is used by: '+projects.map(p=>p.name).join(', '),409);
        await c.query('DELETE FROM public.ngx_protocol_packages WHERE adapter_id=$1 AND version=$2',[id,version]);
      }else{
        if(action==='enable'){
          if(row.manifest.format===driverFormat||row.archive)await this.verifyRow(row);
          else await resolvePackage(row.manifest);
        }
        await c.query('UPDATE public.ngx_protocol_packages SET selectable=$3 WHERE adapter_id=$1 AND version=$2',[id,version,action==='enable']);
      }
      return {ok:true};
    });
  }
  async mutate(id,action){
    const c=await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT pg_advisory_xact_lock(hashtext('ngx-package:' || $1))",[id]);
      const result=await action(c);await c.query('COMMIT');return result;
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
}
export function protocolRoutes(pool,projects){
  let ready;
  const service=new ProtocolCatalog(pool);
  async function initialize(){
    await projects.repository().initialize();
    await (ready??=migrateCommunicationCatalog(pool).catch(e=>{ready=undefined;throw e;}));
  }
  async function routes(req,res,url){
    const path=url.pathname,base='/api/device-builder/protocol-packages';
    if(![base,base+'/preview',base+'/install'].includes(path))return false;
    // The enclosing builder API verifies the Admin role and builder scope before routing.
    await initialize();
    let result;
    if(path!==base){
      if(req.method!=='POST')throw packageError('Method not allowed.',405);
      const {archive,sha256}=await readDriverUpload(req);
      result=path.endsWith('/preview')?await service.preview(archive):await service.install(archive,sha256);
    }else if(req.method==='GET')result=await service.list();
    else if(req.method==='POST')result=await service.register(await readJsonRequest(req,16384));
    else if(req.method==='PATCH'){
      const body=await readJsonRequest(req,2048);
      result=await service.change(body.protocolId,body.version,body.action);
    }else throw packageError('Method not allowed.',405);
    res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));return true;
  }
  routes.initialize=initialize;
  return routes;
}
