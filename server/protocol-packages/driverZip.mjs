import {inflateRawSync,crc32} from 'node:zlib';

export const MAX_DRIVER_ARCHIVE=2*1024*1024;
const MAX_EXPANDED=4*1024*1024;
const failure=()=>new Error('Invalid driver ZIP. Use a bounded ZIP with unique, regular files and stored or deflated entries.');

// Read in memory. Package entries are never copied to a user-provided filesystem path.
export function readDriverZip(bytes){
 const b=Buffer.from(bytes);
 if(b.length<22||b.length>MAX_DRIVER_ARCHIVE)throw failure();
 const end=b.length-22;
 if(b.readUInt32LE(end)!==0x06054b50||b.readUInt16LE(end+20)!==0||
    b.readUInt32LE(end+4)!==0)throw failure();
 const count=b.readUInt16LE(end+10),start=b.readUInt32LE(end+16);
 if(!count||count>16||count!==b.readUInt16LE(end+8)||start+b.readUInt32LE(end+12)!==end)throw failure();
 const files=new Map(),ranges=[];let cursor=start,expanded=0;
 for(let i=0;i<count;i++){
   if(cursor+46>end||b.readUInt32LE(cursor)!==0x02014b50)throw failure();
   const flags=b.readUInt16LE(cursor+8),method=b.readUInt16LE(cursor+10),crc=b.readUInt32LE(cursor+16);
   const compressed=b.readUInt32LE(cursor+20),size=b.readUInt32LE(cursor+24),namesize=b.readUInt16LE(cursor+28);
   const next=cursor+46+namesize+b.readUInt16LE(cursor+30)+b.readUInt16LE(cursor+32);
   const local=b.readUInt32LE(cursor+42),attrs=b.readUInt32LE(cursor+38),kind=(attrs>>>28)&15;
   if(next>end||namesize>128||!namesize||![0,0x800].includes(flags)||![0,8].includes(method)||
      b.readUInt16LE(cursor+34)!==0||(attrs&0x10)||![0,8].includes(kind)||local+30>start||
      (expanded+=size)>MAX_EXPANDED)throw failure();
   const nameBytes=b.subarray(cursor+46,cursor+46+namesize),name=nameBytes.toString('utf8');
   if(!/^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(name)||
      files.has(name)||b.readUInt32LE(local)!==0x04034b50||b.readUInt16LE(local+6)!==flags||
      b.readUInt16LE(local+8)!==method||b.readUInt32LE(local+14)!==crc||
      b.readUInt32LE(local+18)!==compressed||b.readUInt32LE(local+22)!==size||
      b.readUInt16LE(local+26)!==namesize||!b.subarray(local+30,local+30+namesize).equals(nameBytes))throw failure();
   const data=local+30+namesize+b.readUInt16LE(local+28),last=data+compressed;
   if(last>start)throw failure();
   ranges.push([local,last]);
   const payload=b.subarray(data,last);
   const content=method===0?payload:inflateRawSync(payload,{maxOutputLength:Math.max(1,size)});
   if(content.length!==size||crc32(content)!==crc)throw failure();
   files.set(name,content);cursor=next;
 }
 ranges.sort((a,c)=>a[0]-c[0]);
 if(cursor!==end||ranges[0][0]!==0||ranges.at(-1)[1]!==start||ranges.some(([from],i)=>i>0&&from!==ranges[i-1][1]))throw failure();
 return files;
}
