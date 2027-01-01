// Original illustrative assembly library. Dimensions use metres within each scene.
import * as T from 'three'
export const V=(...p)=>new T.Vector3(...p)
export const finish={
 steel:[0xb8bec1,.76,.31],bright:[0xd9e1e3,.80,.22],zinc:[0x8e999e,.64,.44],pipe:[0xe7e3d9,.43,.38],
 seal:[0x27343a,.25,.53],black:[0x13212c,.19,.49],iron:[0x3d5261,.68,.38],dark:[0x243441,.61,.47],
 amber:[0xe89820,.46,.36],gold:[0xffc13b,.35,.38],bronze:[0xc79956,.79,.29],copper:[0xbc6b37,.77,.39],
 blue:[0x0963a0,.44,.35],motor:[0x165376,.51,.32],red:[0xb64031,.32,.43],green:[0x28867d,.36,.42],
 aqua:[0x2d8c9a,.45,.19],sky:[0x83bdde,.39,.17],light:[0xbef8fd,.18,.15],canopy:[0xd8dbd4,.44,.5],concrete:[0x97a0a4,.15,.76],
 navy:[0x122747,.4,.25],brown:[0xc59463,.12,.73],rust:[0xad5630,.58,.54],white:[0xe6edf2,.24,.45],hot:[0xfb7322,.35,.42]
}
const up=V(0,1,0),tau=Math.PI*2
export function workshop(group) {
 const mats=new Map()
 function mat(key) {
   if(typeof key==='object')return key
   if(!mats.has(key)){
    const [color,metalness,roughness]=finish[key]||[key,.45,.38]
    const m=new T.MeshStandardMaterial({color,metalness,roughness})
    if(['light','hot'].includes(key)){m.emissive.set(color);m.emissiveIntensity=.6}
    m.name=String(key);mats.set(key,m)
   }
   return mats.get(key)
 }
 function put(shape,m,x,y,z){
   const el=new T.Mesh(shape,mat(m));el.position.set(x,y,z);group.add(el);return el
 }
 const box=(m,x,y,z,w,h,d)=>put(new T.BoxGeometry(w,h,d),m,x,y,z)
 const rod=(m,x,y,z,r,len,axis='y',n=24,top=r)=>{
   const o=put(new T.CylinderGeometry(top,r,len,n),m,x,y,z)
   if(axis==='x')o.rotation.z=-Math.PI/2
   if(axis==='z')o.rotation.x=Math.PI/2
   return o
 }
 const link=(m,a,b,r,n=14)=>{
   const v=V(...b).sub(V(...a)),center=V(...a).lerp(V(...b),.5)
   const o=rod(m,...center.toArray(),r,v.length(),'y',n)
   o.quaternion.setFromUnitVectors(up,v.normalize());return o
 }
 const ball=(m,x,y,z,r)=>put(new T.SphereGeometry(r,24,16),m,x,y,z)
 const hoop=(m,x,y,z,r,d,axis='z')=>{
   const o=put(new T.TorusGeometry(r,d,8,36),m,x,y,z)
   if(axis==='x')o.rotation.y=Math.PI*.5
   if(axis==='y')o.rotation.x=Math.PI*.5
   return o
 }
 function path(m,r,points,bend=.12,n=16){
   const pts=points.map(p=>V(...p)),curve=new T.CurvePath()
   let p=pts[0]
   for(let i=1;i<pts.length;i++){
     const q=pts[i],after=pts[i+1]
     if(!after){curve.add(new T.LineCurve3(p,q));break}
     const radius=Math.min(bend,p.distanceTo(q)*.48,q.distanceTo(after)*.48)
     const start=q.clone().lerp(p,radius/p.distanceTo(q)),end=q.clone().lerp(after,radius/q.distanceTo(after))
     curve.add(new T.LineCurve3(p,start));curve.add(new T.QuadraticBezierCurve3(start,q,end))
     p=end
   }
   return put(new T.TubeGeometry(curve,Math.max(40,pts.length*18),r,n,false),m,0,0,0)
 }
 function flange(x,y,z,r=.14,axis='x',count=8) {
   const at=(m,t,a,b,rad,length,n)=>rod(m,x+(axis==='x'?t:a),y+(axis==='y'?t:b),z+(axis==='z'?t:axis==='x'?a:b),rad,length,axis,n)
   at('seal',0,0,0,r*.92,r*.17,28)
   for(let i of [-1,1]){
     at('steel',i*r*.12,0,0,r,r*.19,36)
     at('bright',i*r*.235,0,0,r*.65,r*.12,28)
   }
   for(let i=0;i<count;i++){
     const a=tau*(i+.5)/count
     at('iron',0,r*.81*Math.cos(a),r*.81*Math.sin(a),r*.09,r*.54,6)
     at('bright',0,r*.81*Math.cos(a),r*.81*Math.sin(a),r*.048,r*.63,8)
   }
 }
 function motor(x,y,z,s=1,color='blue'){
   const cyl=(m,t,r,l,n=32)=>rod(m,x+t*s,y,z,r*s,l*s,'x',n)
   cyl('steel',-.43,.07,.24);cyl(color,0,.19,.6);cyl(color,.33,.21,.18)
   cyl('dark',.43,.165,.017);cyl('steel',-.292,.22,.033)
   for(let i=0;i<18;i++){
     const a=i*tau/18
     box(color,x,y+Math.sin(a)*.195*s,z+Math.cos(a)*.195*s,.51*s,.018*s,.049*s).rotation.x=-a
   }
   for(let i=0;i<5;i++)hoop('iron',x+.445*s,y,z,(.035+i*.028)*s,.005*s,'x')
   const fanRotor=new T.Group()
   fanRotor.name='part_rotor'
   fanRotor.userData.spinAxis='x'
   fanRotor.position.set(x+.452*s,y,z)
   const fr=workshop(fanRotor)
   fr.rod('steel',0,0,0,.042*s,.018*s,'x',16)
   for(let i=0;i<4;i++){
     const b=fr.box('bright',.008*s,0,0,.006*s,.024*s,.22*s)
     b.rotation.x=(i*Math.PI)/4
   }
   group.add(fanRotor)
   box(color,x,y+.22*s,z,.26*s,.118*s,.24*s)
   box('dark',x,y+.279*s,z,.27*s,.01*s,.25*s)
   box(color,x,y+.30*s,z,.29*s,.026*s,.26*s)
   for(const i of [-1,1])box(color,x+i*.17*s,y-.206*s,z,.08*s,.069*s,.37*s)
 }
 function frame(x,y,z,w,h,d,color='iron',s=.056){
   for(let i of [-1,1]){
     box(color,x,y+h-s/2,z+i*d/2,w,s,s)
     box(color,x+i*w/2,y+h-s/2,z,s,s,d)
     for(let k of [-1,1])box(color,x+i*w/2,y+h/2,z+k*d/2,s,h,s)
   }
 }
 function gauge(x,y,z,r=.11){
   rod('zinc',x,y-r*1.4,z,.019,r*1.4);rod('steel',x,y,z,r,r*.8,'z')
   rod('white',x,y,z+r*.41,r*.87,r*.03,'z')
   hoop('bright',x,y,z+r*.42,r*.91,r*.09)
   for(let i=0;i<11;i++){
     const a=(i-5)*.44
     box('dark',x+Math.sin(a)*r*.69,y+Math.cos(a)*r*.69,z+r*.44,r*.04,r*.145,.003).rotation.z=-a
   }
   link('red',[x,y,z+r*.46],[x+r*.42,y+r*.45,z+r*.46],r*.039,6)
 }
 function cabinet(x,y,z,w=1,h=1.8,d=.54,face='canopy'){
   box('dark',x,y+.065,z,w+.015,.13,d+.01)
   box(face,x,y+h*.5+.06,z,w,h-.12,d)
   const front=z+d/2
   box('seal',x,y+h*.51,z+d/2,w*.964,h*.94,.021)
   box(face,x,y+h*.51,front+.015,w*.945,h*.93,.024)
   box('iron',x,y+h*.735,front+.035,w*.54,h*.183,.045)
   box('navy',x,y+h*.735,front+.062,w*.45,h*.136,.016)
   for(let i=0;i<7;i++)box('sky',x+(i-3)*w*.05,y+h*.695,front+.071,w*.026,h*(.026+.028*Math.sin(i)+.05),.004)
   for(let i=0;i<3;i++)rod(['red','light','green'][i],x+(i-1)*w*.14,y+h*.55,front+.046,.028,.048,'z')
   box('dark',x+w*.34,y+h*.42,front+.064,.042,h*.112,.064)
   for(let i=0;i<9;i++)box('iron',x,y+h*(.14+i*.013),front+.03,w*.57,.008,.014)
   for(let i of [.18,.78])rod('zinc',x-w*.478,y+h*i,front,.021,h*.10)
 }
 return {mat,put,box,rod,link,ball,hoop,path,flange,motor,frame,gauge,cabinet}
}


