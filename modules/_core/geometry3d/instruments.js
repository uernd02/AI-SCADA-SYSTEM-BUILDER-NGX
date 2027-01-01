import * as THREE from 'three';

// Illustrative components, independent of any manufacturer's drawings.
// Dimensions below are in millimetres. All output vertices are in metres.
const tau = Math.PI * 2;
const up = new THREE.Vector3(0, 1, 0);
const X = [1,0,0], Y = [0,1,0], Z = [0,0,1];
const unit = d => new THREE.Vector3(...d).normalize();
const offset = (p,d,t) => p.map((n,i) => n + t*d[i]);
const P = (x,y=0,z=0) => [x,y,z];

function workshop(name) {
  const root = new THREE.Group();
  root.name = name;
  function finish(name,color,metalness,roughness) {
    return new THREE.MeshStandardMaterial({name,color,metalness,roughness});
  }
  const steel = finish('Turned stainless',0xaebac2,.79,.31);
  const rim   = finish('Machined bright edge',0xe1e8e9,.85,.21);
  const gun   = finish('Satin steel ferrules',0x647581,.76,.35);
  const dark  = finish('Blackened steel',0x273038,.56,.43);
  const seal  = finish('Gasket',0x11171a,.07,.66);
  const blue  = finish('Blue epoxy enamel',0x0266af,.3,.29);
  const cast  = finish('Blue cast steel',0x154566,.31,.47);
  const amber = finish('Actuator enamel',0xee8511,.26,.35);
  const brass = finish('Bronze packing nut',0xbd8745,.66,.37);
  const ink   = finish('Deep bezel',0x101a22,.19,.36);
  const cord  = finish('Cable sheath',0x28343c,.1,.55);
  const green = finish('Indicator',0x48cd9b,.15,.21);
  green.emissive.setHex(0x0b442b);

  function part(shape,material,p,d=Y) {
    const m = new THREE.Mesh(shape, material);
    m.position.set(...p).multiplyScalar(.001);
    m.quaternion.setFromUnitVectors(up,unit(d));
    m.castShadow = m.receiveShadow = true;
    root.add(m);
    return m;
  }
  // Axial section as [station, radius]. Flat faces are separated by small
  // tangent shoulders to keep the turned edges distinct in close-up.
  function turn(p,d,profile,material,steps=40) {
    const pts = profile.map(([h,r]) => new THREE.Vector2(r*.001,h*.001));
    return part(new THREE.LatheGeometry(pts,steps),material,p,d);
  }
  function rod(p,d,start,end,r,material,steps=24) {
    return part(new THREE.CylinderGeometry(r*.001,r*.001,(end-start)*.001,steps),
      material,offset(p,d,(start+end)/2),d);
  }
  function boss(p,d,start,end,r,m,bevel=1.5,n=36) {
    const k = Math.min(bevel,(end-start)/3,r*.35);
    return turn(p,d,[[start,0],[start,r-k],[start+k,r],[start+k+.01,r],
      [end-k-.01,r],[end-k,r],[end,r-k],[end,0]],m,n);
  }
  function box(p,size,material,r=0) {
    const g = new THREE.BoxGeometry(...size.map(v=>v*.001),...(r?[5,5,5]:[1,1,1]));
    if (r) {
      // Round all twelve casting edges, preserving the flat panel centres.
      const pos = g.attributes.position, norm = g.attributes.normal;
      const dir = new THREE.Vector3();
      const c = size.map(v=>v/2-r);
      for (let i=0;i<pos.count;i++) {
        const q = dir.fromBufferAttribute(pos,i).toArray().map((v,j)=>Math.round(v*10000/size[j]));
        const a = q.map((n,j)=>Math.sign(n)*c[j]);
        dir.set(...q.map(n=>n-Math.sign(n))).normalize();
        norm.setXYZ(i,dir.x,dir.y,dir.z);
        pos.setXYZ(i,(a[0]+dir.x*r)*.001,(a[1]+dir.y*r)*.001,(a[2]+dir.z*r)*.001);
      }
    }
    return part(g,material,p);
  }
  function path(nodes,r,m,segments=22) {
    const curve = new THREE.CatmullRomCurve3(nodes.map(p=>new THREE.Vector3(...p).multiplyScalar(.001)));
    return part(new THREE.TubeGeometry(curve,segments,r*.001,8,false),m,P(0));
  }
  function between(a,b,r,m,n=12) {
    const v = new THREE.Vector3(...b).sub(new THREE.Vector3(...a));
    const len = v.length();
    return rod(a,v.normalize().toArray(),0,len,r,m,n);
  }
  function fastener(p,d,r=10,stud=true) {
    rod(p,d,0,.19*r,r*1.23,gun,16);
    rod(p,d,.17*r,.96*r,r,steel,6).rotateY(.28);
    if(stud) {
      rod(p,d,.95*r,1.29*r,.55*r,gun,12);
      rod(p,d,1.28*r,1.32*r,.48*r,rim,12);
    }
  }
  function ring(p,d,n,r,fn,phi=Math.PI/n) {
    for(let i=0;i<n;i++) {
      const a=i*tau/n+phi;
      const v = new THREE.Vector3(Math.cos(a)*r,0,Math.sin(a)*r);
      v.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up,unit(d)));
      fn(offset(p,v.toArray(),1),a);
    }
  }
  function flange(sign,length,paint) {
    const d=[sign,0,0], p=offset(P(0),d,length);
    turn(p,d,[[-82,83],[-82,87],[-77,90],[-47,100],[-39,104],[-32,110],
      [-30,117],[-30,139.5],[-27,142.5],[-25,142.5],[-6,142.5],
      [-4,142.5],[-2,140.5],[-2,76],[-82,76],[-82,83]],paint,56);
    turn(p,d,[[-2.1,76],[-2.1,109],[-.6,109],[0,108.2],[0,76],[-2.1,76]],steel,56);
    for(const h of [-24,-8]) rod(p,d,h,h+1,142.8,paint===steel?rim:gun,56);
    ring(offset(p,d,-30),d,8,120,q=>fastener(q,[-sign,0,0],15.8));
  }
  return {root,steel,rim,gun,dark,seal,blue,cast,amber,brass,ink,cord,green,
    turn,rod,boss,box,path,between,fastener,ring,flange};
}

