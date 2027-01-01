// Use JSON Pointer for discovered fields so punctuation in a device's keys stays literal.
export function mqttPointerValue(payload,path){
  if(!path)return payload;
  return path.slice(1).split('/').reduce((node,part)=>{
    const key=part.replaceAll('~1','/').replaceAll('~0','~');
    return node!==null && typeof node==='object' && Object.hasOwn(node,key)?node[key]:undefined;
  },payload);
}

export function mqttTopicFilter(value){
  if(typeof value!=='string'||!value.length||value.length>512||/[\u0000-\u001f]/u.test(value))
    throw new Error('Supply an MQTT subscription topic (up to 512 characters).');
  const levels=value.split('/');
  if(levels.some((part,i)=>part.includes('+') && part!=='+' || part.includes('#') && (part!=='#'||i!==levels.length-1)))
    throw new Error('Invalid MQTT topic filter. Use + for a level or # for the final level.');
  return value;
}

export function validateMqttPublish(topic,message){
  if(typeof topic!=='string'||!topic.length||topic.length>512||/[+#\u0000-\u001f]/u.test(topic)||!topic.isWellFormed())
    throw new Error('Enter a concrete publish topic (up to 512 characters, without + or #).');
  if(typeof message!=='string'||!message.length||!message.isWellFormed()||Buffer.byteLength(message,'utf8')>64*1024)
    throw new Error('Enter a UTF-8 message of up to 64 KiB.');
}

export function mqttDirectory(){
  const rows=new Map();
  function observe(topic,payload){
    let visited=0;
    function visit(value,path,depth){
      if(++visited>1024||depth>12||path.length>160)return;
      if(value!==null&&typeof value==='object'){
        for(const key of Object.keys(value)){
          if(visited>=1024)break;
          visit(value[key],path+'/'+key.replaceAll('~','~0').replaceAll('/','~1'),depth+1);
        }
        return;
      }
      const type=typeof value;
      if(!['number','string','boolean'].includes(type)||type==='number'&&!Number.isFinite(value))return;
      const nodeId=JSON.stringify([topic,path]);
      if(!rows.has(nodeId)&&rows.size>=128)return;
      rows.set(nodeId,{nodeId,topic,path,name:path?path.slice(1):topic,type,access:'read',quality:'good',
        value:type==='string'?value.slice(0,4096):value,timestamp:Date.now()});
    }
    if(topic.length<=512)visit(payload,'',0);
  }
  return {observe,points:()=>Array.from(rows.values())};
}
