import {Buffer} from 'node:buffer'
import {crc32} from 'node:zlib'

// Size is checked before trimming. The client still decodes the pixels.
export function imagePayload(bytes,trace){
  const invalid=()=>{trace.stage='image_framing';throw Error('attachment unavailable')}
  const finish=end=>{
    if(bytes.length-end>4096)return invalid()
    if(bytes.length!==end)trace.imageTrailer=true
    return bytes.subarray(0,end)
  }
  if(bytes[0]===255&&bytes[1]===216)return jpegPayload(bytes,invalid,finish)
  if(bytes[0]!==137||bytes[1]!==80)return bytes
  if(bytes.length<45||bytes.toString('hex',0,8)!=='89504e470d0a1a0a')return invalid()
  // Walk chunks, never search for "IEND" in compressed pixels or metadata.
  let pixels=false
  for(let at=8;at+12<=bytes.length;){
    const n=bytes.readUInt32BE(at),end=at+12+n
    if(end>bytes.length)return invalid()
    const tag=bytes.toString('latin1',at+4,at+8)
    if(crc32(bytes.subarray(at+4,end-4))!==bytes.readUInt32BE(end-4))return invalid()
    if(at===8){
      if(tag!=='IHDR'||n!==13||!bytes.readUInt32BE(at+8)||!bytes.readUInt32BE(at+12))return invalid()
    }else if(tag==='IHDR')return invalid()
    if(tag==='IDAT'&&n>0)pixels=true
    if(tag==='IEND')return pixels&&n===0?finish(end):invalid()
    at=end
  }
  return invalid()
}

// Locate the primary JPEG end marker. Never cut at an EXIF thumbnail's
// EOI or at bytes inside a length-prefixed segment. Do not synthesize data.
function jpegPayload(bytes,invalid,finish){
  if(bytes.length<21||bytes[2]!==255)return invalid()
  let at=2,scan=false,frame=false,started=false
  while(at<bytes.length){
    if(scan){
      const marker=bytes.indexOf(255,at)
      if(marker<0)return invalid()
      if(marker>at)started=true
      at=marker
    }
    if(bytes[at++]!==255)return invalid()
    while(bytes[at]===255)at++
    const code=bytes[at++]
    if(scan&&code===0){started=true;continue}
    if(scan&&code>=208&&code<=215)continue
    if(code===217){
      if(!started||!frame||!scan)return invalid()
      return finish(at)
    }
    if(code==null||code<192||code===216||(code>=208&&code<=215)||at+2>bytes.length)return invalid()
    const n=bytes.readUInt16BE(at)
    if(n<2||at+n>bytes.length)return invalid()
    if(code>=192&&code<=207&&![196,200,204].includes(code)){
      if(n<11||n!==8+3*bytes[at+7]||!bytes.readUInt16BE(at+3)||!bytes.readUInt16BE(at+5))return invalid()
      frame=true
    }
    scan=code===218
    if(scan&&(!frame||n<8||n!==6+2*bytes[at+2]))return invalid()
    at+=n
  }
  return invalid()
}
