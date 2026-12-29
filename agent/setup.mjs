import {existsSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {ensureSystemProxy} from './proxy.mjs'
ensureSystemProxy()
import {check,deploy,quota,fail,readRecord,unlock,openURL,inspectAccounts,writeClipboard,stageHookURL,commitHookKey} from './deploy.mjs'
import {select,client,configure,summary,task,probe,approveDot,next,canRepairGrok} from './flow.mjs'
import {handoff} from './handoff.mjs'

const state='.wrangler/agent.json'
const signupURL='https://dash.cloudflare.com/sign-up/workers-and-pages'
const usageText='用法 node agent/setup.mjs signup | accounts [--isolated-auth] | install [dot[=昵称]] [grok[=昵称]] [--isolated-auth] [--account=ID] | status | quota | approve-dot <配对码> | copy dot-key|grok-token | hook-url | hook-key | clear-clipboard | retry-grok | pair|task|verify dot|grok | scan | backup'

async function run([action,...rawArgs]){
  check(Number(process.versions.node.split('.')[0])>=24,'需要 Node.js 24 或更高版本。')
  if(action==='signup'&&!rawArgs.length){
    openURL(signupURL)
    return {signup:signupURL,opened:true}
  }
  if(action==='clear-clipboard'&&!rawArgs.length){
    writeClipboard('')
    return {cleared:true}
  }
  const isolatedAuth=rawArgs.includes('--isolated-auth')
  const accountFlag=rawArgs.find(a=>a.startsWith('--account='))
  const requestedAccount=accountFlag?accountFlag.slice(10):undefined
  const args=rawArgs.filter(a=>a!=='--isolated-auth'&&!a.startsWith('--account='))
  if(action==='accounts'&&!args.length&&!accountFlag)return inspectAccounts(isolatedAuth,state)

  check((action==='install')||
    (!isolatedAuth&&!accountFlag&&(
      (['status','quota','scan','backup','retry-grok','hook-url','hook-key'].includes(action)&&!args.length)||
      (action==='approve-dot'&&args.length===1)||
      (action==='copy'&&args.length===1&&['dot-key','grok-token'].includes(args[0]))||
      (['pair','task','verify'].includes(action)&&args.length===1&&['dot','grok'].includes(args[0]))
    )),usageText)

  const names=action==='install'?select(args):null
  check(names||existsSync(state),'没有找到本机记录，请先核对原安装目录。')
  const record=names?await deploy(state,{requestedAccount,isolatedAuth}):readRecord(state)
  check(record.complete,'部署未确认。请在此目录运行 install 只读核对资源。')
  if(action==='quota')return quota(record)
  if(action==='hook-url')return stageHookURL()
  if(action==='scan'){
    const q=await quota(record)
    check(q.risk!=='exhausted','免费时长已耗尽。北京时间 08:00 重置，请先排查共用额度的实例。')
    check(q.risk!=='shared','同一账户的其他实例占用较高，持续接收可能挤占免费额度。请先核对用量，暂不启动扫码。')
  }
  const key=unlock(record),api=client(record.origin,key)
  if(action==='copy'){
    if(args[0]==='dot-key')writeClipboard(key)
    else{
      const s=await api('status')
      check(s.names?.grok,'当前未启用 Grok。')
      writeClipboard((await api('token')).header)
    }
    return {copied:args[0]}
  }
  if(action==='hook-key'){
    await commitHookKey(api,async()=>{
      const latest=await api('status')
      return next(latest)==='pair_grok'||canRepairGrok(latest)
    })
    return summary(await api('status'),record)
  }
  if(action==='approve-dot')return summary(await approveDot(api,args[0]),record)
  if(action==='task')return task(await api('status'),record,args[0])
  if(['pair','backup','scan'].includes(action)){
    console.log('将打开本机临时页面，请在当前电脑操作。请勿分享页面或截图。')
    await handoff(action==='pair'?args[0]:action,api,record,key)
    if(action==='backup')return {origin:record.origin,closed:true}
  }
  let s=names?await configure(api,names,args.length>0):action==='retry-grok'?await probe(api,'grok',true):action==='verify'?await probe(api,args[0]):await api('status')
  if(action==='scan'&&s.wechat&&s.running&&!s.health?.last){
    for(let n=0;n<3&&!s.health?.last;n++){await wait(2500);s=await api('status')}
  }
  const result=summary(s,record)
  console.log(JSON.stringify(result))
  if((action==='verify'&&!s[args[0]].verified)||(action==='retry-grok'&&!s.grok.verified))process.exitCode=2
}
run(process.argv.slice(2)).then(result=>{if(result)console.log(JSON.stringify(result))}).catch(fail)
