import {createCipheriv,createHash,randomBytes} from 'node:crypto'
import {appHeaders} from './wx-core/headers.ts'
import {parseIlinkJson} from './wx-core/json.ts'
import {BASE_INFO,DEFAULT_CDN_BASE,UploadMediaType} from './wx-core/types.ts'
import {splitText,baseName,itemTypeFromName} from './wx-core/text.ts'
import {imageType} from './media/read.mjs'
import {collect,encryptStream} from './media/stream.mjs'
import {imagePayload} from './media/image.mjs'
import {random,check} from './store.mjs'

export function wxHost(host){
  check(typeof host==='string'&&/^https:\/\/ilink[a-z0-9-]*\.weixin\.qq\.com$/.test(host))
  return host
}
export function openaiFile(file){
  check(typeof file?.file_id==='string'&&file.file_id&&typeof file.download_url==='string'&&file.download_url.length<=8192)
  const u=new URL(file.download_url)
  check(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&u.search&&
    (u.hostname==='files.openai.com'||u.hostname.endsWith('.oaiusercontent.com')||
    u.hostname==='chatgpt.com'&&u.pathname==='/backend-api/estuary/content'))
  return u.href
}
export function parts(name,reply){
  const body=reply.trim().replace(new RegExp('^(?:【'+name+'】|'+name+'[：:])\\s*'),'')
  check(body)
  const chunks=splitText(body,1970)
  return chunks.map((v,i)=>({type:1,text_item:{text:name+(chunks.length>1?'（'+(i+1)+'/'+chunks.length+'）':'')+'：'+v}}))
}
// Only retain a fixed diagnostic category. Never log the reply body or session.
function checkAck(ok,ackReason){
  if(!ok)throw Object.assign(Error('unconfirmed'),{ackReason})
}
async function post(s,path,data,net){
  const r=await net(wxHost(s.base_url)+'/ilink/bot/'+path,{
    method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json',...appHeaders(s.bot_token)},
    body:JSON.stringify({...data,base_info:BASE_INFO})})
  checkAck(r.status===200,'http')
  const raw=await r.text()
  let result
  try{result=raw===''&&path==='sendmessage'?{}:parseIlinkJson(raw)}
  catch{checkAck(false,'invalid_json')}
  checkAck(result&&typeof result==='object'&&!Array.isArray(result),'shape')
  const codes=[result.ret,result.errcode].filter(v=>v!==undefined)
  checkAck(codes.every(v=>Number.isSafeInteger(v)||typeof v==='string'&&/^-?\d+$/.test(v)),'invalid_code')
  if(codes.some(v=>Number(v)!==0)){
    const nums=codes.map(Number)
    throw Error(nums.includes(-14)?'expired':nums.includes(-2)?'refused':'rejected')
  }
  if(path==='sendmessage'){
    // Some iLink responses omit default-valued fields. Never infer handset receipt.
    if(result.ret===0||result.ret==='0')return 'sent'
    if(Object.keys(result).length===1&&typeof result.message_id==='string'&&/^[1-9]\d{0,23}$/.test(result.message_id))
      return 'numbered'
    if(!Object.keys(result).every(k=>k==='errcode')){
      const fields=['message_id','msg_id','send_time','create_time_ms','server_id','base_resp','errcode','errmsg','client_id']
      const receipt=fields.filter(k=>Object.hasOwn(result,k))
      if(receipt.length<Object.keys(result).length)receipt.push('other')
      throw Object.assign(Error('unconfirmed'),{ackReason:'missing_code',receipt})
    }
    return 'accepted'
  }
  return result
}
export async function upload(s,response,filename,net,sha256){
  const raw=await collect(response)
  if(sha256)check(createHash('sha256').update(raw).digest('hex')===sha256)
  const image=imageType(raw)
  const data=image?imagePayload(raw,{}):raw
  const name=baseName(filename||'attachment').replace(/[\x00-\x1f\x7f]/g,'_')
  const type=image?2:itemTypeFromName(name)===5?5:4
  const key=randomBytes(16),aeskey=key.toString('hex'),filekey=random(16)
  const filesize=16*(1+Math.floor(data.length/16))
  const ticket=await post(s,'getuploadurl',{filekey,media_type:type===2?UploadMediaType.Image:type===5?UploadMediaType.Video:UploadMediaType.File,
    to_user_id:s.ilink_user_id,rawsize:data.length,rawfilemd5:createHash('md5').update(data).digest('hex'),
    filesize,no_need_thumb:true,aeskey},net)
  check(ticket.upload_full_url||ticket.upload_param)
  const u=new URL(ticket.upload_full_url||DEFAULT_CDN_BASE+'/upload?encrypted_query_param='+encodeURIComponent(ticket.upload_param)+'&filekey='+filekey)
  check(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.hash&&u.hostname.endsWith('.cdn.weixin.qq.com')&&u.pathname==='/c2c/upload')
  const encrypted=encryptStream(data,createCipheriv('aes-128-ecb',key,null))
  const stream=new FixedLengthStream(filesize)
  const [up]=await Promise.all([net(u.href,{method:'POST',headers:{'Content-Type':'application/octet-stream'},
    body:stream.readable,redirect:'manual',signal:AbortSignal.timeout(90000)}),encrypted.pipeTo(stream.writable)])
  await up.body?.cancel()
  const token=up.headers.get('x-encrypted-param')
  check(up.status===200&&token&&token.length<8192)
  const media={encrypt_query_param:token,aes_key:btoa(aeskey),encrypt_type:1}
  if(type===5)return {type,video_item:{media,video_size:filesize}}
  if(type===4)return {type,file_item:{media,file_name:name,len:String(data.length)}}
  return {type,image_item:{media,mid_size:filesize}}
}
export function sendItem(s,context,item,net){
  return post(s,'sendmessage',{msg:{from_user_id:s.ilink_bot_id,to_user_id:s.ilink_user_id,
    context_token:context,message_type:2,message_state:2,client_id:'wxbot-'+random(8),item_list:[item]}},net)
}