import {makePump} from './pump.js'
import {makeMeter,makeValve} from './instruments.js'
// The original display artwork uses a fixed example ID. Paint the real local
// simulation binding on the existing LCD only. Its geometry and UVs are unchanged.
export function bindMeterLCD(m,d){
 const tag=d.tags?.[0]
 if(!tag||!m.userData.setReading)return
 let lcd
 m.traverse(mesh=>{
   const map=mesh.material?.map
   if(map?.isCanvasTexture&&map.image?.width===384&&map.image?.height===192)lcd=map
 })
 if(!lcd)return
 const pen=lcd.image.getContext('2d'),draw=m.userData.setReading
 let prev
 m.userData.setReading=v=>{
   const num=Number.isFinite(v)?v.toFixed(1):'—'
   if(num===prev)return
   prev=num;draw(v)
   pen.save()
   pen.fillStyle='#bed9d4';pen.fillRect(0,0,384,60)
   pen.fillStyle='#15282c';pen.font='bold 46px monospace'
   pen.fillText(d.id,15,48,219)
   pen.font='bold 37px sans-serif';pen.textAlign='right'
   pen.fillText(tag.unit,369,47,121)
   pen.restore();lcd.needsUpdate=true
   lcd.userData.device=d.id
 }
 m.userData.setReading(null)
}
export function machine(d,id,accent){
 const k=d.kind
 const g=new T.Group(),{box,rod,ball,path,hoop,link,motor,frame,gauge,cabinet,flange}=workshop(g)
 const signs=[-1,1]
 const dry=[3,5,9,14,15,16,19].includes(id)
 const color=accent
 const setup=(m,x,y,z,s)=>{m.position.set(x,y,z);m.scale.setScalar(s);g.add(m);return m}
 const stand=()=>frame(0,0,0,1.4,.65,.79)
 const belt=()=>{
   stand()
   for(let i=-4;i<=4;i++)rod('steel',i*.21,.77,0,.093,.91,'z')
   for(const i of signs)box('iron',0,.71,i*.47,2,.167,.048)
   box('seal',0,.86,0,1.98,.018,.83)
 }
 switch(k){
 case 'pump':{
   setup(makePump(),.018,.17,0,.73)
   box('concrete',0,.086,0,1.86,.19,.94)
   path('steel',.065,[[-.997,.673,0],[-.6,.673,0],[-.6,1.3,0],[.997,1.3,0]],.158)
   flange(.19,1.3,0,.119);break
 }
 case 'meter':case 'valve':case 'transmitter':{
   const meter=k==='meter',valve=k==='valve'
   if(meter||valve){
     const m=setup(meter?makeMeter():makeValve(),0,.89,0,1.23)
     if(meter)bindMeterLCD(m,d)
     g.userData.update=v=>{m.userData.setReading?.(v);m.userData.indicate?.(v)}
   }else gauge(0,1.33,0,.202)
   for(let i of signs){
     const len=meter?.414:valve?.672:1
     rod('pipe',i*(1-len*.5),.89,0,.102,len,'x')
     flange(i*.86,.89,0,.164)
     box(color,i*.72,.4,0,.095,.795,.123)
     box('iron',i*.72,.037,0,.269,.074,.383)
   }break
 }
 case 'tank':case 'mixer':case 'filter':case 'boiler':case 'separator':{
   const r=k==='filter'?.46:.66,h=k==='tank'?2.04:1.42
   frame(0,0,0,r*1.21,.59,r*1.21,color)
   rod('steel',0,h/2+.54,0,r,h)
   ball('zinc',0,h+.54,0,r).scale.y=.37
   rod('zinc',0,.372,0,.136,.35,'y',32,r)
   for(let i of [0,.17,.69,1])rod(i===0||i===1?color:'bright',0,.53+h*i,0,r+.02,.047)
   for(let i of signs){
     rod('steel',i*.773,.89,0,.081,.447,'x');flange(i*.86,.89,0,.126)
   }
   if(k==='mixer'){rod('iron',0,h+.82,0,.076,.35);motor(0,h+1.19,0,.87)}
   else {rod('iron',0,h+.827,0,.19,.163);rod('bright',0,h+.922,0,.229,.04)}
   gauge(.24,h+.85,.17)
   box('iron',-.21,.54+h*.48,r,.141,h*.81,.042)
   const level=box('aqua',-.21,.54+h*.48,r+.025,.075,h*.75,.024)
   g.userData.move=(value,time,frac)=>{level.scale.y=.13+.86*frac;level.position.y=.54+h*(.105+.375*level.scale.y)}
   if(k==='filter')for(let i=0;i<24;i++)rod('zinc',Math.sin(i*.262)*r,1.20,Math.cos(i*.262)*r,.033,1.25)
   if(k==='boiler')rod('iron',-.4,h+1.07,0,.14,1.08)
   break
 }
 case 'heater':case 'chiller':case 'compressor':case 'generator':case 'dryer':case 'mill':{
   const r=k==='mill'?.66:.433
   box('iron',0,.13,0,1.87,.25,1.17)
   for(let i of signs)box(color,i*.47,.442,0,.17,.435,.812)
   rod(k==='generator'?color:'steel',0,.988,0,r,1.56,'x',32)
   for(let i of signs){flange(i*.67,.988,0,r+.059,'x',16);ball('zinc',i*.779,.988,0,r).scale.x=.34}
   for(let i=-3;i<=3;i++)rod('iron',i*.15,.988,0,r+.01,.025,'x')
   if(k==='mill'||k==='dryer'){motor(-.24,.46,.716,.89);rod(color,.52,.993,0,r+.042,.134,'x')}
   else if(k==='generator'||k==='compressor'){
     for(let i of signs)for(let j=-2;j<=2;j++)box('iron',j*.206,1.43,i*.233,.18,.28,.18).rotation.x=i*.38
     path('seal',.071,[[-.68,1.39,0],[-.68,1.862,0],[.59,1.862,0],[.59,2.02,0]],.125)
     cabinet(.63,.21,.62,.48,1.12,.24)
   }else{path('steel',.084,[[-.39,1.3,0],[-.39,1.72,0],[.38,1.72,0],[.38,1.3,0]],.16);gauge(0,1.9,0)}
   break
 }
 case 'conveyor':case 'roller':case 'filler':case 'camera':case 'feeder':{
   belt()
   if(k==='roller'||k==='feeder'){
     frame(0,.74,0,1.32,1.178,1.144,color,.149)
     if(k==='feeder')rod('zinc',0,1.765,0,.264,1.016,'y',6,.822)
     else{rod('steel',0,1.273,0,.335,1.07,'z');for(let s of signs)rod('iron',s*.46,2,0,.113,.445)}
   }
   if(k==='camera'||k==='filler'){
     frame(0,.76,0,1.12,1.34,.922,color)
     box('iron',0,2,0,1.31,.18,.77)
     for(let i=-1;i<=1;i++){
       if(k==='filler'){rod('bright',i*.331,1.71,0,.05,.44);rod('iron',i*.331,1.575,0,.084,.137)}
       else {box('black',i*.324,1.836,0,.19,.174,.222);rod('sky',i*.324,1.69,0,.065,.142)}
     }
   }
   motor(.56,.618,.573,.534)
   if(id===15)box('white',0,.88,0,2,.031,.79)
   else if(id===9)box('hot',0,.91,0,2,.079,.23)
   else if(dry&&k!=='feeder'){
     const items=[]
     for(let i=0;i<4;i++){
       const item=new T.Group()
       if(id===5){
         const b=workshop(item);b.rod('aqua',0,.196,0,.108,.38)
         b.rod('aqua',0,.423,0,.11,.104,'y',16,.041);b.rod('red',0,.501,0,.05,.062)
       }else workshop(item).box('brown',0,.16,0,.325,.321,.4)
       g.add(item);item.position.set(i*.45-.72,.87,0);items.push(item)
     }
     g.userData.move=(v,t)=>{if(v>0)items.forEach((item,i)=>item.position.x=((t*.14+.45*i)%1.8)-.91)}
   }
   break
 }
 case 'fan':case 'ahu':{
   frame(0,0,0,1.42,.44,.98)
   box(k==='ahu'?'canopy':'iron',0,1.047,0,1.746,1.34,1.036)
   const x=k==='ahu'?-.31:0
   rod('black',x,1.054,.529,.504,.06,'z')
   const rotor=new T.Group()
   rotor.name='part_rotor'
   rotor.userData.spinAxis='z'
   for(let i=0;i<8;i++){
     const a=i*tau/8,blade=workshop(rotor).box('zinc',Math.cos(a)*.271,Math.sin(a)*.271,0,.396,.112,.043)
     blade.rotation.z=a;blade.rotation.x=.26
   }
   g.add(rotor);rotor.position.set(x,1.054,.602)
   rod('iron',x,1.054,.66,.098,.124,'z')
   for(let i=1;i<=6;i++)hoop('steel',x,1.054,.722,i*.084,.008)
   if(k==='ahu')for(let i=0;i<14;i++)box('iron',.531,.56+i*.071,.523,.427,.043,.029)
   g.userData.move=(v,t)=>{if(Math.abs(v)>0.01)rotor.rotation.z=Math.sign(v)*t*1.21}
   break
 }
 case 'transformer':{
   box('iron',0,.114,0,1.734,.22,1.19)
   box('zinc',0,.931,0,1.477,1.327,.904)
   for(let i=-8;i<=8;i++)box('iron',i*.081,.92,0,.038,1.15,1.28)
   box('steel',0,1.63,0,1.693,.108,1.183)
   for(let i=-1;i<=1;i++){
     rod('copper',i*.44,1.944,.24,.037,.71)
     for(let j=0;j<7;j++)rod('rust',i*.44,1.721+j*.071,.24,.112,.065,'y',18,.069)
   }
   rod('zinc',0,1.93,-.381,.25,1.56,'x');break
 }
 case 'solar':{
   const rack=new T.Group(),p=workshop(rack)
   p.box('bright',0,0,0,1.958,.074,1.41)
   for(let i=-4;i<=4;i++)for(let j=-3;j<=3;j++)p.box('navy',i*.213,.041,j*.196,.205,.017,.191)
   g.add(rack);rack.position.y=1.04;rack.rotation.x=.425
   for(let i of signs){
     box('zinc',i*.66,.5,0,.065,1,.066)
     link('zinc',[i*.66,.36,0],[i*.66,1.208,-.54],.031)
   }
   break
 }
 case 'robot':{
   rod('dark',0,.126,0,.461,.245)
   rod('amber',0,.432,0,.36,.371)
   const nodes=[[0,.618,0],[-.427,1.631,0],[.677,1.896,0],[.69,1.34,0]]
   nodes.forEach(([x,y,z],i)=>{
     if(i)link('amber',nodes[i-1],nodes[i],.169-i*.021)
     rod('amber',x,y,z,.211-i*.031,.41,'z')
     rod('iron',x,y,z,.155-i*.031,.459,'z')
     rod('bright',x,y,z,.084-i*.019,.487,'z')
   })
   path('seal',.033,[[0,.411,-.225],[-.624,1.684,-.181],[-.459,1.921,0],[.466,2.163,0],[.72,1.872,0]],.23)
   for(const s of signs)box('iron',.695+s*.108,1.169,0,.039,.24,.138)
   break
 }
 case 'crane':case 'hoist':{
   frame(0,0,0,1.773,2.83,1.362,color,.121)
   for(let i of signs){
     box('gold',0,2.81,i*.61,2,.19,.164)
     for(let z of signs)link(color,[i*.88,1.955,z*.69],[i*.38,2.728,z*.69],.045)
     for(let y=.14;y<=2.71;y+=.168)box('steel',.883,y,.622,.254,.024,.023)
   }
   box('iron',0,2.697,0,.631,.21,1.242)
   for(let s of signs)for(let i of signs)rod('seal',s*.266,2.072,i*.3,.016,1.19)
   box('gold',0,1.52,0,1.317,.081,.734)
   box(k==='crane'?'rust':'motor',0,1.166,0,1.397,.63,.712)
   for(let i=-6;i<=6;i++)box(k==='crane'?'red':'blue',i*.099,1.166,.362,.041,.575,.021)
   break
 }
 case 'room':
   box('concrete',0,.074,0,1.937,.15,1.586)
   box('canopy',0,1,-.656,1.926,1.981,.153)
   for(let s of signs)box('white',s*.904,1,0,.087,2,1.428)
   for(let i=-1;i<=1;i++)box('sky',i*.519,1.243,-.566,.476,.815,.043)
   box('light',0,1.88,0,1,.065,.211);frame(0,.164,0,1,.61,.477)
   box('brown',0,.788,0,1.102,.046,.522);break
 default:{
   const count=k==='switchgear'?3:2
   for(let i=0;i<count;i++){
     const x=(i-(count-1)/2)*1.692/count
     cabinet(x,0,0,1.66/count,1.962,.806,k==='inverter'?'white':k==='drive'?'motor':'canopy')
     if(k==='battery')for(let j=0;j<7;j++){
       box('iron',x,.29+j*.212,.501,.758,.201,.168)
       box('light',x+.239,.291+j*.212,.594,.054,.022,.017)
     }
     if(k==='switchgear')rod('copper',x,2.13,0,.056,.352)
   }
   if(k==='switchgear')rod('copper',0,2.286,0,.046,1.966,'x')
 }}
 return g
}


