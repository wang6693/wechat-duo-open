import {Engine} from './engine.mjs'
import {activeGrant,hub,oauth} from './oauth.mjs'
import {sameText,readSmallBody} from './webhook.mjs'
import {json,check} from './store.mjs'

export class Bridge extends Engine{
  constructor(ctx,env){super(ctx,env,activeGrant)}
}
export default {
  async fetch(req,env,ctx){
    const {origin,pathname:path}=new URL(req.url)
    try{
      if(['/', '/instructions.js','/app.js','/style.css'].includes(path)){
        const response=await env.ASSETS.fetch(req)
        const headers=new Headers(response.headers)
        headers.set('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'")
        headers.set('Referrer-Policy','no-referrer')
        headers.set('X-Content-Type-Options','nosniff')
        return new Response(response.body,{status:response.status,headers})
      }
      if(!/^[!-~]{32,128}$/.test(env.ADMIN_KEY||'')||new Set(env.ADMIN_KEY).size<10)
        return json({error:'请在当前 Worker 的「设置 → 变量和机密」检查 ADMIN_KEY 是否为 32 至 128 位随机密钥，至少含 10 种字符。请勿更换已使用的密钥。'},503)
      if(path==='/admin'){
        check(req.method==='POST'&&req.headers.get('origin')===origin&&req.headers.get('content-type')==='application/json'&&
          sameText(req.headers.get('authorization'),'Bearer '+env.ADMIN_KEY))
        if(!env.BRIDGE)return json({error:'请检查当前 Worker 的 Durable Object 绑定 BRIDGE 与首次迁移。'},503)
        const body=await readSmallBody(req)
        try{return await hub(env).fetch(origin+path,{method:'POST',body})}
        catch(e){
          if(e?.message?.includes('Exceeded allowed duration in Durable Objects free tier'))
            return json({error:'Durable Objects 免费运行时长已耗尽。北京时间 08:00 重置，请核对同账户其他实例用量，勿重装。'},429)
          return json({error:'存储暂时不可用。请先检查 Cloudflare 运行状态和用量，不要重复提交。'},500)
        }
      }
      if(path==='/grok'||path.startsWith('/upload/'))return hub(env).fetch(req)
      if(path==='/enroll')return new Response(null,{status:404})
      return await oauth(req,env,ctx)
    }catch{return json({error:'请求被拒绝，请检查密钥和连接设置。'},403)}
  }
}
