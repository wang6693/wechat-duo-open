import {Store,check,json,random,digest} from './store.mjs'
import {enqueue,receive,flush,remember,sides,validNames,windowMs} from './route.mjs'
import {LoginApi} from './wx-core/login.ts'
import {IlinkClient} from './wx-core/client.ts'
import {wxHost,sendItem,parts,upload} from './wechat.mjs'
import {dispatch,hookAddress} from './events.mjs'
import {sameText} from './webhook.mjs'
import {rpc} from './mcp.mjs'
import {nextCron,advanceSchedules,clearSideSchedules} from './schedule.mjs'
import QR from 'qrcode/lib/core/qrcode.js'

const safeNet=(url,opts)=>fetch(url,{...opts,redirect:'manual'})
const enabled=c=>sides.filter(k=>c?.names[k])
function qrMatrix(content){
  const {size,data}=QR.create(content).modules
  return {size,bits:Array.from(data).join('')}
}
export class Engine {
  constructor(ctx,env,grantOK,net=safeNet){
    this.ctx=ctx
    this.env=env
    this.db=new Store(ctx.storage.sql,env.ADMIN_KEY)
    this.net=net
    this.grantOK=grantOK
  }
  health(fields){
    this.db.put('health',{...this.db.get('health'),...fields})
  }
  save(j,due){return this.db.put(j.id,j,j.until+60000,due)}
  report(j,state,fields={}){
    const startedAt=j.until-windowMs
    if(this.db.get('health')?.[j.side]?.startedAt>startedAt)return
    this.health({[j.side]:{state,at:Date.now(),startedAt,input:j.file?.kind,proactive:j.proactive||j.scheduled||undefined,...fields}})
  }
  finish(j,state,reason,receipt){
    if(!this.db.get(j.id))return
    this.db.del(j.id)
    if(j.scheduledId)this.db.del('schedwake:'+j.side)
    this.report(j,state,{hasPriorAnswer:j.hasPriorAnswer,reason,receipt,output:j.output})
  }
  fulfillScheduled(side){
    const id=this.db.get('schedwake:'+side)
    if(!id)return
    this.db.del('schedwake:'+side)
    if(this.db.get(id))this.db.del(id)
  }
  verifyProbe(j,reply){return j.text===reply}
  live(j){
    const c=this.db.get('config')
    if(!c||(!j.probe&&!c.running))return false
    if(j.side==='system')return true
    const connector=this.db.get(j.side)
    if(!c.names[j.side]||!connector||!(j.probe||connector.verified))return false
    if(j.proactive)return j.side==='dot'?connector.grant===j.pin:!!connector.token&&digest(connector.token)===j.pin
    return j.side==='dot'?!!j.pin&&this.db.get('sub')?.id===j.pin&&connector.pin===j.pin:connector.version===j.pin
  }
  async fetch(req){
    try{
      const {origin,pathname:path}=new URL(req.url),db=this.db,c=db.get('config')
      check(!c||c.origin===origin)
      if(path==='/admin')return await this.admin(await req.json(),origin)
      if(path==='/enroll'){
        const raw=await req.text()
        check(c?.names.dot&&!c.running&&!db.get('dot')?.grant)
        if(raw.startsWith('{')){
          const msg=JSON.parse(raw),t=db.get('oauth_ticket')
          if(msg.op==='ticket'){
            check(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(msg.code)&&/^[a-f0-9]{64}$/.test(msg.hash))
            db.put('oauth_ticket',{code:msg.code,hash:msg.hash,approved:false},Date.now()+120000)
            return json({ok:true})
          }
          if(msg.op==='check'){
            check(t&&sameText(t.hash,msg.hash))
            return json({approved:!!t.approved})
          }
          check(msg.op==='consume'&&t?.approved&&sameText(t.hash,msg.hash))
          db.del('oauth_ticket')
          return json({ok:true})
        }
        db.del('oauth_ticket')
        db.put('dot',{proof:raw})
        return json({ok:true})
      }
      if(path==='/mcp'){
        const dot=db.get('dot'),grant=req.headers.get('x-grant')
        check(c?.names.dot&&grant&&sameText(dot?.proof,req.headers.get('x-proof'))&&(!dot.grant||dot.grant===grant))
        if(!dot.grant)db.put('dot',{...dot,grant})
        return await rpc(this,req,'dot',grant)
      }
      const bearer=req.headers.get('authorization')
      if(path==='/grok'){
        const g=db.get('grok')
        check(c?.names.grok&&g?.token&&sameText(bearer,'Bearer '+g.token))
        return await rpc(this,req,'grok')
      }
      if(req.method==='PUT'&&/^\/upload\/wx_[a-f0-9]{48}$/.test(path)){
        const j=db.get(path.slice(8))
        check(j?.side==='grok'&&j.phase==='claimed'&&this.live(j)&&j.until>Date.now()&&j.upload)
        if(!bearer?.startsWith('Bearer ')||!sameText(digest(bearer.slice(7)),j.upload)||req.headers.has('content-encoding')){
          this.health({upload:{at:Date.now(),state:!bearer?'missing_auth':req.headers.has('content-encoding')?'encoding':'invalid_auth'}})
          return json({error:'upload_rejected'},403)
        }
        this.health({upload:{at:Date.now(),state:'authorized'}})
        const status=await this.deliver(j,null,()=>new Response(req.body,{headers:req.headers}),j.filename)
        if(j.pushTag){
          db.put(j.pushTag,{status,at:Date.now()},Date.now()+86400000)
          this.fulfillScheduled('grok')
        }
        return json({status})
      }
      return json({},404)
    }catch{return json({error:'请求无效、连接未就绪或已失效'},403)}
  }
  status(){
    const db=this.db,c=db.get('config'),dot=db.get('dot'),g=db.get('grok'),sub=db.get('sub')
    const missing=[!this.env.OAUTH_KV&&'OAUTH_KV（ChatGPT 授权）',!this.env.AI&&'AI（文档转换）'].filter(Boolean)
    return {missing,names:c?.names,running:!!c?.running,wechat:!!db.get('session'),
      pushReady:!!(db.get('session')&&db.get('context')?.token),schedules:db.list('sched:').length,
      health:db.get('health')||{},
      dot:{linked:!!dot?.grant,configured:!!sub,verified:!!(sub&&dot?.verified&&sub.id===dot.pin),until:sub?.until,
        canRebind:!!(dot?.grant&&dot.pin&&!sub&&!c?.running)},
      grok:{linked:!!g?.token,configured:!!g?.url,verified:!!g?.verified}}
  }
  async admin(input,origin){
    const {action,side,names}=input,db=this.db,c=db.get('config')
    const login=new LoginApi({fetch:this.net})
    if(action==='status')return json(this.status())
    if(action==='pause'||action==='logout'){
      check(c)
      db.put('config',{...c,running:false})
      db.clearChat()
      this.controller?.abort()
      if(action==='logout'){db.del('session');db.del('context');db.del('cursor');db.del('health')}
      await this.ctx.storage.deleteAlarm()
      return json(this.status())
    }
    check(!c?.running)
    if(action==='configure'){
      check(validNames(names)&&Object.keys(names).every(k=>sides.includes(k)))
      for(const key of sides)if(!names[key]){
        db.del(key)
        clearSideSchedules(db,key)
        if(key==='dot')db.del('sub')
      }
      db.clearChat()
      db.put('config',{origin,names,running:false})
      if(names.grok&&!db.get('grok'))db.put('grok',{token:random(32),version:random()})
    }else if(action==='approve_oauth'){
      check(c?.names.dot&&!db.get('dot')?.grant&&typeof input.code==='string')
      const code=input.code.trim().toUpperCase(),t=db.get('oauth_ticket')
      check(t&&!t.approved&&sameText(t.code,code))
      db.put('oauth_ticket',{...t,approved:true},Date.now()+60000)
      return json({approved:true})
    }else if(action==='rebind'){
      // After pausing a platform task its callback can change. Keep OAuth pinned.
      check(c?.names.dot&&this.status().dot.canRebind)
      const {grant,proof}=db.get('dot')
      db.clearChat()
      db.put('dot',{grant,proof})
    }else if(action==='unlink'){
      check(c?.names[side]&&sides.includes(side))
      db.clearChat()
      clearSideSchedules(db,side)
      if(side==='dot'){db.del('dot');db.del('sub')}
      else db.put('grok',{token:random(32),version:random()})
    }else if(action==='token'){
      check(c?.names.grok)
      return json({header:'Bearer '+db.get('grok').token})
    }else if(action==='hook'){
      check(c?.names.grok&&typeof input.key==='string')
      const key=input.key.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i,'')
      check(/^[!-~]{8,2048}$/.test(key)&&input.url.length<=2048)
      db.put('grok',{url:hookAddress(input.url),key,token:db.get('grok').token,version:random()})
    }else if(action==='probe'){
      check(sides.includes(side)&&c?.names[side]&&this.status()[side].configured)
      check(!db.get('throttle:'+side))
      db.put('throttle:'+side,true,Date.now()+60000)
      const prior=db.get('probe:'+side)
      if(prior)db.del(prior)
      db.put(side,{...db.get(side),verified:null})
      this.health({[side]:{state:'queued',at:Date.now(),startedAt:Date.now()}})
      db.put('probe:'+side,enqueue(db,side,{probe:true,text:random(10)}),Date.now()+windowMs)
      await this.ctx.storage.setAlarm(Date.now()+10)
    }else{
      check(enabled(c).length&&enabled(c).every(k=>this.status()[k].verified))
      if(action==='start'){
        check(db.get('session'))
        advanceSchedules(db)
        db.put('config',{...c,running:true})
        await this.ctx.storage.setAlarm(Date.now()+10)
      }else if(action==='qr'){
        check(!db.get('session'))
        const result=await login.getQrCode()
        check(result.imageContent&&!db.get('session')&&!db.get('config').running)
        db.put('qr',{code:result.qrcode},Date.now()+120000)
        return json({qr:qrMatrix(result.imageContent)})
      }else if(action==='scan'){
        const qr=db.get('qr')
        if(!qr)return json({scan:'expired'})
        const r=await login.checkQrStatus(qr.code,qr.host)
        check(qr.code===db.get('qr')?.code&&!db.get('session')&&enabled(c).every(k=>this.status()[k].verified))
        if(r.state==='confirmed'){
          const s=r.session
          check(s.ilink_user_id&&s.ilink_bot_id&&s.bot_token&&wxHost(s.base_url))
          db.clearChat()
          db.del('context')
          db.del('cursor')
          advanceSchedules(db)
          db.put('session',{...s,since:Date.now()})
          // A new binding has not yet polled. Do not inherit a stale login error or timestamp.
          this.health({poll:null,last:null,failures:0})
          db.put('config',{...c,running:true})
          await this.ctx.storage.setAlarm(Date.now()+10)
        }else if(r.state==='expired')db.del('qr')
        else if(qr.host!==r.host)db.put('qr',{...qr,host:wxHost(r.host)},Date.now()+120000)
        return json({scan:r.state})
      }else throw Error()
    }
    return json(this.status())
  }
  expire(){
    this.db.del('session')
    this.db.del('context')
    this.db.del('cursor')
    this.db.put('config',{...this.db.get('config'),running:false})
    this.db.clearChat()
    this.health({poll:'expired'})
    this.controller?.abort()
  }
  async poll(ms){
    const db=this.db,s=db.get('session'),ctl=this.controller=new AbortController()
    const timer=setTimeout(()=>ctl.abort(),ms)
    try{
      const batch=await new IlinkClient(s,{fetch:this.net}).getUpdates(db.get('cursor')||'',ms,ctl.signal)
      const c=db.get('config')
      if(ctl.signal.aborted||!c.running||db.get('session')?.bot_token!==s.bot_token)return
      if([batch.ret,batch.errcode].map(Number).includes(-14))return this.expire()
      check(!Number(batch.ret??0)&&!Number(batch.errcode??0)&&(!batch.msgs||Array.isArray(batch.msgs)))
      this.ctx.storage.transactionSync(()=>{
        for(const m of batch.msgs||[])receive(db,m,s,c.names)
        if(batch.get_updates_buf)db.put('cursor',batch.get_updates_buf)
        this.health({poll:'ok',last:Date.now(),failures:0})
      })
    }catch{
      if(!ctl.signal.aborted)this.health({poll:'error',failures:(db.get('health')?.failures||0)+1})
    }finally{clearTimeout(timer);this.controller=null}
  }
  async deliver(j,text,source,filename){
    const db=this.db,s=db.get('session')
    check(s&&this.live(j)&&db.get(j.id)?.phase===j.phase&&j.until>Date.now())
    // Reserve before any external I/O. Recovery treats an interrupted send as unknown.
    this.save({...j,phase:'sending'},Date.now()+240000)
    let sent=0,started=false,state='sent'
    const valid=()=>db.get(j.id)?.phase==='sending'&&this.live(j)&&j.until>Date.now()
    try{
      const name=j.greeting||db.get('config').names[j.side]||'系统'
      let items
      if(source){
        const response=await source()
        check(valid())
        items=[await upload(s,response,filename,this.net,j.sha256)]
      }else{
        items=parts(name,text)
        // A reply may already be on the phone when the ACK is lost or still in flight.
        if(j.side!=='system')remember(db,j,text,'generated')
      }
      for(const item of items){
        check(valid())
        j.output=item.type===2?'image':item.type===1?'text':'file'
        started=true
        const receipt=await sendItem(s,j.context,item,this.net)
        if(receipt==='accepted'||state==='sent')state=receipt
        sent++
        started=false
      }
      if(valid())remember(db,j,text||'已交付附件')
      this.finish(j,state)
      return state
    }catch(e){
      const state=sent?'partial':e.message==='refused'?'refused':started&&!['expired','rejected'].includes(e.message)?'unknown':'failed'
      if(!source&&(state==='failed'||state==='refused')&&valid()&&j.side!=='system')remember(db,j,null,'rejected')
      if(e.message==='expired'&&valid())this.expire()
      else if(valid()&&source&&state==='failed'&&!j.proactive)this.failure(j)
      else this.finish(j,state,state==='unknown'?(e.ackReason||'transport'):undefined,e.receipt)
      return state
    }
  }
  failure(j){
    if(!this.db.get(j.id))return
    const expired=j.until<=Date.now()
    this.finish(j,expired?'timed_out':'failed')
    if(!j.probe&&!j.proactive&&!j.scheduled&&j.side!=='system'&&this.db.get('config').running){
      const name=this.db.get('config').names[j.side]
      const time=new Date(j.until-windowMs+8*3600000).toISOString().slice(11,16)
      const text=expired?name+' 对北京时间 '+time+' 的请求未在 15 分钟内回传，请先核对微信和任务记录。':name+' 未能完成这次回复，请检查连接。'
      enqueue(this.db,'system',{context:j.context,text})
    }
  }
  triggerSchedule(k){
    const db=this.db,s=db.get(k),now=Date.now()
    if(!s)return
    if(s.kind==='once')db.del(k)
    else{
      const due=nextCron(s.cron,Math.max(now,s.due),s.tz)
      db.put(k,{...s,lastRun:now,due},null,due)
    }
    const c=db.get('config'),ctx=db.get('context')
    if(!c?.running||!c.names?.[s.side]||!db.get('session')||!ctx?.token)return
    const id=enqueue(db,s.side,{context:ctx.token,scheduled:true,scheduledId:s.id,
      text:'【本人预设的定时任务已到点，请立即执行并推送到本人微信】\n任务标题：'+s.title+'\n任务要求：'+s.prompt})
    db.put('schedwake:'+s.side,id,now+windowMs)
  }
  async run(k){
    const db=this.db
    if(k==='held')return flush(db,db.get('config').names)
    if(k.startsWith('sched:'))return this.triggerSchedule(k)
    let j=db.get(k)
    if(!j)return
    if(j.phase==='sending'||j.phase==='dispatch')return this.finish(j,'unknown')
    if(j.until<=Date.now()||j.phase==='claimed'||j.phase==='waiting')return this.failure(j)
    if(j.side==='system')return this.deliver(j,j.text)
    const dot=j.side==='dot',conn=db.get(dot?'sub':'grok')
    j={...j,created:j.created||Date.now(),pin:j.pin||(dot?conn?.id:conn?.version),phase:'dispatch',attempt:j.attempt+1}
    this.save(j,Date.now()+60000)
    if(!conn||!this.live(j))return this.failure(j)
    if(dot){
      let authorized=false
      try{authorized=await this.grantOK(this.env,db.get('config').origin,db.get('dot').grant)}catch{}
      if(!authorized||!db.get(k)||!this.live(j))return this.failure(j)
      if(db.get('sub')?.revision!==conn.revision)return this.save({...j,phase:'queued'},Date.now()+500)
    }
    let status
    try{status=await dispatch(j,conn,this.net)}catch{}
    if(db.get(k)?.phase!=='dispatch')return
    if(status===200||dot&&status>=200&&status<300){
      this.save({...j,phase:'waiting'},j.until)
      this.report(j,'waiting')
    }else if((status===429||dot&&status>=500)&&j.attempt<5){
      this.save({...j,phase:'queued'},Date.now()+2000*2**j.attempt)
    }else if(status===undefined){
      // Trigger acknowledgement lost. Accept a late paired response but never resubmit blindly.
      this.save({...j,phase:'waiting'},j.until)
      this.report(j,'unknown')
    }else this.failure(j)
  }
  async alarm(){
    const db=this.db,storage=this.ctx.storage
    if(db.get('config')?.running)await storage.setAlarm(Date.now()+90000)
    db.clean()
    const keys=db.ready()
    if(keys.length){
      for(let i=0;i<keys.length;i+=2)await Promise.all(keys.slice(i,i+2).map(k=>this.run(k)))
    }else if(db.get('config')?.running){
      const ms=Math.min(35000,(db.deadline()||Infinity)-Date.now())
      if(ms>50)await this.poll(ms)
    }
    const running=db.get('config')?.running,deadline=db.deadline()
    const next=running?Math.min(deadline??Infinity,Date.now()+(keys.length?50:Math.min(60000,1000*2**Math.min(6,db.get('health')?.failures||0)))):Infinity
    if(Number.isFinite(next))await storage.setAlarm(Math.max(Date.now()+30,next))
    else await storage.deleteAlarm()
  }
}