// Alternate inspection layout for the same assets. Source device coordinates are retained
// by the caller, so closing the cutaway restores the process layout exactly.
export function floorSchedule(devices,id) {
 const width=Math.max(4,...[1,2,3].map(n=>devices.filter(d=>d.level===n).length))*3.18+1.8
 return [1,2,3].map(level=>{
   const members=devices.filter(d=>d.level===level)
   return {level,ids:members.map(d=>d.id),width,
     tone:[0x45d1c6,0x67aafa,0xffb766][level-1],
     deck:id===18?3.64:3.48,
     step:(width-1.3)/members.length,
     locations:members.map((d,i)=>({id:d.id,kind:d.kind,x:(i+.5-members.length/2)*(width-1.3)/members.length,z:id===18?.17:0}))}
 })
}

// Individual plates are independent groups. Room, riser, stair and cableway meshes
// are part of each visible deck, so an isolated slice does not leave overhead work floating.
export function floorAssembly(row,id,areaIndex) {
 const {level,width:w,tone,deck:h,locations,step}=row
 const g=new T.Group()
 const {box,rod,link,path,frame,hoop}=workshop(g),half=w/2
 const commercial=id===18
 const steel=[2,3,9,14,15,19].includes(id)
 const sanitary=[4,5,8,16].includes(id)
 const utility=[10,11,12].includes(id)
 const clean=commercial||sanitary
 const structure=steel?'amber':utility?'zinc':sanitary?'pipe':'iron'
 const rear=-1.59,front=1.66
 const sides=[-1,1]
 const deckColor=clean?'canopy':'iron'
 box('dark',0,-.145,0,w+.03,.19,3.51)
 box(deckColor,0,-.033,0,w,.066,3.48)
 box(tone,0,-.074,1.767,w+.01,.052,.022)
 for(let i of sides)box('zinc',0,-.215,i*1.726,w+.13,.046,.079)
 for(let x=-half+.38;x<half;x+=.74)box('zinc',x,-.218,0,.065,.056,3.45)
 for(let sign of sides)box(tone,sign*half,-.11,0,.024,.084,3.52)
 // A back line of columns and bolted connections. The front is cut away.
 for(const x of [-half+.15,-w*.27,0,w*.27,half-.15]){
   box(structure,x,h*.466,rear,.138,h*.932,.165)
   for(const y of [.048,h-.29]){
     box('zinc',x,y,rear,.37,.07,.34)
     for(let sign of sides)rod('bright',x+sign*.128,y+.047,rear,.025,.05,'y',6)
   }
   if(!clean)link(structure,[x,h-1,rear],[x+(x>0?-.63:.63),h-.346,rear],.041)
 }
 box(structure,0,h-.323,rear,w,.146,.205)
 const office=areaIndex===3||areaIndex===4||areaIndex===5||areaIndex===6
 if(commercial) {
   const concrete=areaIndex===7
   for(let x=-half+.63;x<half-.5;x+=1.2){
     // Floor-to-ceiling facade panels and office ceiling luminaires.
     box(concrete?'concrete':'navy',x,1.493,-1.696,1.19,2.94,.054)
     if(!concrete){
       box('motor',x,1.812,-1.654,1.115,1.791,.039)
       box('sky',x,2.721,-1.625,1.108,.168,.019)
       box('steel',x,.909,-1.627,1.165,.063,.101)
       box('zinc',x,2.671,-1.634,1.132,.035,.039)
     }
     box('zinc',x-.57,1.51,-1.607,.05,3.02,.098)
     box('steel',x,.019,.006,.015,.006,3.327)
     if(x<half-1.6){
       box('zinc',x,h-.372,-.874,1.085,.078,.084)
       box('light',x,h-.416,-.875,1.062,.022,.068)
       link('iron',[x,h-.374,-1.59],[x,h-.374,-.876],.034)
     }
   }
   for(let i=-1;i<=1;i++)box('steel',0,.018,i*1.15,w,.006,.014)
   // Distinct service void, elevator shaft and landing door.
   const lift=half+.37
   box('iron',lift,h*.444,-.29,1.22,h-.282,2.24)
   box('concrete',lift-.62,h*.444,-.29,.081,h-.314,2.234)
   box('concrete',lift+.62,h*.444,-.29,.081,h-.314,2.234)
   box('dark',lift,1.212,.841,1.052,2.424,.066)
   for(const sign of sides)box('steel',lift+sign*.249,1.19,.889,.483,2.38,.041)
   box('seal',lift,2.659,.862,.45,.24,.082)
   for(let n=1;n<=level;n++)box('light',lift+(n-(level+1)/2)*.097,2.66,.912,.031,.114,.015)
   box(tone,lift+.007,h-.477,.848,1.22,.065,.045)
   // Header plenum, extraction branches and lighting loops.
   for(const n of [-1,1]){
     box('steel',n*w*.239,h-.536,-1.338,w*.471,.213,.329)
     for(let i=0;i<5;i++)box('zinc',n*(.293+i*w*.101),h-.536,-1.337,.037,.256,.365)
   }
   for(const {x,kind} of locations){
     if(['room','ahu','fan'].includes(kind)){
       box('zinc',x,h-.493,-.611,.345,.164,1.338)
       box('white',x,h-.56,.025,.632,.103,.411)
       for(let n=-3;n<=3;n++)box('iron',x+.068*n,h-.614,.026,.022,.015,.278)
     }
     if(kind==='room'||office){
       const wall=x-step*.487
       box('pipe',wall,1.094,-.49,.058,2.198,2.23)
       box('zinc',wall,2.238,-.49,.087,.069,2.23)
       if(kind==='room'){
         box('dark',x,1.31,.333,.52,.318,.053)
         box('sky',x,1.313,.366,.47,.269,.013)
         rod('steel',x,1.02,.334,.035,.324)
         box('navy',x,.504,.758,.423,.086,.43)
         box('navy',x,.743,.961,.43,.481,.079)
         rod('iron',x,.286,.742,.045,.43)
         for(let s of sides)link('zinc',[x-.2,.06,.742+s*.15],[x+.2,.06,.742+s*.15],.022)
       }
     }
   }
   // Exterior balcony edge and stair landing.
   for(const x of [-half+.19,-half+1.005,half-.167]){
     box('steel',x,.432,front,.04,.864,.04)
   }
   rod('zinc',-half+.59,.875,front,.024,.826,'x')
   if(level===3){
     for(let i=-2;i<=2;i++){
       box('zinc',i*2.41,h-.217,-1.249,2.346,.047,.692)
       box('navy',i*2.41,h-.18,-1.249,2.31,.025,.649)
       for(let k=-3;k<=3;k++)box('steel',i*2.41+k*.292,h-.159,-1.249,.01,.008,.642)
     }
   }
 }else{
   if(sanitary){
     for(let i=-5;i<=5;i++){
       box('canopy',i*w/11,1.392,rear-.094,w/11-.019,2.785,.067)
       box('motor',i*w/11,1.643,rear-.048,w/11-.136,.748,.032)
     }
   }
   const utilityColors=utility?['copper','iron','copper']:steel?['zinc','iron','bronze']:['pipe','zinc','bright']
   for(const [i,color] of utilityColors.entries()){
     const y=h-.435-i*.223
     rod(color,0,y,-1.302,utility?.036:.071,w-.1,'x')
     for(let n of [-2,-1,0,1,2]){
       const x=n*w*.21
       if(utility)for(let j=-1;j<=1;j++)rod('rust',x+j*.062,y,-1.302,.091,.034,'x')
       else rod('iron',x,y,-1.302,.099,.068,'x')
     }
   }
   // Room-side service riser and protected ladder.
   for(const sign of sides){
     const x=sign*(half-.09)
     for(const z of [-.993,-.41])box('zinc',x,h*.448,z,.06,h-.276,.065)
     for(let j=0;j<11;j++)rod('bright',x,.184+.268*j,-.701,.022,.613,'z')
     box('amber',x,.47,1.24,.04,.94,.04)
     rod('gold',x,.938,.462,.029,1.608,'z')
     rod('gold',x,.498,.462,.022,1.608,'z')
     for(let i=0;i<3;i++)rod(utility?'copper':'pipe',x-sign*.21,1.593,-1.29+i*.226,.067,h-.3)
     if(steel){
       for(let n=0;n<8;n++)link('amber',[x,n*.398,-1.543+(n%2)*.526],[x,(n+1)*.398,-1.543+((n+1)%2)*.526],.025)
     }
   }
   for(const {kind,x} of locations){
     box(steel?'zinc':'dark',x,.017,0,2.132,.031,1.945)
     for(let i of sides)for(let s of sides)rod('bright',x+i*.975,.049,s*.91,.038,.042,'y',6)
     if(['meter','valve','transmitter'].includes(kind)&&id===1&&areaIndex===0){
       // The skid's removed instruments remain on saddles in the exploded view.
       for(let s of sides){
         box('amber',x+s*.363,.304,0,.085,.532,.164)
         box('gold',x+s*.363,.561,0,.242,.045,.256)
       }
       rod('pipe',x,.662,0,.085,1.78,'x')
     }
   }
   for(let x=-half+.72;x<half-.16;x+=.43)box('gold',x,.009,1.362,.274,.015,.046)
 }
 return g
}


