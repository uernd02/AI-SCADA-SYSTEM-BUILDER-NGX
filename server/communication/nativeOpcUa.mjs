// Host-owned descriptor. Signed opc-ua packages retain their own operation set.
export const nativeOpcUaId='opc-ua-native';
export const isOpcUaProtocol=id=>id==='opc-ua'||id===nativeOpcUaId;
const connectionSchema={type:'object',required:['host','port'],additionalProperties:false,properties:{
  host:{type:'string',minLength:1,maxLength:253},port:{type:'integer',minimum:1,maximum:65535,default:4840},
  endpointPath:{type:'string',maxLength:512},securityProfile:{type:'string',maxLength:128}
}};
const mappingSchema={type:'object',required:['nodeId'],additionalProperties:false,properties:{
  nodeId:{type:'string',title:'OPC UA NodeId',minLength:3,maxLength:1024},
  namespaceUri:{type:'string',title:'Namespace URI',maxLength:1024}
}};
const details={transport:'tcp',connectionSchema,mappingSchema,operations:['read','confirmed-write'],
  dataTypes:['boolean','uint16','int16','uint32','int32','float32','number']};
export const nativeOpcUa={manifest:{protocolId:nativeOpcUaId,version:'1.0.0',displayName:'OPC UA (Read / Write)',...details},
  details,selectable:true};
