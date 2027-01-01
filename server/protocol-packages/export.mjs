import {readFile} from 'node:fs/promises';
import {deploymentPackages,exportDriverArchives} from '../communication/deployment.mjs';
import {bacnetMstpRuntimeFiles,dnp3TcpRuntimeFiles,ethercatRuntimeFiles,ethernetIpRuntimeFiles} from './pluginManifest.mjs';

const root=new URL('../../',import.meta.url);
export const protocolRuntimeDependencies=['mqtt','modbus-serial','serialport','node-opcua'];
const managerFiles=[
  'src/features/protocol-management/ProtocolManager.tsx',
  'src/features/protocol-management/RuntimeProtocolManagement.tsx',
  ...['contract.mjs','pluginManifest.mjs','archive.mjs','driverZip.mjs',
    'driverReview.mjs','runtimeApi.mjs','runtimeCatalog.mjs'].map(name=>'server/protocol-packages/'+name),
  // These host adapters also serve packages installed after the project is exported.
  ...[...ethercatRuntimeFiles,'rawTcpDriver.mjs','rawTcpProfile.mjs','rawTcpLayout.mjs','nativeOpcUa.mjs','opcUaNodeId.mjs','opcUaDriver.mjs','opcUaSession.mjs',
    'opcUaDiscovery.mjs',...bacnetMstpRuntimeFiles.filter(name=>name!=='serialBus.mjs'),
    ...dnp3TcpRuntimeFiles,...ethernetIpRuntimeFiles].map(name=>'server/communication/'+name),
];

export async function protocolExportFiles(project){
  const packages=await deploymentPackages(project);
  const publishers=JSON.parse(await readFile(new URL('./trusted-publishers.json',import.meta.url),'utf8'));
  const files=await Promise.all(managerFiles.map(async name=>({name,data:await readFile(new URL(name,root))})));
  files.push({name:'server/communication/required-protocols.json',data:JSON.stringify(packages,null,2)});
  return [...files,...exportDriverArchives(project,packages,publishers)];
}
