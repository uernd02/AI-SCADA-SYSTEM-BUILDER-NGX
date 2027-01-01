// Deterministic per-session ramp/toggle; explicit test provenance in manager snapshots.
export function openGeneratedDriver(device,mappings,receive,signal){
  let tick=0,closed=false;
  return {close(){closed=true;},async poll(){
    if(closed||signal?.aborted)throw new Error('Generator disconnected.');
    for(const mapping of mappings){
      const g=mapping.generator;let value=g.value;
      if(g.mode==='ramp')value=Math.min(g.max,g.min+(tick%(Math.ceil((g.max-g.min)/g.step)+1))*g.step);
      if(g.mode==='random')value=g.min+Math.random()*(g.max-g.min);
      if(g.mode==='toggle')value=tick%2===0?g.value:!g.value;
      if(typeof value==='number')value=value*mapping.scale+mapping.offset;
      receive(mapping,value);
    }tick++;
  }};
}
