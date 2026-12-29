import {check,SetupError} from './deploy.mjs'
import {validNames,sides} from '../src/route.mjs'
import {instructions} from '../public/instructions.js'
import {setTimeout as wait} from 'node:timers/promises'

export function select(args){
  const names={dot:'ChatGPT',grok:'Grok'}
  if(args.length){
    for(const arg of args)check(/^(dot|grok)(=[^=]+)?$/.test(arg),'用法 install [dot[=昵称]] [grok[=昵称]] [--isolated-auth] [--account=ID]')
    for(const side of sides){
      const chosen=args.filter(v=>v.split('=')[0]===side)
      check(chosen.length<2,'请勿重复选择助手。')
      if(!chosen.length)delete names[side]
      else if(chosen[0].includes('='))names[side]=chosen[0].split('=')[1]
    }
  }
  check(validNames(names),'昵称需符合要求，两个昵称不得互为前缀。')
  return names
}
export function client(origin,key,send=fetch,sleep=wait){
  return async(action,data={})=>{
    let res
    // A new workers.dev route can lag behind the deployment API. Never replay mutations.
    for(let attempt=0;;attempt++){
      try{
        res=await send(origin+'/admin',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+key,
        'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(35000),body:JSON.stringify({...data,action})})
        if(action!=='status'||![404,502,503,504].includes(res.status)||attempt===6)break
        await res.body?.cancel()
      }catch{
        if(action!=='status'||attempt===6)throw new SetupError('网络结果未知。请先运行 status 检查进度，勿重复提交。')
      }
      await sleep(Math.min(15000,2000*2**attempt))
    }
    if(res.status===500)throw new SetupError('管理服务 HTTP 500。请用 quota 检查免费运行时长和 Worker 错误，不要重新部署。')
    if(res.status===429)throw new SetupError('管理服务受限。请检查 Durable Objects 免费额度，勿重复提交。')
    check(res.ok,'管理服务返回 HTTP '+res.status+'。请检查当前安装的状态和绑定，勿重复提交。')
    return res.json()
  }
}
export async function configure(api,names,explicit){
  let s=await api('status')
  check(!s.missing?.length,'部署缺少绑定，请先检查 Cloudflare。')
  if(s.names){
    check(!explicit||sides.every(k=>s.names[k]===names[k]),'已有其他助手设置。安装器不会修改现有连接。')
    return s
  }
  check(!s.running&&!s.wechat&&!s.dot.linked&&!s.grok.linked,'检测到已有连接，停止初始化。')
  await api('configure',{names})
  s=await api('status')
  check(sides.every(k=>s.names?.[k]===names[k]),'配置回读不一致，请检查状态。')
  return s
}
export function next(s){
  if(s.wechat)return !s.running?'paused':!s.health?.last?'poll_pending':
    s.health.poll==='error'||Date.now()-s.health.last>120000?'poll_stale':'receiving'
  if(s.health?.poll==='expired'||s.running)return 'review_session'
  if(!s.names)return 'install'
  for(const side of sides.filter(k=>s.names[k])){
    const info=s[side]
    if(!info.configured)return side==='dot'&&info.linked?'await_subscription':'pair_'+side
    if(!info.verified)return s.health?.[side]?'check_'+side:'verify_'+side
  }
  return validNames(s.names)?'scan':'review'
}
export function summary(s,record){
  const label='Duo'+record.name.slice(-7)
  const enabled=sides.filter(k=>s.names?.[k])
  return {origin:record.origin,label,next:next(s),wechat:s.wechat,running:s.running,
    pushReady:!!s.pushReady,schedules:s.schedules||0,
    assistants:enabled.map(k=>({side:k,nickname:s.names[k],linked:!!s[k].linked,configured:s[k].configured,verified:s[k].verified,
      state:s.health?.[k]?.state,output:s.health?.[k]?.output,proactive:s.health?.[k]?.proactive}))}
}
export function task(s,record,side){
  check(sides.includes(side)&&s.names?.[side]&&!s.wechat&&!s.running,'助手未选择或已连接微信。')
  const {label}=summary(s,record)
  const nativeSchedule=side==='dot'
    ?'原生定时任务可直接启用 '+label+' 连接，到点调用 bridge_owner_push（文字）和 bridge_owner_push_file（图片/文件，file 传绝对路径）主动推送到本人微信。'
    :'原生定时例行任务可直接启用 '+label+' 连接器，到点调用 bridge_owner_push（文字）和 bridge_owner_push_upload（/workspace/wx-edits/ 下新建图片或文件，获取一次性 PUT 上传地址）主动推送到本人微信。'
  return {label,address:record.origin+(side==='dot'?'/mcp':'/grok'),
    instructions:'仅使用名为 '+label+' 的专用连接和全新任务 '+label+'，不要修改已有任务。'+instructions(side,s.names,record.origin),
    nativeSchedule}
}
export function canRepairGrok(s){
  return next(s)==='check_grok'&&s.health.grok.state==='failed'&&!s.wechat&&!s.running
}
export async function approveDot(api,rawCode){
  const clean=typeof rawCode==='string'?rawCode.trim().toUpperCase().replace(/^([A-Z2-9]{4})([A-Z2-9]{4})$/,'$1-$2'):''
  check(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(clean),'配对码格式应为 XXXX-XXXX（来自 /authorize 授权页）。')
  let s=await api('status')
  check(s.names?.dot&&!s.dot?.linked&&!s.wechat&&!s.running,'当前不处于 ChatGPT OAuth 待授权状态。')
  await api('approve_oauth',{code:clean})
  for(let n=0;n<8;n++){
    await wait(1200)
    s=await api('status')
    if(s.dot?.linked)break
  }
  return s
}
export async function probe(api,side,retry=false){
  let s=await api('status')
  check(sides.includes(side)&&s.names?.[side]&&s[side].configured,'连接尚未就绪。')
  if(s[side].verified)return s
  check(retry?side==='grok'&&canRepairGrok(s):next(s)==='verify_'+side,'已有验证记录或前序步骤未完成。请检查助手活动，不自动重试。')
  await api('probe',{side})
  for(let n=0;n<15;n++){
    s=await api('status')
    if(s[side].verified||['failed','unknown','timed_out'].includes(s.health?.[side]?.state))break
    if(n<14)await wait(4000)
  }
  return s
}
