import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {storage} from './local.mjs'
import {Engine} from '../src/engine.mjs'
import {receive,validNames,remember,flush} from '../src/route.mjs'
import {rpc} from '../src/mcp.mjs'
import {readBlock,fileResponse} from '../src/media/read.mjs'
import {parts,openaiFile} from '../src/wechat.mjs'
import {hookAddress} from '../src/events.mjs'
import {nextCron,validRecurringCron,manageSchedule} from '../src/schedule.mjs'
import {zipSync,strToU8} from 'fflate'
import {cellText} from '../src/media/workbook.mjs'

test('single-row XLSX includes B1 and shared strings without executing formulas or reading hidden sheets',()=>{
  const book=sheet=>zipSync({
    'xl/workbook.xml':strToU8('<workbook><sheet name="清单" r:id="one"/><sheet state="hidden" r:id="two"/></workbook>'),
    'xl/_rels/workbook.xml.rels':strToU8('<Relationships><Relationship Id="one" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="two" Target="worksheets/sheet2.xml"/></Relationships>'),
    'xl/sharedStrings.xml':strToU8('<sst><si><r><t>甲</t></r><r><t>乙</t></r></si></sst>'),
    'xl/worksheets/sheet1.xml':strToU8(sheet),
    'xl/worksheets/sheet2.xml':strToU8('<row><c r="A1"><v>hidden</v></c></row>')
  })
  const text=cellText(book('<row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>78431</v></c><c r="C1"><f>EXTERNAL()</f><v>3</v></c></row>'))
  assert.match(text,/A1 "甲乙"\nB1 "78431"\nC1 "3"/)
  assert.doesNotMatch(text,/hidden|EXTERNAL/)
  assert.throws(()=>cellText(book('<!DOCTYPE x><x/>')))
  assert.throws(()=>cellText(book('<row>'+('a'.repeat(530000))+'</row>')))
})


const origin='https://local.invalid',names={dot:'星星',grok:'月亮'}
const session={base_url:'https://ilinkai.weixin.qq.com',ilink_user_id:'user',ilink_bot_id:'bot',since:Date.now()-10000,bot_token:'mock'}
const aes=randomBytes(16)
const file={type:4,file_item:{file_name:'样例.txt',media:{encrypt_query_param:'fake',aes_key:aes.toString('hex')}}}
let seq=7500000000000000000n
function msg(text,...files){
  return {from_user_id:'user',to_user_id:'bot',message_id:String(++seq),create_time_ms:Date.now(),
    context_token:'private context',item_list:[...(text?[{type:1,text_item:{text}}]:[]),...files]}
}
function fixture(net=async()=>{throw Error('unexpected network')},chosen=names){
  const b=new Engine({storage:storage()},{ADMIN_KEY:randomBytes(32).toString('hex')},async()=>true,net)
  const db=b.db
  db.put('config',{origin,names:chosen,running:true})
  db.put('session',session)
  db.put('dot',{verified:1,pin:'sub1',grant:'grant'})
  db.put('sub',{id:'sub1',url:'https://connectors.api.openai.com/mock',secret:'whsec_'+randomBytes(32).toString('base64')})
  db.put('grok',{verified:1,version:'v',token:'local',url:'https://api2.cursor.sh/hook',key:'fake'})
  const push=(...args)=>receive(db,msg(...args),session,chosen)
  return {b,db,push,latest:side=>db.get(db.get('focus').turns[side]?.id??'none')}
}
const args=j=>({event_id:j.id,nonce:j.nonce})
async function call(b,side,name,a){
  const r=await rpc(b,new Request(origin,{method:'POST',body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',
    params:{name:'bridge_owner_'+name,arguments:a}})}),side)
  return r.json()
}

