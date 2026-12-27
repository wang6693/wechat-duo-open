import {Buffer} from 'node:buffer'
import {DOWNLOAD_ATTEMPT_TIMEOUT_MS} from '../wx-core/client.ts'
import {normalize,endpoint,requireValue as check} from './attachment.mjs'
import {inbound} from './stream.mjs'
import {imagePayload} from './image.mjs'
import {cellText} from './workbook.mjs'

// Identify the bytes, including images sent as ordinary files. Keep the original
// framing checks for JPEG/PNG. Other formats go to the receiving platform.
export function imageType(b){
  if(b[0]===255&&b[1]===216)return 'image/jpeg'
  if(b[0]===137&&b[1]===80)return 'image/png'
  const h=b.toString('latin1',0,12)
  if(/^GIF8[79]a/.test(h))return 'image/gif'
  if(h.startsWith('RIFF')&&h.endsWith('WEBP'))return 'image/webp'
  if(h.startsWith('BM')&&b.length>=26&&b.readUInt32LE(2)===b.length)return 'image/bmp'
  if(h.slice(4,12)==='ftypavif')return 'image/avif'
  if(/^ftyp(?:heic|heix|mif1)/.test(h.slice(4)))return 'image/heic'
}
const types={
  pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',xls:'application/vnd.ms-excel'
}
let catalog,expires=0
async function mime(ext,formats){
  if(Object.hasOwn(types,ext))return types[ext]
  if(!ext||!formats)return
  if(!catalog||Date.now()>expires){
    const list=await formats()
    if(!Array.isArray(list))return
    catalog=new Map(list.map(f=>[f.extension.replace(/^\./,'').toLowerCase(),f.mimeType]))
    expires=Date.now()+3600000
  }
  return catalog.get(ext)
}
const step=192*1024
function* decode(bytes,encoding){
  const decoder=new TextDecoder(encoding,{fatal:true})
  for(let i=0;i<bytes.length;i+=step)yield decoder.decode(bytes.subarray(i,i+step),{stream:true})
  yield decoder.decode()
}
function asText(bytes,ext){
  const marker=bytes.length>=2?bytes.readUInt16LE(0):0
  const encodings=marker===0xfeff?['utf-16le']:marker===0xfffe?['utf-16be']:
    ['txt','csv'].includes(ext)?['utf-8','gb18030']:['utf-8']
  for(const encoding of encodings){
    try{
      for(const text of decode(bytes,encoding))if(/[\x00-\x08\x0e-\x1a]/.test(text))return
      // Validation is complete before authorizing the response. Larger text
      // is JSON-escaped incrementally, never clipped at a character count.
      return bytes.length<=step?{type:'text',text:new TextDecoder(encoding).decode(bytes)}:
        {type:'text',chunks:()=>decode(bytes,encoding)}
    }catch{}
  }
}
function resource(b,ext,type){
  return {type:'resource',resource:{uri:'attachment:///file'+(ext?'.'+encodeURIComponent(ext):''),mimeType:type||'application/octet-stream',blob:b}}
}
async function one(ref,net,trace,convert,formats){
  const {kind,key,token}=ref
  trace.kind=kind
  trace.stage='fetch'
  const r=await net(endpoint+'?encrypted_query_param='+encodeURIComponent(token),{
    redirect:'manual',signal:AbortSignal.timeout(DOWNLOAD_ATTEMPT_TIMEOUT_MS),cache:'no-store'})
  const b=await inbound(r,key,trace)
  const img=imageType(b)
  if(img){trace.stage='ok';return {type:'image',mimeType:img,data:imagePayload(b,trace)}}
  const ext=b.toString('latin1',0,5)==='%PDF-'?'pdf':kind==='file'?ref.ext:kind==='image'?'':kind
  trace.stage='decode'
  if(ext==='xlsx'){
    let text
    try{text=cellText(b)}catch{ /* unsupported ZIP or XML goes through the standard document path */ }
    if(text){trace.stage='cells';return {type:'text',text}}
  }
  if(!Object.hasOwn(types,ext)){
    const block=asText(b,ext)
    if(block){trace.stage='ok';return block}
  }
  let type
  try{type=await mime(ext,formats)}catch{ /* pass through if discovery is unavailable */ }
  if(type?.startsWith('image/'))return {type:'image',mimeType:type,data:b}
  // Never run image summarization or execute embedded code. If conversion is
  // unavailable the MCP client can still consume the original binary resource.
  if(!type||type.startsWith('audio/')||type.startsWith('video/'))return resource(b,ext,type)
  let result
  try{result=await convert({name:'file.'+ext,blob:new Blob([b],{type})})}
  catch(e){if(trace.stage!=='document_convert')throw e}
  if(result?.format!=='markdown'||typeof result.data!=='string'){
    trace.stage='conversion_fallback'
    return [{type:'text',text:'平台未能转换附件。请仅在能读取所附原文件时回答，否则说明无法读取。'},resource(b,ext,type)]
  }
  const text=result.data.replace(/^# file\.[^\r\n]+\r?\n/i,'')
  trace.stage='document_empty'
  if(!text.replace(/^## Contents$|^### Page \d+$/gm,'').replace(/[\s|#:\-]+/g,''))
    return [{type:'text',text:'平台未提取到正文。若原文件也不可读，请明确说明。'},resource(b,ext,type)]
  const partial=ext==='pdf'&&text.split(/^### Page \d+$/m).slice(1).some(page=>!page.trim())
  trace.stage=partial?'partial_pages':'ok'
  return {type:'text',text:ext.toUpperCase()+' 正文提取（不含图片识别）。'+(partial?'有页面未提取到文字。':'')+'\n'+text}
}
export async function readBlock(input,net=fetch,trace={},convert,formats){
  trace.stage='descriptor'
  const ref=normalize(input)
  if(ref.kind!=='files')return one(ref,net,trace,convert,formats)
  const blocks=[]
  for(const [index,item] of ref.items.entries()){
    try{
      const block=await one(item,net,trace,convert,formats)
      if(Array.isArray(block))blocks.push(...block)
      else blocks.push(block)
    }
    catch(e){
      if(trace.stage==='recheck')throw e
      blocks.push({type:'text',text:'第 '+(index+1)+' 个附件未能读取。'})
    }
  }
  return blocks
}

// Serialize each block separately. Never create a second whole-file base64
// string or a second whole-document JSON string.
export function fileResponse(id,result){
  function* parts(){
    yield '{"jsonrpc":"2.0","id":'+JSON.stringify(id)+',"result":{"content":['
    let first=true
    for(const b of result.content){
      if(!first)yield ','
      first=false
      if(b.type==='text'){
        yield '{"type":"text","text":"'
        if(b.chunks){for(const text of b.chunks())yield JSON.stringify(text).slice(1,-1)}
        else for(let i=0;i<b.text.length;){
          let end=Math.min(i+step,b.text.length)
          if(end<b.text.length&&/[\uD800-\uDBFF]/.test(b.text[end-1]))end--
          yield JSON.stringify(b.text.slice(i,end)).slice(1,-1)
          i=end
        }
        yield '"}'
      }else{
        const data=b.data??b.resource.blob
        yield b.data?'{"type":"image","mimeType":'+JSON.stringify(b.mimeType)+',"data":"':
          '{"type":"resource","resource":{"uri":'+JSON.stringify(b.resource.uri)+',"mimeType":'+JSON.stringify(b.resource.mimeType)+',"blob":"'
        for(let i=0;i<data.length;i+=step)yield data.toString('base64',i,i+step)
        yield b.data?'"}':'"}}'
      }
    }
    yield ']}}'
  }
  const it=parts()
  const body=new ReadableStream({pull(c){const r=it.next();if(r.done)c.close();else c.enqueue(Buffer.from(r.value))}})
  return new Response(body,{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})
}
