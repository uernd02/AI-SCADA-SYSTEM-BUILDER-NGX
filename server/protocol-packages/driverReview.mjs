import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {readJsonRequest} from '../readJsonRequest.mjs';
import {decodeArchiveBase64,verifyDriverArchive} from './archive.mjs';
import {packageError} from './contract.mjs';
import {MAX_DRIVER_ARCHIVE} from './driverZip.mjs';

export function driverMetadata({manifest,details,sha256,signatureStatus,publicKeyFingerprint}){
  return {manifest,details,sha256,signatureStatus,publicKeyFingerprint};
}

export async function readDriverUpload(req){
  const body=await readJsonRequest(req,4*Math.ceil(MAX_DRIVER_ARCHIVE/3)+1024);
  return {archive:decodeArchiveBase64(body?.archiveBase64),sha256:body.sha256};
}

export async function previewDriver(archive){
  const driver=await verifyDriverArchive(archive);
  const result=driverMetadata(driver);
  if(driver.registration?.protocolId==='siemens-s7'){
    result.details={...result.details,transport:'tcp',mappingSchema:{type:'object',properties:{
      s7Area:{enum:['DB','I','Q','M']},dbNumber:{type:'integer',minimum:1,maximum:65535},
      byteOffset:{type:'integer',minimum:0,maximum:65535},bitOffset:{type:'integer',minimum:0,maximum:7}
    }}};
  }
  if(driver.registration?.protocolId==='mqtt'){
    result.details={...result.details,transport:'tcp',mappingSchema:{type:'object',properties:{topic:{type:'string'},path:{type:'string'}}}};
  }
  if(driver.registration?.protocolId==='modbus-tcp'){
    result.details={...result.details,transport:'tcp',mappingSchema:{type:'object',properties:{
      area:{type:'string',enum:['holding','input','coil','discrete']},
      address:{type:'integer',minimum:0,maximum:65535},
      byteOrder:{type:'string',enum:['ABCD','CDAB','BADC','DCBA']},
      scale:{type:'number'},offset:{type:'number'}
    }}};
  }
  return result;
}

export async function verifyReviewedDriver(archive,sha256){
  const driver=await verifyDriverArchive(archive);
  if(driver.sha256!==sha256)throw packageError('The upload differs from its preview. Preview it again.',409);
  return driver;
}

export function matchDriverVersion(driver,versions){
  if(versions.some(v=>v.publisher!==driver.manifest.publisher||v.public_key!==driver.publicKey)){
    throw packageError('Protocol ID is already owned by another publisher or signing key.',409);
  }
  const previous=versions.find(v=>v.version===driver.manifest.version);
  if(previous&&previous.sha256!==driver.sha256){
    throw packageError('A different package already exists at this version. Choose a new version.',409);
  }
  return previous;
}

// The database pin restores exactly the reviewed archive after an application restart.
export async function verifyStoredDriver(row,cache){
  if(!row.archive||!row.public_key||row.sha256!==createHash('sha256').update(row.archive).digest('hex'))throw packageError('Stored driver artifact integrity check failed.',409);
  const cacheKey=row.sha256+'|'+row.public_key;
  let driver=cache?.get(cacheKey);
  if(!driver){
    driver=await verifyDriverArchive(row.archive,{publicKey:row.public_key});
    if(cache){
      if(cache.size>=16)cache.delete(cache.keys().next().value);
      cache.set(cacheKey,driver);
    }
  }
  if(!isDeepStrictEqual(row.manifest,driver.registration??driver.manifest))throw packageError('Stored manifest differs from signed artifact.',409);
  return {...driver,selectable:row.selectable,catalogId:row.catalogId};
}
