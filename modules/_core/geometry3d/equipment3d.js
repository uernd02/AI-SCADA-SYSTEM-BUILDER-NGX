/**
 * V2 reusable Studio parts. Coordinates are metres. The simulation source
 * supplies geometry only. Identity, transforms and readings belong to the
 * current project, never to the order of the scene's nodes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { machine, workshop } from './plant-models.js';
import { oilSkid } from './plant-oil.js';
import { isAutomationKind, createAutomationEquipment3D } from './automation3d.js';

const SIZES = [
  [1, 1, 1], [.83, .86, .83], [1.22, 1, 1], [1, 1.24, 1], [1.2, 1.1, 1.18],
];
const ACCENTS = ['iron','amber','gold','rust','aqua','green','sky','blue','white','amber','motor',
  'blue','aqua','green','amber','motor','red','sky','white','hot','aqua'];

// These are the V6 assembly seats. Source ids are used to retrieve a particular
// mesh from this kit, not for editing, selection or telemetry.
const SEATS = [
  ['FT-101','meter'], ['XV-101','valve'], ['XV-102','valve'],
  ['FT-102','meter'], ['XV-103','valve'], ['XV-104','valve'],
  ['PT-101','transmitter'], ['PT-102','transmitter'],
  ['CP-101','cabinet'], ['CP-102','cabinet'],
];

export function equipmentSpec(node, component) {
  const code = [component?.id, component?.code, component?.slug, node.componentId]
    .find((key) => /^v6-[a-z]+-\d+$/i.test(key));
  if (code) {
    const meta = node.styleOverrides?.v6 || {};
    const [, kind, version] = code.toLowerCase().split('-');
    const variant = Number(version);
    const projectId = Number(meta.projectId) || 0;
    const label = String(node.label || meta.assetId || component?.name || kind);
    return {
      kind, variant, projectId, label,
      assetId: meta.assetId, areaId: meta.areaId,
      nodeId: node.nodeId,
      isOil: projectId === 1 && meta.areaId === 'A01' && variant === 1,
    };
  }

  const v6 = component?.metadata?.v6;
  if (v6 && isAutomationKind(v6.kind)) {
    const meta = node?.styleOverrides?.v6 || {};
    return {
      kind: String(v6.kind).toLowerCase(),
      variant: Number(v6.variant) || 1,
      projectId: Number(meta.projectId) || 0,
      label: String(node?.label || component?.name || v6.model || v6.kind),
      assetId: meta.assetId,
      areaId: meta.areaId,
      nodeId: node?.nodeId,
      isOil: false,
      isAutomation: true,
      brand: v6.brand || component?.manufacturer || '',
      model: v6.model || component?.modelNumber || '',
      shortBrand: v6.shortBrand || v6.brand || component?.manufacturer || '',
      shortModel: v6.shortModel || v6.model || component?.modelNumber || '',
      formFactor: v6.formFactor || '',
      accentHex: v6.accentHex || '#009999',
      bodyHex: v6.bodyHex || '#2c353d',
      panelHex: v6.panelHex || '#35404a',
      protocols: Array.isArray(v6.protocols) ? v6.protocols : [],
    };
  }

  return null;
}

// Each machine remains individually selectable. Merge only rigid surfaces of
// equal finish. Existing LCD canvases, instanced fasteners and moving groups
// keep their independent materials and local transforms.
function batchRigid(group) {
  group.updateWorldMatrix(true, true);
  const inv = group.matrixWorld.clone().invert();
  const batches = new Map();
  function visit(o) {
    if (o.userData.movingNeedle || o.userData.positionPercent || o.name === 'part_status_led' || o.name === 'part_rotor') return;
    if (o.isMesh && !o.isInstancedMesh && !Array.isArray(o.material) && !o.material.map &&
        o.geometry.index && Object.keys(o.geometry.attributes).sort().join(',') === 'normal,position,uv') {
      if (!batches.has(o.material)) batches.set(o.material, []);
      batches.get(o.material).push(o);
    }
    o.children.forEach(visit);
  }
  visit(group);
  for (const [material, meshes] of batches) {
    if (meshes.length < 2) continue;
    const parts = meshes.map(m => m.geometry.clone().applyMatrix4(
      new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld)));
    const geometry = mergeGeometries(parts);
    parts.forEach(g => g.dispose());
    if (!geometry) continue;
    for (const m of meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    const merged = new THREE.Mesh(geometry, material);
    merged.name = material.name;
    group.add(merged);
  }
}

function shadows(group) {
  group.traverse(m => {
    if (m.isMesh && !m.material?.map) {
      m.castShadow = m.receiveShadow = true;
    }
  });
}

export function buildSkidKit(specs) {
  const seats = SEATS.map(([id, kind]) => specs.find(s => s?.isOil && s.assetId === id && s.kind === kind));
  if (seats.some(s => !s)) return null;
  const byNode = new Map();
  const base = new THREE.Group();
  base.name = 'V6 reference metering skid';
  // The assembly factory expects a local array; never reorder the user scene.
  const devices = seats.map(s => ({ id: s.assetId, kind: s.kind, nodeId: s.nodeId, tags: [{unit: 'm³/h'}] }));
  oilSkid(devices, base, (d, part) => {
    const center = part.position.clone();
    part.position.x = part.position.z = 0;
    const carrier = new THREE.Group();
    carrier.add(part);
    byNode.set(d.nodeId, { carrier, center });
  });
  batchRigid(base);
  shadows(base);
  const links = new Set([
    'XV-101/FT-101/fluid', 'FT-101/PT-101/fluid', 'PT-101/XV-102/fluid',
    'XV-103/FT-102/fluid', 'FT-102/PT-102/fluid', 'PT-102/XV-104/fluid',
    'PT-101/CP-101/signal','PT-102/CP-102/signal','CP-101/CP-102/signal',
  ]);
  return { base, byNode, links };
}

// The structural kit depicts the original routing. Once seats are edited,
// hide the fixed reference piping rather than suggesting it is still connected.
export function skidAligned(kit, entries) {
  if (!kit) return false;
  let offset;
  for (const [nodeId, { center }] of kit.byNode) {
    const root = entries.get(nodeId)?.root;
    if (!root || root.quaternion.angleTo(new THREE.Quaternion()) > .0001 ||
      root.scale.distanceTo(new THREE.Vector3(1,1,1)) > .0001) return false;
    const delta = root.position.clone().sub(new THREE.Vector3(center.x, 0, center.z));
    if (offset && delta.distanceTo(offset) > .005) return false;
    offset = delta;
  }
  kit.base.position.copy(offset);
  return true;
}

function addMountingFeet(group, accent, kind) {
  const {box,rod} = workshop(group);
  box('iron',0,.048,0,2.08,.096,1.56);
  for (const side of [-1,1]) {
    box(accent,0,.056,side*.78,2.08,.045,.014);
    for(const k of [-1,1]) {
      rod('steel',k*.963,.11,side*.715,.038,.028,'y',6);
      rod('dark',k*.963,.13,side*.715,.017,.014);
    }
  }
  if (kind === 'transmitter') {
    rod('steel',0,1.05,0,.033,.33);
    rod('bronze',0,1.15,0,.053,.059,'y',6);
    // V6 already supplies two pipe halves at the datum above the base.
  }
}

function addFunctionalParts(group, kind, extent) {
  // The lamp is neutral until a valid binding supplies a status.
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(.036, 12, 8),
    new THREE.MeshStandardMaterial({color:0x54616c, roughness:.35}));
  lamp.name = 'part_status_led';
  lamp.position.set(.33, .058, .797);
  group.add(lamp);
  if (kind === 'pump') {
    const rotor = new THREE.Group();
    rotor.name = 'part_rotor';
    rotor.userData.spinAxis = 'x';
    const { rod, box } = workshop(rotor);
    rod('steel', 0, 0, 0, .052, .024, 'x', 20);
    for (let i = 0; i < 4; i++) {
      const vane = box('bright', .012, 0, 0, .006, .022, .22);
      vane.rotation.x = (i * Math.PI) / 4;
    }
    // Exact rear motor shaft hub center in model space:
    // makePump() is placed at (0.018, 0.17, 0) scale 0.73 inside machineGroup (y + 0.096);
    // motor rear cap is at local (1.28, 0.68, 0) -> (0.956, 0.7624, 0).
    rotor.position.set(.018 + 1.285 * .73, .17 + .68 * .73 + .096, 0);
    group.add(rotor);
  } else if (kind === 'compressor' || kind === 'generator') {
    const rotor = new THREE.Group();
    rotor.name = 'part_rotor';
    rotor.userData.spinAxis = 'x';
    const { rod, box } = workshop(rotor);
    rod('steel', 0, 0, 0, .072, .032, 'x', 20);
    for (let i = 0; i < 4; i++) {
      const vane = box('bright', .014, 0, 0, .008, .03, .34);
      vane.rotation.x = (i * Math.PI) / 4;
    }
    // Horizontal drum shaft axis in model space: y = 0.988 + 0.096, right end cap x = 0.779 + 0.433*0.34
    rotor.position.set(.779 + .433 * .34 + .012, .988 + .096, 0);
    group.add(rotor);
  }
}

// Preserve local state per node. An empty binding clears the display. Never
// fabricate a process value, substitute a pressure for flow or imply 0% open.
function attachReadouts(group, spec) {
  const screens = [], indicators = [], travel = [];
  group.traverse(c => {
    if (c.userData.setReading) screens.push(c.userData.setReading);
    if (c.userData.indicate) indicators.push(c.userData.indicate);
    if (c.userData.positionPercent) travel.push(c);
    if (c.userData.assetId) c.userData.assetId=spec.nodeId;
  });
  if (!screens.length && !indicators.length) return;
  let last;
  group.userData.showReading = value => {
    if (last === value) return;
    last = value;
    screens.forEach(render => render(value));
    indicators.forEach(render => render(value === null ? '—' : Math.round(value)));
    travel.forEach(dial => {
      dial.visible = value !== null;
      if (value !== null) dial.userData.positionPercent(value);
    });
  };
  group.userData.showReading(null);
}

// Shared, deterministic finish swatches. Red and blue vary with small-scale
// machining marks, green also drives the roughness channel. No remote textures.
export function studioFinishes() {
  function grain(brushed) {
    const n=256, data=new Uint8Array(n*n*4);
    let seed=brushed ? 71 : 53;
    const rand=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
    for (let y=0;y<n;y++) {
      const line=brushed ? rand()*18 : 0;
      for (let x=0;x<n;x++) {
        const i=(y*n+x)*4;
        const value=250-line-rand()*(brushed ? 9 : 15);
        data[i]=data[i+1]=data[i+2]=value;
        data[i+3]=255;
      }
    }
    const texture=new THREE.DataTexture(data,n,n);
    texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
    texture.minFilter=THREE.LinearMipmapLinearFilter;
    texture.magFilter=THREE.LinearFilter;
    texture.anisotropy=4;
    texture.generateMipmaps=true;
    texture.repeat.set(3,3);
    texture.needsUpdate=true;
    return texture;
  }
  const steel=grain(true), paint=grain(false);
  steel.userData={...steel.userData,_sharedTemplateTexture:true};
  paint.userData={...paint.userData,_sharedTemplateTexture:true};
  return {
    apply(group) {
      group.traverse(m=>{
        const p=m.material;
        if (!p?.isMeshStandardMaterial || p.map || !p.name || p.emissive?.getHex()) return;
        if (p.metalness>.56) {
          p.map=steel;
          p.roughnessMap=steel;
          if (p.name==='steel') {
            p.color.setHex(0xaebbc2);
            p.metalness=.82;
            p.roughness=.26;
          }
        } else if (p.metalness>.22) {
          p.map=paint;
          p.roughnessMap=paint;
          if (p.name==='gold') p.color.setHex(0xdf951d);
        }
      });
    },
    dispose() {steel.dispose();paint.dispose();}
  };
}

// Bevel long folded sheet sections and smooth the visible contour of large
// drums. Leave bolt heads, moving pointers and imported models untouched.
function roundWorkshopSurfaces(group) {
  group.traverse(m=>{
    if (!m.isMesh || m.isInstancedMesh || m.material?.map) return;
    const geo=m.geometry, p=geo.parameters;
    if (geo.type==='CylinderGeometry' && p.radialSegments>=18 && p.radialSegments<56 &&
        Math.max(p.radiusTop,p.radiusBottom)>.115) {
      m.geometry=new THREE.CylinderGeometry(p.radiusTop,p.radiusBottom,p.height,56,p.heightSegments,p.openEnded,p.thetaStart,p.thetaLength);
      geo.dispose();
    }
    if (geo.type!=='BoxGeometry' || p.widthSegments>1 || p.heightSegments>1 || p.depthSegments>1 || Math.max(p.width,p.height,p.depth)<.18) return;
    const dims=[p.width,p.height,p.depth];
    const r=Math.min(.013,Math.min(...dims)*.16);
    if (r<.002) return;
    const edge=new THREE.BoxGeometry(1,1,1,3,3,3);
    const {position,normal}=edge.attributes;
    for(let i=0;i<position.count;i++) {
      const n=new THREE.Vector3().fromBufferAttribute(position,i);
      const v=n.clone();
      for(let a=0;a<3;a++) {
        const t=n.getComponent(a),sign=Math.sign(t);
        v.setComponent(a,sign*(dims[a]/2-r));
        n.setComponent(a,Math.abs(t)>.4 ? sign : 0);
      }
      n.normalize();
      v.addScaledVector(n,r);
      position.setXYZ(i,v.x,v.y,v.z);
      normal.setXYZ(i,n.x,n.y,n.z);
    }
    m.geometry=edge;
    geo.dispose();
  });
}

// Physical tag plates use the authored local identifier. They carry no
// invented process value, rating, certification or vendor identification.
function tagPlate(group,tag,x,y,z,width) {
  if (typeof document==='undefined' || !tag) return;
  const canvas=document.createElement('canvas');
  canvas.width=512;canvas.height=120;
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle='#d4d9d8';ctx.fillRect(0,0,512,120);
  ctx.fillStyle='#152733';ctx.fillRect(5,5,502,110);
  ctx.fillStyle='#ecf2ef';ctx.font='bold 70px monospace';ctx.textAlign='center';
  ctx.fillText(String(tag).slice(0,20),256,84,425);
  ctx.fillStyle='#899aa2';
  ctx.fillRect(17,53,14,14);ctx.fillRect(481,53,14,14);
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  map.anisotropy=8;
  const plate=new THREE.Mesh(new THREE.PlaneGeometry(width,width*120/512),
    new THREE.MeshStandardMaterial({map,metalness:.22,roughness:.45}));
  plate.position.set(x,y,z);
  group.add(plate);
}

// Fine fittings use local coordinates of the existing V6 body. Keep the
// added fixed surfaces separate from original animated subassemblies.
function furnish(group,spec) {
  const {kind:k}=spec;
  const {box,rod,path,flange,hoop,link,motor}=workshop(group);
  const sides=[-1,1], tau=Math.PI*2;
  function bolt(x,y,z,r=.017,axis='z') {
    const dy=axis==='y'?r*.6:0, dz=axis==='z'?r*.6:0;
    rod('iron',x,y,z,r*1.38,r*.32,axis,10);
    rod('bright',x,y+dy,z+dz,r,r,axis,6);
  }
  function fasten(x,y,z,r,n,size,axis='z') {
    for (let i=0;i<n;i++) {
      const a=tau*(i+.5)/n, q=r*Math.sin(a);
      bolt(x+r*Math.cos(a),y+(axis==='z'?q:0),z+(axis==='y'?q:0),size,axis);
    }
  }
  function pipe(x,y,z,points,r=.018,color='steel') {
    path(color,r,points.map(([a,b,c])=>[a+x,b+y,c+z]),.075,10);
  }
  function grate(x,y,z,w,h,slats=13) {
    box('black',x,y,z,w,h,.014);
    for(let i=0;i<slats;i++) {
      box('zinc',x,y+((i+.5)/slats-.5)*h,z+.011,w*.97,h/slats*.6,.012).rotation.x=.34;
    }
    for(const sign of sides)box('steel',x+w*.5*sign,y,z+.012,.018,h+.02,.024);
  }
  function junction(x,y,z,w=.31,h=.23) {
    box('iron',x,y,z,w,h,.094);
    box('zinc',x,y,z+.052,w*.95,h*.96,.014);
    for (const a of sides) for (const b of sides) bolt(x+a*w*.39,y+b*h*.34,z+.061,.009);
    for (const a of sides) rod('steel',x+a*w*.27,y-h/2-.015,z,.026,.042,'y',6);
    tagPlate(group,spec.label,x,y,z+.061,w*.72);
  }
  function baseFoot(x,y,z) {
    box('iron',x,y+.012,z,.21,.024,.145);
    for (const a of sides) bolt(x+a*.08,y+.026,z,.013,'y');
  }
  if (['tank','filter','mixer','separator','boiler'].includes(k)) {
    const r=k==='filter'?.46:.66,h=k==='tank'?2.04:1.42;
    // Rolled can seams, top flange, inspection hatch and level indicator.
    for (const q of [.18,.68,.989]) {
      hoop('iron',0,.54+h*q-.03,0,r+.002,.007,'y');
      hoop('zinc',0,.54+h*q+.036,0,r+.002,.007,'y');
    }
    if (k!=='mixer') {
      rod('steel',0,h+.89,0,.217,.028,'y',48);
      rod('seal',0,h+.904,0,.211,.009,'y',48);
      fasten(0,h+.943,0,.187,12,.016,'y');
      pipe(0,h+.94,0,[[-.09,0,0],[-.09,.078,0],[.09,.078,0],[.09,0,0]],.012);
    }
    for (const a of sides) for (const b of sides) baseFoot(a*r*.605,0,b*r*.605);
    for(let i=0;i<=20;i++) {
      const y=.54+h*(.11+.037*i);
      box('bright',-.149,y,r+.028,i%5?.02:.044,.005,.006);
    }
    for (const q of [.1,.87]) {
      rod('iron',-.21,.54+h*q,r-.033,.044,.124,'z');
      bolt(-.21,.54+h*q,r+.043,.014);
    }
    const x=.146,y=.54+h*.404;
    rod('steel',x,y,r,.175,.24,'z',48);
    rod('iron',x,y,r+.103,.211,.039,'z',48);
    rod('bright',x,y,r+.129,.204,.022,'z',48);
    rod('zinc',x,y,r+.144,.154,.016,'z',48);
    fasten(x,y,r+.143,.18,12,.014);
    pipe(x,y,r+.16,[[-.07,0,0],[-.07,0,.06],[.07,0,.06],[.07,0,0]],.013);
    box('dark',.092,.54+h*.79,r+(k==='filter'?.026:-.003),.333,.118,.049);
    tagPlate(group,spec.label,.092,.54+h*.79,r+(k==='filter'?.052:.023),.318);
    pipe(.44,0,0,[[.03,.4,0],[.03,.39,.29],[.15,.39,.29],[.15,h+.56,.29],[-.14,h+.56,.29]],.021);
    for (const q of [.46,.81]) {
      rod('bronze',.59,.54+h*q,.29,.04,.065,'y',6);
      rod('bright',.59,.54+h*q+.037,.29,.035,.01);
    }
    if(k==='boiler') {
      for(const q of [.705,.795,1.49,1.6])rod('steel',-.4,h+q,0,.159,.023);
      rod('seal',-.4,h+1.611,0,.11,.005);
    }
    if(k==='separator') {
      rod('steel',0,.162,0,.068,.32);
      flange(0,.085,0,.096,'y');
      rod('bronze',0,.19,.077,.049,.085,'z',6);
      hoop('red',0,.19,.131,.091,.012);
    }
    if(k==='mixer') {
      rod('zinc',0,h+.81,0,.184,.075);
      fasten(0,h+.852,0,.153,10,.013,'y');
      pipe(0,h+1.26,0,[[.26,.04,0],[.56,.04,0],[.56,-.57,0],[.36,-.57,0]],.017,'black');
    }
  } else if (['generator','compressor','heater','chiller','dryer','mill'].includes(k)) {
    const r=k==='mill'?.66:.433;
    for(const side of sides) {
      const x=side*.47;
      for (const z of sides) {
        baseFoot(x,.256,z*.404);
        box('zinc',x,.414,z*.408,.185,.19,.023);
      }
      for(const q of [-.032,.032])hoop('steel',x+q,.988,0,r+.012,.011,'x');
    }
    for(const x of [-.74,.74]) for(const y of [.07,.18]) bolt(x,y,.592,.021);
    if(k==='generator'||k==='compressor') {
      for(const side of sides) {
        const z=side*.343;
        rod('steel',0,1.61,z,.047,1.22,'x');
        for(let i=-2;i<=2;i++) {
          const x=i*.206;
          rod('zinc',x,1.49,z,.034,.21);
          rod('iron',x,1.613,z,.059,.056,'x',12);
          bolt(x,1.50,z+.034,.014);
        }
      }
      for(const x of [-.49,.41]) rod('zinc',x,1.86,0,.084,.03,'x');
      grate(-.466,1.014,.462,.468,.362,15);
      junction(.062,.896,.442,.287,.232);
      pipe(0,0,.475,[[.128,.765,0],[.128,.332,0],[.61,.332,0],[.61,.433,0]],.015,'black');
      if(k==='compressor') {
        rod('steel',-.777,1.37,.36,.089,.92);
        flange(-.777,1.71,.36,.117,'y',6);
        pipe(0,0,0,[[-.777,1.82,.36],[-.777,1.94,.36],[-.45,1.94,.36],[-.45,1.62,.36]],.026);
      }
    } else if(k==='heater'||k==='chiller') {
      for(const side of sides) {
        flange(side*.39,1.523,0,.128,'y',8);
        rod('bronze',side*.39,1.713,.09,.037,.129,'z',6);
      }
      for(let j=0;j<4;j++) {
        const z=.417-j*.018;
        pipe(0,.92+j*.079,z,[[-.56,0,-.143],[-.56,0,.047],[.56,0,.047],[.56,0,-.143]],.022,k==='chiller'?'copper':'steel');
      }
      junction(-.32,.529,.435);
      pipe(0,0,.435,[[-.398,.418,0],[-.398,.322,0],[.62,.322,0],[.62,.845,0]],.014,'seal');
      if (k==='chiller') grate(0,.137,.59,1.21,.188,8);
    } else {
      for(let i=0;i<44;i++) {
        const a=i*tau/44;
        box('zinc',.516,.988+Math.cos(a)*(r+.052),Math.sin(a)*(r+.052),.113,.046,.031).rotation.x=a;
      }
      for (const side of sides)rod('iron',side*.425,.42,.602,.112,.202,'x');
      box('iron',-.24,.293,.691,.722,.07,.446);
      box('amber',.267,.473,.703,.281,.352,.314);
      grate(.267,.474,.866,.192,.238,10);
    }
  } else if (['fan','ahu'].includes(k)) {
    const x=k==='ahu'?-.31:0;
    hoop('steel',x,1.054,.693,.532,.032);
    fasten(x,1.054,.543,.563,12,.018);
    for (let j=0;j<10;j++) {
      const a=tau*j/10;
      link('iron',[x,1.054,.732],[x+.53*Math.cos(a),1.054+.53*Math.sin(a),.732],.008,8);
    }
    for(const s of sides){
      box('zinc',0,1.047+s*.64,.522,1.765,.045,.029);
      box('zinc',s*.849,1.047,.524,.045,1.272,.029);
      for(const q of sides)baseFoot(q*.71,0,s*.49);
    }
    box('black',.882,1.045,0,.036,1.18,.92);
    for(let j=-11;j<=11;j++)box('zinc',.909,1.045,j*.038,.046,1.143,.012);
    if(k==='ahu')junction(.536,1.322,.531,.384,.38);
    else junction(.648,1.491,.547,.285,.245);
  } else if (k==='crane') {
    // Box girders, end carriages, drive gear and reeved spreader block.
    for(const side of sides) {
      for(const z of sides) {
        baseFoot(.883*side,0,.681*z);
        box('iron',side*.883,.149,z*.681,.173,.123,.17);
        box('zinc',side*.883,2.56,z*.676,.161,.423,.141);
        for(const y of [2.41,2.51,2.61,2.71])bolt(side*.883,y,z*.753,.019);
        rod('dark',side*.242,2.742,z*.597,.097,.127,'z');
        rod('steel',side*.242,2.742,z*.67,.061,.043,'z');
        bolt(side*.242,2.742,z*.693);
        box('iron',side*.623,1.169,z*.363,.056,.612,.026);
      }
      for (const h of [2.718,2.91])box('amber',0,h,.61*side,2.052,.028,.294);
      box('dark',0,2.933,.61*side,1.957,.026,.092);
      for(let i=-7;i<=7;i++){
        const x=i*.125;
        box('amber',x,2.813,.705*side,.014,.162,.039);
        if (side>0)bolt(x,2.818,.693,.012);
      }
      box('steel',0,2.829,side*.77,2.081,.051,.149);
      for(let x=-1;x<=1;x+=.25) rod('steel',x,2.988,side*.833,.011,.301);
      for(const y of [3.006,3.131])rod('steel',0,y,.833*side,.012,2.034,'x');
      for (let y=.972;y<1.42;y+=.123) {
        box('zinc',side*.701,y,0,.019,.019,.699);
      }
      for(const x of [-.3,.3]) {
        rod('steel',side*.715,1.16,x,.015,.581);
        box('iron',side*.705,1.162,x,.023,.251,.037);
      }
      box('iron',0,1.51,side*.373,1.41,.074,.032);
      for(let j=-5;j<=5;j++)bolt(j*.112,1.51,side*.397,.013);
    }
    for(const x of [.747,1.018])rod('steel',x,1.422,.622,.018,2.758);
    for(const z of [-.302,.302]) {
      rod('iron',0,2.502,z,.125,.545,'x');
      for (let i=-7;i<=7;i++)hoop('zinc',i*.034,2.502,z,.126,.009,'x');
      for(const x of [-.263,.263]) {
        rod('iron',x,1.637,z,.095,.085,'z');
        rod('bright',x,1.637,z+.051,.052,.021,'z');
        bolt(x,1.637,z+.061);
      }
    }
    motor(0,3.019,0,.693,'motor');
    box('steel',0,2.905,0,.786,.126,.576);
    junction(-.88,1.234,.778,.232,.354);
    pipe(-.88,0,.724,[[-.063,1.042,.052],[-.063,.905,.052],[0,.905,.052],[0,.094,.052]],.015,'seal');
    tagPlate(group,spec.label,0,2.817,.735,.492);
  } else if (k==='hoist') {
    // Twin rails, trolley, grooved rope drum and travelling hook.
    for (const a of sides) {
      for(const b of sides) {
        const x=a*.841,z=b*.476;
        baseFoot(x,0,z);
        box('motor',x,1.242,z,.128,2.48,.094);
        link('steel',[x,1.952,z],[a*.52,2.395,z],.025);
        box('dark',a*.28,2.407,z,.198,.268,.191);
        rod('steel',a*.28,2.413,z+.108,.093,.043,'z');
        bolt(a*.28,2.413,z+.136,.029);
      }
      box('motor',a*.845,2.404,0,.171,.171,1.148);
      box('amber',0,2.415,a*.471,2,.163,.083);
      for(const y of [2.343,2.502])box('gold',0,y,a*.471,2,.026,.192);
      box('dark',a*.371,2.266,0,.053,.365,.827);
      for (const x of [-.27,.27]) {
        rod('dark',x,1.689,a*.083,.013,1.182);
        rod('zinc',x,1.147,a*.083,.11,.066,'z');
      }
    }
    rod('steel',0,2.152,0,.196,.732,'x',48);
    for(let i=-13;i<=13;i++)hoop('iron',i*.025,2.152,0,.194,.012,'x');
    for(const side of sides) {
      rod('motor',side*.319,2.152,0,.222,.05,'x',48);
      box('gold',0,1.118,side*.119,.711,.195,.04);
      for (const x of [-.267,0,.267])bolt(x,1.118,side*.146,.025);
    }
    motor(0,2.678,0,.831,'motor');
    box('iron',0,2.479,0,.707,.08,.689);
    rod('iron',0,.982,0,.075,.122);
    pipe(0,.948,0,[[0,0,0],[.008,-.128,0],[.142,-.256,0],[.112,-.374,0],[0,-.421,0],[-.12,-.383,0],[-.166,-.26,0],[-.149,-.206,0]],.054,'zinc');
    link('dark',[-.144,.726,0],[.003,.832,0],.014);
    junction(.841,1.318,.536,.234,.368);
    pipe(.841,0,.536,[[.073,1.133,0],[.146,.894,0],[.14,.443,0],[0,.138,0]],.016,'seal');
    tagPlate(group,spec.label,0,2.416,.526,.349);
  } else if (k==='robot') {
    const joints=[[0,.618],[-.427,1.631],[.677,1.896],[.69,1.34]];
    for(const [i,[x,y]] of joints.entries()) {
      const r=.155-i*.031;
      fasten(x,y,.235,r*.78,8,.011-i*.0012);
      hoop('dark',x,y,.227,r*.97,.009);
      rod('iron',x,y,.25,r*.36,.016,'z',6);
      rod('dark',x,y,-.274,r,.151,'z');
      for(const j of [-1,1])hoop('zinc',x,y,-.263+j*.053,r+.002,.005);
      if (i<2) {
        const [xx,yy]=joints[i+1];
        link('amber',[x,y,.091],[xx,yy,.091],.081);
        link('amber',[x,y,-.089],[xx,yy,-.089],.081);
        link('zinc',[x,y,-.192],[xx,yy,-.192],.022);
      }
    }
    fasten(0,.251,0,.417,12,.024,'y');
    for(const y of [.265,.315,.519,.575])rod(y===.315?'iron':'amber',0,y,0,.367,.028,'y',48);
    box('iron',.692,1.276,0,.312,.066,.192);
    for (const x of [.585,.797]) {
      box('steel',x,1.063,0,.056,.084,.158);
      bolt(x,1.228,.072,.015);
      bolt(x,1.161,.072,.015);
    }
    pipe(0,0,0,[[.28,.201,-.22],[.33,.627,-.344],[-.279,1.125,-.31],[-.416,1.601,-.322]],.022,'seal');
    pipe(0,0,0,[[-.427,1.646,-.297],[-.337,1.931,-.273],[.687,2.08,-.236],[.84,1.873,-.248],[.738,1.324,-.155]],.024,'black');
    junction(-.22,.322,.284,.218,.162);
  }
  else if (['drive','inverter','switchgear','battery','cabinet'].includes(k)) {
    const n=k==='switchgear'?3:2,w=1.66/n;
    for(let i=0;i<n;i++) {
      const x=(i-(n-1)/2)*1.692/n;
      for(const s of sides) {
        box('iron',x+w*.486*s,1.02,.408,.011,1.83,.033);
        for(const t of sides) bolt(x+w*.413*s,1.01+t*.83,.436,.012);
        for(const y of [.321,1.493]) {
          rod('steel',x-w*.477,y+s*.085,.408,.023,.034);
          rod('seal',x-w*.477,y+s*.061,.408,.022,.012);
        }
      }
      if (k==='battery') {
        for(let j=0;j<7;j++) {
          const y=.29+j*.212;
          for(const s of sides) {
            box('zinc',x+.332*s,y,.594,.013,.121,.022);
            bolt(x+.332*s,y+.062,.607,.009);
            bolt(x+.332*s,y-.062,.607,.009);
            rod(s===1?'red':'black',x+.15*s,y,.608,.023,.054,'z');
            rod('copper',x+.15*s,y,.642,.013,.021,'z',6);
            if (j!==6) pipe(x+.15*s,y,.653,[[0,0,0],[0,0,.052],[0,.212,.052],[0,.212,0]],.013,s===1?'red':'black');
          }
          box('iron',x,y,.593,.168,.079,.008);
          tagPlate(group,'M'+(j+1),x,y,.6,.144);
        }
        tagPlate(group,spec.label,x,1.778,.436,w*.583);
      } else {
        // Recessed HMI, gasket, captive screws, controls, mechanical latch.
        box('dark',x,1.439,.482,w*.529,.339,.021);
        box('seal',x,1.453,.491,w*.46,.251,.016);
        box('navy',x,1.452,.502,w*.402,.212,.013);
        for(const s of sides)for(const t of sides)bolt(x+s*.239*w,1.439+t*.141,.497,.008);
        tagPlate(group,spec.label,x,1.501,.512,w*.38);
        for (let j=-2;j<=2;j++) {
          box(j===-2?'green':j===2?'red':'iron',x+j*w*.074,1.311,.503,w*.056,.034,.015);
          box('bright',x+j*w*.074,1.312,.512,w*.023,.003,.003);
        }
        for(let j=-1;j<=1;j++){
          const cx=x+j*w*.14;
          rod('seal',cx,1.079,.448,.039,.032,'z');
          hoop('bright',cx,1.079,.467,.031,.004);
          box('dark',cx,1.156,.434,.073,.021,.008);
        }
        box('seal',x+w*.342,.828,.446,.064,.298,.031);
        rod('steel',x+w*.342,.931,.498,.023,.017,'z');
        box('iron',x+w*.342,.929,.51,.019,.004,.005);
        for (const s of sides)bolt(x+s*.305*w,.099,.412,.014);
        if(k==='drive'||k==='inverter') {
          grate(x,.47,.449,w*.573,.394,18);
          const hz=k==='drive'?1.413:.79;
          for(let j=-5;j<=5;j++)box('zinc',x+.055*j,hz,-.459,.026,.795,.129);
          if(k==='drive'){
            box('iron',x,.859,.443,.257,.23,.025);
            for (let row=-1;row<=1;row++)for(let j=-1;j<=1;j++) {
              box(row===1&&j===0?'aqua':'zinc',x+.061*j,.863+row*.057,.464,.049,.043,.019);
            }
          } else {
            rod('gold',x,.815,.464,.09,.056,'z');
            rod('red',x,.815,.497,.069,.024,'z');
            box('red',x,.816,.524,.041,.146,.057).rotation.z=.73;
          }
        } else if (k==='switchgear') {
          box('dark',x,.744,.445,.212,.297,.027);
          for (const a of sides) {
            box('zinc',x+a*.041,.666,.465,.056,.037,.022);
            rod('rust',x,2.039+a*.037,0,.105,.054,'y',24,.078);
          }
          box('steel',x,.811,.466,.165,.123,.024);
          box('black',x,.809,.492,.078,.084,.048);
          box('iron',x,.809,.529,.104,.032,.047).rotation.x=-.253;
          for (const a of sides)bolt(x+a*.046,2.286,.056,.018);
        } else {
          box('zinc',x,.76,.441,.318,.19,.024);
          for (let row=0;row<5;row++)box('iron',x,.704+.024*row,.457,.248,.008,.004);
        }
      }
      for(const a of sides) {
        const cx=x+w*.271*a;
        rod('iron',cx,1.971,-.215,.054,.029,'y',6);
        rod('zinc',cx,2.004,-.215,.039,.051,'y',12);
        pipe(cx,2.023,-.215,[[0,0,0],[0,.09,0],[0,.09,-.347],[0,-1.892,-.347]],.018,'seal');
        for (const y of [.45,1.51])box('zinc',cx,y,-.48,.058,.019,.19);
      }
      if(k!=='battery') {
        box('steel',x,1.784,.434,.298,.104,.008);
        tagPlate(group,'ABC'[i]+' · '+k.toUpperCase(),x,1.784,.44,.278);
      }
    }
    for (const sign of sides) {
      const x=.84*sign;
      box('iron',x,1.049,0,.024,1.747,.738);
      box('zinc',x+sign*.014,1.049,0,.015,1.714,.709);
      for (const y of [.521,1.558]) {
        box('black',x+sign*.027,y,0,.01,.378,.501);
        for (let i=-7;i<=7;i++)
          box('steel',x+sign*.036,y+i*.024,0,.023,.014,.491).rotation.z=-.537*sign;
      }
    }
  } else if (k==='transformer') {
    for(const side of sides) {
      for(const z of sides) {
        baseFoot(side*.783,0,z*.512);
        hoop('iron',.746*side,1.724,.461*z,.076,.024);
        for(let j=-4;j<=4;j++)bolt(j*.173,1.687,z*.531,.021,'y');
        rod('steel',.755*side,.937,.492*z,.051,1.417);
      }
      for (const y of [.403,1.395]) {
        rod('zinc',0,y,.664*side,.054,1.597,'x');
        for(const x of sides) rod('iron',x*.716,y,.547*side,.058,.294,'z');
      }
      rod('iron',side*.786,1.93,-.381,.256,.032,'x');
      hoop('bright',side*.813,1.93,-.381,.214,.014,'x');
    }
    for(const x of [-.44,0,.44]) {
      rod('steel',x,1.697,.24,.139,.025);
      fasten(x,1.717,.24,.117,6,.017,'y');
      rod('bronze',x,2.276,.24,.063,.046,'y',6);
      box('copper',x,2.315,.24,.044,.063,.16);
      bolt(x,2.31,.328,.023);
    }
    pipe(.686,0,0,[[0,1.931,-.26],[.223,1.931,-.26],[.223,.414,-.26],[0,.414,-.26]],.034);
    junction(.187,.849,.657,.426,.315);
    pipe(.08,.669,.655,[[0,0,0],[0,-.127,0],[-.824,-.127,0],[-.824,-.583,0]],.022,'black');
  } else if (k==='solar') {
    const rack=new THREE.Group();
    const solar=workshop(rack);
    rack.position.y=1.04;rack.rotation.x=.425;
    group.add(rack);
    for(const a of sides) {
      solar.box('steel',0,.038,.703*a,1.967,.047,.031);
      solar.box('steel',.979*a,.038,0,.026,.047,1.432);
      solar.box('zinc',a*.66,-.071,0,.063,.08,1.446);
      baseFoot(a*.66,0,0);
      link('steel',[a*.66,.12,0],[a*.66,.761,.536],.029);
      for(const z of sides)solar.box('iron',a*.66,.062,.689*z,.089,.022,.064);
    }
    for (let j=-4;j<=4;j++) for(let i=-1;i<=1;i++)
      solar.box('zinc',j*.213+i*.057,.051,0,.002,.002,1.37);
    for(let i=-20;i<=20;i++)solar.box('sky',0,.05,.033*i,1.897,.002,.0009);
    solar.box('black',0,-.084,.287,.331,.065,.204);
    for(const a of sides)
      pipe(0,0,0,[[a*.097,.868,.214],[a*.097,.691,.214],[a*.639,.691,.214],[a*.639,.694,.028],[a*.639,.102,.028]],.013,'seal');
    junction(.66,.328,.053,.227,.214);
  }
  else if (['roller','conveyor','camera','filler','feeder'].includes(k)) {
    for (const a of sides) {
      box('steel',0,.568,a*.41,1.938,.032,.074);
      box('zinc',0,.84,a*.466,2.013,.042,.061);
      box('iron',0,.386,a*.396,1.438,.062,.049);
      for (const s of sides) {
        baseFoot(a*.70,0,s*.396);
        box('iron',a*.70,.12,s*.396,.075,.198,.078);
        bolt(a*.7,.397,s*.431,.016);
      }
      for(let i=-4;i<=4;i++) {
        const x=i*.21;
        rod('dark',x,.742,a*.508,.059,.019,'z',16);
        rod('steel',x,.742,a*.523,.037,.026,'z',18);
        rod('iron',x,.742,a*.539,.018,.014,'z',6);
      }
      for(let i=-1;i<=1;i++) {
        rod('steel',i*.815,.912,a*.452,.019,.208);
        rod('dark',i*.815,.967,a*.452,.028,.03);
      }
      rod('steel',0,.996,a*.453,.019,1.863,'x');
    }
    junction(-.522,.455,.45,.324,.211);
    pipe(0,0,.451,[[-.46,.34,0],[-.46,.24,0],[.716,.24,0],[.716,.454,0],[.674,.529,.12]],.014,'seal');
    if (k==='roller') {
      for(const s of sides) {
        rod('iron',0,1.273,s*.579,.195,.114,'z');
        rod('zinc',0,1.273,s*.641,.159,.038,'z');
        rod('steel',0,1.273,s*.694,.08,.114,'z');
        box('iron',0,1.357,s*.706,.066,.027,.098);
        fasten(0,1.273,s*.669,.126,8,.016);
        box('motor',0,1.263,s*.581,1.263,.174,.078);
        rod('steel',s*.462,2.24,0,.042,.118);
        hoop('iron',s*.462,2.315,0,.132,.018,'y');
        for (const t of sides)bolt(s*.661,1.26+t*.051,.653);
      }
      for(let j=-9;j<=9;j++)hoop('zinc',0,1.273,j*.049,.334,.004);
    } else if (k==='feeder') {
      rod('iron',0,2.269,0,.836,.057,'y',6);
      rod('dark',0,2.299,0,.785,.006,'y',6);
      rod('steel',0,1.28,0,.286,.048,'y',6);
      box('iron',0,1.158,0,.465,.211,.381);
      for (const sign of sides) {
        box('zinc',0,1.028,.271*sign,1.001,.154,.046);
        for (let j=-2;j<=2;j++)bolt(j*.17,1.034,.302*sign,.019);
      }
      for(let i=0;i<6;i++) {
        const a=tau*i/6;
        link('steel',[.26*Math.sin(a),1.27,.26*Math.cos(a)],[.834*Math.sin(a),2.26,.834*Math.cos(a)],.014);
      }
    } else if (k==='camera'||k==='filler') {
      for (const a of sides) {
        for(const y of [1.035,1.85]) {
          box('iron',a*.561,y,.487,.092,.182,.043);
          for(const b of sides)bolt(a*.561,y+b*.047,.513,.013);
        }
        rod('zinc',0,1.917,a*.396,.018,1.21,'x');
      }
      for(let j=-1;j<=1;j++) {
        const x=j*(k==='camera'?.324:.331);
        if(k==='camera') {
          for (const y of [1.618,1.631,1.707,1.728])rod('iron',x,y,0,.081,.017);
          rod('navy',x,1.605,0,.065,.016);
          rod('sky',x,1.595,0,.042,.009);
          box('zinc',x,1.834,.122,.135,.091,.017);
          for(const s of sides)bolt(x+s*.053,1.832,.134,.008);
          hoop('light',x,1.577,0,.119,.012,'y');
          link('steel',[x,1.578,-.119],[x,1.916,-.119],.009);
        } else {
          rod('steel',x,1.409,0,.033,.198);
          rod('iron',x,1.328,0,.037,.016);
          for(const y of [1.518,1.625])rod('zinc',x,y,0,.095,.019);
          rod('bronze',x,1.768,0,.061,.048,'y',6);
          pipe(x,0,0,[[0,1.716,.025],[0,1.716,.236],[0,2.179,.236],[0,2.179,.042]],.024,'steel');
        }
      }
      if(k==='filler')rod('steel',0,2.175,0,.076,1.194,'x');
      else grate(0,2.014,.393,.674,.119,5);
    } else {
      for(let i=-3;i<=3;i++)box('seal',i*.25,.87,0,.021,.007,.764);
      for(const s of sides) {
        box('iron',s*.917,.678,.463,.137,.068,.12);
        bolt(s*.917,.677,.527);
      }
    }
  } else if (k==='room') {
    // Building-zone cutaway with air return, ducts and control workstation.
    box('zinc',0,1.94,-.373,1.733,.116,.298);
    for (const a of sides) {
      box('iron',a*.739,1.944,.089,.168,.098,1.15);
      box('zinc',0,.191,a*.61,1.773,.053,.034);
      for (const x of [-.773,-.257,.257,.773])box('steel',x,1.236,-.529,.035,.877,.043);
      box('zinc',0,1.236+a*.429,-.531,1.557,.038,.043);
      for (const x of [-.731,.731])rod('steel',x,1.906,-.027,.011,.16,'z');
    }
    for(let i=-3;i<=3;i++) {
      box('zinc',i*.23,.151,0,.006,.003,1.372);
      box('zinc',0,.151,i*.214,1.73,.003,.006);
    }
    grate(0,.509,-.554,.883,.26,12);
    junction(-.697,1.087,-.476,.21,.185);
    for(const s of sides){
      box('iron',s*.233,.833,-.108,.173,.021,.14);
      box('zinc',s*.233,.908,-.108,.043,.18,.044);
      box('black',s*.233,1.034,-.061,.434,.286,.041);
      box('navy',s*.233,1.034,-.039,.406,.263,.009);
      for(let i=0;i<6;i++)box('aqua',s*.233-.097+i*.043,1.01,-.032,.027,.074+.04*Math.cos(i+s),.003);
      box('iron',s*.233,.82,.128,.291,.013,.099);
    }
    rod('zinc',0,.376,.456,.022,.41);
    rod('dark',0,.212,.456,.122,.031);
    box('iron',0,.573,.456,.369,.077,.361);
    box('iron',0,.777,.612,.353,.377,.064);
  } else if (k==='transmitter') {
    // Diaphragm head and impulse manifold, separate from the original dial.
    pipe(.372,0,0,[[0,.958,0],[0,1.264,0],[.077,1.264,0]],.028);
    rod('steel',.414,1.173,0,.111,.054);
    fasten(.414,1.201,0,.086,6,.012,'y');
    rod('motor',.409,1.364,0,.138,.26,'z',48);
    rod('iron',.409,1.364,.135,.154,.043,'z',48);
    rod('zinc',.409,1.364,.16,.133,.017,'z',48);
    rod('navy',.409,1.364,.172,.101,.012,'z',48);
    tagPlate(group,spec.label,.409,1.364,.18,.192);
    for(const a of sides)rod('zinc',.409+a*.142,1.373,0,.047,.074,'x',6);
    pipe(0,0,0,[[.585,1.373,0],[.766,1.373,0],[.766,1.333,-.301],[.766,.132,-.301],[.448,.09,-.301]],.018,'seal');
    rod('iron',0,1.06,0,.078,.038);
    rod('steel',0,1.331,.103,.027,.02,'z');
  } else if (['pump','meter','valve'].includes(k)) {
    for(const a of sides) {
      const h=(k==='pump'?(a===1?1.3:.673):.89);
      if(k==='pump')flange(a*.898,h,0,.124,'x',8);
      if(k!=='pump') {
        for(const b of sides)bolt(a*.734,.081,b*.144,.022,'y');
        box('steel',a*.718,.788,0,.188,.039,.157);
        hoop('iron',a*.723,.89,0,.111,.013,'x');
      }
    }
    const z=k==='pump' ? .547 : .212;
    junction(-.646,.42,z,.286,.188);
    box('iron',-.648,.178,z-.039,.046,.356,.048);
    pipe(0,0,z,[[-.57,.309,0],[-.57,.141,0],[-.528,.071,.089],[.696,.071,.089],[.718,.173,.089]],.015,'black');
  }
}

// Keep the pointer separate from the batched body. The simulated pressure
// range comes from the binding. Hide the needle on missing or stale input.
function instrumentReading(model, spec, mounted) {
  let dial;
  model.traverse(m=>{
    if (m.material?.name==='red' && m.geometry?.type==='CylinderGeometry' &&
        m.geometry.parameters.radialSegments===6) dial=m;
  });
  if (!dial) return;
  const radius=mounted ? .118:.202;
  const origin=dial.parent;
  const y=mounted ? .79:1.33,z=radius*.46;
  const pointer=new THREE.Group();
  pointer.userData.movingNeedle=true;
  pointer.position.set(0,y,z);
  dial.position.sub(pointer.position);
  pointer.add(dial);
  origin.add(pointer);
  const {rod,box,hoop}=workshop(origin);
  rod('dark',0,y,z+.007,radius*.077,.013,'z');
  for(let j=-4;j<=4;j++) {
    const a=(j-.5)*.44;
    box('iron',Math.sin(a)*radius*.718,y+Math.cos(a)*radius*.718,z-.002,radius*.014,radius*.068,.003).rotation.z=-a;
  }
  if (mounted) {
    rod('iron',0,.092,0,.065,.126,'y',6);
    rod('bright',0,.051,0,.078,.053,'y',36);
    rod('steel',0,.369,0,.053,.116,'y',12);
    for(const s of [-1,1]) {
      rod('iron',s*.084,.552,.102,.019,.031,'z',6);
      rod('bright',s*.059,.468,.099,.011,.017,'z',6);
      hoop('steel',s*.095,.51,.187,.031,.005);
    }
    rod('zinc',.145,.53,0,.032,.056,'x',6);
    box('dark',0,.571,.091,.129,.039,.006);
    tagPlate(origin,spec.label,0,.571,.097,.119);
    // Small conduit saddle and retaining collars.
    for(const h of [-.48,-.307,-.11])rod('zinc',.31,h,-.15,.017,.023);
  }
  const baseAngle=Math.atan2(dial.position.x,dial.position.y);
  model.userData.setFraction=f=>{
    pointer.visible=Number.isFinite(f);
    if (pointer.visible) pointer.rotation.z=baseAngle+2.2-4.4*f;
  };
  model.userData.setFraction(null);
}

export function createDetailedEquipment(spec, kit) {
  if (spec?.isAutomation) {
    return createAutomationEquipment3D(spec);
  }
  const {kind, variant, projectId} = spec;
  const mounted = kit?.byNode.get(spec.nodeId);
  let model;
  if (mounted) {
    model = mounted.carrier;
  } else {
    const accent = ACCENTS[projectId] || 'blue';
    const device = {id: spec.assetId || spec.label, kind, tags: [{unit:'m³/h'}]};
    const machineGroup = kind==='hoist' ? new THREE.Group() : machine(device, projectId, accent);
    const fittings=new THREE.Group();
    furnish(fittings,spec);
    machineGroup.add(fittings);
    roundWorkshopSurfaces(machineGroup);
    if (machineGroup.userData.move) batchRigid(fittings);
    model = new THREE.Group();
    machineGroup.position.y = .096;
    model.add(machineGroup);
    addMountingFeet(model, accent, kind);
    // Animated tank levels and rotor groups must remain separate.
    if (machineGroup.userData.move) {
      model.userData.move = machineGroup.userData.move;
    }
    addFunctionalParts(model, kind, new THREE.Box3().setFromObject(machineGroup));
  }
  if(kind==='transmitter') instrumentReading(model,spec,mounted);
  model.name = spec.label;
  model.userData.equipmentLabel = true;
  attachReadouts(model, spec);
  if (!model.userData.move) batchRigid(model);
  shadows(model);
  model.scale.fromArray(SIZES[variant-1] || SIZES[0]);
  return model;
}

export { buildPlantCampus3D } from './plantCampus3d.js';