test('strict owner, unique names, single assistant, int64 dedup, encrypted rows',()=>{
  assert(!validNames({dot:'小',grok:'小张'}))
  assert(!validNames({dot:'@张'}))
  assert(!validNames({dot:'两位'}))
  assert(!validNames({dot:'两位助手',grok:'小克'}))
  const {db,push,latest}=fixture(undefined,{dot:'小李'})
  for(const override of [{group_id:'g'},{from_user_id:'x'},{to_user_id:''},{context_token:null},{create_time_ms:1},{message_type:2}])
    receive(db,{...msg('不应出现'),...override},session,names)
  assert.equal(db.ready().length,0)
  const m=msg('一条私信')
  for(let n=0;n<2;n++)receive(db,m,session,{dot:'小李'})
  assert.equal(db.ready().length,1)
  assert.equal(latest('dot').text,'一条私信')
  assert(!latest('grok'))
  push('@其他 隐私')
  assert.equal(db.get(db.ready().at(-1)).side,'system')
  for(const {v} of db.sql.exec('SELECT v FROM vault'))assert(!Buffer.from(v).includes('一条私信'))
})

test('latest committed answer only, no cross-talk, named edits and topic reset',()=>{
  const {db,push,latest}=fixture()
  push('餐厅有哪些')
  const old=latest('dot')
  remember(db,old,'旧餐厅')
  remember(db,latest('grok'),'另一位的内容')
  push('@星星 展开讲讲')
  assert.match(latest('dot').text,/旧餐厅/)
  assert.doesNotMatch(latest('dot').text,/另一位的内容/)
  remember(db,old,'迟到')
  push('换个说法')
  assert(!latest('grok'))
  assert.doesNotMatch(latest('dot').text,/迟到|旧餐厅/)
  remember(db,latest('dot'),'首'+'😀'.repeat(1500)+'尾')
  push('不要太长')
  assert.match(latest('dot').text,/首.*….*尾/u)
  push('新话题')
  assert(!db.get('focus'))
  push('今天天气')
  assert(latest('dot')&&latest('grok'))
})

test('sticky mention, both pairing orders, private file follow-up and bad upload invalidation',()=>{
  const {db,push,latest}=fixture()
  push('@月亮');push('',file);push('提取内容')
  assert.equal(latest('grok').file.kind,'txt')
  assert(!latest('dot'))
  push('今天天气')
  assert(latest('grok')&&!latest('dot'))
  assert(!latest('grok').file)
  push('刚才的文件是什么')
  assert(latest('grok').file.kind==='txt'&&!latest('dot'))
  const id=latest('grok').id
  push('@星星 翻译一下')
  assert.equal(latest('grok').id,id)
  push('@星星 请分析这张图');push('',file)
  assert.equal(latest('dot').text,'请分析这张图')
  assert(!latest('grok'))
  push('@两位')
  push('',file,file);flush(db,names)
  assert.equal(latest('dot').file.items.length,2)
  assert.equal(latest('grok').file.items.length,2)
  push('',{type:4,file_item:{}})
  assert(!db.get('asset'))
})

test('a named caption arriving before its image cannot expose it to the other assistant or reuse an older file',()=>{
  const photo={type:2,image_item:{media:file.file_item.media}}
  for(const armed of [true,false]){
    const {db,push,latest}=fixture()
    push('@星星 读文档',file)
    if(armed)push('@星星')
    const caption=msg('@星星 只读这张图里的四位数字，回传文本文件')
    const image=msg('',photo)
    image.create_time_ms=caption.create_time_ms-100
    receive(db,caption,session,names)
    receive(db,image,session,names)
    flush(db,names)
    assert(!latest('grok'))
    assert.equal(latest('dot').file.kind,'image')
    assert.match(latest('dot').text,/四位数字/)
    assert.doesNotMatch(latest('dot').text,/读文档/)
    push('今天天气')
    assert(latest('dot')&&!latest('grok'))
    push('@两位')
    push('今天天气')
    assert(latest('dot')&&latest('grok'))
  }
})

