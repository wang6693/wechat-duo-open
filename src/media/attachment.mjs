import {DEFAULT_CDN_BASE,MAX_MEDIA_BYTES} from '../wx-core/types.ts'
import {parseAesKey,toBase64} from '../wx-core/crypto.ts'

// These are wire tags, including previously sealed descriptors, not an extension list.
export const limits=Object.fromEntries(['image','txt','csv','pdf','docx','xlsx','xls','file'].map(k=>[k,MAX_MEDIA_BYTES]))
export const isDocument=k=>k!=='image'
export const endpoint=DEFAULT_CDN_BASE+'/download'
export function requireValue(v){if(!v)throw Error('attachment unavailable')}
function locator(media){
  if(media.encrypt_query_param)return media.encrypt_query_param
  const url=new URL(media.full_url)
  requireValue(url.origin+url.pathname===endpoint&&!url.username&&!url.password&&!url.hash&&url.searchParams.size===1)
  return url.searchParams.get('encrypted_query_param')
}
const suffix=name=>String(name??'').match(/\.([\p{L}\p{N}_+-]+)$/u)?.[1].toLowerCase()||''
export function normalize(input){
  const {kind,token,key}=input
  if(kind==='files'){
    requireValue(Array.isArray(input.items)&&input.items.length&&input.items.every(i=>i.kind!=='files'))
    return {kind,items:input.items.map(normalize)}
  }
  requireValue(typeof kind==='string'&&Object.hasOwn(limits,kind))
  requireValue(typeof token==='string'&&/^[A-Za-z0-9+/_=-]+$/.test(token))
  requireValue(typeof key==='string'&&key.length<=64)
  const bytes=parseAesKey(key)
  requireValue(bytes.length===16)
  const ref={kind,token,key:toBase64(bytes)}
  if(kind==='file')ref.ext=suffix('.'+(input.ext??''))
  return ref
}
export function descriptor(i){
  if(i.files&&i.type===undefined)return {kind:'files',items:i.files.map(descriptor)}
  const item=i[{2:'image_item',3:'voice_item',4:'file_item',5:'video_item'}[i.type]]
  const ext=i.type===3?'silk':i.type===5?'mp4':suffix(item.file_name)
  const kind=i.type===2?'image':['txt','csv','pdf','docx','xlsx','xls'].includes(ext)?ext:'file'
  requireValue(!item.media.encrypt_type||item.media.encrypt_type===1)
  if(item.len!=null)requireValue(/^\d+$/.test(String(item.len))&&Number(item.len)<=MAX_MEDIA_BYTES)
  return normalize({kind,ext,token:locator(item.media),key:(i.type===2&&item.aeskey)||item.media.aes_key})
}
