import test from 'node:test'
import assert from 'node:assert/strict'
import {select,configure,summary,next,task,probe,client,approveDot} from '../agent/flow.mjs'
import {handoff} from '../agent/handoff.mjs'
import {simulate} from './local.mjs'
import {randomBytes} from 'node:crypto'
import {ensureSubdomain,selectAccount} from '../agent/deploy.mjs'

test('explicit independent Cloudflare account and persisted account guard',()=>{
  const personal='a'.repeat(32),lab='b'.repeat(32)
  const accounts=[{id:personal},{id:lab}]
  assert.throws(()=>selectAccount(accounts),/多个/)
  assert.equal(selectAccount(accounts,lab),lab)
  assert.equal(selectAccount(accounts,undefined,lab),lab)
  assert.throws(()=>selectAccount(accounts,personal,lab),/不符/)
  assert.throws(()=>selectAccount(accounts,'c'.repeat(32)),/不可访问/)
})
test('initialize a missing subdomain only in an empty new account',async()=>{
  let domain=null,writes=0,scripts=[]
  const api=async(path,options={})=>{
    if(path.endsWith('/scripts'))return scripts
    assert.equal(path,'/workers/subdomain')
    if(options.body){writes++;domain=options.body}
    return domain
  }
  await assert.rejects(ensureSubdomain(api,'/workers',{}),/原账户/)
  scripts=[{id:'existing'}]
  await assert.rejects(ensureSubdomain(api,'/workers',null),/已有 Worker/)
  assert.equal(writes,0)
  scripts=[]
  const name=await ensureSubdomain(api,'/workers',null)
  assert.match(name,/^wechat-duo-[a-f0-9]{12}$/)
  assert.equal(await ensureSubdomain(api,'/workers',{}),name)
  assert.equal(writes,1)
})

const record={name:'duo-0123456789abcdef',origin:'https://example.invalid'}
const key=randomBytes(32).toString('hex')
const start=()=>({names:select([]),dot:{},grok:{},health:{}})
test('nicknames, single assistant, guard live state, disallow repeat probe',async()=>{
  assert.deepEqual(select(['grok=小星']),{grok:'小星'})
  assert.throws(()=>select(['dot=小','grok=小星']))
  assert.throws(()=>select(['unknown']))
  const s={...start(),running:true,wechat:true}
  const onlyRead=async op=>{assert.equal(op,'status');return s}
  assert.equal(await configure(onlyRead,select([]),false),s)
  await assert.rejects(configure(onlyRead,select(['dot']),true),/已有其他/)
  await assert.rejects(handoff('scan',onlyRead,record,key),/步骤/)
  s.dot.configured=true
  await assert.rejects(probe(onlyRead,'dot'),/前序/)
  s.wechat=s.running=false
  s.health.dot={state:'waiting'}
  await assert.rejects(probe(onlyRead,'dot'),/已有验证/)
  s.dot.verified=true
  assert.equal(await probe(onlyRead,'dot'),s)
  assert.equal(next(s),'pair_grok')
  assert.ok(!JSON.stringify(summary(s,record)).includes(key))
})
test('real local worker routes, new install and resume without clearing Grok credentials',async()=>{
  const original=globalThis.fetch
  const sim=await simulate(key,()=>{throw Error('unexpected network')},{})
  try{
    const api=client(record.origin,key,sim.dispatchFetch)
    const s=await configure(api,select(['grok=小星']),true)
    assert.equal(next(s),'pair_grok')
    const g=await api('token')
    assert.ok(task(s,record,'grok').instructions.includes('小星'))
    assert.deepEqual((await configure(api,select([]),false)).names,s.names)
    assert.deepEqual(await api('token'),g)
    await assert.rejects(handoff('scan',api,record,key),/步骤/)
  }finally{globalThis.fetch=original;sim.dispose()}
})
async function local(mode,api,run){
  let resolve
  const ready=new Promise(r=>resolve=r)
  const end=handoff(mode,api,record,key,href=>{resolve(new URL(href))})
  const url=await Promise.race([ready,end])
  const request=(op,cap=url.hash.slice(1),origin=url.origin,fields={})=>fetch(url.origin,{method:'POST',headers:{Origin:origin,
    Authorization:'Bearer '+cap,'Content-Type':'application/json'},body:JSON.stringify({op,...fields})})
  const page=await (await fetch(url.origin)).text()
  assert.ok(!page.includes(key)&&!page.includes(url.hash.slice(1)))
  new Function(page.match(/<script>([\s\S]+?)<\/script>/)[1])
  assert.equal((await request('secret','bad')).status,403)
  assert.equal((await request('secret',undefined,'https://example.invalid')).status,403)
  await run(request,page)
  await end
}
test('temporary pages restrict requests to one origin, capability and selected action',async()=>{
  const s=start()
  s.dot={configured:true,verified:true}
  const api=async op=>({status:s,token:{header:'test-only-header'},qr:{qr:{bits:'1',size:1}},scan:{scan:'confirmed'}}[op])
  await local('grok',api,async request=>{
    assert.equal((await (await request('secret')).json()).value,'test-only-header')
    assert.equal((await request('qr')).status,403)
    await request('done')
  })
  s.grok={configured:true,verified:true}
  await local('scan',api,async request=>{
    assert.equal((await request('secret')).status,403)
    assert.equal((await request('scan')).status,403)
    assert.equal((await request('qr')).status,200)
    assert.equal((await request('qr')).status,403)
    assert.equal((await (await request('scan')).json()).scan,'confirmed')
  })
})

