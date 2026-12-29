import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {check,SetupError,openURL} from './deploy.mjs'
import {next,task,canRepairGrok} from './flow.mjs'

// A short-lived browser handoff. Never put an administrator key or QR in model output.
function page(mode,label,origin){
  const scan=mode==='scan',grok=mode==='grok',backup=mode==='backup'
  return `<!doctype html><meta charset="utf-8"><title>微信双助手 · ${label}</title>
<style>body{max-width:590px;margin:6vh auto;background:#f2f7f5;color:#124036;font:17px/1.7 system-ui;padding:20px}article{border-radius:20px;background:white;padding:26px}button,input{font:inherit;border-radius:10px;padding:10px;margin:5px 0}button{background:#156848;color:white;border:none;cursor:pointer}input{box-sizing:border-box;width:100%;border:1px solid #adcbc1}small{overflow-wrap:anywhere}canvas{display:block;margin:auto;max-width:100%}[hidden]{display:none}</style>
<article><small>仅在本机使用 · ${label}<br>${origin}</small>
<h2>${scan?'用独立微信扫码':backup?'保存管理密钥':grok?'连接 Grok Bot':'连接 ChatGPT'}</h2>
${scan?'<p>请勿使用已接入其他服务的微信。在手机上确认后会立即开始接收消息。</p><canvas hidden></canvas>':
`<p>${grok?'添加 Remote HTTPS 连接器，名称用上方 Duo 编号。请求头名为 Authorization。':backup?'仅复制到自己的密码管理器。丢失后无法恢复。':'创建同名 OAuth 应用。可在授权页使用配对码自动批准，或粘贴管理密钥。'}</p>
${backup?'':'<button data-copy="address">复制服务地址</button> '}
<button data-copy="secret">复制${grok?'Authorization 的值':'管理密钥'}</button>
${backup?'':'<p>启用同名连接，仅将任务说明交给助手。'+(grok?'':'请使用侧栏中你命名的原生助手。')+'</p><button data-copy="instructions">复制任务说明</button>'}
${grok?'<form autocomplete="off"><p>在 Grok Bot 打开同名任务的 Webhook 设置，分别复制 Webhook URL 和 Webhook 密钥（也可用完整 Authorization 标头）。不要使用连接器的请求头。</p><label>Webhook 网址<input type="password" required id="url"></label><label>Webhook 密钥<input type="password" required id="key"></label><button>保存 Webhook</button></form>':''}
<p>用完请清理剪贴板和历史记录。不要把密钥贴到聊天中。</p><button id="done">结束本页</button>`}
<p id="msg" role="status"></p></article>
<script>
const cap=location.hash.slice(1);history.replaceState(null,'','/')
const msg=document.getElementById('msg'),canvas=document.querySelector('canvas')
function end(text){document.querySelectorAll('button,input').forEach(b=>b.disabled=true);if(canvas)canvas.hidden=true;msg.textContent=text}
async function call(op,data={}){
  const res=await fetch('/',{method:'POST',headers:{Authorization:'Bearer '+cap,'Content-Type':'application/json'},body:JSON.stringify({op,...data})})
  if(!res.ok)throw Error()
  return res.json()
}
function failed(){end('本页已结束或结果未确认。请让安装助手先检查状态。')}
for(const b of document.querySelectorAll('[data-copy]'))b.onclick=async()=>{
  try{await navigator.clipboard.writeText((await call(b.dataset.copy)).value);msg.textContent='已复制'}catch{msg.textContent='请检查浏览器剪贴板权限或本页是否已过期。'}
}
const done=document.getElementById('done')
if(done)done.onclick=()=>call('done').then(()=>end('可以关闭本页。')).catch(failed)
const form=document.querySelector('form')
function validURL(value){
  try{const u=new URL(value);return ['https://api2.cursor.sh','https://api.cursor.com','https://api.grok.com','https://api.x.ai'].includes(u.origin)&&!u.username&&!u.password&&!u.hash&&u.pathname!=='/'}catch{return false}
}
function validKey(value){return !value.includes('://')&&/^[!-~]{8,2048}$/.test(value.replace(/^(?:Authorization: *)?Bearer +/i,''))}
if(form)form.oninput=e=>{
  const x=e.target,v=x.value.trim()
  msg.textContent=!v?'':x.id==='url'?(validURL(v)?'网址格式正确':'请重新复制 Webhook URL'):(validKey(v)?'密钥格式正确':'请重新复制 Webhook 密钥或完整授权标头')
}
if(form)form.onsubmit=async e=>{
  e.preventDefault()
  const url=document.getElementById('url').value.trim(),key=document.getElementById('key').value.trim()
  if(!validURL(url)||!validKey(key)){msg.textContent=!validURL(url)?'请重新复制 Webhook URL':'请重新复制 Webhook 密钥或完整授权标头';return}
  msg.textContent='正在核对并保存…'
  form.querySelector('button').disabled=true
  try{await call('hook',{url,key});end('已保存。请让安装助手验证回传。')}catch{failed()}finally{form.reset()}
}
async function show(){
  const {qr}=await call('qr'),w=Math.floor(368/(qr.size+8))
  canvas.width=canvas.height=w*(qr.size+8);canvas.hidden=false
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='black'
  for(let i=0;i<qr.bits.length;i++)if(qr.bits[i]==='1')ctx.fillRect((4+i%qr.size)*w,(4+Math.floor(i/qr.size))*w,w,w)
  for(;;){
    await new Promise(r=>setTimeout(r,1500))
    const {scan}=await call('scan')
    if(scan==='confirmed')return end('微信已连接，请在微信发一条消息确认收到回复并激活定时推送。')
    if(scan==='expired')return end('二维码已过期，请重新申请。')
  }
}
if(canvas)show().catch(failed)
setTimeout(()=>end('本页已过期。'),canvas?125000:600000)
</script>`
}
export async function handoff(mode,api,record,key,launch=openURL){
  const s=mode==='backup'?null:await api('status')
  const repair=mode==='grok'&&canRepairGrok(s)
  check(repair||mode==='backup'||mode==='scan'&&next(s)==='scan'||['dot','grok'].includes(mode)&&next(s)==='pair_'+mode,'此步骤未就绪或已完成。请先检查 status。')
  const cap=randomBytes(32).toString('hex')
  const info=['dot','grok'].includes(mode)?task(s,record,mode):{}
  const html=page(mode,'Duo'+record.name.slice(-7),record.origin)
  let host,busy=false,closed=false,issued=false,timer,watcher
  await new Promise((resolve,reject)=>{
    function finish(error){
      if(closed)return
      closed=true;clearTimeout(timer);clearInterval(watcher);server.close()
      if(error)reject(new SetupError('本机交接未确认。请先核对 status。'))
      else resolve()
    }
    const server=createServer(async(req,res)=>{
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
      const deny=()=>res.writeHead(403).end()
      if(closed||req.url!=='/'||req.headers.host!==host)return deny()
      if(req.method==='GET')return res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(html)
      if(busy||req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers.authorization!=='Bearer '+cap||
        req.headers['content-type']!=='application/json'||!(Number(req.headers['content-length'])<=8192))return deny()
      busy=true
      try{
        req.setEncoding('utf8')
        let body=''
        for await(const chunk of req)body+=chunk
        const {op,url,key:secret}=JSON.parse(body)
        let result={},done=false
        if(op==='done')done=true
        else if(op==='secret'&&mode!=='scan')result.value=mode==='grok'?(await api('token')).header:key
        else if(['address','instructions'].includes(op)&&info.address)result.value=info[op]
        else if(op==='hook'&&mode==='grok'){
          const latest=await api('status')
          if(repair?(!canRepairGrok(latest)||latest.health.grok.at!==s.health.grok.at):next(latest)!=='pair_grok')return deny()
          if(typeof secret!=='string'||secret.trim()===url||secret.includes('://')||
            secret.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i,'')===(await api('token')).header.slice(7))return deny()
          await api('hook',{url,key:secret});done=true
        }else if(op==='qr'&&mode==='scan'&&!issued){
          issued=true;result=await api('qr')
        }else if(op==='scan'&&mode==='scan'&&issued){
          result=await api('scan');done=['expired','confirmed'].includes(result.scan)
        }else return deny()
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result))
        if(done)finish()
      }catch(e){
        if(e instanceof SetupError)console.error(e.message)
        res.writeHead(409).end();finish(true)
      }
      finally{busy=false}
    })
    server.on('error',finish)
    server.listen(0,'127.0.0.1',()=>{
      host='127.0.0.1:'+server.address().port
      timer=setTimeout(()=>finish(true),mode==='scan'?150000:600000)
      if((mode==='dot'||(mode==='grok'&&!repair))&&launch===openURL){
        watcher=setInterval(async()=>{
          if(busy||closed)return
          try{
            const latest=await api('status')
            if(latest?.[mode]?.configured)finish()
          }catch{}
        },4000)
        watcher.unref?.()
      }
      try{
        const child=launch('http://'+host+'/#'+cap)
        child?.on('error',finish).on('exit',code=>{if(code)finish(true)})
      }catch{finish(true)}
    })
  })
}