export function makeMeter() {
  const {root,steel,rim,gun,dark,seal,blue,brass,ink,cord,green,
    turn,rod,boss,box,path,fastener,ring,flange} = workshop('Ultrasonic flow meter');
  // Heavy-wall measuring spool with machined end rings.
  const zero=P(0);
  rod(zero,X,-405,405,84,steel,56);
  turn(zero,X,[[-329,83],[-322,86],[-295,101],[-286,104],[-265,104],[-263,101],
    [-256,101],[-254,104],[254,104],[256,101],[263,101],[265,104],[286,104],
    [295,101],[322,86],[329,83]],steel,56);
  for(const s of [-1,1]) {
    flange(s,480,steel);
    for(const [x,r,w,m] of [[395,86,7,gun],[326,87,4,rim],[282,104.4,2,rim],
      [258,101.5,3,gun],[102,105,8,gun],[100,106,2,rim]]) {
      rod(zero,[s,0,0],x,x+w,r,m,56);
    }
  }
  // Four pairs of angled acoustic pickups with individual armored leads.
  for(const s of [-1,1])for(const side of [-1,1])for(const row of [-1,1]) {
    const dir=unit([.46*s,.43*row,.85*side]).toArray();
    const origin=[s*(row===1?188:152),row*37,side*75];
    for(const [lo,hi,r,m,n] of [
      [3,38,27,steel,24],[37,42,25,rim,24],[42,45,22,seal,20],
      [45,62,24,gun,6],[62,74,19,rim,20],[74,104,18,steel,20],
      [104,107,18.5,dark,20],[107,119,16,gun,6],[119,128,11,brass,16],
      [128,139,9,dark,16]]) rod(origin,dir,lo,hi,r,m,n);
    const lead=offset(origin,dir,139);
    const lower=row<0;
    const x=s*(lower?315:282), z=side*(lower?204:178);
    const socket=[s*58,lower?222:249,side*(lower?35:24)];
    path([lead,offset(lead,dir,20),[x,lower?-60:162,z],[x,lower?84:192,z],
      [x*.79,lower?170:216,z*.8],[s*123,socket[1]-7,socket[2]+side*20],
      [s*94,socket[1],socket[2]],socket],6.2,lower?gun:steel);
    rod(socket,[s,0,0],0,15,12,gun,6);
    rod(socket,[s,0,0],15,24,8.5,rim,16);
    for(let i=0;i<4;i++) rod(origin,dir,131+i*3,132+i*3,9.5,steel,12);
  }
  // Transmitter support, sealed terminal housing and glands.
  boss(zero,Y,88,126,64,steel,5);
  boss(zero,Y,126,138,64,rim,2);
  ring([0,138,0],Y,6,51,p=>fastener(p,Y,7,false));
  rod(zero,Y,138,197,32,gun);
  box([0,229,0],[121,91,120],blue,12);
  box([0,230,58],[111,81,9],seal,4);
  box([0,230,66],[117,88,13],blue,5);
  for(const s of [-1,1])for(const t of [-1,1])fastener([s*45,230+t*31,72],Z,5,false);
  boss(zero,Y,275,301,45,blue,3);
  rod(zero,Y,301,378,30,steel);
  rod(zero,Y,312,330,35,gun,6);
  boss(zero,Y,353,394,42,blue,4);
  // Explosion-resistant style cast housing with separate rear electronics cover.
  const face=P(0,469,0);
  const aim=unit([0,.15,1]).toArray();
  boss(face,aim,-153,-82,93,blue,13,48);
  rod(face,aim,-89,-74,89,seal);
  boss(face,aim,-79,66,103,blue,12,48);
  for(const h of [-138,-127,-116])rod(face,aim,h,h+5,94,blue,48);
  rod(face,aim,63,71,98,seal,48);
  boss(face,aim,70,108,110,blue,5,56);
  for(const s of [-1,1]){
    const v=[s,0,0];
    boss(face,v,84,117,31,blue,3);
    rod(face,v,117,136,26,gun,6);
    rod(face,v,136,148,21,rim);
    rod(face,v,148,155,22,gun,6);
  }
  path([[150,469,0],[174,467,-10],[171,404,-59],[78,332,-91],[27,300,-41],[27,267,-41]],7,cord);
  ring(offset(face,aim,106),aim,8,97,p=>fastener(p,aim,6.6,false));
  boss(face,aim,108,112,87,rim,1,56);
  rod(face,aim,112,115,81,ink,48);
  rod(face,aim,115,116,77,dark,48);
  const bezel=box(offset(face,aim,116),[117,65,5],seal,2);
  bezel.quaternion.setFromUnitVectors(new THREE.Vector3(...Z),new THREE.Vector3(...aim));
  const surface = new THREE.MeshBasicMaterial({color:0xd4eae6});
  const screen=new THREE.Mesh(new THREE.PlaneGeometry(.109,.056),surface);
  screen.position.set(...offset(face,aim,119)).multiplyScalar(.001);
  screen.quaternion.copy(bezel.quaternion);
  root.add(screen);
  installDisplay(root,surface);
  for(let i=-1;i<=1;i++) {
    const p=offset(face,[0,-aim[2],aim[1]],48);
    p[0]=i*25;
    rod(p,aim,115,120,8,i===0?green:gun,16);
  }
  return root;
}