test('continuous session mode: default both, @ChatGPT sticky, @Grok switch, @两位/新话题 reset, 15m timeout, proactive isolation',()=>{
  const duo={dot:'ChatGPT',grok:'Grok'}
  const {db,push,latest}=fixture(undefined,duo)

  // Initial state: dual-assistant replies.
  push('周末去哪玩')
  assert(latest('dot')&&latest('grok'))
  assert(!db.get('sticky'))

  // @ChatGPT enters ChatGPT exclusive session; subsequent non-heuristic follow-ups and independent questions stay on ChatGPT.
  push('@ChatGPT 以前做过运动计划吗')
  assert(latest('dot')&&!latest('grok'))
  remember(db,latest('dot'),'包括半蹲和鸟狗式。')
  push('你能生成那些动作的视频给我吗？')
  assert(latest('dot')&&!latest('grok'))
  assert.match(latest('dot').text,/半蹲和鸟狗式/)
  push('今天有什么新闻')
  assert(latest('dot')&&!latest('grok'))

  // Background proactive push from Grok does not hijack ChatGPT exclusive session.
  remember(db,{id:'wx_proactive_1',side:'grok',proactive:true},'Grok 简报：新芯片发布')
  push('再聊一条科技消息')
  assert(latest('dot')&&!latest('grok'))
  assert.match(latest('dot').text,/今天有什么新闻/)
  assert.doesNotMatch(latest('dot').text,/新芯片发布/)

  // Immediate explicit @Grok after a proactive push switches to Grok with that push context.
  remember(db,{id:'wx_proactive_2',side:'grok',proactive:true},'Grok 快讯：电池突破')
  push('@Grok 展开讲讲')
  assert(latest('grok')&&!latest('dot'))
  assert.match(latest('grok').text,/电池突破/)
  push('顺便查下天气')
  assert(latest('grok')&&!latest('dot'))

  // Standalone @两位 restores dual-assistant mode.
  push('@两位')
  assert(!db.get('sticky')&&!db.get('focus'))
  push('恢复后的第一个问题')
  assert(latest('dot')&&latest('grok'))

  // Standalone @ChatGPT enters exclusive session immediately without 6s delay for plain text.
  push('@ChatGPT')
  assert.equal(db.get('sticky').to,'dot')
  push('单发点名后的问题')
  assert(latest('dot')&&!latest('grok'))

  // @两位 with inline text immediately restores dual-assistant mode and dispatches to both.
  push('＠两位 同时问两个助手')
  assert(!db.get('sticky'))
  assert.equal(latest('dot').text,'同时问两个助手')
  assert.equal(latest('grok').text,'同时问两个助手')

  // 新话题 also exits exclusive session and restores dual-assistant mode.
  push('@Grok 单独聊一下')
  assert(latest('grok')&&!latest('dot'))
  push('新话题')
  assert(!db.get('sticky')&&!db.get('focus'))
  push('新话题后的问题')
  assert(latest('dot')&&latest('grok'))

  // 15 minutes without a new message automatically restores dual-assistant mode; activity within 15m refreshes TTL.
  const t0=Date.now()
  receive(db,{...msg('@ChatGPT 开始计时'),create_time_ms:t0},session,duo,t0)
  assert(latest('dot')&&!latest('grok'))
  const t10=t0+10*60000
  receive(db,{...msg('10分钟内续期'),create_time_ms:t10},session,duo,t10)
  assert(latest('dot')&&!latest('grok'))
  assert.equal(db.get('sticky').until,t10+15*60000)
  const t24=t10+14*60000
  receive(db,{...msg('续期后第14分钟仍在专属会话'),create_time_ms:t24},session,duo,t24)
  assert(latest('dot')&&!latest('grok'))
  const t40=t24+15*60000+1000
  receive(db,{...msg('超过15分钟无新消息'),create_time_ms:t40},session,duo,t40)
  assert(latest('dot')&&latest('grok'))
  assert(!db.get('sticky'))
})

test('synthetic QR + atomic poll + expiry, cursor and timeouts',async()=>{
  const m=msg('@星星 提问')
  let expired=false
  const {b,db}=fixture(async url=>{
    if(url.endsWith('get_qrcode_status?qrcode=code'))return Response.json({status:'confirmed',...session,baseurl:session.base_url})
    if(expired)return Response.json({ret:-14})
    m.create_time_ms=Date.now()
    return new Response(JSON.stringify({msgs:[m],get_updates_buf:'new'}).replace('"'+m.message_id+'"',m.message_id))
  })
  await b.admin({action:'logout'},origin)
  db.put('qr',{code:'code'})
  assert.equal((await (await b.admin({action:'scan'},origin)).json()).scan,'confirmed')
  await b.poll(1000);await b.poll(1000)
  assert.equal(db.get('cursor'),'new')
  assert.equal(db.ready().length,1)
  expired=true
  await b.poll(1000)
  assert(!db.get('session')&&!db.get('config').running)
  assert.equal(b.status().health.poll,'expired')
  const before=b.status()
  expired=false
  db.put('qr',{code:'code'})
  assert.equal((await (await b.admin({action:'scan'},origin)).json()).scan,'confirmed')
  const after=b.status()
  assert(after.running&&after.wechat&&!after.health.last&&!after.health.poll)
  assert.deepEqual(after.names,before.names)
  assert.deepEqual(after.dot,before.dot)
  assert.deepEqual(after.grok,before.grok)
  await b.poll(1000)
  assert.equal(b.status().health.poll,'ok')
})

