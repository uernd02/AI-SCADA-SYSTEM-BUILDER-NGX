import * as THREE from 'three';

// Illustrative end-suction set. All dimensions are metres. The two mating
// faces and the underside of the fabricated frame are the assembly datums.
export function makePump() {
  const set = new THREE.Group();
  set.name = 'End suction pump · close inspection';
  const { PI, sin, cos } = Math, tau = PI * 2, h = 0.68;
  const finish = (name, color, metalness, roughness) =>
    new THREE.MeshStandardMaterial({ name, color, metalness, roughness });
  const paint = finish('Azure · epoxy', 0x126abb, .24, .32);
  const fins = finish('Azure · cast ribs', 0x1575c4, .28, .36);
  const navy = finish('Azure · recessed casting', 0x103f79, .26, .5);
  const steel = finish('Satin fasteners', 0xc4ced5, .78, .29);
  const machined = finish('Machined stainless', 0x9eaebf, .83, .24);
  const dark = finish('Phosphated steel', 0x37465a, .63, .44);
  const foundation = finish('Skid · graphite epoxy', 0x283d4c, .42, .42);
  const edge = finish('Skid · edge', 0x42596a, .39, .36);
  const gasket = finish('Nitrile and grille shadows', 0x0b1520, .08, .68);
  const guard = finish('Guard · powder coat', 0xf5a51a, .17, .35);
  const rolled = finish('Guard · edges', 0xffc140, .19, .32);
  const ivory = finish('Enamel markings', 0xe9f2ee, .1, .43);
  const parts = new Map();
  const place = (geometry, material, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x,y,z);
    mesh.castShadow = mesh.receiveShadow = true;
    set.add(mesh);
    return mesh;
  };
  const cache = (id, build) => {
    if (!parts.has(id)) parts.set(id,build());
    return parts.get(id);
  };
  // Rounded boxes use a constant-radius fillet even on thin covers.
  function box(x,y,z,dx,dy,dz,mat,r=0) {
    const g=cache(['box',dx,dy,dz,r].join(),()=>{
      if(!r) return new THREE.BoxGeometry(dx,dy,dz);
      const radius=Math.min(r,dx*.49,dy*.49,dz*.49);
      const b=new THREE.BoxGeometry(1,1,1,5,5,5);
      const p=b.attributes.position, n=b.attributes.normal;
      const v=new THREE.Vector3();
      const f=a=>Math.sign(a)*Math.max(0,Math.round(Math.abs(a)*5-.5));
      for(let i=0;i<p.count;i++){
        const a=p.getX(i),c=p.getY(i),d=p.getZ(i);
        v.set(f(a),f(c),f(d)).normalize();
        n.setXYZ(i,v.x,v.y,v.z);
        p.setXYZ(i,Math.sign(a)*(dx*.5-radius)+radius*v.x,
          Math.sign(c)*(dy*.5-radius)+radius*v.y,
          Math.sign(d)*(dz*.5-radius)+radius*v.z);
      }
      return b;
    });
    return place(g,mat,x,y,z);
  }
  function orient(m,axis) {
    if(axis==='x')m.rotation.z=-PI/2;
    if(axis==='z')m.rotation.x=PI/2;
    return m;
  }
  function pin(x,y,z,r,length,axis,mat,n=20) {
    const g=cache(['pin',r,length,n].join(),()=>new THREE.CylinderGeometry(r,r,length,n));
    return orient(place(g,mat,x,y,z),axis);
  }
  // Profile coordinates [station, radius]. Small bevels isolate machined
  // shoulders and stop highlights bleeding across stepped diameters.
  function turned(axis,x,y,z,mat,profile,n=48) {
    const g=cache(['lathe',profile,n].join(),()=>{
      const outline=[[profile[0][0],0],...profile,[profile.at(-1)[0],0]];
      const pts=[];
      for(let i=0;i<outline.length;i++){
        const [s,r]=outline[i];
        if(i===0||i===outline.length-1){pts.push(new THREE.Vector2(r,s));continue}
        for(const j of [i-1,i+1]){
          const [t,q]=outline[j];
          const fraction=Math.min(.19,.0017/Math.hypot(t-s,q-r));
          pts.push(new THREE.Vector2(r+(q-r)*fraction,s+(t-s)*fraction));
        }
      }
      return new THREE.LatheGeometry(pts,n);
    });
    return orient(place(g,mat,x,y,z),axis);
  }
  const shaft=(mat,p,n)=>turned('x',0,h,0,mat,p,n);
  function bolt(x,y,z,axis,dir=1,r=.014,stud=false) {
    const at=(d,rad,len,m,seg)=>pin(x+(axis==='x'?dir*d:0),y+(axis==='y'?dir*d:0),z+(axis==='z'?dir*d:0),rad,len,axis,m,seg);
    at(.1*r,1.23*r,.2*r,machined,14);
    at(.59*r,r,.78*r,steel,6);
    if(stud)at(1.11*r,.54*r,.32*r,dark,12);
  }
  function pattern(axis,x,y,z,rad,count,sign,r=.014,stud=false) {
    for(let i=0;i<count;i++){
      const t=(i+.5)*tau/count;
      bolt(x+(axis==='y'?rad*cos(t):0),y+(axis==='x'?rad*cos(t):0),
        z+rad*sin(t),axis,sign,r,stud);
    }
  }
  function line(a,b,r,mat) {
    const start=new THREE.Vector3(...a),end=new THREE.Vector3(...b);
    const dir=end.clone().sub(start),mid=start.lerp(end,.5);
    const m=pin(mid.x,mid.y,mid.z,r,dir.length(),'y',mat,10);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize());
    return m;
  }
  function pipe(points,r,mat){
    const path=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));
    return place(new THREE.TubeGeometry(path,32,r,12,false),mat,0,0,0);
  }
  // Twin channel sections, transverse ties, grouted anchor pads and shims.
  for(const s of [-1,1]){
    box(.04,.074,s*.327,2.52,.122,.014,foundation);
    for(const y of [.014,.14])box(.04,y,s*.327,2.52,.02,.14,edge,.003);
    for(const x of [-1.08,-.24,.65,1.16]){
      box(x,.015,s*.416,.159,.03,.155,foundation,.004);
      box(x,.076,s*.369,.013,.104,.071,foundation);
      bolt(x,.03,s*.446,'y',1,.022,true);
    }
  }
  for(const x of [-1.199,-.754,-.195,.082,.35,.9,1.277]){
    box(x,.084,0,.042,.132,.651,foundation,.003);
  }
  for(const x of [-.77,.336,.907]){
    box(x,.164,0,.185,.028,.786,foundation,.004);
    for(const s of [-1,1]){
      box(x,.181,s*.275,.141,.006,.194,machined);
      box(x,.207,s*.275,.14,.047,.191,paint,.006);
      bolt(x,.231,s*.327,'y',1,.019,true);
      const rib=box(x,.317,s*.211,.118,.252,.055,paint,.01);
      rib.rotation.x=-s*.52;
      for(const xi of [-.044,.044]){
        const gusset=box(x+xi,.312,s*.245,.017,.232,.063,fins,.004);
        gusset.rotation.x=-s*.45;
      }
    }
  }
  // Volute casing and inlet adaptor. A progressively enlarging scroll
  // section sweeps around the impeller and blends into the discharge neck.
  shaft(paint,[[-1.25,.105],[-1.248,.105],[-1.248,.1425],[-1.222,.1425],
    [-1.222,.103],[-1.197,.087],[-1.118,.084],[-1.064,.087],[-.981,.128],
    [-.955,.16],[-.948,.222],[-.922,.222]],64);
  pattern('x',-1.222,h,0,.12,8,1,.015,true);
  shaft(navy,[[-.923,.22],[-.916,.22]]);
  shaft(paint,[[-.916,.225],[-.884,.225],[-.858,.236],[-.806,.256],
    [-.739,.251],[-.686,.225],[-.661,.206],[-.638,.206],[-.637,.167]],64);
  pattern('x',-.949,h,0,.192,12,-1,.013);
  pattern('x',-.638,h,0,.178,12,1,.014);
  const verts=[],idx=[],uv=[],rows=94,cols=32;
  for(let i=0;i<=rows;i++){
    const t=i/rows, a=.28+t*(tau-.34), R=.164+.050*t, width=.088+.052*t;
    for(let j=0;j<cols;j++){
      const u=tau*j/cols, radial=R+(.069+.033*t)*sin(u);
      verts.push(-.77+width*cos(u),h+radial*sin(a),radial*cos(a));
      uv.push(t,j/cols);
      if(i<rows){
        const k=i*cols+j,l=i*cols+(j+1)%cols;
        idx.push(k,k+cols,l,l,k+cols,l+cols);
      }
    }
  }
  const scroll=new THREE.BufferGeometry();
  scroll.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
  scroll.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  scroll.setIndex(idx);
  scroll.computeVertexNormals();
  place(scroll,paint,0,0,0);
  pipe([[-.77,.65,.213],[-.77,.744,.203],[-.77,.858,.156],[-.77,.961,.043],[-.77,1.05,0]],.104,paint);
  turned('y',-.77,0,0,paint,[[.81,.151],[.927,.138],[.982,.121],[1.035,.101],
    [1.09,.084],[1.156,.084],[1.181,.099],[1.181,.1425],[1.208,.1425],[1.208,.106],[1.21,.106]]);
  pattern('y',-.77,1.181,0,.12,8,-1,.015,true);
  // Cast ribs and plug fittings around the pump.
  for(let i=0;i<8;i++){
    const a=(i+.5)*tau/8;
    line([-1.066,h+.079*cos(a),.079*sin(a)],[-.949,h+.161*cos(a),.161*sin(a)],.008,paint);
  }
  pin(-.77,.379,0,.03,.057,'y',paint);
  pin(-.77,.348,0,.024,.016,'y',steel,6);
  pin(-.77,.729,.305,.027,.041,'z',paint);
  pin(-.77,.729,.33,.021,.017,'z',machined,6);
  // Seal housing, bearing pedestal, lubrication cap and oil-level glass.
  shaft(navy,[[-.639,.157],[-.631,.157]]);
  shaft(paint,[[-.632,.157],[-.611,.157],[-.593,.136],[-.483,.095],[-.46,.095],
    [-.455,.107],[-.429,.107],[-.425,.096],[-.339,.096],[-.335,.105],[-.299,.105],
    [-.295,.082],[-.263,.082]]);
  pattern('x',-.612,h,0,.144,8,1,.009);
  pattern('x',-.299,h,0,.092,8,1,.008);
  pin(-.389,.787,0,.019,.038,'y',machined,8);
  pin(-.389,.813,0,.023,.017,'y',guard,12);
  pin(-.396,.654,.094,.028,.024,'z',steel,24);
  pin(-.396,.654,.108,.021,.006,'z',dark,24);
  pin(-.396,.654,.112,.014,.004,'z',guard,24);
  // Coupling inside a formed, louvred sheet metal guard.
  pin(-.06,h,0,.037,.45,'x',machined,28);
  for(const x of [-.109,-.016]){
    pin(x,h,0,.096,.037,'x',dark,32);
    for(let i=0;i<6;i++){
      const a=tau*i/6;
      pin(x,h+.071*sin(a),.071*cos(a),.01,.04,'x',steel,6);
    }
  }
  pin(-.063,h,0,.08,.058,'x',gasket,30);
  const arch=(x,length,r,m)=>{
    const g=new THREE.CylinderGeometry(r,r,length,36,1,true,-PI/2,PI);
    g.rotateX(PI/2);
    g.rotateY(PI/2);
    // Cylinder axis is now +X. Flip top of circular section up.
    g.rotateX(PI);
    place(g,m,x,h,0);
  };
  arch(-.057,.361,.153,guard);
  for(const x of [-.229,.114])arch(x,.015,.157,rolled);
  for(const s of [-1,1]){
    box(-.057,.584,s*.151,.361,.192,.006,guard);
    box(-.057,.49,s*.162,.36,.013,.033,rolled,.003);
    for(const x of [-.195,.082]){
      bolt(x,.496,s*.163,'y',1,.008);
      box(x,.318,s*.148,.023,.347,.029,foundation,.002);
      box(x,.16,s*.148,.088,.019,.056,foundation);
    }
    for(const x of [-.229,.114])box(x,.584,s*.155,.015,.19,.006,rolled);
    for(let i=0;i<17;i++) {
      const x=-.2+i*.018;
      box(x,.594,s*.154,.008,.117,.002,gasket);
      box(x+.005,.594,s*.155,.003,.12,.003,rolled);
    }
  }
  // Totally enclosed, fan-cooled induction motor. Turned end shields,
  // shaft shoulders, fin pack, fan shroud and external tie bolts.
  shaft(paint,[[.132,.088],[.163,.088],[.164,.164],[.194,.216],[.219,.26],
    [.236,.276],[.264,.276],[.264,.246],[.989,.246],[.989,.271],[1.015,.271],
    [1.054,.247],[1.097,.222],[1.113,.185]],64);
  shaft(navy,[[.264,.247],[.987,.247]],56);
  for(let i=0;i<48;i++){
    const a=i*tau/48;
    const top=Math.abs(a-PI/2)<.36;
    const foot=Math.abs(a-3*PI/2)<.79;
    const r=.269;
    const x0=top?.723:.276;
    const x1=.975;
    const m=box((x0+x1)/2,h+r*sin(a),r*cos(a),x1-x0,.011,.052,fins,.0035);
    m.rotation.x=-a;
    if(!foot && i%3===0){
      line([.182,h+.192*sin(a),.192*cos(a)],[.238,h+.271*sin(a),.271*cos(a)],.012,paint);
    }
  }
  pattern('x',.225,h,0,.254,12,-1,.012);
  pattern('x',1.017,h,0,.254,12,1,.012);
  shaft(paint,[[1.046,.275],[1.058,.282],[1.076,.282],[1.082,.276],
    [1.202,.276],[1.224,.27],[1.245,.249],[1.258,.217],[1.258,.201]],64);
  pin(1.259,h,0,.21,.009,'x',gasket,64);
  for(let i=1;i<=9;i++){
    const g=new THREE.TorusGeometry(.022*i,.0032,6,56);
    g.rotateY(PI/2);
    place(g,fins,1.267,h,0);
  }
  for(let i=0;i<16;i++){
    const a=i*tau/16;
    line([1.267,h,0],[1.267,h+.211*cos(a),.211*sin(a)],.003,paint);
  }
  pin(1.272,h,0,.057,.012,'x',paint,36);
  pin(1.28,h,0,.041,.005,'x',machined,36);
  for(let i=0;i<10;i++){
    const a=tau*i/10;
    const m=box(1.136,h+.275*sin(a),.275*cos(a),.118,.017,.008,fins,.003);
    m.rotation.x=-a;
  }
  // Terminal box: glands, cap screws, split lid, flex conduit and PE stud.
  box(.493,.941,0,.3,.121,.249,paint,.018);
  box(.493,1.026,0,.336,.132,.306,paint,.016);
  box(.493,1.094,0,.342,.008,.311,gasket,.003);
  box(.493,1.111,0,.354,.03,.324,fins,.009);
  for(const x of [.349,.637])for(const z of [-.13,.13])bolt(x,1.126,z,'y',1,.01);
  box(1.105,.162,-.354,.134,.024,.225,foundation,.004);
  for(const z of [-.069,.069]){
    pin(1.105,.181,z-.354,.032,.02,'y',machined,6);
    pin(1.105,.196,z-.354,.026,.015,'y',dark,16);
    pin(.68,1.03,z,.039,.039,'x',dark,6);
    pin(.711,1.03,z,.03,.033,'x',machined,16);
    pin(.731,1.03,z,.034,.023,'x',steel,6);
    pin(.752,1.03,z,.026,.02,'x',gasket);
    pipe([[.756,1.03,z],[.897,1.03,z],[1.005,1.006,z-.085],
      [1.042,.945,z-.236],[1.044,.771,z-.374],[1.071,.38,z-.374],[1.105,.18,z-.354]],.019,gasket);
  }
  // Cast lifting eye and lettering on a riveted rating plate.
  pin(.831,.978,0,.026,.062,'y',steel,8);
  place(new THREE.TorusGeometry(.036,.011,10,32),steel,.831,1.033,0);
  box(.604,.684,.301,.258,.136,.016,navy,.007);
  box(.604,.684,.312,.238,.121,.007,machined,.003);
  box(.604,.684,.316,.213,.108,.003,dark);
  for(const x of [.492,.716])for(const y of [.637,.731])pin(x,y,.317,.004,.006,'z',steel,10);
  const glyph=(x,segments)=>{
    for(const [x1,y1,x2,y2] of segments)
      line([x+x1*.042,.687+y1*.038,.319],[x+x2*.042,.687+y2*.038,.319],.0029,ivory);
  };
  glyph(.516,[[0,0,0,1],[0,1,1,0],[1,0,1,1]]);
  glyph(.573,[[1,1,0,1],[0,1,0,0],[0,0,1,0],[1,0,1,.47],[1,.47,.49,.47]]);
  glyph(.633,[[0,0,1,1],[0,1,1,0]]);
  for(let i=0;i<3;i++){
    box(.601,.673-i*.011,.319,.184,.0018,.0015,steel);
  }
  return set;
}