// Secondary process zones use equipment families to choose a physical footprint.
// Never rearrange the original metering train or any of the approved lead-area views.
export function zoneLayout(devices,base,place,id,color){
 if(!devices.length||!/^A(0[2-9]|10)$/.test(devices[0].areaId))return
 const families=[
   ['field',3,['solar']],
   ['storage',3,['tank','mixer']],
   ['occupancy',2,['room']],
   ['distribution',4,['switchgear','transformer','battery','inverter','generator','drive']],
   ['production',4,['conveyor','roller','robot','filler','feeder','camera']],
   ['manifold',5,['pump','meter','transmitter','valve','filter','heater']],
   ['ventilation',3,['ahu','chiller','fan','compressor']]
 ]
 const match=families.find(([,min,kinds])=>devices.filter(d=>kinds.includes(d.kind)).length>=min)
 if(!match)return
 const [style,,kinds]=match
 base.userData.plan=style
 const sorted=[...devices.filter(d=>kinds.includes(d.kind)),...devices.filter(d=>!kinds.includes(d.kind))]
 const first=devices.filter(d=>kinds.includes(d.kind)).length
 const line=style==='production',power=style==='distribution',solar=style==='field',water=style==='manifold',rooms=style==='occupancy',air=style==='ventilation'
 const vessel=style==='storage'
 const n=water?5:Math.min(6,Math.max(first,4))
 const foreground=line||solar||air
 const front=water?devices.slice(0,5):foreground?sorted.slice(0,n):sorted.slice(n)
 const rear=water?devices.slice(5):foreground?sorted.slice(n):sorted.slice(0,n)
 const w=Math.max(front.length,rear.length)*2.275+1.11
 const {box,rod,link,frame,flange,path}=workshop(base)
 const l=w*.5,r=water?1.13:air?1.43:solar?1.96:1.72
 
 box(solar?'iron':'concrete',0,-.125,0,w,.183,6.9)
 box(solar?'dark':rooms?'canopy':'iron',0,-.027,0,w-.09,.053,6.8)
 for(const sign of [-1,1]){
   box('zinc',0,.003,sign*3.3,w-.17,.015,.081)
   box('gold',0,.009,sign*(water?2.25:.555),w-.36,.013,.039)
   for(let i=-9;i<=9;i++)box('pipe',i*(w/20),.009,sign*(water?2.36:.47),w/42,.016,.034)
 }
 for(const [row,stations] of [front,rear].entries()){
   const step=stations.length===6?2.24:Math.min(3.37,(w-.89)/stations.length)
   for(const [j,d] of stations.entries()){
     const x=(j+.5-stations.length*.5)*step
     const z=row?-r:r
     const y=water?.29:power&&row?.295:line&&!row?.15:.12
     const g=machine(d,id,color)
     g.position.set(x,y,z)
     if(solar&&d.kind==='solar')g.rotation.y=devices[0].areaId==='A02'?-.13:.13
     box(power?'zinc':'dark',x,y/2,z,2.093,y,1.68)
     for(const s of [-1,1]){
       box(color,x,y*.53,z+s*.842,1.99,.042,.016)
       for(let k of [-1,1])rod('bright',x+s*.949,y+.013,z+k*.733,.026,.035,'y',6)
     }
     if(line&&!row&&j){
       const len=step-1.94
       box('seal',x-step*.5,y+.83,z,len,.079,.79)
       for(const s of [-1,1])box('zinc',x-step*.5,y+.712,z+s*.42,len,.141,.03)
     }
     if(water){
       if(kinds.includes(d.kind)){
         if(j&&kinds.includes(stations[j-1].kind)){
           const f=stations[j-1].kind==='pump'?1.3:.89,to=d.kind==='pump'?.673:.89
           const c=x-step*.5
           if(f===to)rod('pipe',c,y+f,z,.083,step-1.82,'x')
           else path('pipe',.083,[[x-step+.92,y+f,z],[c,y+f,z],[c,y+to,z],[x-.92,y+to,z]],.145)
         }
       }
     }
     if(vessel&&['tank','mixer'].includes(d.kind)){
       // Individual drop pipes terminate at the collection header.
       path('pipe',.076,[[x+.907,y+.89,z],[x+.907,y+.89,z+.96],[x+.907,.47,z+.96],[x+.907,.47,.02]],.102)
       flange(x+.907,.47,-.425,.119,'z',6)
       for(const xx of [-.265,.265])rod('steel',x+xx,1.482,z+.687,.022,2.78)
       for(let k=0;k<13;k++)rod('steel',x,.226+k*.204,z+.687,.018,.53,'x')
     }
     if(power&&row){
       for(const s of [-1,1])path('seal',.026,[[x+s*.239,y+.2,z],[x+s*.239,.311,-2.484],[x+s*.239,2.935,-2.484],[x+s*.239,2.935,-2.628]],.085)
     }
     if(rooms&&row){
       box('canopy',x-step*.496,1.195,z-.322,.075,2.37,2.492)
       box('zinc',x,2.433,z-.32,step,.072,2.53)
       box('light',x,2.388,z+.519,1.429,.024,.098)
       if([8,17].includes(id)){
         box('pipe',x,1.137,z-.953,step-.13,2.19,.105)
         box('blue',x,1.359,z-.888,step*.52,.599,.014)
       }
     }
     if(air&&['fan','ahu'].includes(d.kind)){
       box('steel',x,2.23,z-.322,.539,1.194,.401)
       for(let v of [1.85,2.14,2.43])box('bright',x,v,z-.322,.571,.074,.439)
     }
     place(d,g)
   }
 }
 // Shared aisle furniture, service bridges and overhead supports.
 if(power){
   for(let x of [-l+.254,0,l-.254]){
     frame(x,0,-2.725,.254,3.341,.236,'zinc')
     box('steel',x,3.331,-2.453,.185,.104,.934)
     for(let k=0;k<7;k++)link('zinc',[x-.124,k*.471,-2.633],[x+.124,(k+1)*.471,-2.633],.021)
   }
   for(let i=-1;i<=1;i++){
     rod('copper',0,3.614,-2.52+i*.33,.032,w-.49,'x')
     for(let x of [-l+.254,0,l-.254]){
       rod('iron',x,3.477,-2.52+i*.33,.045,.223)
       for(let j=0;j<3;j++)rod('rust',x,3.407+j*.056,-2.52+i*.33,.076,.042)
     }
   }
 }else if(solar){
   for(const z of [-2.47,-1.37,1.37,2.47])rod('steel',0,.155,z,.063,w-.493,'x')
   for(const x of [-l+.31,l-.31]){
     rod('zinc',x,1.268,-3,.042,2.53)
     rod('white',x,2.549,-3,.123,.103)
   }
 }else if(line){
   // Mesh guards are open on the operator side for the demonstration.
   for(let k=-6;k<=6;k++){
     const x=k*(w-.531)/12
     box('gold',x,1.153,.661,.052,2.306,.05)
     for(let j=0;j<4&&k<6;j++)box('dark',x+j*(w-.531)/48,1.46,.662,.012,1.621,.012)
   }
   for(let h of [.65,1.45,2.3])box('amber',0,h,.661,w-.483,.044,.056)
   for(let k=0;k<16;k++)box('iron',0,.742+k*.097,.661,w-.485,.011,.013)
 }else if(air){
   for(let sign of [-1,1]){
     box('steel',0,2.976,sign*r-.32,w-.42,.413,.536)
     for(let k=-6;k<=6;k++)box('bright',k*(w-.69)/12,2.976,sign*r-.32,.04,.442,.579)
     for(let x of [-l+.36,l-.36])box('zinc',x,1.36,sign*r-.32,.093,2.849,.094)
   }
 }else if(vessel){
   rod('pipe',0,.47,.02,.103,w-.45,'x')
   for(let i=-2;i<=2;i++)flange(i*(w-.95)/5,.47,.02,.156)
   for(let sign of [-1,1]){
     box('concrete',0,.119,sign*3.172,w-.33,.238,.166)
     box('concrete',sign*(l-.17),.119,0,.166,.238,6.34)
   }
 }else if(water){
   for(let s of [-1,1]){
     box(color,0,.153,s*1.96,w-.36,.211,.124)
     box('steel',0,.739,s*2.935,w-.24,.063,.069)
     for(let k=-3;k<=3;k++)box('zinc',k*(w-.353)/6,.373,s*2.935,.058,.746,.06)
   }
   for(const sign of [-1,1]){
     const x=sign*(l-.284)
     path('pipe',.088,[[x-sign*.42,1.18,-r],[x,1.18,-r],[x,1.18,r],[x-sign*.42,1.18,r]],.127)
     flange(x,1.18,0,.151,'z')
     for(const k of [-1,1])box('amber',x,.536,k*.829,.103,1.06,.13)
   }
 }else if(rooms){
   box('steel',0,2.796,-2.37,w-.355,.418,.55)
   for(let n=-5;n<=5;n++)box('zinc',n*(w-.55)/10,2.79,-2.37,.04,.467,.58)
 }
 const h=power?1.61:rooms?1.26:1.19
 return {center:[0,h,0],span:[w+1,4.32,7.07],view:solar?[.16,.92,1]:rooms?[.26,.42,1]:line?[-.386,.45,1]:[-.258,.535,1],flow:[[-w*.45,.54,0],[w*.45,.54,0]]}
}

