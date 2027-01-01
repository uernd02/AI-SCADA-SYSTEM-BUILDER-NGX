import {setDriverPlugins} from '../communication/pluginRegistry.mjs';
import {resolvePackage} from './contract.mjs';
import {driverMetadata,matchDriverVersion,verifyReviewedDriver,verifyStoredDriver} from './driverReview.mjs';
import {driverFormat} from './pluginManifest.mjs';

const keyOf=manifest=>manifest.protocolId+'/'+manifest.version;

// Exported packages are immutable. Only archives added on this installation
// need storage in the runtime project's existing database.
export class RuntimeProtocolCatalog {
  constructor(pool,project,scope){
    this.pool=pool;
    this.project=project;
    this.scope=scope;
    this.entries=new Map();
    this.localDigests=new Set();
  }

  async initialize({manifests,drivers}){
    for(const manifest of manifests){
      const driver=drivers.find(record=>keyOf(record.manifest)===keyOf(manifest));
      const details=driver?.details??await resolvePackage(manifest);
      this.entries.set(keyOf(manifest),{manifest,details,driver});
    }
    await this.pool.query(`CREATE TABLE IF NOT EXISTS public.ngx_runtime_driver_archives (
      protocol_id text NOT NULL, version text NOT NULL, manifest jsonb NOT NULL,
      archive bytea NOT NULL CHECK(octet_length(archive) BETWEEN 1 AND 2097152),
      sha256 text NOT NULL, public_key text NOT NULL, publisher text NOT NULL,
      PRIMARY KEY(protocol_id,version))`);
    await this.loadInstalledDrivers();
  }

  pins(id){
    return [...this.entries.values()].filter(({manifest,driver})=>manifest.protocolId===id&&driver)
      .map(({driver})=>({version:driver.manifest.version,sha256:driver.sha256,publisher:driver.manifest.publisher,public_key:driver.publicKey}));
  }

  async loadInstalledDrivers(){
    const {rows}=await this.pool.query(`SELECT manifest,archive,sha256,public_key FROM public.ngx_runtime_driver_archives
      WHERE NOT (sha256=ANY($1::text[]))`,[[...this.localDigests]]);
    for(const row of rows){
      const driver=await verifyStoredDriver(row);
      matchDriverVersion(driver,this.pins(driver.manifest.protocolId));
      const manifest=driver.registration??driver.manifest;
      this.entries.set(keyOf(manifest),{manifest,details:driver.details,driver});
      this.localDigests.add(driver.sha256);
    }
    const plugins=[...this.entries.values()].filter(({manifest})=>manifest.format===driverFormat)
      .map(({driver})=>({...driver,selectable:true}));
    setDriverPlugins(plugins);
    return plugins;
  }

  async install(archive,sha256){
    const driver=await verifyReviewedDriver(archive,sha256);
    const {protocolId,version,publisher}=driver.manifest;
    const client=await this.pool.connect();
    let alreadyInstalled;
    try{
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('ngx-runtime-package:' || $1))",[protocolId]);
      const {rows}=await client.query('SELECT version,publisher,public_key,sha256 FROM public.ngx_runtime_driver_archives WHERE protocol_id=$1',[protocolId]);
      alreadyInstalled=!!matchDriverVersion(driver,[...this.pins(protocolId),...rows]);
      if(!alreadyInstalled){
        await client.query(`INSERT INTO public.ngx_runtime_driver_archives(protocol_id,version,publisher,public_key,sha256,archive,manifest)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,[protocolId,version,publisher,driver.publicKey,sha256,driver.archive,driver.registration??driver.manifest]);
      }
      await client.query('COMMIT');
    }catch(error){
      await client.query('ROLLBACK');
      throw error;
    }finally{client.release();}
    await this.loadInstalledDrivers();
    return {...driverMetadata(driver),status:'ready',catalogId:protocolId,alreadyInstalled};
  }

  async list(){
    await this.loadInstalledDrivers();
    const {rows:[saved]}=await this.pool.query('SELECT config FROM public.communication_settings WHERE scope=$1',[this.scope]);
    const config=saved?JSON.parse(saved.config):this.project.communication;
    const used=new Set((config?.devices??[]).map(device=>device.protocol+'/'+(device.protocolVersion||'1.0.0')));
    const project={id:this.project.deviceConfigProjectId||this.scope,name:this.project.project?.name||'Runnable project'};
    return [...this.entries.values()].map(({manifest,details,driver})=>({
      manifest,details,name:manifest.displayName,code:details.code,catalogId:manifest.protocolId,
      selectable:true,status:'ready',usage:used.has(keyOf(manifest))?[project]:[],
      ...(driver?{sha256:driver.sha256,signatureStatus:driver.signatureStatus}:{})
    })).sort((a,b)=>a.name.localeCompare(b.name)||a.manifest.version.localeCompare(b.manifest.version,undefined,{numeric:true}));
  }
}