test('wait for propagation only on reads, including transient errors',async()=>{
  let calls=0
  const api=client(record.origin,key,async()=>{
    if(++calls===1)return new Response(null,{status:404})
    if(calls===2||calls>3)throw Error('lost')
    return Response.json({ready:true})
  },async()=>{})
  assert.ok((await api('status')).ready)
  await assert.rejects(api('configure'),/未知/)
  assert.equal(calls,4)
})

import {estimate} from '../agent/quota.mjs'
test('shared budget, fresh account, own usage and analytics failure',()=>{
  const row=(namespaceId,duration,date='today')=>({dimensions:{namespaceId,date},sum:{duration}})
  const judge=rows=>estimate(rows,'new','today').risk
  assert.equal(judge([]),'no_warning')
  assert.equal(judge([row('new',11046)]),'no_warning')
  assert.equal(judge([row('other',11046,'previous')]),'shared')
  assert.equal(judge([row('first',7107.65),row('second',6023.12)]),'exhausted')
  assert.throws(()=>judge([row('unknown',null)]))
})
test('storage duration exhaustion is distinguishable from a generic failure',async()=>{
  const original=globalThis.fetch
  const sim=await simulate(key,()=>{throw Error('unexpected network')},{})
  try{
    const worker=(await import('../src/index.mjs')).default
    const send=message=>(url,init)=>worker.fetch(new Request(url,init),{ADMIN_KEY:key,BRIDGE:{idFromName:n=>n,
      get:()=>({fetch:async()=>{throw Error(message)}})}},{})
    await assert.rejects(client(record.origin,key,send('Exceeded allowed duration in Durable Objects free tier.'))('status'),/受限/)
    await assert.rejects(client(record.origin,key,send('Unexpected failure'))('status'),/HTTP 500/)
  }finally{globalThis.fetch=original;sim.dispose()}
})
test('backup page can close without sending credentials to the network',async()=>{
  await local('backup',async()=>{throw Error('unexpected request')},async request=>{
    assert.equal((await request('done')).status,200)
  })
})

test('agent moves from OAuth subscription through both probes to scan and poll',async()=>{
  const s=start(),calls=[]
  const api=async(op,data)=>{
    if(op==='probe'){
      calls.push(data.side)
      s[data.side].verified=true
    }else assert.equal(op,'status')
    return s
  }
  assert.equal(next(s),'pair_dot')
  s.dot.linked=true
  assert.equal(next(s),'await_subscription')
  s.dot.configured=true
  assert.equal(next(await probe(api,'dot')),'pair_grok')
  s.grok.configured=true
  assert.equal(next(await probe(api,'grok')),'scan')
  assert.deepEqual(calls,['dot','grok'])
  s.wechat=s.running=true
  assert.equal(next(s),'poll_pending')
  s.health.last=Date.now()
  assert.equal(next(s),'receiving')
})

test('repair is explicit, only a confirmed Grok failure allows retry',async()=>{
  const s=start()
  s.dot.configured=s.dot.verified=s.grok.configured=true
  let calls=0
  const api=async op=>{if(op==='probe'){calls++;s.grok.verified=true}return s}
  for(const state of ['unknown','waiting','timed_out','claimed']){
    s.health.grok={state}
    await assert.rejects(probe(api,'grok',true),/已有验证/)
  }
  s.health.grok={state:'failed'}
  await assert.rejects(probe(api,'grok'),/已有验证/)
  assert.equal(next(await probe(api,'grok',true)),'scan')
  await probe(api,'grok',true)
  assert.equal(calls,1)
})

test('local repair blocks URL or connector secret in hook password and checks fresh status',async()=>{
  const s=start()
  s.dot={configured:true,verified:true}
  s.grok.configured=true
  s.health.grok={state:'failed',at:1}
  const token=randomBytes(32).toString('hex'),url='https://api.grok.com/example',saved=[]
  const api=async(op,data)=>{
    if(op==='status')return structuredClone(s)
    if(op==='token')return {header:'Bearer '+token}
    if(op==='hook')saved.push(data)
  }
  await local('grok',api,async(request,page)=>{
    const validators=page.slice(page.indexOf('function validURL'),page.indexOf('if(form)form.oninput'))
    const {validURL,validKey}=new Function(validators+';return {validURL,validKey}')()
    assert.ok(validURL(url)&&!validURL('https://example.invalid')&&!validKey(url))
    assert.ok(validKey('Authorization: Bearer sample-token'))
    const send=key=>request('hook',undefined,undefined,{url,key})
    for(const bad of [url,'Bearer '+token])assert.equal((await send(bad)).status,403)
    s.health.grok.at=2
    assert.equal((await send('sample-token')).status,403)
    await request('done')
  })
  await local('grok',api,async request=>{
    assert.equal((await request('hook',undefined,undefined,{url,key:'sample-token'})).status,200)
  })
  assert.equal(saved.length,1)
})

test('approveDot validates and normalizes 8-character pairing code without exposing key',async()=>{
  const s=start()
  const codes=[]
  const api=async(op,data)=>{
    if(op==='approve_oauth'){codes.push(data.code);s.dot.linked=true;return {approved:true}}
    return s
  }
  await assert.rejects(approveDot(api,'bad'),/配对码/)
  const out=await approveDot(api,'ab23cd45')
  assert.equal(out.dot.linked,true)
  assert.deepEqual(codes,['AB23-CD45'])
  await assert.rejects(approveDot(api,'AB23-CD45'),/待授权/)
})