test('Grok direct webhook contains no message, MCP claim is single-use, reply races and wrong pairs',async()=>{
  const sent=[]
  let hook
  const {b,push,latest,db}=fixture(async(url,init)=>{
    if(url.endsWith('/hook')){hook=JSON.parse(init.body);return Response.json({})}
    sent.push(JSON.parse(init.body).msg)
    return Response.json({ret:0})
  })
  push('@月亮 私人内容')
  const j=latest('grok'),a=args(j)
  await b.run(j.id)
  assert.deepEqual(hook,{...a,kind:'wechat'})
  assert((await call(b,'dot','reply',{...a,reply:'x'})).error)
  assert((await call(b,'grok','claim',{...a,nonce:'wrong'})).error)
  assert((await call(b,'grok','reply',{...a,reply:'x'})).error)
  assert.match((await call(b,'grok','claim',a)).result.content[0].text,/私人内容/)
  assert((await call(b,'grok','claim',a)).error)
  await Promise.all([1,2].map(()=>call(b,'grok','reply',{...a,reply:'收到'})))
  assert.equal(sent.length,1)
  assert.equal(sent[0].item_list[0].text_item.text,'月亮：收到')
  assert.equal(sent[0].to_user_id,'user')
  assert.equal(sent[0].context_token,'private context')
  assert(!db.get(j.id))
  assert(parts('月亮','😀'.repeat(4050)).every(i=>Array.from(i.text_item.text).length<=2000))
})

test('Grok-only follow-up retains the generated number across an unknown receipt, without replay',async()=>{
  let sends=0
  const {b,db,push,latest}=fixture(async url=>{
    if(url.endsWith('/hook'))return Response.json({})
    sends++
    throw Error('ack lost')
  },{dot:'ChatGPT',grok:'Grok'})
  push('@Grok 随机生成一个四位数，只回复数字')
  const first=latest('grok')
  await b.run(first.id)
  await call(b,'grok','claim',args(first))
  const a={...args(first),reply:'4218'}
  await call(b,'grok','reply',a)
  assert.equal(db.get('health').grok.state,'unknown')
  assert.equal(db.get('health').grok.reason,'transport')
  assert((await call(b,'grok','reply',a)).error)
  push('继续计算，把刚才的结果加一，只回复数字')
  const next=latest('grok')
  assert(!latest('dot'))
  await b.run(next.id)
  const claim=await call(b,'grok','claim',args(next))
  const {text}=JSON.parse(claim.result.content[0].text)
  assert.match(text,/"answer":"4218"/)
  assert.doesNotMatch(text,/上轮尚无回复/)
  assert.match(text,/本轮问题：继续计算/)
  assert(next.hasPriorAnswer)
  assert.equal(sends,1)
  push('@ChatGPT 继续计算')
  assert.doesNotMatch(latest('dot').text,/4218/)
})

test('an immediate follow-up sees the pending answer and a late ACK cannot overwrite the new turn',async()=>{
  const ack=Promise.withResolvers(),started=Promise.withResolvers()
  const {b,push,latest,db}=fixture(async url=>{
    if(url.endsWith('/mock'))return Response.json({})
    started.resolve()
    return ack.promise
  })
  push('@星星 给一个数')
  const j=latest('dot')
  await b.run(j.id)
  const pending=call(b,'dot','reply',{...args(j),reply:'3561'})
  await started.promise
  push('继续计算，加一')
  assert.match(latest('dot').text,/"answer":"3561"/)
  ack.resolve(Response.json({ret:0}))
  await pending
  assert(!db.get('focus').turns.dot.answer)
  assert(!db.get('focus').turns.dot.generated)
  assert.equal(db.get('health').dot.state,'sent')
})

