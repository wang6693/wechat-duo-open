import {existsSync} from 'node:fs'
import {check,deploy,quota,fail,readRecord,unlock} from './deploy.mjs'
import {select,client,configure,summary,task,probe} from './flow.mjs'
import {handoff} from './handoff.mjs'

const state='.wrangler/agent.json'
async function run([action,...args]){
  check(Number(process.versions.node.split('.')[0])>=24,'需要 Node.js 24 或更高版本。')
  check(action==='install'||action==='retry-grok'&&!args.length||(['status','quota','scan','backup'].includes(action)&&!args.length)||
    ['pair','task','verify'].includes(action)&&args.length===1&&['dot','grok'].includes(args[0]),
    '用法 node agent/setup.mjs install [dot] [grok] | status | quota | retry-grok | pair|task|verify dot|grok | scan | backup')
  const names=action==='install'?select(args):null
  check(names||existsSync(state),'没有找到本机记录，请先核对原安装目录。')
  const record=names?await deploy(state):readRecord(state)
  check(record.complete,'部署未确认。请在此目录运行 install 只读核对资源。')
  if(action==='quota')return quota(record)
  if(action==='scan'){
    const q=await quota(record)
    check(q.risk!=='exhausted','免费时长已耗尽。北京时间 08:00 重置，请先排查共用额度的实例。')
    check(q.risk!=='shared','同一账户的其他实例占用较高，持续接收可能挤占免费额度。请先核对用量，暂不启动扫码。')
  }
  const key=unlock(record),api=client(record.origin,key)
  if(action==='task')return task(await api('status'),record,args[0])
  if(['pair','backup','scan'].includes(action)){
    console.log('将打开本机临时页面，请在当前电脑操作。请勿分享页面或截图。')
    await handoff(action==='pair'?args[0]:action,api,record,key)
    if(action==='backup')return {origin:record.origin,closed:true}
  }
  const s=names?await configure(api,names,args.length>0):action==='retry-grok'?await probe(api,'grok',true):action==='verify'?await probe(api,args[0]):await api('status')
  const result=summary(s,record)
  console.log(JSON.stringify(result))
  if((action==='verify'&&!s[args[0]].verified)||(action==='retry-grok'&&!s.grok.verified))process.exitCode=2
}
run(process.argv.slice(2)).then(result=>{if(result)console.log(JSON.stringify(result))}).catch(fail)
