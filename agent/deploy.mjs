// Shared isolated deployment. No GitHub app or remote build token.
import {usage} from './quota.mjs'
import {spawn,spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync,unlinkSync,renameSync,mkdtempSync,rmdirSync,lstatSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,dirname,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {hookAddress} from '../src/events.mjs'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const windows=process.platform==='win32'
const cli='node_modules/wrangler/bin/wrangler.js'
const isolatedDir=resolve('.wrangler/cf-auth')
const hookStage='.wrangler/grok-hook-url.tmp'
const baseEnv={...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:resolve('.wrangler/logs'),NODE_USE_ENV_PROXY:process.env.NODE_USE_ENV_PROXY||'1'}
const scopes=['account:read','user:read','workers:write','workers_kv:write','workers_routes:write','workers_scripts:write','ai:write']

function envFor(isolated,account){
  const env={...baseEnv}
  if(isolated)env.XDG_CONFIG_HOME=isolatedDir
  if(account)env.CLOUDFLARE_ACCOUNT_ID=account
  return env
}
function wrangler(args,{interactive=false,isolated=false,account}={}){
  if(isolated)mkdirSync(isolatedDir,{recursive:true,mode:0o700})
  return spawnSync(process.execPath,[cli,...args],{encoding:'utf8',windowsHide:true,env:envFor(isolated,account),stdio:interactive?'inherit':'pipe'})
}
export class SetupError extends Error{}
export function check(ok,message){if(!ok)throw new SetupError(message)}
export function fail(e){
  console.error(e instanceof SetupError?e.message:'安装操作未确认。请先检查网络和原目录的安装状态，不要重复部署。')
  process.exitCode=1
}
export function openURL(url){
  const exe=windows?join(process.env.SystemRoot,'System32/rundll32.exe'):process.platform==='darwin'?'open':'xdg-open'
  return spawn(exe,windows?['url.dll,FileProtocolHandler',url]:[url],{stdio:'ignore',windowsHide:true})
}
export function readRecord(state){
  const st=lstatSync(state)
  check(st.isFile()&&(windows||!(st.mode&0o077)),'请检查本机安装记录的权限。')
  const r=JSON.parse(readFileSync(state,'utf8'))
  validate(r.name,r.origin)
  return r
}
function psExec(command,input){
  return spawnSync(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',"$env:PSModulePath=$PSHOME+'\\Modules'; $ErrorActionPreference='Stop'; "+command],
    {encoding:'utf8',windowsHide:true,env:baseEnv,input})
}
export function protect(value,decode=false){
  if(!windows)return value
  const op=decode?"[System.Net.NetworkCredential]::new('', (ConvertTo-SecureString ([Console]::In.ReadToEnd()))).Password":
    "ConvertFrom-SecureString (ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force)"
  const ps=psExec(op,value)
  check(ps.status===0&&ps.stdout.trim().length>=8,'请用原 Windows 用户访问保存在本机的密钥。')
  return ps.stdout.trim()
}
export function unlock(record){
  const key=protect(record.protectedKey,true)
  check(/^[a-f0-9]{64}$/.test(key),'无法读取管理密钥。')
  return key
}
export function writeClipboard(value){
  if(windows){
    const ps=psExec('$v=[Console]::In.ReadToEnd(); if($v.Length -eq 0){Set-Clipboard -Value $null}else{Set-Clipboard -Value $v}',value)
    check(ps.status===0,'无法写入系统剪贴板。')
    return
  }
  const cmd=process.platform==='darwin'?['pbcopy',[]]:['xclip',['-selection','clipboard']]
  const r=spawnSync(cmd[0],cmd[1],{encoding:'utf8',input:value})
  check(r.status===0,'无法写入系统剪贴板，请改用 pair 本机临时页复制。')
}
export function readClipboard(){
  if(windows){
    const ps=psExec('[Console]::Out.Write((Get-Clipboard -Raw))')
    check(ps.status===0,'无法读取系统剪贴板。')
    return ps.stdout.trim()
  }
  const cmd=process.platform==='darwin'?['pbpaste',[]]:['xclip',['-selection','clipboard','-o']]
  const r=spawnSync(cmd[0],cmd[1],{encoding:'utf8'})
  check(r.status===0,'无法读取系统剪贴板，请改用 pair grok 本机临时页填写。')
  return r.stdout.trim()
}
export function stageHookURL(){
  let url
  try{url=hookAddress(readClipboard())}
  catch{throw new SetupError('剪贴板中不是有效的 Grok Webhook URL。请先在 Grok 任务设置中点击复制 Webhook URL。')}
  mkdirSync('.wrangler',{recursive:true,mode:0o700})
  writeFileSync(hookStage,protect(url),{mode:0o600})
  try{writeClipboard('')}catch{}
  return {staged:'grok_webhook_url',valid:true}
}
export async function commitHookKey(api,canSave){
  check(existsSync(hookStage),'请先复制 Grok Webhook URL 并执行 hook-url。')
  const raw=readClipboard()
  const clean=raw.replace(/^(?:Authorization:\s*)?Bearer\s+/i,'')
  check(!raw.includes('://')&&/^[!-~]{8,2048}$/.test(clean),'剪贴板中不是有效的 Grok Webhook 密钥。请复制任务的 Webhook 密钥（勿复制 URL）。')
  const url=hookAddress(protect(readFileSync(hookStage,'utf8').trim(),true))
  const token=(await api('token')).header.slice(7)
  check(clean!==token,'剪贴板中是连接器请求头密钥，不是任务的 Webhook 密钥。请在例行任务的 Webhook 设置中复制密钥。')
  check(await canSave(),'当前状态不允许覆盖 Grok Webhook，请先运行 status 核查。')
  await api('hook',{url,key:raw})
  try{unlinkSync(hookStage)}catch{}
  try{writeClipboard('')}catch{}
  return {saved:'grok_webhook'}
}
function validate(name,origin){
  check(/^duo-[a-f0-9]{16}$/.test(name)&&/^https:\/\/duo-[a-f0-9]{16}\.[a-z0-9-]+\.workers\.dev$/.test(origin)&&new URL(origin).hostname.split('.')[0]===name,'安装记录无效。')
}
export function selectAccount(accounts,requested,saved){
  check(!saved||!requested||saved===requested,'Cloudflare 账户与上次安装不符。')
  const id=saved||requested
  if(!id){
    check(accounts.length===1,'存在多个 Cloudflare 账户。请先运行 node agent/setup.mjs accounts 查看独立免费账户，并用 --account=<账户ID> 指定。')
    return accounts[0].id
  }
  check(/^[a-f0-9]{32}$/.test(id)&&accounts.some(a=>a.id===id),'指定的 Cloudflare 账户不可访问。')
  return id
}
export async function ensureSubdomain(api,path,saved){
  let domain=await api(path+'/subdomain',{missingSubdomain:true})
  if(!domain){
    check(!saved,'原账户的 workers.dev 子域名不存在。请核对原安装记录。')
    check((await api(path+'/scripts')).length===0,'账户已有 Worker，请先在控制台核对并设置子域名。')
    domain=await api(path+'/subdomain',{missingSubdomain:true})
    if(!domain){
      const subdomain='wechat-duo-'+randomBytes(6).toString('hex')
      await api(path+'/subdomain',{body:{subdomain}})
      domain=await api(path+'/subdomain')
      check(domain.subdomain===subdomain,'子域名回读不一致，请检查 Cloudflare。')
    }
  }
  check(domain.subdomain&&/^[a-z0-9-]+$/.test(domain.subdomain),'请先在 Cloudflare 的 Workers 和 Pages 设置 workers.dev 子域名。')
  return domain.subdomain
}
function resolveIsolation(saved,forceIsolated){
  if(saved)return !!saved.isolatedAuth
  if(forceIsolated||process.env.DUO_ISOLATED_AUTH==='1'||existsSync(isolatedDir))return true
  if(process.env.XDG_CONFIG_HOME)return false
  return wrangler(['auth','token','--json']).status!==0
}
async function authSession(isolated){
  function token(){const p=wrangler(['auth','token','--json'],{isolated});if(p.status===0)return JSON.parse(p.stdout).token}
  let auth=token()
  if(!auth){
    check(wrangler(['login','--scopes',...scopes],{interactive:true,isolated}).status===0,'未完成 Cloudflare 登录授权。')
    auth=token()
  }
  check(auth,'未获得 Cloudflare 授权。')
  async function api(path,{missingSubdomain=false,body}={}){
    const r=await fetch('https://api.cloudflare.com/client/v4/accounts'+path,{method:body?'PUT':'GET',
      headers:{Authorization:'Bearer '+auth,...(body?{'Content-Type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(20000)})
    const d=await r.json()
    if(missingSubdomain&&r.status===404&&d.errors?.some(e=>e.code===10007))return null
    check(r.ok&&d.success,'无法核实 Cloudflare 账户或资源，请检查登录和访问权限。')
    return d.result
  }
  return {auth,api}
}
export async function inspectAccounts(forceIsolated=false,state='.wrangler/agent.json'){
  const saved=existsSync(state)?readRecord(state):null
  const isolated=resolveIsolation(saved,forceIsolated)
  const {auth,api}=await authSession(isolated)
  const list=await api('')
  const accounts=[]
  for(const a of list){
    const scripts=await api('/'+a.id+'/workers/scripts').catch(()=>null)
    const q=await usage(a.id,auth,null).catch(()=>null)
    accounts.push({id:a.id,name:a.name,scripts:Array.isArray(scripts)?scripts.length:null,
      hasDuo:Array.isArray(scripts)?scripts.some(s=>/^duo-[a-f0-9]{16}$/.test(s.id)):null,
      risk:q?.risk||'unknown',usedGBs:q?.usedGBs??null})
  }
  return {isolatedAuth:isolated,savedAccount:saved?.account||null,accounts}
}
async function cloud(saved,requestedAccount,forceIsolated=false){
  const isolated=resolveIsolation(saved,forceIsolated)
  const {auth,api}=await authSession(isolated)
  const accounts=await api('')
  const account=selectAccount(accounts,requestedAccount||process.env.CLOUDFLARE_ACCOUNT_ID,saved?.account)
  const path='/'+account+'/workers'
  return {auth,account,path,api,isolated}
}
export async function quota(record){
  const {auth,account,path,api}=await cloud(record)
  const {subdomain}=await api(path+'/subdomain')
  check(record.origin==='https://'+record.name+'.'+subdomain+'.workers.dev','Cloudflare 账户不匹配。')
  const bindings=(await api(path+'/scripts/'+record.name+'/settings')).bindings
  const id=bindings.find(b=>b.name==='BRIDGE')?.namespace_id
  check(id,'未找到独立存储绑定。')
  try{return await usage(account,auth,id)}
  catch{throw new SetupError('无法读取免费用量。请在 Cloudflare 控制台核对 Durable Objects 的时长与套餐。')}
}
export async function deploy(state,{requestedAccount,isolatedAuth=false}={}){
  const saved=existsSync(state)?readRecord(state):null
  if(saved?.complete)return saved
  const cfg=JSON.parse(readFileSync('wrangler.jsonc','utf8'))
  check(cfg.name==='wechat-duo'&&cfg.kv_namespaces?.length===1&&!cfg.kv_namespaces[0].id&&
    cfg.kv_namespaces[0].binding==='OAUTH_KV'&&!cfg.routes&&!cfg.route&&!cfg.account_id&&!cfg.env&&
    cfg.workers_dev&&!cfg.preview_urls&&!cfg.triggers&&!cfg.services&&!cfg.build&&!cfg.vars&&!existsSync('.wrangler/deploy/config.json')&&!existsSync('.env')&&!existsSync('.dev.vars'),'仅限首次从全新安装包创建独立实例。')
  check(JSON.parse(readFileSync('node_modules/wrangler/package.json')).version===JSON.parse(readFileSync('package.json')).devDependencies.wrangler,'部署工具版本不匹配。')
  console.log('请使用自己的 Cloudflare 免费账户。若出现付费提示请停止。')
  const {auth,account,path,api,isolated}=await cloud(saved,requestedAccount,isolatedAuth)
  const subdomain=await ensureSubdomain(api,path,saved)
  const name=saved?.name||'duo-'+randomBytes(8).toString('hex')
  const origin='https://'+name+'.'+subdomain+'.workers.dev'
  check(!saved||saved.origin===origin,'Cloudflare 账户与上次安装不符。')
  let record=saved
  if(!record){
    const list=await api(path+'/scripts')
    check(!list.some(s=>/^duo-[a-f0-9]{16}$/.test(s.id)),'账户已有安装器创建的项目。请回到原安装目录，避免重复部署。')
    const q=await usage(account,auth,null).catch(()=>null)
    if(q?.risk==='exhausted')throw new SetupError('免费运行时长已耗尽，未创建资源。请先检查共享额度。')
    if(q?.risk==='shared')console.warn('其他服务近期用量较高。可继续配置，暂不适合启动微信接收。')
    if(!q)console.warn('暂时无法预估免费时长。扫码前将重新核对。')
    const key=randomBytes(32).toString('hex')
    check(!windows||/^[a-f0-9]{100,}$/i.test(protect(key)),'本机密钥保护自检未通过。')
    mkdirSync(dirname(state),{recursive:true,mode:0o700})
    record={name,origin,account,isolatedAuth:isolated,protectedKey:protect(key)}
    writeFileSync(state,JSON.stringify(record),{flag:'wx',mode:0o600})
    const dir=mkdtempSync(join(tmpdir(),'duo-'))
    const secret=join(dir,'secrets.json')
    console.log('正在创建独立实例 '+name)
    writeFileSync(secret,JSON.stringify({ADMIN_KEY:key}),{flag:'wx',mode:0o600})
    let result
    try{result=wrangler(['deploy','--name',name,'--secrets-file',secret,'--no-autoconfig'],{isolated,account})}
    finally{unlinkSync(secret);rmdirSync(dir)}
    if(result.status!==0){
      const code=(result.stderr+result.stdout).match(/code: (\d+)/)?.[1]
      console.error('部署工具未确认成功'+(code?'，错误码 '+code:'')+'。正在核实实际状态。')
    }
  }
  for(let i=0;i<4;i++){
    if(i)await wait(2500)
    if(!(await api(path+'/scripts')).some(s=>s.id===name))continue
    const root=path+'/scripts/'+name
    const {bindings}=await api(root+'/settings')
    const route=await api(root+'/subdomain')
    if(!route.enabled||route.previews_enabled||!['OAUTH_KV','BRIDGE','AI','ASSETS','ADMIN_KEY'].every(name=>bindings.some(b=>b.name===name)))continue
    check(bindings.some(b=>b.name==='ADMIN_KEY'&&b.type==='secret_text')&&bindings.some(b=>b.name==='OAUTH_KV'&&b.namespace_id),'密钥或存储未正确绑定。')
    writeFileSync(state+'.new',JSON.stringify({...record,complete:true}),{flag:'wx',mode:0o600})
    renameSync(state+'.new',state)
    return {...record,complete:true}
  }
  throw new SetupError('无法确认全部资源，已保留安装记录。请检查 Cloudflare 中的 '+name+' 和绑定，不要另建实例。')
}