test('WeChat acknowledgement distinguishes explicit success, empty acceptance and ambiguous responses',async()=>{
  for(const [raw,state] of [
    ['{"message_id":7500000000000000123}','numbered'],['{"message_id":"732109"}','numbered'],
    ['{"message_id":"0"}','unknown'],['{"message_id":11,"error":"bad"}','unknown'],
    ['{"message_id":11,"errcode":55}','failed'],
    ['{"ret":0}','sent'],['{"ret":"0"}','sent'],['','accepted'],['{}','accepted'],
    ['{"errcode":0}','accepted'],['{"ret":0,"errcode":42}','failed'],
    ['{"ret":false}','unknown'],['{"error":"bad"}','unknown'],['<html>','unknown']
  ]){
    let sends=0
    const {b,db,push,latest}=fixture(async url=>{
      if(url.endsWith('/mock'))return new Response(null,{status:200})
      sends++
      return new Response(raw)
    })
    push('@星星 测试')
    const j=latest('dot')
    await b.run(j.id)
    const a={...args(j),reply:'来自星星'}
    await call(b,'dot','reply',a)
    assert.equal(db.get('health').dot.state,state,raw)
    const answer=db.get('focus').turns.dot.answer
    assert.equal(answer,['sent','accepted','numbered'].includes(state)?a.reply:undefined,raw)
    assert.equal(db.get('focus').turns.dot.generated,state==='unknown'?a.reply:undefined,raw)
    assert((await call(b,'dot','reply',a)).error)
    assert.equal(sends,1)
  }
})

test('explicit 429 backoff, unknown WeChat outcome is never repeated and no fallback',async()=>{
  let sent=0,attempts=0
  const {b,db,push,latest}=fixture(async url=>{
    if(url.endsWith('/mock'))return new Response(null,{status:++attempts===1?429:200})
    sent++;throw Error('timeout')
  })
  push('@星星 提问')
  const j=latest('dot')
  await b.run(j.id)
  assert.equal(db.get(j.id).phase,'queued')
  assert(db.deadline()>Date.now())
  await b.run(j.id)
  const a={...args(j),reply:'答复'}
  await call(b,'dot','reply',a)
  assert((await call(b,'dot','reply',a)).error)
  assert.equal(sent,1)
  assert.equal(db.get('health').dot.state,'unknown')
  assert(!latest('grok'))
})

test('inbound encrypted PNG with trailing bytes, large UTF8, document conversion and binary fallback',async()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  async function block(kind,bytes){
    const cipher=createCipheriv('aes-128-ecb',aes,null)
    const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()])
    const out=await readBlock({kind,key:aes.toString('hex'),token:'token'},async()=>new Response(encrypted),{},
      async()=>({format:'markdown',data:'完整正文'}))
    return (await fileResponse(1,{content:[out]}).json()).result.content[0]
  }
  assert.equal((await block('image',Buffer.concat([png,Buffer.alloc(24)]))).data,png.toString('base64'))
  const jpeg=Buffer.from('ffd8ffc0000b080001000101011100ffda0008010100003f0001ffd9','hex')
  assert.equal((await block('image',Buffer.concat([jpeg,Buffer.alloc(16)]))).data,jpeg.toString('base64'))
  await assert.rejects(block('image',png.subarray(0,40)))
  const text='中文'.repeat(50000)
  assert.equal((await block('txt',Buffer.from(text))).text,text)
  assert.match((await block('pdf',Buffer.from('%PDF-abc'))).text,/完整正文/)
  assert.equal((await block('file',Buffer.from([0,1,2]))).resource.blob,'AAEC')
})