function installDisplay(root,surface) {
  if (typeof document==='undefined') { root.userData.setReading=()=>{}; return; }
  const canvas=document.createElement('canvas');
  canvas.width=384; canvas.height=192;
  const pen=canvas.getContext('2d');
  const lcd = new THREE.CanvasTexture(canvas);
  lcd.colorSpace=THREE.SRGBColorSpace;
  surface.map=lcd;
  surface.color.set(0xffffff);
  let last;
  root.userData.setReading = value => {
    const text = Number.isFinite(value) ? value.toFixed(1) : '—';
    if(last===text)return;
    last=text;
    pen.fillStyle='#bed9d4'; pen.fillRect(0,0,384,192);
    pen.fillStyle='#15282c';
    pen.font='bold 46px monospace'; pen.fillText('FT-101',15,48);
    pen.font='bold 37px sans-serif'; pen.fillText('m³/h',273,47);
    pen.fillRect(14,62,354,4);
    pen.font='bold 106px monospace'; pen.fillText(text,14,166,358);
    lcd.needsUpdate=true;
  };
  root.userData.setReading(null);
}

export function makeValve() {
  const {root,steel,rim,gun,dark,seal,blue,cast,amber,brass,ink,cord,green,
    turn,rod,boss,box,path,between,fastener,ring,flange} = workshop('Motorized gate valve');
  const zero=P(0);
  // Cast wedge housing. Hub collar blends into the reinforced valve chest.
  for(const s of [-1,1]){
    const d=[s,0,0];
    flange(s,270,cast);
    turn(zero,d,[[26,106],[71,104],[103,97],[122,88],[158,84],[196,84]],cast);
    for (const z of [-1,1]){
      between([74*s,118,66*z],[164*s,48,48*z],12,cast);
      between([70*s,-93,54*z],[159*s,-52,47*z],10,cast);
    }
  }
  turn(zero,Y,[[-159,0],[-159,46],[-147,86],[-127,111],[-97,125],
    [-15,132],[54,138],[142,147],[151,154]],cast,48).scale.x=.74;
  rod(zero,Y,-180,-157,23,gun,6);
  rod(zero,Y,-158,-151,31,cast);
  for (const s of [-1,1]){
    box([s*53,58,121],[17,172,22],cast,4).rotateZ(-s*.085).rotateY(s*.42);
  }
  box([0,22,135],[76,70,9],cast,4);
  box([0,22,140],[60,47,4],steel);
  for (let j=0;j<4;j++)box([0,34-8*j,142.5],[j===0?38:46,3,1],gun);
  for (const s of [-1,1])fastener([s*31,23,140],Z,3,false);
  // Three pronounced parting faces, gasket and full perimeter studs.
  boss(zero,Y,141,172,174,cast,5,52).scale.x=.81;
  boss(zero,Y,172,176,170,seal,.8,52).scale.x=.81;
  boss(zero,Y,176,207,174,cast,5,52).scale.x=.81;
  ring([0,207,0],Y,12,151,p=>{
    p[0]*=.81;
    fastener(p,Y,14.5);
    fastener([p[0],141,p[2]],[0,-1,0],14.5,false);
  });
  turn(zero,Y,[[207,131],[212,123],[218,114],[234,96],[271,78],[284,71],
    [297,66],[306,60],[312,60],[312,0]],cast,44).scale.x=.79;
  // Stem packing, bronze gland and rising stem bracket with an open centre.
  boss(zero,Y,305,332,62,cast,3);
  rod(zero,Y,331,345,48,gun);
  rod(zero,Y,345,376,37,brass,8);
  rod(zero,Y,376,389,29,rim);
  for(const s of [-1,1]) {
    const leg=box([s*84,352,0],[32,256,63],cast,7);
    leg.rotateZ(s*.106);
    const rib=box([s*84,352,0],[46,249,16],cast,4);
    rib.rotateZ(s*.106);
    box([s*64,474,0],[39,44,65],cast,8);
    box([s*74,264,0],[49,40,71],cast,8);
    rod([s*45,0,0],Y,300,347,8,steel,16);
    fastener([s*45,346,0],Y,10,false);
  }
  rod(zero,Y,386,504,17,rim,24);
  for(let j=0;j<13;j++)rod(zero,Y,390+j*7,393+j*7,18.3,gun,16);
  boss(zero,Y,478,502,91,cast,4);
  boss(zero,Y,502,514,91,gun,2);
  boss(zero,Y,514,545,90,amber,3);
  ring([0,478,0],Y,8,78,p=>fastener(p,[0,-1,0],9));
  // Electric actuator gearbox and stem protector.
  const hub=P(0,637,0);
  box(hub,[208,215,213],amber,26);
  boss(zero,Y,728,762,85,amber,4);
  ring([0,762,0],Y,6,67,p=>fastener(p,Y,8,false));
  boss(zero,Y,762,784,47,gun);
  boss(zero,Y,784,929,33,amber,3);
  boss(zero,Y,926,939,38,dark,3);
  for(const s of [-1,1])box([s*72,642,98],[16,161,27],amber,5);
  // TEFC drive with independent longitudinal cooling fins.
  boss(hub,X,89,127,95,amber,6);
  rod(hub,X,127,133,92,seal,36);
  boss(hub,X,133,156,94,amber,4);
  ring(offset(hub,X,156),X,6,82,p=>fastener(p,X,8,false));
  rod(hub,X,156,351,69,amber,40);
  ring([247,637,0],X,24,75,p=>{
    const fin=box(p,[154,16,5],amber);
    fin.rotateX(Math.atan2(p[2],p[1]-637));
  });
  boss(hub,X,332,354,84,amber,4);
  rod(hub,X,354,359,80,gun,36);
  boss(hub,X,359,410,83,amber,9);
  rod(hub,X,410,412,68,dark,40);
  for(const r of [17,33,49,65]){
    const hoop=new THREE.Mesh(new THREE.TorusGeometry(r*.001,.0018,6,36),amber);
    hoop.rotation.y=Math.PI/2; hoop.position.set(.414,.637,0);root.add(hoop);
  }
  ring([414,637,0],X,8,68,p=>between([414,637,0],p,1.8,amber,6));
  box([235,710,-6],[86,44,86],amber,8);
  box([235,735,-6],[89,10,89],gun,2);
  box([235,745,-6],[89,10,89],amber,2);
  path([[199,717,-8],[149,738,-21],[73,702,-104],[-70,693,-130],[-175,685,-85]],8,cord);
  // Local controls, blank legend plate and cable glands.
  const controls=P(-182,641,17);
  rod(hub,[-1,0,0],91,146,66,gun);
  box(controls,[133,177,183],amber,21);
  box([-182,641,110],[135,159,17],dark,8);
  box([-182,641,121],[122,146,12],ink,6);
  for(const s of [-1,1])for(const t of [-1,1])fastener([-182+s*50,641+t*61,127],Z,4,false);
  box([-182,667,128],[88,39,3],gun,1);
  // Position indication only. The manual override wheel stays still in automatic operation.
  if(typeof document==='undefined')box([-182,667,130],[80,30,2],steel)
  else {
    const panel=document.createElement('canvas')
    panel.width=256;panel.height=96
    const ctx=panel.getContext('2d')
    const map=new THREE.CanvasTexture(panel)
    map.colorSpace=THREE.SRGBColorSpace
    const readout=new THREE.Mesh(new THREE.PlaneGeometry(.080,.030),new THREE.MeshBasicMaterial({map,toneMapped:false}))
    readout.position.set(-.182,.667,.131)
    root.add(readout)
    root.userData.indicate=(value)=>{
      ctx.fillStyle='#bdd0b5';ctx.fillRect(0,0,256,96)
      ctx.fillStyle='#09281e';ctx.font='bold 82px monospace';ctx.textAlign='center'
      ctx.fillText(value+'%',128,73)
      map.needsUpdate=true
    }
  }
  for(const s of [-1,1]) {
    const k=P(-182+26*s,611,0);
    rod(k,Z,127,133,19,rim);
    rod(k,Z,133,142,15,s===1?dark:green);
    box([-182+26*s,611,145],[6,28,7],s===1?amber:ink,2).rotateZ(s*.6);
    rod([-182+s*24,0,21],Y,533,557,17,gun,6);
    rod([-182+s*24,0,21],Y,515,534,11,dark,12);
  }
  // Mechanical override hand wheel on positive Z side.
  boss(hub,Z,94,126,64,amber,4);
  ring(offset(hub,Z,126),Z,6,48,p=>fastener(p,Z,7,false));
  rod(hub,Z,126,175,20,rim);
  boss(hub,Z,163,202,33,dark,4);
  rod(hub,Z,202,217,17,gun,6);
  const wheel=new THREE.Mesh(new THREE.TorusGeometry(.121,.011,12,64),dark);
  wheel.position.set(0,.637,.185);
  wheel.castShadow=wheel.receiveShadow=true;
  root.add(wheel);
  ring([0,637,185],Z,5,121,p=>between([0,637,175],p,7,dark),Math.PI*.18);
  return root;
}

