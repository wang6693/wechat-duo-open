// In-memory KV and SQLite. Set WORKERD_TEST=1 after dry-run for Miniflare. All outbound requests terminate here.
import {createRequire} from 'node:module'
import {createHash,randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
const require=createRequire(import.meta.url)
const {Miniflare,Response,convertV4MiniflareOptions}=process.env.WORKERD_TEST
  ?createRequire(require.resolve('wrangler'))('miniflare'):globalThis
const key=randomBytes(32).toString('hex'),origin='https://duo.example.org',calls=[]
const handler=async req=>{
    const u=new URL(req.url)
    calls.push(u.pathname)
    if(u.hostname==='connectors.api.openai.com'){
      const msg=await req.json()
      if(!req.headers.get('webhook-signature'))return new Response(null,{status:403})
      if(msg.challenge)return Response.json({challenge:msg.challenge})
      event=msg
      return Response.json({})
    }
    if(u.pathname==='/hook'){
      hook=await req.json()
      return Response.json({})
    }
    if(u.pathname.endsWith('/get_bot_qrcode'))return Response.json({qrcode:'abc',qrcode_img_content:'https://example.org/scan'})
    return new Response(null,{status:404})
  }
const mf=process.env.WORKERD_TEST
  ? new Miniflare(convertV4MiniflareOptions({workers:[{name:'duo',modules:true,scriptPath:'.wrangler/check/index.js',compatibilityDate:'2026-12-04',
    compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],bindings:{ADMIN_KEY:key},kvNamespaces:['OAUTH_KV'],durableObjects:{BRIDGE:{className:'Bridge',useSQLite:true}},
    outboundService:handler}]}))
  : await (await import('./local.mjs')).simulate(key,handler)