test('both upload routes deliver exactly once through a validated CDN, preserving filename and bytes',async()=>{
  globalThis.FixedLengthStream=class extends TransformStream {
    constructor(size){
      let length=0
      super({transform(piece,controller){length+=piece.length;controller.enqueue(piece)},flush(){assert.equal(length,size)}})
    }
  }
  assert.throws(()=>hookAddress('https://example.org/hook'))
  assert.throws(()=>openaiFile({file_id:'x',download_url:'https://files.openai.com.example.org/a?q=1'}))
  const sent=[]
  let key
  const {b,push,latest}=fixture(async(url,init)=>{
    if(url.startsWith('https://files.openai.com/'))return new Response('artifact')
    if(url.endsWith('getuploadurl')){
      key=Buffer.from(JSON.parse(init.body).aeskey,'hex')
      return Response.json({upload_param:'token'})
    }
    if(url.includes('/c2c/upload')){
      const cipher=createDecipheriv('aes-128-ecb',key,null)
      assert.equal(Buffer.concat([cipher.update(Buffer.from(await new Response(init.body).arrayBuffer())),cipher.final()]).toString(),'artifact')
      return new Response(null,{headers:{'x-encrypted-param':'cdn'}})
    }
    if(url.endsWith('sendmessage'))sent.push(JSON.parse(init.body).msg.item_list[0])
    return Response.json({ret:0})
  })
  push('请交付文件')
  const d=latest('dot'),g=latest('grok')
  await b.run(d.id);await b.run(g.id)
  await call(b,'dot','image',{...args(d),file:{file_id:'new',file_name:'作品.txt',download_url:'https://files.openai.com/x?file=1'}})
  await call(b,'grok','claim',args(g))
  const ticket=JSON.parse((await call(b,'grok','upload',{...args(g),filename:'作品.txt',sha256:createHash('sha256').update('artifact').digest('hex')})).result.content[0].text)
  const put=authorization=>b.fetch(new Request(ticket.url,{method:'PUT',headers:{authorization},body:'artifact'}))
  assert.equal((await put('wrong')).status,403)
  assert.equal((await (await put(ticket.authorization)).json()).status,'sent')
  assert.equal((await put(ticket.authorization)).status,403)
  assert.deepEqual(sent.map(i=>i.file_item.file_name),['作品.txt','作品.txt'])
  push('@月亮 另一个文件')
  const second=latest('grok')
  await b.run(second.id)
  await call(b,'grok','claim',args(second))
  const again=JSON.parse((await call(b,'grok','upload',{...args(second),filename:'new.bin',sha256:'0'.repeat(64)})).result.content[0].text)
  const bad=await b.fetch(new Request(again.url,{method:'PUT',headers:{authorization:again.authorization},body:'artifact'}))
  assert.equal((await bad.json()).status,'failed')
  assert.equal(sent.length,2)
})

test('a late timeout identifies its original request without overwriting a newer transfer',()=>{
  const {b,db,push,latest}=fixture()
  push('@星星 旧问题')
  const old={...latest('dot'),until:Date.now()-1}
  push('@星星 新问题')
  b.finish(latest('dot'),'numbered')
  b.failure(old)
  assert.equal(db.get('health').dot.state,'numbered')
  const notice=db.ready().map(k=>db.get(k)).find(x=>x.side==='system')
  assert.match(notice.text,/北京时间 \d\d:\d\d.*15 分钟/)
})

test('revocation, replay after pause and failed explicit routes never reach the other assistant',async()=>{
  let count=0
  const {db,b,push,latest}=fixture(async()=>{count++;return Response.json({})})
  b.grantOK=async()=>false
  push('@星星 发给自己')
  const first=latest('dot')
  await b.run(first.id)
  assert.equal(count,0)
  assert.equal(db.get('health').dot.state,'failed')
  assert(!latest('grok'))
  push('@月亮 问题')
  const next=latest('grok')
  await b.run(next.id)
  await b.admin({action:'pause'},origin)
  assert((await call(b,'grok','claim',args(next))).error)
  assert.equal(count,1)
  assert(!db.get('focus'))
})

// These checks only exercise the local queue and byte limits, never external services.
test('synthetic burst is deduplicated and drains eight jobs per alarm',async()=>{
  const ids=[]
  const {b,db}=fixture(async (url,init)=>{
    const body=JSON.parse(init.body)
    ids.push(body.eventId??body.event_id)
    return new Response(null,{status:200})
  })
  for(let n=0;n<64;n++){
    const m=msg('独立测试问题 '+n)
    receive(db,m,session,names)
    receive(db,m,session,names)
  }
  for(let n=1;n<=16;n++){
    await b.alarm()
    assert.equal(ids.length,8*n)
  }
  assert.equal(new Set(ids).size,128)
  assert(ids.every(id=>id&&db.get(id)?.phase==='waiting'))
  assert.equal(db.ready().length,0)
})