// XV-101 position witness on the front of the right-hand yoke.
// The scale has its own 60 mm indicated span in the exposed stem window.
// It shows opening percentage, not a calibrated gate travel in millimetres.
export function makeTravel() {
  const {root, rod, box, turn, steel, gun, brass, ink} = workshop('XV-101 mechanical position');
  const paint = new THREE.MeshBasicMaterial({ color:0xf6f8f7, toneMapped:false });
  // Through spacers on the cast leg hold the scale just clear of the stem.
  for (const y of [388,468]) {
    const p = [78,y,0];
    rod(p,Z,29,44,6,gun,16);
    rod(p,Z,48,50.8,3.6,steel,6);
  }
  box([82.5,428,46],[45,92,4],ink,1);
  const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(.001,.001,.0003),paint,11);
  for (let i=0;i<=10;i++) {
    const major = i%5===0, w=major ? 13 : 7;
    const mat = new THREE.Matrix4().makeScale(w,major ? 1.8 : 1,1);
    ticks.setMatrixAt(i,mat.setPosition((62+w/2)*.001,.398+.006*i,.0482));
  }
  root.add(ticks);
  if (typeof document !== 'undefined') {
    const dial = document.createElement('canvas');
    dial.width=224; dial.height=760;
    const ctx=dial.getContext('2d');
    ctx.fillStyle='#f6f8f7';
    ctx.textBaseline='middle';
    ctx.textAlign='right';
    ctx.font='bold 118px sans-serif';
    for (const percent of [0,50,100]) {
      ctx.fillText(String(percent),217,680-6*percent,218);
    }
    const map = new THREE.CanvasTexture(dial);
    map.colorSpace=THREE.SRGBColorSpace;
    const labels = new THREE.Mesh(new THREE.PlaneGeometry(.0224,.076),
      new THREE.MeshBasicMaterial({map,transparent:true,depthWrite:false,toneMapped:false}));
    labels.position.set(.089,.428,.0483);
    root.add(labels);
  }
  const rider = new THREE.Group();
  rider.name='Travel collar and pointer';
  root.add(rider);
  const collar=turn(P(0),Y,[[-7,18.4],[-7,24.5],[-5.5,26],[5.5,26],[7,24.5],[7,18.4],[-7,18.4]],brass,36);
  const arm=box([0,0,37],[13,10,26],brass,1.25);
  rider.add(collar,arm);
  const outline=new THREE.Shape();
  outline.moveTo(-.006,-.0035);
  outline.lineTo(.045,-.0035);
  outline.lineTo(.045,-.006);
  outline.lineTo(.0586,0);
  outline.lineTo(.045,.006);
  outline.lineTo(.045,.0035);
  outline.lineTo(-.006,.0035);
  outline.closePath();
  const pointer=new THREE.Mesh(new THREE.ExtrudeGeometry(outline,{
    depth:.0032, bevelSegments:1, bevelSize:.0004, bevelThickness:.0004
  }),brass);
  pointer.position.z=.0484;
  const retainer=rod([0,0,0],Z,51.9,55,3.5,steel,6);
  rider.add(pointer,retainer);
  root.traverse(o=>{
    if (!o.isMesh) return;
    o.userData.assetId='XV-101';
    // A baked shadow would leave a ghost pointer in the paused replay.
    o.castShadow=false;
  });
  root.userData.positionPercent = percent => {
    if (!Number.isFinite(percent)) return;
    rider.position.y=.398+.0006*THREE.MathUtils.clamp(percent,0,100);
  };
  root.userData.positionPercent(100);
  return root;
}