let hook,event
const request=(url,init={})=>mf.dispatchFetch(origin+url,{redirect:'manual',...init})
async function post(url,data,auth){
  const r=await request(url,{method:'POST',headers:{origin,'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},body:JSON.stringify(data)})
  if(!r.ok)throw Error(url+' '+r.status+' '+(await r.text()).slice(0,120))
  return r.json()
}
const admin=(action,args={})=>post('/admin',{action,...args},key)
const rpc=async (token,method,params={},path='/mcp')=>{
  const r=await post(path,{jsonrpc:'2.0',id:1,method,params},token)
  assert.equal(r.error,undefined)
  return r.result
}
async function connect(){
  const redirect_uri='https://chatgpt.com/connector_platform_oauth_redirect'
  const meta=await (await request('/.well-known/oauth-protected-resource/mcp')).json()
  assert.equal(meta.resource,origin+'/mcp')
  const reg=await post('/oauth/register',{redirect_uris:[redirect_uri],client_name:'Test',token_endpoint_auth_method:'none',
    grant_types:['authorization_code','refresh_token'],response_types:['code']})
  const client_id=reg.client_id,code_verifier=randomBytes(48).toString('base64url')
  const code_challenge=createHash('sha256').update(code_verifier).digest('base64url')
  const consent=await request('/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',
    scope:'bridge:wechat-owner',code_challenge_method:'S256',code_challenge,state:'test',resource:origin+'/mcp'}))
  assert.equal(consent.status,200)
  const html=await consent.text()
  const handle=html.match(/name="handle" value="([^"]+)"/)?.[1]
  const pairCode=html.match(/id="pairCode">([A-Z2-9]{4}-[A-Z2-9]{4})</)?.[1]
  const ticket=html.match(/name="ticket" value="([a-f0-9]{48})"/)?.[1]
  assert.ok(handle&&pairCode&&ticket)
  const cookie=consent.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')
  const beforePoll=await (await request('/authorize',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},
    body:JSON.stringify({poll:ticket})})).json()
  assert.equal(beforePoll.approved,false)
  await admin('approve_oauth',{code:pairCode})
  const afterPoll=await (await request('/authorize',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},
    body:JSON.stringify({poll:ticket})})).json()
  assert.equal(afterPoll.approved,true)
  const accepted=await request('/authorize',{method:'POST',headers:{cookie,origin,'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({handle,ticket}).toString()})
  assert.equal(accepted.status,303)
  const code=new URL(accepted.headers.get('location')).searchParams.get('code')
  const token=await request('/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'authorization_code',client_id,redirect_uri,code_verifier,code,resource:origin+'/mcp'}).toString()})
  assert.equal(token.status,200)
  return (await token.json()).access_token
}
async function until(fn){
  for(let t=0;t<60;t++){if(fn())return;await new Promise(r=>setTimeout(r,100))}
  throw Error('Mock event missing: '+calls.join(','))
}
try{
  assert.equal((await request('/admin',{method:'POST'})).status,403)
  assert.equal((await request('/enroll',{method:'POST'})).status,404)
  assert.equal((await request('/mcp',{method:'POST'})).status,401)
  await admin('configure',{names:{dot:'Assistant',grok:'Bot'}})
  const token=await connect()
  const events=await rpc(token,'events/list')
  assert.equal(events.events[0].name,'bridge.owner.received')
  await rpc(token,'events/subscribe',{name:events.events[0].name,arguments:{test_case:'owner'},
    delivery:{mode:'webhook',url:'https://connectors.api.openai.com/callback',secret:'whsec_'+randomBytes(32).toString('base64')}})
  const mismatch=await post('/mcp',{jsonrpc:'2.0',id:2,method:'events/subscribe',params:{name:events.events[0].name,
    arguments:{test_case:'owner'},delivery:{mode:'webhook',url:'https://connectors.api.openai.com/other',secret:'whsec_'+randomBytes(32).toString('base64')}}},token)
  assert.ok(mismatch.error)
  assert(!calls.includes('/other'))
  await admin('probe',{side:'dot'})
  await until(()=>event)
  assert.equal((await admin('status')).dot.verified,false)
  await rpc(token,'tools/call',{name:'bridge_owner_reply',arguments:{event_id:event.eventId,nonce:event.data.nonce,reply:event.data.text}})
  assert.equal((await admin('status')).dot.verified,true)
  const g=(await admin('token')).header.slice(7)
  await admin('hook',{url:'https://api2.cursor.sh/hook',key:randomBytes(16).toString('hex')})
  await admin('probe',{side:'grok'})
  await until(()=>hook)
  assert.equal((await admin('status')).grok.verified,false)
  const ids={event_id:hook.event_id,nonce:hook.nonce}
  const data=await rpc(g,'tools/call',{name:'bridge_owner_claim',arguments:ids},'/grok')
  await rpc(g,'tools/call',{name:'bridge_owner_reply',arguments:{...ids,reply:JSON.parse(data.content[0].text).text}},'/grok')
  assert.equal((await admin('status')).grok.verified,true)
  assert.ok((await admin('qr')).qr.size>20)
  const rejected=async()=>request('/admin',{method:'POST',headers:{origin,authorization:'Bearer '+key,'content-type':'application/json'},body:'{"action":"rebind"}'})
  assert.equal((await rejected()).status,403)
  const callback=path=>({name:events.events[0].name,arguments:{test_case:'owner'},
    delivery:{mode:'webhook',url:'https://connectors.api.openai.com/'+path,secret:'whsec_'+randomBytes(32).toString('base64')}})
  await rpc(token,'events/unsubscribe',callback('callback'))
  assert((await admin('status')).dot.canRebind)
  const updated=await admin('rebind')
  assert(updated.dot.linked&&!updated.dot.verified&&!updated.dot.canRebind)
  await rpc(token,'events/subscribe',callback('replacement'))
  const restored=await admin('status')
  assert(restored.dot.configured&&!restored.dot.verified&&restored.grok.verified)
  assert.equal((await rejected()).status,403)
  console.log('PASS isolated integration: access / PKCE / Events / signed challenge / both synthetic replies / QR / guarded rebind')
}finally{await mf.dispose()}
