import {createHash,randomBytes} from 'node:crypto'
import {OAuthProvider,getOAuthApi} from '@cloudflare/workers-oauth-provider'
import {sameText,readSmallBody} from './webhook.mjs'
import {random,digest,check} from './store.mjs'

const scope='bridge:wechat-owner'
const alpha='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const redirect=/^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]+)$/
const client=/^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/
export const hub=env=>env.BRIDGE.get(env.BRIDGE.idFromName('owner'))
const escape=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
function pairCode(){
  const b=randomBytes(8)
  let s=''
  for(let i=0;i<8;i++)s+=(i===4?'-':'')+alpha[b[i]&31]
  return s
}
async function authorize(req,env){
  const u=new URL(req.url),oauth=env.OAUTH_PROVIDER
  if(u.pathname!=='/authorize')return new Response(null,{status:404})
  if(req.method==='GET'){
    const id=u.searchParams.get('client_id')||''
    check(redirect.test(u.searchParams.get('redirect_uri'))&&(!id.includes(':')||client.test(id)))
    const auth=await oauth.parseAuthRequest(req)
    check(auth.codeChallengeMethod==='S256'&&auth.codeChallenge)
    const consent=await oauth.beginConsent(auth)
    const code=pairCode(),ticket=random(24)
    const reg=await hub(env).fetch(u.origin+'/enroll',{method:'POST',body:JSON.stringify({op:'ticket',code,hash:digest(ticket)})})
    const script=reg.ok?`const f=document.getElementById('auto'),t=f.ticket.value,i=setInterval(async()=>{try{const r=await fetch('/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({poll:t})});if(!r.ok)return clearInterval(i);if((await r.json()).approved){clearInterval(i);f.submit()}}catch{}},1500);setTimeout(()=>clearInterval(i),120000)`:''
    const csp=script?`default-src 'none'; connect-src 'self'; script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com`:
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com"
    consent.headers.set('content-type','text/html; charset=utf-8')
    consent.headers.set('cache-control','no-store')
    consent.headers.set('content-security-policy',csp)
    return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>连接 ChatGPT</title>'+
      '<h2>允许 ChatGPT 接入本人微信</h2><p>仅在你刚刚从自己的 ChatGPT 发起连接时继续。授权接收私聊、读取对应附件、回复本人及主动推送。</p>'+
      (reg.ok?'<p id="pair">本机自动安装配对码：<strong id="pairCode">'+code+'</strong>（2 分钟内有效，也可在下方输入管理密钥）</p>'+
        '<form id="auto" method="post" action="/authorize" hidden><input type="hidden" name="handle" value="'+escape(consent.handle)+'"><input type="hidden" name="ticket" value="'+ticket+'"></form>':'')+
      '<form method="post" action="/authorize"><input type="hidden" name="handle" value="'+escape(consent.handle)+'">'+
      '<label>管理密钥 <input name="key" type="password" required></label> <button>同意并返回 ChatGPT</button></form>'+
      (script?'<script>'+script+'</script>':'')+'</html>',{headers:consent.headers})
  }
  check(req.method==='POST'&&req.headers.get('origin')===u.origin)
  if(req.headers.get('content-type')?.startsWith('application/json')){
    const {poll}=JSON.parse(await readSmallBody(req))
    check(typeof poll==='string'&&/^[a-f0-9]{48}$/.test(poll))
    return hub(env).fetch(u.origin+'/enroll',{method:'POST',body:JSON.stringify({op:'check',hash:digest(poll)})})
  }
  const form=new URLSearchParams(await readSmallBody(req))
  const ticket=form.get('ticket')
  if(ticket){
    check(/^[a-f0-9]{48}$/.test(ticket))
    const ok=await hub(env).fetch(u.origin+'/enroll',{method:'POST',body:JSON.stringify({op:'consume',hash:digest(ticket)})})
    check(ok.ok)
  }else check(sameText(form.get('key'),env.ADMIN_KEY))
  const approved=await oauth.approveConsent(req,form.get('handle'),{scope:[scope]})
  const proof=random()
  const result=await oauth.completeAuthorization({request:approved.request,userId:'owner',metadata:{},props:{proof},scope:[scope]})
  const pin=await hub(env).fetch(u.origin+'/enroll',{method:'POST',body:proof})
  check(pin.ok)
  approved.headers.set('Location',result.redirectTo)
  return new Response(null,{status:303,headers:approved.headers})
}
function options(origin){
  return {
    apiRoute:'/mcp',apiHandler:{async fetch(req,env,ctx){
      const token=await env.OAUTH_PROVIDER.unwrapToken(ctx.auth.token)
      check(token?.userId==='owner'&&token.grantId&&ctx.auth.scope.includes(scope)&&ctx.props?.proof)
      const headers=new Headers(req.headers)
      headers.delete('authorization')
      headers.set('x-proof',ctx.props.proof)
      headers.set('x-grant',token.grantId)
      return hub(env).fetch(new Request(req,{headers}))
    }},
    defaultHandler:{fetch:authorize},authorizeEndpoint:'/authorize',tokenEndpoint:'/oauth/token',
    clientRegistrationEndpoint:'/oauth/register',clientIdMetadataDocumentEnabled:true,
    clientRegistrationTTL:86400,scopesSupported:[scope],requiredScopes:[scope],
    accessTokenTTL:900,refreshTokenTTL:2592000,
    resourceMetadata:{resource:origin+'/mcp',authorization_servers:[origin]},
    clientRegistrationCallback({clientMetadata:m}){
      if(!m.redirect_uris?.length||!m.redirect_uris.every(uri=>redirect.test(uri)))return {description:'Invalid callback'}
    }
  }
}
export function oauth(req,env,ctx){
  return new OAuthProvider(options(new URL(req.url).origin)).fetch(req,env,ctx)
}
export async function activeGrant(env,origin,id){
  const api=getOAuthApi(options(origin),env)
  let cursor
  for(let page=0;page<3;page++){
    const list=await api.listUserGrants('owner',{cursor,limit:20})
    const grant=list.items.find(g=>g.id===id)
    if(grant)return grant.scope.includes(scope)&&(!grant.expiresAt||grant.expiresAt>Date.now()/1000)
    if(!list.cursor)break
    cursor=list.cursor
  }
  return false
}
