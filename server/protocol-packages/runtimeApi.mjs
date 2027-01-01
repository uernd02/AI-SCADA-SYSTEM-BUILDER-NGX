import {Pool} from 'pg';
import {scopeOf} from '../auth/api.mjs';
import {readRuntimePackages} from '../communication/deployment.mjs';
import {databaseConfig} from '../postgresConfig.mjs';
import {packageError} from './contract.mjs';
import {previewDriver,readDriverUpload} from './driverReview.mjs';
import {RuntimeProtocolCatalog} from './runtimeCatalog.mjs';

const base='/api/runtime/protocol-packages';

export function createRuntimeProtocolApi({project,pool:provided}){
  const pool=provided||new Pool({...databaseConfig(),max:2});
  const scope=scopeOf(project),catalog=new RuntimeProtocolCatalog(pool,project,scope);
  let ready;
  const initialize=()=>ready??=readRuntimePackages().then(bundle=>catalog.initialize(bundle)).catch(error=>{ready=undefined;throw error;});
  async function handle(req,route){
    if(!req.authUser)throw packageError('Please log in.',401);
    if(!req.authUser.is_admin||req.eventScope!==scope)throw packageError('Project Admin access is required.',403);
    await initialize();
    if(route===base&&req.method==='GET')return catalog.list();
    if(route===base||req.method!=='POST')throw packageError('Method not allowed.',405);
    const {archive,sha256}=await readDriverUpload(req);
    return route===base+'/preview'?previewDriver(archive):catalog.install(archive,sha256);
  }
  const api=(req,res,next)=>{
    const route=req.url?.split('?')[0];
    if(![base,base+'/preview',base+'/install'].includes(route))return next();
    res.setHeader('Content-Type','application/json');
    res.setHeader('Cache-Control','no-store');
    void handle(req,route).then(result=>res.end(JSON.stringify(result))).catch(error=>{
      res.statusCode=error.status||400;
      res.end(JSON.stringify({error:error.message}));
    });
  };
  api.initialize=initialize;
  api.loadInstalledDrivers=()=>catalog.loadInstalledDrivers();
  api.close=()=>provided?Promise.resolve():pool.end();
  return api;
}
