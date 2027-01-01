// Vector front elevations in a 148 × 122 drawing space. Origin is the pipe
// centreline, with the instrument above and the foundation below. Only local
// paint references, static geometry, and the three Studio animation anchors.
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
const round=n=>Number(n.toFixed(3));
const metals={
  steel:'363e47 828d97 f1f0dc c5c9c8 a5adb1 707980 373f47 65727d',
  silver:'434e59 9daab0 e3e7de b7c1c5 8c99a2 58646c 38434a 6f808c',
  chrome:'252d36 59616b dee9ee fffff9 8999a4 3e4e59 1d2c37 8e9ba0',
  paint:'1c3444 637c86 9fb6bf 62818d 405e6c 2b4553 182f3c 3b5661',
  blue:'0a283c 29546b 568ca4 387490 2a5a76 16425f 0c2739 193e53',
  brass:'7a4017 c58827 fbd581 e6a335 cc851f 9e5915 77441b c28637',
  strip:'6f4211 cc8527 f3bb54 f9af29 d58819 a86617 754710 c37a24',
  panel:'7f8b91 c2c9c9 e2e5de d3d8d4 c3cbc9 b0bbb8 919c9f a2adae',
  black:'0a131a 202932 50575d 30393e 21272e 151d25 0a1219 35434d',
  glass:'17262d 293f47 385764 2b4149 143440 112d36 13232b 243743',
  ceramic:'301a11 85462e ef9f75 965d43 6f3824 432316 26140c 67371c',
};
const axial=new Set(['silver','paint','brass','panel','ceramic']);
function materials(id,used) {
  return [...used].map(k=>{
    const stops=metals[k].split(' ');
    const xy=axial.has(k)?'x2="1" y2="0"':'x2="0" y2="1"';
    return '<linearGradient id="'+id+'-'+k+'" '+xy+'>'+
      stops.map((s,i)=>'<stop offset="'+[0,.09,.23,.34,.53,.7,.91,1][i]+'" stop-color="#'+s+'"/>').join('')+'</linearGradient>';
  }).join('');
}

