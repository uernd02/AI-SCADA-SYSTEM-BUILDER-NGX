// Illustrative model based on the supplied skid, shelter and sampling cabinet views.
// The HSD example uses a pair of parallel metering runs. No site drawings are implied.
import * as T from 'three'
import {workshop,bindMeterLCD} from './plant-models.js'
import {makeMeter,makeValve,makeTravel} from './instruments.js'
function transmitter(g){
 const {rod,box,flange,gauge,path}=workshop(g)
 rod('bright',0,.32,0,.034,.64)
 flange(0,.23,0,.084,'y',6)
 box('steel',0,.52,0,.25,.16,.18)
 for(const x of [-.095,.095]){
   rod('bronze',x,.51,.12,.021,.12,'z',6)
   rod('dark',x,.51,.18,.035,.014,'z',12)
 }
 gauge(0,.79,0,.118)
 path('seal',.012,[[.11,.53,0],[.27,.54,0],[.32,.2,-.15],[.31,-.21,-.16],[.31,-.8,-.14]],.18)
}
function sampleCabinet(g){
 const {rod,box,ball,link,flange,path,gauge,hoop}=workshop(g)
 box('iron',0,.08,0,1.39,.16,.84)
 box('canopy',0,1.23,-.38,1.38,2.22,.054)
 box('canopy',0,2.34,0,1.47,.071,.91)
 for(const i of [-1,1]){
   box('canopy',i*.68,1.2,0,.052,2.25,.8)
   box('zinc',i*.675,1.2,.392,.083,2.25,.024)
   box('iron',i*.661,1.2,.421,.017,2.25,.018)
 }
 // Recessed sample cabinet. The open face and cable loops follow the photograph.
 box('steel',0,2.285,.39,1.423,.057,.066)
 box('seal',0,2.248,.412,1.321,.018,.018)
 for(const s of [-1,1]){
   box('iron',s*.38,.177,.034,.49,.03,.618)
   for(const y of [.347,1.104,1.927])rod('steel',s*.696,y,.407,.026,.133)
   for(const z of [-.292,.277]){
     rod('zinc',s*.349,2.362,z,.047,.077)
     rod('iron',s*.349,2.419,z,.035,.047,'y',6)
   }
 }
 // A short cable ladder carries instrument leads to the upper enclosure glands.
 for(const x of [.088,.229])box('zinc',x,1.193,-.305,.027,1.986,.04)
 for(let j=0;j<23;j++)box('bright',.153,.245+j*.085,-.303,.163,.019,.046)
 for(let j=0;j<3;j++){
   const x=.11+j*.039
   path('seal',.014,[[x,.292,-.237],[x,2.134,-.237],[.351+j*.047,2.134,-.237],[.351+j*.047,2.296,-.237]],.085,9)
   for(const y of [.534,1.035,1.47,2.021])rod('zinc',x,y,-.236,.018,.019)
 }
 // Density cell, paired instruments and drain vessels on bolted feet.
 path('pipe',.041,[[-.78,1.5,.018],[-.3,1.5,.018],[.32,1.5,.018],[.32,.82,.018],[.71,.82,.018]],.09)
 for(let x of [-.53,-.013,.278])flange(x,1.5,.018,.085,'x',5)
 ball('steel',-.274,1.467,0,.215).scale.z=.68
 box('white',-.274,1.495,.144,.091,.044,.006)
 for(let i of [-1,0,1])box('iron',-.274+i*.016,1.495,.149,.007,.021,.004)
 for(const h of [.431,.818]){
   rod('pipe',.555,h,.018,.036,.296,'x')
   rod('bronze',.605,h,.018,.064,.097,'x',8)
   rod('iron',.676,h,.018,.082,.023,'x')
   rod('zinc',.538,h+.047,.018,.023,.084)
   hoop('red',.538,h+.091,.018,.059,.009,'y')
 }
 path('pipe',.035,[[.461,.43,.018],[.38,.43,.018],[.38,.82,.018],[.463,.82,.018]],.055)
 rod('pipe',.399,1.46,.018,.036,.208,'x');rod('pipe',.4,1.534,.018,.031,.164)
 for(const x of [.13,.4])flange(x,1.621,0,.066,'y',6)
 for(const x of [-.27,.13,.4]){
   const y=1.94+(x>0?-.06:0)
   rod('bright',x,1.71,0,.031,.42)
   rod('motor',x,y,0,.107,.17,'z')
   rod('bright',x,y,.09,.091,.025,'z')
   rod('seal',x,y,.11,.079,.021,'z')
   box('sky',x,y,.123,.098,.039,.008)
   hoop('zinc',x,y,.123,.084,.008)
   for(let j=-2;j<=2;j++)box('navy',x+j*.016,y,.127,.01,.014+(j%2?.005:0),.004)
   const side=x<0?-1:1
   rod('zinc',x+side*.115,y,0,.035,.048,'x',8)
   const q=x===.4?.61:x<0?-.52:.305
   path('seal',.013,[[x+side*.123,y,0],[q,y,0],[q,2.06,-.225],[.157,2.06,-.231]],.124,10)
 }
 link('zinc',[.15,1.65,0],[.42,1.65,0],.035)
 for(const x of [-.39,.013]){
   rod('steel',x,.468,.16,.16,.475)
   ball('steel',x,.701,.16,.16).scale.y=.51
   ball('steel',x,.237,.16,.157).scale.y=.278
   for(let sign of [-1,1]){
     box('zinc',x+sign*.096,.222,.16,.041,.095,.103)
     path('steel',.013,[[x,.79,.165],[x,.864,.165],[x+sign*.093,.864,.165],[x+sign*.093,.951,.165]],.035,9)
     rod('bronze',x+sign*.093,.958,.165,.022,.033,'y',6)
     rod('dark',x+sign*.093,.988,.165,.026,.022)
   }
   const start=x<-.2?.32:-.15
   path('seal',.011,[[x,.881,.278],[x+start*.5,.906,.275],[x+start*.5,1.108,-.061],[.186,1.113,-.236]],.087,9)
   for(const y of [.24,.7])rod('iron',x,y,.16,.17,.033)
   rod('bright',x,.81,.16,.059,.12)
   path('steel',.016,[[x,.86,.16],[x,1.13,.16],[x+.16,1.13,.16],[x+.16,.96,.27]],.06)
   gauge(x,.99,.28,.066)
 }
 path('zinc',.022,[[-.66,.41,.2],[-.53,.41,.2],[-.53,.33,.37],[.12,.33,.37],[.12,.51,.19],[.4,.51,.19],[.4,1.45,.02]],.057)
}
export function oilSkid(devices,base,place){
 const {box,rod,link,flange,path,hoop}=workshop(base)
 const ys=[1.24,1.39],runs=[.87,-.87],powder='amber'
 box('concrete',0,-.12,0,14.6,.29,5.6)
 for(const z of [-1.68,1.68]){
   box(powder,-.78,.21,z,10.44,.17,.13)
   box('gold',-.78,.3,z,10.46,.022,.15)
 }
 for(let i=0;i<=8;i++){
   const x=-5.92+i*1.28
   box(powder,x,.209,0,.103,.185,3.43)
   for(let n=0;n<2;n++){
     const y=ys[n],z=runs[n]
     box(powder,x,y*.5+.09,z,.113,y-.36,.13)
     box('gold',x,y-.128,z,.36,.05,.37)
     box('seal',x,y-.103,z,.17,.028,.21)
     box(powder,x,.32,z,.28,.039,.3)
     for(let sign of [-1,1])rod('steel',x+sign*.098,.35,z,.024,.032,'y',6)
   }
 }
 for(const k of [-1,1]){
   const x=k===-1?-6.06:4.48
   link('pipe',[x,ys[0],runs[0]],[x,ys[1],runs[1]],.155,32)
   for(const i of [-1,1])rod('zinc',x,ys[i===1?0:1],i*.93,.173,.043,'z')
   const end=k<0?-7.16:7.17
   rod('pipe',(x+end)/2,1.315,0,.145,Math.abs(end-x),'x',32)
   flange(x+k*.35,1.315,0,.235);flange(end,1.315,0,.226)
   rod('dark',end+k*.08,1.315,0,.15,.03,'x')
 }
 for(const [index,z] of runs.entries()){
   const y=ys[index]
   const pipe=(a,b)=>rod('pipe',(a+b)/2,y,z,.098,b-a,'x',32)
   pipe(-6.06,-4.618);pipe(-4.002,-1.998)
   pipe(-.902,2.82);pipe(3.44,4.48)
   for(const x of [-5.61,-3.5,-2.56,-.48,1.47,2.26,4.08])flange(x,y,z,.172)
   // Twin instrument bypass loops and bolted vertical risers.
   path('pipe',.081,[[-.45,y,z],[-.45,3.09,z],[.13,3.09,z],[.13,y+.27,z],[.47,y+.27,z],[.47,y,z]],.19,28)
   path('steel',.115,[[.13,2.75,z],[1.03,2.75,z],[1.03,1.79+index*.15,z],[.13,1.79+index*.15,z]],.42,32)
   for(const x of [-.45,.13]){
     for(const h of [y+.29,2.83])flange(x,h,z,.142,'y')
     rod('iron',x,2.46,z,.09,.04)
   }
   path('iron',.015,[[.54,2.71,z+.14],[.56,y+.44,z+.14],[1.34,y+.44,z+.14],[1.34,y,z+.14]],.041)
   path('zinc',.021,[[-2.48,y,z],[-2.48,y+.23,z],[-2.27,y+.23,z],[-2.27,y,z]],.052)
   for(let mark=0;mark<3;mark++){
     const xx=-3.22+mark*.17
     for(const s of [-1,1])link('green',[xx,y+s*.038,z+.092],[xx+.076,y,z+.098],.009)
   }
   for(const [i,x] of [-1.45,-4.31,3.13].entries()){
     const d=devices[index*3+i],g=i===0?makeMeter():makeValve()
     g.position.set(x,y,z);g.scale.setScalar(1.14)
     if(i===0)bindMeterLCD(g,d)
     if(i!==0){
       // Weathered light actuator enamel as on the supplied skid.
       g.traverse(m=>{
         if(m.material?.name==='Actuator enamel')m.material.color.setHex(0xa89f90)
         if(m.material?.name==='Blue cast steel')m.material.color.setHex(0xada99f)
       })
       const travel=makeTravel();g.add(travel)
       g.userData.update=(value)=>{g.userData.indicate?.(value);travel.userData.positionPercent(value)}
     }else g.userData.update=v=>g.userData.setReading?.(v)
     place(d,g)
   }
   const t=new T.Group();transmitter(t);t.position.set(1.88,y,z);place(devices[6+index],t)
   // Cable trays and flexible conduit descending into the support frames.
   box('zinc',-.72,.466,z+.33,10.31,.032,.185)
   for(const side of [-1,1]){
     box('steel',-.72,.504,z+.33+side*.095,10.33,.081,.018)
     rod('dark',-.72,.499,z+.332+side*.031,.019,10.31,'x',9)
   }
   for(let i=0;i<9;i++){
     const xx=-5.92+i*1.28
     box('iron',xx,.427,z+.186,.047,.048,.561)
     box('zinc',xx,.361,z+.388,.057,.142,.051)
     box('zinc',xx,.31,z+.388,.132,.023,.124)
     rod('steel',xx,.545,z+.332,.012,.203,'z',8)
   }
   path('seal',.013,[[2.19,y-.78,z-.14],[2.19,.542,z-.14],[2.19,.51,z+.341]],.056,9)
   for(const x of [-5.298,-2.927,.848,3.797]){
     rod('bright',x,y,z,.105,.057,'x',24)
     box('zinc',x,y-.165,z,.055,.151,.044)
     box('iron',x,y-.253,z,.194,.03,.155)
     link('steel',[x,y-.264,z],[x,.519,z+.319],.023,8)
   }
   for(let x of [-4.31,-1.45,3.13]){
     path('seal',.019,[[x+.26,y+.62,z-.025],[x+.46,y+.48,z+.19],[x+.46,.581,z+.29],[x+.28,.54,z+.29]],.19)
   }
 }
 // A shallow service platform and protected cable drop connect the cabinet and tray.
 for(const z of [-1.83,1.83])box('iron',-.775,.069,z,10.68,.081,.066)
 for(const x of [-5.92,-3.36,-.8,1.76,4.32]){
   for(const z of [-1.68,1.68]){
     box('amber',x,.069,z,.22,.09,.181)
     box('steel',x,.038,z,.316,.026,.244)
   }
 }
 for(let j=0;j<2;j++){
   const z=runs[j]+.33
   path('iron',.027,[[4.17,.517,z],[4.617,.517,z],[4.61,.241,z],[5.164,.241,z]],.099,9)
 }
 const door=new T.Group();sampleCabinet(door);door.position.set(5.43,.025,1.15);place(devices[8],door)
 const control=new T.Group();workshop(control).cabinet(0,0,0,1.12,2.25,.7);control.position.set(5.38,.03,-1.21);place(devices[9],control)
 // Cutaway shelter. Front roof and guard rail are open for inspection.
 for(const x of [-6.74,-2.4,2.4,6.74]){
   box('iron',x,2.112,-2.19,.104,4.224,.22)
   for(let j of [-1,1])box('zinc',x+j*.091,2.112,-2.19,.025,4.224,.23)
   box('iron',x,4.16,-1.875,.146,.232,1.45)
   box('zinc',x,.086,-2.195,.442,.128,.451)
   for(let s of [-1,1]){
     rod('steel',x+s*.184,.176,-2.195,.025,.053,'y',6)
     box('iron',x+s*.096,4.06,-1.875,.041,.066,1.438)
   }
   for(let z of [-1.104,-.803])rod('zinc',x,3.845,z,.014,.636)
   link('iron',[x,3.354,-2.19],[x,4.15,-1.29],.064)
 }
 // Rear maintenance rail and suspended cable ladder. Keep the front access clear.
 for(let z of [-1.106,-.803])box('steel',0,3.524,z,13.637,.096,.024)
 for(let x=-6.75;x<6.8;x+=.21)box('zinc',x,3.491,-.959,.033,.019,.322)
 for(let j=-1;j<=1;j++)rod('seal',0,3.524,-.955+.067*j,.021,13.58,'x',9)
 for(let x=-6.82;x<6.95;x+=1.517)box('steel',x,.541,-2.317,.048,1.032,.045)
 for(const y of [.256,.673,1.048])box('steel',0,y,-2.32,13.832,.038,.051)
 box('iron',0,4.019,-2.24,14.05,.24,.19)
 box('canopy',0,4.25,-1.87,14.13,.052,1.57)
 for(let i=0;i<=85;i++)box('white',-6.97+i*.164,4.291,-1.87,.033,.051,1.578)
 for(let i of [-1,1]){
   for(let y of [.29,.74,1.08])box('steel',i*6.89,y,0,.052,.045,4.63)
   for(let z of [-2.3,-.55,.55,2.3])box('steel',i*6.89,.54,z,.054,1.08,.052)
 }
 return {center:[0,1.69,0],span:[15.05,4.79,6.07],flow:[[-6.16,ys[0],runs[0]+.124],[4.63,ys[0],runs[0]+.124]],view:[-.24,.315,1]}
}