test('media accepts exactly 100 MiB in Node and rejects one byte over before reading',{skip:process.env.DUO_LARGE_TEST!=='1'},async()=>{
  const {collect}=await import('../src/media/stream.mjs')
  const {descriptor}=await import('../src/media/attachment.mjs')
  const limit=100*1024*1024
  const item=len=>({type:4,file_item:{...file.file_item,len}})
  assert.equal(descriptor(item(limit)).kind,'txt')
  assert.throws(()=>descriptor(item(limit+1)))
  const piece=Buffer.alloc(1024*1024,0x2a)
  let count=0
  const body=new ReadableStream({pull(c){
    c.enqueue(piece)
    if(++count===100)c.close()
  }})
  const result=await collect(new Response(body,{headers:{'content-length':String(limit)}}))
  assert.equal(result.length,limit)
  assert.equal(result.at(-1),0x2a)
  const trace={}
  await assert.rejects(collect(new Response('x',{headers:{'content-length':String(limit+1)}}),trace))
  assert.equal(trace.stage,'size')
})

test('native scheduled proactive push delivers text, PNG image and file on both ChatGPT and Grok with push_key dedup and follow-up',async()=>{
  globalThis.FixedLengthStream??=class extends TransformStream {
    constructor(size){
      let length=0
      super({transform(piece,controller){length+=piece.length;controller.enqueue(piece)},flush(){assert.equal(length,size)}})
    }
  }
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const sent=[]
  const {b,db,push,latest}=fixture(async(url,init)=>{
    if(url.startsWith('https://files.openai.com/img'))return new Response(png)
    if(url.startsWith('https://files.openai.com/doc'))return new Response('日报正文')
    if(url.endsWith('getuploadurl'))return Response.json({upload_param:'token'})
    if(url.includes('/c2c/upload')){await new Response(init.body).arrayBuffer();return new Response(null,{headers:{'x-encrypted-param':'cdn'}})}
    if(url.endsWith('/mock')||url.endsWith('/hook'))return Response.json({})
    if(url.endsWith('sendmessage'))sent.push(JSON.parse(init.body).msg)
    return Response.json({ret:0})
  })
  const callDot=(name,a)=>rpc(b,new Request(origin,{method:'POST',headers:{'x-grant':'grant','x-proof':'p'},
    body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'bridge_owner_'+name,arguments:a}})}),'dot','grant').then(r=>r.json())

  // Before owner's first WeChat message, proactive push cleanly reports no_context.
  const noCtx=JSON.parse((await callDot('push',{push_key:'early-1',text:'早安'})).result.content[0].text)
  assert.equal(noCtx.status,'no_context')
  assert.equal(sent.length,0)

  // First WeChat message activates context_token.
  push('激活推送')
  assert.equal(b.status().pushReady,true)

  // ChatGPT native scheduled task pushes text, PNG image and TXT file.
  const dText=JSON.parse((await callDot('push',{push_key:'dot-20261229-txt',text:'今日早报：一切正常'})).result.content[0].text)
  assert.equal(dText.status,'sent')
  const dDup=JSON.parse((await callDot('push',{push_key:'dot-20261229-txt',text:'今日早报：重复'})).result.content[0].text)
  assert.equal(dDup.duplicate,true)
  assert.equal(sent.length,1)
  assert.equal(sent[0].item_list[0].text_item.text,'星星：今日早报：一切正常')

  const dImg=JSON.parse((await callDot('push_file',{push_key:'dot-20261229-img',
    file:{file_id:'f1',file_name:'chart.png',download_url:'https://files.openai.com/img?sig=1'}})).result.content[0].text)
  assert.equal(dImg.status,'sent')
  assert.equal(sent.at(-1).item_list[0].type,2)

  const dFile=JSON.parse((await callDot('push_file',{push_key:'dot-20261229-doc',
    file:{file_id:'f2',file_name:'日报.txt',download_url:'https://files.openai.com/doc?sig=1'}})).result.content[0].text)
  assert.equal(dFile.status,'sent')
  assert.equal(sent.at(-1).item_list[0].type,4)
  assert.equal(sent.at(-1).item_list[0].file_item.file_name,'日报.txt')

  // Grok native scheduled routine pushes text, PNG image and TXT file.
  const gText=JSON.parse((await call(b,'grok','push',{push_key:'grok-20261229-txt',text:'科技简报第一条：新架构发布'})).result.content[0].text)
  assert.equal(gText.status,'sent')
  assert.equal(sent.at(-1).item_list[0].text_item.text,'月亮：科技简报第一条：新架构发布')

  // Immediate WeChat follow-up naturally targets Grok with the pushed text as context.
  push('展开讲讲')
  assert(!latest('dot'))
  assert.match(latest('grok').text,/科技简报第一条/)

  for(const [keyName,name,bytes,expectedType] of [
    ['grok-20261229-img','卡片.png',png,2],
    ['grok-20261229-file','纪要.txt',Buffer.from('会议纪要内容'),4]
  ]){
    const ticket=JSON.parse((await call(b,'grok','push_upload',{push_key:keyName,filename:name,
      sha256:createHash('sha256').update(bytes).digest('hex')})).result.content[0].text)
    const put=await b.fetch(new Request(ticket.url,{method:'PUT',headers:{authorization:ticket.authorization},body:bytes}))
    assert.equal((await put.json()).status,'sent')
    assert.equal(sent.at(-1).item_list[0].type,expectedType)
  }

  // Revoked grant blocks ChatGPT proactive push; unlink blocks Grok proactive push.
  b.grantOK=async()=>false
  assert((await callDot('push',{push_key:'dot-revoked',text:'不应送达'})).error)
  await b.admin({action:'pause'},origin)
  const pausedOut=JSON.parse((await call(b,'grok','push',{push_key:'grok-paused',text:'暂停中'})).result.content[0].text)
  assert.equal(pausedOut.status,'paused')
})