function elevation(k,id,variant,used){
  const m=c=>{
    if (!(c in metals)) return c;
    used.add(c);
    return 'url(#'+id+'-'+c+')';
  };
  const rect=(x,y,w,h,c='silver',r=0)=>'<rect x="'+round(x)+'" y="'+round(y)+'" width="'+round(w)+'" height="'+round(h)+'" rx="'+r+'" fill="'+m(c)+'"/>';
  const disc=(x,y,r,c='steel')=>'<circle cx="'+round(x)+'" cy="'+round(y)+'" r="'+r+'" fill="'+m(c)+'"/>';
  const ring=(x,y,r,c,w=1)=>'<circle cx="'+round(x)+'" cy="'+round(y)+'" r="'+r+'" stroke="'+m(c)+'" stroke-width="'+w+'" fill="none"/>';
  const line=(p,w=.6,c='#34444e')=>'<path d="'+p+'" stroke="'+m(c)+'" fill="none" stroke-width="'+w+'" stroke-linejoin="round"/>';
  const path=(p,c)=>'<path d="'+p+'" fill="'+m(c)+'"/>';
  const group=(x,y,body)=>'<g transform="translate('+round(x)+' '+round(y)+')">'+body+'</g>';
  const radial=(n,x,y,body)=>repeat(n,i=>'<g transform="rotate('+round(360*i/n)+' '+x+' '+y+')">'+body+'</g>');
  const lead=(p,w=2,c='#1c262c')=>line(p,w+.6,'#0b1419')+line(p,w,c)+line(p,w*.22,'#6f848b');
  const bolt=(x,y,s=1)=>'<g transform="translate('+round(x)+' '+round(y)+') scale('+s+')">'+
    disc(.2,.4,1.6,'#263039')+path('M-1.45 0l.72-1.25H.72L1.45 0 .72 1.25H-.72Z','chrome')+disc(0,0,.55,'#596569')+'</g>';
  const studs=(x,y,r,n=8,s=1)=>group(x,y,radial(n,0,0,bolt(0,-r,s)));
  const badge=(x,y,w=14,h=8)=>rect(x,y,w,h,'#22323c',.4)+rect(x+.6,y+.6,w-1.2,1,'#acbbbe')+
    repeat(3,i=>rect(x+1,y+2.45+i*(h-3)/3,(w-2)*[.83,.98,.55][i],.38,'#b9bec0'));
  const louvre=(x,y,w,n,p=2.7)=>repeat(n,i=>rect(x,y+i*p,w,1.5,'black',.5)+rect(x,y+i*p+1.4,w,.32,'#edf0ea'));
  const pedestal=(x,w=9)=>rect(x,4,w,21,'paint')+rect(x-2,21,w+4,3,'steel')+bolt(x+w/2,19,.8);
  const bed=(w=108)=>rect(-w/2-2,23,w+4,9,'#101b22',.6)+rect(-w/2,23,w,7,'paint')+
    rect(-w/2,23,w,1.65,'steel')+rect(-w/2,29,w,1.2,'#74848b')+
    repeat(2,i=>rect(-w/2+3+(w-19)*i,30,13,3,'black')+bolt((w/2-5)*(2*i-1),26.5));
  const rail=(x,y,w)=>rect(x,y,w,5,'strip')+rect(x+1,y+1.7,w-2,1.75,'#ad691a')+rect(x,y+4,w,.45,'#ffce69');
  const footing=()=>bed()+pedestal(-38)+pedestal(29);
  const collar=(x,y,h=30)=>group(x,y,rect(-4.3,-h/2,8.6,h,'black',.5)+
    repeat(2,i=>rect(-4+i*4.5,-h/2,3.5,h,'steel',.4))+
    repeat(4,i=>{const yy=round(-h/2+2.5+i*(h-6)/3);
      return rect(-6,yy,12,1.35,'chrome')+rect(-5.6,yy-.57,1.6,2.4,'steel')+rect(4,yy-.57,1.6,2.4,'steel')}));
  const trunk=()=>rect(-72,-8.7,144,17.4,'steel')+repeat(2,i=>collar(-45+i*90,0,28));
  const head=(x,y)=>group(x,y,rect(-16,-4,32,8,'steel')+disc(0,0,13.6,'paint')+
    ring(0,0,12.5,'chrome',1.05)+disc(0,0,10.7,'black')+disc(0,0,9.6,'glass')+
    rect(-7.7,-4.7,15.4,8.1,'#99ada2',.5)+rect(-7.1,-4,14.2,1.2,'#acc7b7')+
    repeat(4,i=>rect(-5.65+i*3.1,-1,2,.65,'#53645f'))+repeat(3,i=>disc(-3.6+i*3.6,6.1,1,'chrome'))+
    studs(0,0,11.6,4,.52));
  const gauge=(x,y,s=1)=>'<g transform="translate('+x+' '+y+') scale('+s+')">'+
    rect(-2.4,7,4.8,8,'brass')+disc(0,0,10.4,'black')+disc(0,0,9.8,'chrome')+
    disc(0,0,8.2,'#dedfd5')+repeat(25,i=>'<path transform="rotate('+(i*10-120)+')" d="M0-7.6v'+(i%4===0?2.1:1)+'" stroke="#364246" stroke-width=".45"/>')+
    line('M-2 2L4-5',1,'#a34730')+disc(0,0,1.15,'#27333b')+rect(-2.5,3,5,.8,'#6d7370')+'</g>';
  const motor=(x,y)=>group(x,y,rect(4,27,40,7,'paint',1)+rect(3,0,45,31,'blue',6)+
    rect(43,0,12,31,'blue',3)+rect(42,0,2,31,'paint')+louvre(47,5,6,8,2.8)+
    repeat(8,i=>rect(6,3+i*3.35,35,1.75,'blue',.4))+
    rect(14,-7,19,11,'paint',1)+rect(13,-8,21,2,'steel')+rect(32,-5,5,4,'chrome')+
    badge(15,12,14,7)+bolt(5,7,.75)+bolt(5,25,.75));
  const door=(x,y,w,h)=>group(x,y,rect(0,0,w,h,'#273943',.5)+rect(.8,.8,w-1.6,h-1.6,'panel',.5)+
    rect(2,1.8,w-4,h-4,'#c2cac8')+rect(2,1.7,w-4,.5,'#e3e9e7')+
    repeat(2,i=>rect(-.4,5+i*(h-14),2.2,5,'steel',.3))+
    rect(w-5,h*.49,2.8,10,'black',.4)+rect(w-4.6,h*.49+.5,1.2,6,'steel'));
  const hmi=(x,y,w)=>group(x,y,rect(0,0,w,15,'#4c5961',.8)+rect(.6,.6,w-1.2,13.8,'#202b31',.3)+
    rect(2.1,2,w-4.2,10.6,'glass')+line('M3 9h3V6h4V8h4V4h3',.6,'#78adb9')+
    repeat(3,i=>rect(3+i*4,10.5,3,.72,'#8a9a9e')));
  const pilots=(x,y)=>repeat(3,i=>disc(x+i*6,y,2.15,'black')+disc(x+i*6,y,1.46,['#287966','#983c2c','#c2963a'][i])+disc(x-.4+i*6,y-.55,.55,'#c5c7ae'));
  const cabinet=(x,w)=>door(x,-62,w,86)+hmi(x+4,-56,w-8)+pilots(x+7,-34)+
    badge(x+5,-23,12,6)+louvre(x+6,3,w-12,6);
  const pulley=(x,y,r)=>disc(x,y,r,'black')+disc(x,y,r-.8,'silver')+ring(x,y,r*.7,'#64717b',.65)+
    disc(x,y,r*.56,'paint')+disc(x,y,r*.28,'chrome')+disc(x,y,r*.12,'#303940');
  const belt=()=>bed(116)+repeat(2,i=>pedestal(-46+84*i,8))+
    line('M-45 22l18-16m70 16L27 6',3,'#617680')+rect(-62,-6,124,17,'black',6)+
    rect(-60,-4.5,120,13,'paint',5)+repeat(12,i=>pulley(-54+i*9.8,2.1,4.5))+
    rect(-58,8,116,2,'steel')+rect(-58,-5,116,1.8,'steel')+repeat(4,i=>bolt(-49+i*32,9,.62));
  const frame=()=>repeat(2,i=>rect(-52+97*i,-61,7,62,'silver')+rect(-54+97*i,-9,11,4,'steel'))+
    rect(-55,-64,110,10,'steel',.5)+repeat(2,i=>bolt(-48+i*96,-59));
  const rotor=(cx,cy,r)=>group(cx,cy,disc(0,0,r+1,'black')+ring(0,0,r,'chrome',1.4)+
    '<g id="part-rotor">'+radial(7,0,0,path('M0 0Q-'+round(r*.39)+' -'+round(r*.86)+' 0 -'+round(r*.9)+'Q'+round(r*.24)+' -'+round(r*.8)+' 0 0','steel'))+'</g>'+
    disc(0,0,r*.22,'paint')+disc(0,0,r*.14,'chrome')+studs(0,0,r-1,8,.65)+
    repeat(3,i=>ring(0,0,r*(.48+i*.18),'#273640',.5))+radial(4,0,0,line('M0 0V-'+r,.6,'#34464e')));
  const pipe=(d,w)=>line(d,w+1,'#28353e')+line(d,w,'#859196')+line(d,w*.46,'#c9cbc1')+line(d,w*.13,'#eee9d7');
  const vessel=()=>rect(-31,-58,62,80,'silver',13)+rect(-31,-47,62,58,'silver')+
    repeat(2,i=>rect(-32,-46+i*54,64,2.4,'steel'))+
    rect(-9,-64,18,7,'silver')+rect(-13,-66,26,3,'steel')+repeat(4,i=>bolt(-9+i*6,-65,.65));
  const ladder=(x,y,h)=>rect(x,y,1.8,h,'silver')+rect(x+10,y,1.8,h,'silver')+
    repeat(Math.floor(h/6),i=>rect(x+1,y+1.5+i*6,10,1.1,'steel'));
  const sill=variant===5?rail(-55,31,110):'';

  switch(k){
  case 'meter':
    return trunk()+rect(-32,-13,64,26,'steel',3)+
      pipe('M-22 -6V-44Q-22 -57 -10 -57H10Q22 -57 22 -44V-6',9)+
      rect(-11,-56,22,44,'silver',6)+rect(-10,-43,39,13,'steel',4)+
      collar(25,-36,18)+head(0,-43)+lead('M-16 -44C-35 -42-28 -18-12 -9',1.8)+
      repeat(2,i=>collar(-30+60*i,0,29))+badge(-15,-8,22,10)+
      repeat(2,i=>line('M'+(11+i*6)+' -6l4 3-4 3',1.1,'#496854'))+
      rect(-11,12,22,9,'brass')+rail(-43,20,86)+repeat(2,i=>bolt(-30+i*60,22));
  case 'valve':
    return trunk()+disc(0,0,21,'silver')+disc(0,0,17,'steel')+ring(0,0,15,'#55606a')+
      studs(0,0,18,12,.86)+badge(-9,-7,18,8)+disc(0,7,3.7,'black')+bolt(0,7,1.4)+
      rect(-7,-36,14,21,'paint')+rect(-12,-23,24,5,'steel')+repeat(4,i=>bolt(-9+i*6,-20.7,.82))+
      rect(-10,-33,20,4,'chrome')+rect(-4,-29,8,6,'brass')+repeat(5,i=>rect(-4,-28.5+i,8,.32,'#45484a'))+
      rect(-39,-58,69,24,'steel',6)+rect(-42,-56,8,20,'paint',2)+rect(-35,-59,3,26,'steel')+
      rect(-16,-67,27,10,'silver',1.4)+repeat(3,i=>rect(-16,-66+3*i,27,1.6,'steel'))+
      rect(10,-58,3,24,'paint')+repeat(4,i=>bolt(11.5,-55+i*6,.66))+
      badge(-27,-50)+rect(29,-51,8,10,'brass')+
      ring(30,-45,19,'#28363f',3.1)+ring(30,-45,18,'#566168',.55)+
      radial(5,30,-45,line('M30-45v-18',2,'#34454e'))+disc(30,-45,5,'brass')+bolt(30,-45,1.9)+
      lead('M-40 -51C-57 -50-43 -18-21 -17L-13 -10',2.1)+rect(-44,-54,6,7,'steel');
  case 'transmitter':
    return trunk()+rect(-10,-14,20,7,'steel')+rect(-5,-22,10,8,'brass')+rect(-14,-27,28,6,'steel')+
      repeat(4,i=>bolt(-10+i*6.6,-24,.88))+rect(-6,-44,12,16,'silver')+
      rect(-17,-39,34,11,'paint',1)+repeat(2,i=>rect(-21+35*i,-38,7,9,'chrome')+
        rect(-20+37*i,-45,3.5,11,'brass')+rect(-22+37*i,-46,8,2,'black')+bolt(-11+22*i,-33))+
      head(0,-54)+rect(-19,-57,5,7,'steel')+lead('M-19 -54Q-33 -54-33 -41V-8',1.75)+
      group(31,-39,gauge(0,0,.92))+pipe('M31 -28V-8',3.4)+
      rect(-10,8,20,13,'paint')+rail(-40,20,80)+bolt(-6,22)+bolt(6,22);
  case 'cabinet':
    if(variant===3||variant===1) return bed(89)+
      rect(-44,-72,88,95,'panel',1.5)+rect(-42,-70,84,91,'#2e383d')+rect(-40,-68,80,87,'#888f8a')+
      repeat(2,i=>rect(-45,-59+52*i,3.5,11,'steel',.6)+rect(41,-48+48*i,3,7,'black'))+
      repeat(4,i=>bolt(-37+i%2*74,-65+Math.floor(i/2)*80,.7))+
      lead('M-40 -53C-5 -32 21 -68 35 -57V11',1.6)+
      pipe('M-39 -27H-15Q-10 -27 -10 -32V-44M-10 -27H17Q23 -27 23 -20V-5Q23 1 28 1H40M-34 12H33',4.8)+
      pipe('M13 -27V-51M-24 11V-2Q-24 -9-18 -9H3V-26M-6 -24V-15',2.7)+
      disc(-13,-28,9,'steel')+rect(-21,-34,16,5,'silver')+
      group(-12,-45,'<g transform="scale(.67)">'+head(0,0)+'</g>')+gauge(14,-51,.76)+
      repeat(2,i=>rect(-30+i*20,-7-i*4,14,19+i*4,'silver',3)+rect(-31+i*20,-5-i*4,16,2.7,'steel')+
        rect(-25+i*20,-12-i*4,4,6,'brass')+bolt(-23+i*20,-10-i*4,.86))+
      collar(30,1,11)+badge(22,-64,14,6)+rect(41,-33,2.5,13,'steel')+
      repeat(5,i=>rect(-20+9*i,22,5,6,'chrome',.7));
    return bed(78)+cabinet(-33,66)+repeat(5,i=>rect(-24+10*i,22,6,6,'steel',.55));
  case 'pump':
    return bed(121)+sill+rect(-41,15,35,9,'paint')+rect(8,9,40,15,'paint')+
      motor(4,-23)+rect(-72,-9,58,18,'steel')+collar(-52,0,28)+
      rect(-34,-55,18,49,'paint')+repeat(2,i=>rect(-38,-57+i*5,26,4,'steel'))+
      repeat(4,i=>rect(-35+i*6,-59,2,12,'chrome'))+lead('M40 -25Q58 -28 58 -8V24',1.8)+
      disc(-18,-3,27,'paint')+disc(-18,-3,23,'blue')+ring(-18,-3,19,'chrome',1.5)+
      studs(-18,-3,24,12)+disc(-18,-3,18,'glass')+
      '<g id="part-rotor">'+radial(8,-18,-3,path('M-19 -9 Q-29 -12 -24 -19 Q-26 -14 -16 -10Z','silver'))+'</g>'+
      disc(-18,-3,8,'chrome')+ring(-18,-3,5,'#405866',1.7)+bolt(-18,-3,2);
  case 'tank':
    return footing()+sill+pipe('M-22 -49H-44V12M25 3H48V23',4)+vessel()+
      repeat(2,i=>rect(-34,-57+i*12,14,3,'chrome'))+
      disc(-8,-14,16,'paint')+disc(-8,-14,14,'silver')+studs(-8,-14,13,10,.77)+badge(-16,-18)+
      rect(11,-39,9,44,'black')+'<rect id="part-liquid" x="12" y="-38" width="7" height="42" fill="#4d9dac"/>'+
      repeat(14,i=>rect(20,-36+i*3,i%3?2:4,.63,'#e1e1dc'))+
      repeat(2,i=>rect(9,-42+i*46,13,3,'chrome'))+ladder(-48,-52,72)+gauge(18,-57,.75);
  case 'mixer':
    return footing()+sill+vessel()+rect(-14,-78,28,17,'blue',3)+
      repeat(6,i=>rect(-11+i*4,-77,2.2,14,'paint'))+rect(-17,-65,34,4,'steel')+
      rect(-21,-48,42,53,'glass',3)+rect(-2,-61,4,57,'silver')+
      repeat(2,i=>group(0,-34+i*21,path('M0 -1l-16 -6v6L0 2l16 6V1Z','steel')+rect(-4,-4,8,9,'chrome')))+
      repeat(2,i=>repeat(4,j=>bolt(-23+46*i,-41+j*13,.78)))+
      pipe('M-25 -49H-44V10M28 5H45V23',4)+badge(-8,10,17,7);
  case 'separator':
    return bed(100)+repeat(2,i=>rect(-35+i*64,-22,6,46,'paint')+bolt(-32+i*64,21))+
      path('M-31 -19H31L6 18H-6Z','silver')+rect(-31,-56,62,39,'silver',6)+rect(-33,-23,66,6,'steel')+
      repeat(9,i=>bolt(-29+i*7.2,-20,.7))+rect(-10,-70,20,16,'silver')+rect(-14,-71,28,4,'chrome')+
      rect(-57,-50,38,15,'steel')+collar(-50,-42,23)+rect(-21,-48,39,21,'glass',2)+
      repeat(6,i=>line('M'+(-19+i*5)+' -30l9-16',2.1,'#99a8ac'))+
      rect(-7,15,14,9,'paint')+badge(-8,-12,16,6)+gauge(26,-53,.75)+sill;
  case 'filter':
    return bed(93)+rect(-30,7,7,17,'paint')+rect(23,7,7,17,'paint')+
      rect(-35,-59,70,68,'panel',4)+trunk()+rect(-34,-57,68,64,'silver')+
      rect(-28,-49,56,47,'glass',1)+repeat(5,i=>group(-24+i*10,-48,
        rect(0,0,8,43,'panel',2)+repeat(4,j=>rect(.6+j*1.8,2,.5,38,'#888c85'))+
        rect(-.8,1,9.6,3,'steel')+rect(.7,40,6.6,2,'chrome')))+
      rect(-37,-58,74,5,'steel')+repeat(8,i=>bolt(-32+i*9,-55.5,.8))+
      pipe('M-23 -56V-68H21V-57',3)+gauge(0,-65,.8)+badge(-9,0,18,6)+sill;
  case 'boiler':
    return footing()+sill+rect(-47,-42,94,59,'steel',12)+
      rect(-46,-39,92,55,'paint',9)+disc(-10,-12,29,'steel')+studs(-10,-12,26,16)+
      disc(-10,-12,21,'black')+disc(-10,-12,18,'paint')+ring(-10,-12,14,'steel',2)+
      disc(-10,-12,8,'black')+disc(-10,-12,5,'ceramic')+rect(-2,-56,17,17,'silver')+
      rect(-4,-57,21,3,'steel')+rect(-29,-65,16,24,'paint')+rect(-31,-67,20,4,'steel')+
      pipe('M11 -53H24V-32M42 2H57V10',4)+gauge(30,-46,.92)+
      door(21,-32,21,43)+badge(24,-28,14,7)+louvre(24,-5,14,4);
  case 'mill':
  case 'dryer':{
    const mill=k==='mill';
    return bed(127)+repeat(2,i=>group(-39+78*i,0,rect(-11,12,22,11,'paint')+pulley(0,13,8)))+
      rect(-66,-25,132,20,'steel')+rect(-50,-42,100,52,'steel',10)+
      repeat(2,i=>rect(-41+i*75,-44,8,56,'chrome',1.5))+
      (mill?rect(-28,-46,14,62,'paint',2)+repeat(14,i=>rect(-28,-43+i*4,14,1.5,'steel'))+
        rect(-32,-49,22,16,'strip',2)+badge(-28,-45,14,7)+
        repeat(5,i=>repeat(3,j=>bolt(-9+9*i,-35+19*j,.8)))+
        rect(37,-50,23,10,'paint')+rect(49,-47,10,31,'silver'):
        rect(-29,-36,58,41,'glass',3)+repeat(6,i=>line('M'+(-27+i*8)+' 2l12-35',2.5,'#9ba8a8'))+
        rect(-55,-61,18,31,'silver')+rect(-57,-65,22,5,'steel')+
        pipe('M-45 -62V-69H8V-40',4)+gauge(23,-49,.83))+
      rect(-55,14,22,10,'blue',1)+louvre(-52,15,15,3)+sill;
  }
  case 'heater':
    return footing()+sill+rect(-69,-22,138,16,'steel')+rect(-54,-36,108,47,'steel',12)+
      repeat(2,i=>collar(-40+i*80,-13,54))+
      repeat(2,i=>rect(-31+i*48,-55,12,22,'silver')+rect(-35+i*48,-56,20,3,'chrome'))+
      rect(-31,-29,62,30,'glass',2)+repeat(8,i=>rect(-29,-27+i*3.35,58,2.5,'ceramic',.4))+
      repeat(3,i=>rect(-21+i*17,-29,2,30,'silver'))+
      repeat(2,i=>pipe('M'+(-69+i*132)+' -14V-37',3))+gauge(0,-44,.75)+badge(-9,2,18,7);
  case 'chiller':
    return bed(126)+rect(-60,-45,120,68,'panel',1)+rect(-58,-42,116,45,'paint')+
      repeat(2,i=>group(-57+i*39,-42,rect(0,0,38,44,'glass')+
        repeat(13,j=>rect(1.5+j*2.76,1,.75,42,'silver'))+repeat(3,j=>rect(0,8+j*12,38,1,'steel'))))+
      repeat(2,i=>rect(-54+i*39,-51,33,7,'steel')+louvre(-52+i*39,-50,29,2))+
      door(23,-42,34,62)+hmi(27,-37,26)+pilots(30,-15)+louvre(28,5,21,4)+
      rect(-54,6,73,14,'steel',5)+repeat(2,i=>collar(-46+i*55,13,19))+gauge(15,-43,.65)+sill;
  case 'generator':
    return bed(125)+sill+rect(-60,-3,120,28,'paint')+rect(-56,-35,98,49,'blue',4)+
      rect(-57,-38,31,54,'steel',2)+louvre(-54,-35,25,16,3.05)+
      repeat(4,i=>rect(-23+i*11,-43,9,35,'paint',1)+rect(-24+i*11,-45,11,6,'steel')+bolt(-19+i*11,-42,.62))+
      pipe('M-21 -44V-50H14V-60H41',4)+rect(-4,-65,30,11,'steel',3)+
      rect(23,-32,36,48,'blue',5)+repeat(9,i=>rect(25,-26+i*4.4,32,2.4,'blue'))+
      rect(45,-34,4,52,'chrome')+door(-13,-12,30,31)+hmi(-9,-10,21)+pilots(-5,10);
  case 'compressor':
    return bed(128)+sill+rect(-52,16,104,8,'paint')+rect(-63,-9,126,29,'steel',13)+collar(45,5,31)+
      rect(-48,-15,85,6,'paint')+motor(-14,-45)+pulley(-30,-33,19)+studs(-30,-33,15,8,.75)+
      repeat(2,i=>group(-31,-33,'<g transform="rotate('+(i?33:-33)+')">'+
        rect(-8,-37,16,24,'paint')+repeat(7,j=>rect(-10,-35+3*j,20,1.55,'steel'))+rect(-10,-40,20,4,'blue')+'</g>'))+
      pipe('M-10 -63H20V-45M-51 -64H-59V-2',2.8)+rect(49,-16,4,9,'chrome')+gauge(51,-27,.85)+badge(-12,-2,24,10);
  case 'fan':
    return footing()+sill+rect(1,-61,49,23,'paint')+rect(48,-64,5,29,'steel')+
      disc(-6,-20,39,'paint')+ring(-6,-20,36,'steel',1.3)+rotor(-6,-20,31)+
      rect(28,-30,16,45,'blue',1.5)+louvre(30,-26,12,9,3.5)+badge(8,-54,14,7);
  case 'ahu':
    return bed(131)+sill+rect(-66,-52,132,71,'silver',2)+rect(-64,-50,128,67,'panel')+
      rect(-61,-46,53,59,'paint')+rotor(-34,-16,25)+
      repeat(2,i=>group(-6+i*24,-46,rect(0,0,23,59,'paint')+rect(2,2,19,55,'#293842')+
        repeat(8,j=>rect(3+j*2.1,3,1.35,53,i?'ceramic':'silver'))+
        repeat(4,j=>rect(2,6+15*j,19,1,'steel'))))+
      door(43,-46,19,59)+badge(46,-40,12,7)+louvre(46,-3,12,4)+
      repeat(6,i=>bolt(-59+i*23,16,.7))+rect(-54,18,108,6,'paint');
  case 'crane':
    return repeat(2,i=>group(-58+i*116,0,
      rect(-5,-54,10,75,'brass')+rect(-10,16,20,8,'strip')+repeat(2,j=>pulley(-5+10*j,25,5))+
      path(i?'M-24 -51H-4V-24Z':'M24 -51H4V-24Z','strip')+bolt(0,-43,1.3)))+
      rect(-68,-64,136,13,'strip')+repeat(8,i=>rect(-65+i*18,-63,1.2,11,'brass'))+
      rail(-69,-54,138)+line('M-63 -64V-72H63V-64',1.35,'#adb3ae')+
      repeat(8,i=>rect(-63+i*18,-72,.85,9,'silver'))+ladder(46,-54,75)+
      rect(-28,-66,43,16,'paint')+louvre(-23,-62,22,4)+rect(-20,-52,28,8,'blue')+
      repeat(4,i=>line('M'+(-18+i*8)+' -44v21',.96,'#8c9ca6'))+
      rect(-35,-24,59,5,'strip')+rect(-42,-19,73,36,'ceramic',.5)+
      repeat(15,i=>rect(-40+i*4.8,-18,2.3,34,'ceramic',.5))+badge(9,-15)+
      rect(-49,-48,20,19,'strip')+rect(-47,-45,16,10,'glass')+rect(-38,-45,1,10,'silver');
  case 'hoist':
    return rect(-68,-65,136,9,'strip')+rect(-68,-66,136,2,'steel')+rect(-68,-57,136,3,'chrome')+
      repeat(2,i=>pulley(-27+i*54,-58,7))+rect(-42,-51,84,24,'paint',3)+
      rect(-23,-49,47,19,'steel')+repeat(18,i=>rect(-22+i*2.5,-48,.8,17,'black'))+
      repeat(2,i=>pulley(-33+i*66,-40,8))+rect(41,-50,16,21,'blue',2)+louvre(44,-48,10,6)+
      repeat(2,i=>line('M'+(-15+i*30)+' -30L'+(-8+i*16)+' -7',1.7,'#a7b5b7'))+
      rect(-16,-14,32,21,'strip',5)+pulley(0,-4,8)+studs(0,-4,6,5,.62)+
      rect(-6,6,12,5,'chrome')+line('M0 10v4q-11 5-6 13t15-7',5.2,'#778893')+
      line('M1 12l7 10',1.25,'#b9c3c7')+lead('M55 -31V2H48',1.5)+rect(44,-3,7,16,'brass',1)+
      repeat(2,i=>disc(47.4,2+i*5,1.5,'black'));
  case 'robot':
    return bed(82)+sill+rect(-31,9,62,15,'paint',2)+rect(-24,1,48,8,'strip')+
      path('M-18 2L-33 -38L-12 -45 9 -11 18 0Z','brass')+
      path('M-24 -52L21 -69 32 -49 -14 -29Z','strip')+
      path('M19 -60L36 -59 53 -33 40 -22 23 -37Z','brass')+
      lead('M-29 15C-50 -14 -55 -54 -22 -58S27 -81 37 -62L49 -37',3.1)+
      repeat(3,i=>{const [x,y,r]=[[-4,-5,13],[-23,-41,13],[27,-58,11]][i];
        return pulley(x,y,r)+studs(x,y,r-2,8,.64)})+
      rect(35,-34,21,12,'paint',1)+rect(33,-23,25,5,'chrome')+
      repeat(2,i=>rect(35+i*17,-19,4,14,'silver')+bolt(37+i*17,-19,.7))+
      badge(-12,13,24,8)+line('M-14 -39L16 -52',2,'#e6b044');
  case 'roller':
    return bed(123)+sill+repeat(2,i=>group(-51+i*102,0,rect(-8,-54,16,78,'paint',1)+
      rect(-5,-64,10,11,'chrome')+rect(-7,-66,14,3,'strip')+
      repeat(2,j=>rect(-10,-49+j*34,20,24,'blue',3)+pulley(0,-37+j*34,8)+bolt(-7,-46+j*34,.9))))+
      repeat(2,i=>group(0,-36+i*31,rect(-44,-13,88,26,'steel',2)+
        repeat(19,j=>line('M'+(-40+4*j)+' -12l6 24',.35,'#6c777d'))+
        repeat(2,j=>rect(-43+j*81,-13,5,26,'chrome'))))+
      line('M-67 -20H67',1.45,'#bea87f')+rail(-61,14,122)+badge(-9,13,18,7);
  case 'conveyor':
    return belt()+sill+repeat(2,i=>group(-46+i*52,-34,rect(0,0,37,28,'#ad814d',.7)+
      rect(1,1,35,25,'#bf9766')+rect(14,0,7,28,'#dbc28b')+badge(23,5,11,6)))+
      repeat(4,i=>rect(-53+i*35,-24,2.1,25,'silver')+bolt(-52+i*35,-2,.8))+
      rect(-59,-24,118,2.2,'steel')+rect(-59,-15,118,2.2,'steel');
  case 'camera':
    return belt()+frame()+sill+rect(-11,-55,22,6,'chrome')+
      rect(-18,-50,36,28,'paint',2)+rect(-16,-48,32,22,'black',2)+
      repeat(2,i=>rect(-16+29*i,-45,3,16,'silver')+bolt(-14.5+29*i,-47,.7))+
      disc(0,-37,11,'chrome')+disc(0,-37,9.6,'black')+disc(0,-37,7.8,'glass')+
      ring(0,-37,6,'#6a839a',.7)+disc(0,-37,4,'#121925')+disc(-3,-40,2,'#b0c3d5')+
      rect(-8,-23,16,4,'chrome')+lead('M15 -45H32V-55',1.6)+
      path('M-4 -19L-19 -6H19L4 -19Z','#7dd9e62c')+
      line('M-4 -19L-19 -6M4 -19L19 -6',.45,'#78bcc8')+badge(-38,-63,17,7);
  case 'filler':
    return belt()+frame()+sill+rect(-39,-53,78,6,'chrome')+rect(-16,-72,32,11,'silver',2)+
      repeat(5,i=>group(-32+i*16,0,rect(-4,-48,8,12,'silver')+rect(-2,-37,4,8,'paint')+
        rect(-1,-30,2,4,'chrome')+rect(-5.6,-23,11.2,17,'glass',3)+rect(-3,-27,6,5,'silver')+
        rect(-4.5,-16,9,9,'blue',1)+bolt(0,-50,.76)))+rect(-43,-9,86,2,'chrome')+badge(16,-63);
  case 'feeder':
    return belt()+sill+path('M-44 -57H44L14 -21H-14Z','silver')+
      rect(-48,-62,96,7,'steel')+repeat(9,i=>bolt(-42+i*10.5,-59,.75))+
      repeat(2,i=>rect(-42+i*79,-56,5,51,'paint')+bolt(-39.5+i*79,-48,.7))+
      rect(-18,-22,36,5,'chrome')+rect(-31,-17,62,12,'black',2)+
      repeat(9,i=>line('M'+(-30+i*6)+' -15l8 7',1.5,'#9da9b0'))+badge(-10,-46,20,8);
  case 'drive':
  case 'inverter':{
    const inv=k==='inverter';
    return bed(inv?98:75)+sill+rect(-36,-63,72,86,'black',2)+
      repeat(2,i=>repeat(22,j=>rect(-39+i*62,-60+j*3.5,16,2.2,'steel')))+
      rect(-27,-66,54,83,inv?'panel':'paint',2)+
      rect(-24,-63,48,53,inv?'#d4dada':'#324956',1)+
      hmi(-17,-57,34)+(inv?pilots(-6,-29)+badge(-12,-20,24,8):
        repeat(3,i=>repeat(4,j=>rect(-15+j*8,-38+i*8,6,5.8,'steel',1)))+
        repeat(2,i=>disc(-11+i*23,-34,2.8,i?'#a96042':'#38856d')))+
      louvre(-17,-6,34,6)+repeat(5,i=>rect(-20+i*9,16,5,9,'chrome',.55))+
      repeat(2,i=>bolt(-21+i*42,-60,.75)+bolt(-21+i*42,14,.75));
  }
  case 'switchgear':
    return bed(120)+sill+repeat(3,i=>group(-57+i*38,0,
      rect(4,-71,26,9,'ceramic')+door(0,-63,37,87)+
      hmi(6,-57,24)+pilots(10,-36)+rect(2,-31,33,1,'black')+
      line('M15 -28V-23m0 7v11M10 -27h10m-10 21h10',1.2,'#45575d')+
      rect(11,-23,8,7,'black')+rect(14,-22,2,5,'#c3a46f')+
      louvre(6,1,24,5)+badge(9,15,16,6)))+rect(-56,-73,112,4,'ceramic');
  case 'battery':
    return bed(84)+sill+rect(-40,-69,80,93,'paint',1)+rect(-37,-65,74,87,'black')+
      repeat(7,i=>group(-33,-62+i*12,rect(0,0,66,10,'paint',.8)+rect(2,1,62,8,'#364850')+
        repeat(2,j=>rect(3+j*49,2,4,6,'chrome',1))+louvre(11,2,18,3,2.3)+
        rect(34,2,13,6,'black')+disc(60,5,1.4,'#6ca88f')+bolt(50,5,.8)))+
      repeat(2,i=>lead('M'+(-39+i*78)+' -57v61q0 8 '+(i?-9:9)+' 8',2.3,i?'#845039':'#374750'));
  case 'solar':
    return bed(106)+sill+repeat(2,i=>rect(-43+i*79,-21,7,45,'paint')+bolt(-39+i*79,19))+
      line('M-40 21L35 -5M37 21L-37 -5',2.65,'#69777b')+rect(-62,3,124,4,'chrome')+
      '<g transform="skewX(-9)">'+rect(-63,-61,114,64,'silver')+rect(-61,-59,110,60,'#97aeba')+
      repeat(5,i=>repeat(10,j=>rect(-60.5+j*10.94,-58.5+i*11.88,10.4,11.2,'#173754',.6)))+
      repeat(20,i=>rect(-58.2+i*5.47,-58,.29,58,'#85a3ac'))+
      path('M-61 -59H19L-37 0H-61Z','#b4def320')+
      repeat(2,i=>rect(-63+i*111,-60,3,63,'silver')+bolt(-61.5+i*111,-54,.7)+bolt(-61.5+i*111,-4,.7))+'</g>'+
      rect(-11,1,22,10,'black',1)+badge(-7,2,14,6)+lead('M-8 10V15H18V22',1.65);
  case 'transformer':
    return bed(117)+sill+rect(-46,-36,92,54,'paint',2)+rect(-51,-37,102,5,'steel')+
      repeat(3,i=>group(-29+i*29,0,rect(-3,-66,6,30,'silver')+
        repeat(6,j=>rect(-7,-61+j*4,14,2.7,'ceramic',.7))+rect(-4,-69,8,5,'brass',.5)))+
      repeat(17,i=>rect(-42+i*5,-28,3.9,44,'silver',.5))+
      repeat(2,i=>rect(-45,-30+i*44,90,2.65,'steel')+rect(-38+i*66,17,10,8,'paint')+
        ring(-45+i*90,-41,5,'steel',2))+
      gauge(41,-22,.86)+pipe('M-44 -20H-57V9H-44',4)+badge(-10,-14,20,9);
  case 'room':
    return bed(129)+sill+rect(-64,-61,128,84,'panel',1)+rect(-66,-67,132,7,'chrome')+
      repeat(2,i=>rect(-60+i*115,-60,5,83,'paint'))+
      rect(-55,-56,67,72,'#b1bcbf')+rect(-51,-51,59,36,'paint')+
      repeat(3,i=>rect(-49+i*19,-49,17,32,'glass')+path('M'+(-49+i*19)+' -49h16l-16 22Z','#d4ecf11c'))+
      rect(-53,-15,63,3,'steel')+louvre(-48,-4,51,6)+door(16,-54,35,77)+
      rect(21,-47,25,26,'glass',1)+badge(23,-14,16,7)+repeat(3,i=>rect(-47+i*29,-64,24,2,'black'));
  default: throw Error('Unregistered equipment family: '+k);
  }
}

export function makeSymbol(kind,id,variant,w,h){
  const used=new Set();
  const body=elevation(kind,id,variant,used);
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'">'+
    '<defs>'+materials(id,used)+'</defs><g transform="scale('+(w/148)+' '+(h/122)+') translate(74 82)">'+
    '<g id="part-casing">'+body+'</g></g></svg>';
}

