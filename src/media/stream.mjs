import {Buffer} from 'node:buffer'
import {createDecipheriv} from 'node:crypto'
import {limits,requireValue as check} from './attachment.mjs'
import {parseAesKey} from '../wx-core/crypto.ts'

const step=192*1024 // multiple of both the cipher block and the base64 quantum
export async function collect(r,trace={},encrypted=false,verified=null){
  const max=limits.image+(encrypted?16:0)
  trace.stage='http'
  trace.http=r.status
  const size=verified??r.headers.get('content-length')
  const n=Number(size)
  if(r.status!==200||!r.body||size!==null&&(!Number.isSafeInteger(n)||n<1||n>max)){
    if(n>max)trace.stage='size'
    await r.body?.cancel()
    throw Error('image unavailable')
  }
  trace.stage='stream'
  const buf=n?Buffer.allocUnsafe(n):null
  let pos=0
  // Do not eagerly allocate MAX_MEDIA_BYTES on a response without Content-Length.
  const chunks=[]
  for await(const piece of r.body){
    if(pos+piece.length>max){trace.stage='size';throw Error('image unavailable')}
    if(buf){check(pos+piece.length<=n);buf.set(piece,pos)}
    else chunks.push(piece)
    pos+=piece.length
  }
  trace.stage='length'
  check(pos&&(!n||pos===n))
  return buf||Buffer.concat(chunks,pos)
}
export async function inbound(r,key,trace){
  const buf=await collect(r,trace,true)
  check(buf.length%16===0)
  trace.stage='decrypt'
  const decipher=createDecipheriv('aes-128-ecb',parseAesKey(key),null)
  let pos=0
  for(let i=0;i<buf.length;i+=step){
    const plain=decipher.update(buf.subarray(i,i+step))
    buf.set(plain,pos)
    pos+=plain.length
  }
  const last=decipher.final()
  buf.set(last,pos)
  pos+=last.length
  trace.stage='size'
  check(pos>0&&pos<=limits.image)
  return buf.subarray(0,pos)
}
export function encryptStream(data,cipher){
  let pos=0
  return new ReadableStream({pull(c){
    if(pos<data.length){
      c.enqueue(cipher.update(data.subarray(pos,pos+step)))
      pos+=step
    }else{c.enqueue(cipher.final());c.close()}
  }})
}