test('WeChat natural language schedule creation, cron validation, wakeup dispatch and cleanup',async()=>{
  const base=Date.parse('2026-12-29T01:00:00Z') // 09:00 Beijing
  assert.equal(nextCron('30 9 * * *',base,480),Date.parse('2026-12-29T01:30:00Z'))
  assert.throws(()=>validRecurringCron('*/5 * * * *',base,480))
  assert.equal(validRecurringCron('*/15 * * * *',base,480),Date.parse('2026-12-29T01:15:00Z'))

  const hooks=[],sent=[]
  const {b,db,push,latest}=fixture(async(url,init)=>{
    if(url.endsWith('/hook')){hooks.push(JSON.parse(init.body));return Response.json({})}
    if(url.endsWith('sendmessage'))sent.push(JSON.parse(init.body).msg)
    return Response.json({ret:0})
  })
  push('@月亮 1分钟后提醒我喝水')
  const j=latest('grok'),a=args(j)
  await b.run(j.id)
  await call(b,'grok','claim',a)
  const created=JSON.parse((await call(b,'grok','schedule',{...a,action:'create',title:'喝水提醒',prompt:'提醒本人喝水',delay_minutes:0.5})).result.content[0].text)
  assert.equal(created.status,'scheduled')
  assert.equal(b.status().schedules,1)
  await call(b,'grok','reply',{...a,reply:'已设置提醒'})
  assert.equal(sent.length,1)

  // Fast-forward due time and trigger alarm wakeup.
  const entry=db.get('sched:'+created.schedule_id)
  db.put('sched:'+created.schedule_id,{...entry,due:Date.now()-10},null,Date.now()-10)
  await b.alarm()
  await b.alarm()
  assert.equal(b.status().schedules,0)
  assert.equal(hooks.length,2)
  const wake={event_id:hooks[1].event_id,nonce:hooks[1].nonce}
  const claimed=JSON.parse((await call(b,'grok','claim',wake)).result.content[0].text)
  assert.equal(claimed.scheduled,true)
  assert.match(claimed.text,/喝水提醒/)
  await call(b,'grok','push',{push_key:'wake-water-1',text:'该喝水啦'})
  assert.equal(sent.length,2)
  assert(!db.get(wake.event_id))

  // Recurring schedule advances on pause/start and clears on unlink.
  manageSchedule(db,'grok',{action:'create',title:'早报',prompt:'每日早报',cron:'0 8 * * *'})
  assert.equal(b.status().schedules,1)
  await b.admin({action:'pause'},origin)
  assert.equal(b.status().schedules,1)
  await b.admin({action:'unlink',side:'grok'},origin)
  assert.equal(b.status().schedules,0)
})
