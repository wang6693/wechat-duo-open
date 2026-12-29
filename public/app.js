import {instructions} from './instructions.js'
const $=id=>document.getElementById(id)
const labels={choose:'选择助手',dot:'ChatGPT',grok:'Grok',wechat:'微信扫码',manage:'管理'}
const states={queued:'等待触发',claimed:'Grok 已取件',read:'已读取附件',read_failed:'附件读取失败',upload_ticket:'等待 Grok 上传成品',waiting:'已触发，等待回传',verified:'回传验证成功',sent:'微信接口已确认',numbered:'微信已返回消息编号',accepted:'微信返回空回执，请以手机实收为准，勿重发',refused:'微信会话窗口未激活，请在微信发一条消息后再试',failed:'失败',timed_out:'15 分钟未回传',unknown:'结果未知，请勿重投',partial:'部分发送，勿重投'}
let key='',status={},page='login',steps=[],scanning=false
async function api(action,fields={}){
  const r=await fetch('/admin',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({action,...fields}),cache:'no-store'})
  if(r.status===403&&action==='status')throw Error('管理密钥未通过验证。请核对管理网址和部署时保存的密钥。')
  const result=await r.json().catch(()=>null)
  if(!result)throw Error('未收到有效的服务响应。请在 Cloudflare 检查部署结果，确认成功后刷新。')
  if(!r.ok)throw Error(result.error||'暂时无法连接，请检查部署状态。')
  return result
}
function on(el,fn){
  el.addEventListener(el.tagName==='FORM'?'submit':'click',async e=>{
    e.preventDefault()
    $('error').textContent=''
    const button=e.submitter||el
    button.disabled=true
    try{await fn()}catch(err){$('error').textContent=err.message||'操作失败，请检查连接。'}
    finally{button.disabled=false;paint()}
  })
}
function el(tag,text){const n=document.createElement(tag);n.textContent=text;return n}
function copyBox(side,title,value,rows){
  const btn=el('button','复制'),bar=el('div',''),box=el('textarea',value)
  bar.className='row'
  bar.append(el('strong',title),btn)
  box.readOnly=true;box.rows=rows;box.setAttribute('aria-label',title)
  on(btn,async()=>{await navigator.clipboard.writeText(value);btn.textContent='已复制'})
  $(side+'Copy').append(bar,box)
}
function show(next){
  page=next
  if(page!=='wechat'){scanning=false;$('qr').hidden=true;$('scanInfo').textContent=''}
  for(const s of document.querySelectorAll('section'))s.hidden=s.id!==page
  $('steps').hidden=page==='login'||page==='manage'
  $('exit').hidden=page==='login'
  $('title').textContent=page==='manage'?'我的微信助手':'连接我的助手'
  $('intro').textContent=['dot','grok'].includes(page)?'验证会触发一次合成任务，可能占用账号额度。不会发微信。':'在自己的 Cloudflare 空间管理微信私聊。'
  steps=['choose',...['dot','grok'].filter(k=>status.names?.[k]),'wechat']
  $('steps').replaceChildren(...steps.map((k,i)=>{const n=el('span',(i+1)+'  '+labels[k]);if(page===k)n.className='active';return n}))
  if(page==='dot'||page==='grok'){
    $(page+'Copy').replaceChildren()
    copyBox(page,'服务地址',location.origin+(page==='dot'?'/mcp':'/grok'),1)
    copyBox(page,'任务说明',instructions(page,status.names,location.origin),5)
  }
  if(page==='choose'&&status.names){
    $('useDot').checked=!!status.names.dot;$('useGrok').checked=!!status.names.grok
    $('dotName').value=status.names.dot||'ChatGPT';$('grokName').value=status.names.grok||'Grok'
  }
  paint()
}
function paint(){
  if(!status.health)return
  $('bindings').hidden=!status.missing?.length
  $('bindings').textContent=status.missing?.length?'部署缺少绑定 '+status.missing.join('、')+'。请在 Cloudflare 检查当前 Worker 的绑定，修复后刷新。':''
  const expired=!status.wechat&&status.health.poll==='expired'
  $('badge').textContent=expired?'微信登录过期':status.running?'已启用':status.wechat?'已暂停':'安装中'
  $('rescan').hidden=!expired||!Object.keys(status.names||{}).every(k=>status[k]?.verified)
  $('logout').hidden=!status.wechat
  if(expired&&page==='manage')$('intro').textContent=$('rescan').hidden?'请先在「修改连接」恢复助手验证。':'助手连接已保留，用原微信重新扫码即可。'
  if(!expired&&page==='manage')$('intro').textContent='在自己的 Cloudflare 空间管理微信私聊。'
  $('summary').replaceChildren()
  function row(k,v){const r=el('div',k);r.className='row';r.append(el('strong',v));$('summary').append(r)}
  const h=status.health
  row('微信',h.poll==='expired'?'登录过期':!status.wechat?'尚未连接':!status.running?'已暂停':h.poll==='error'?'轮询异常，自动重试中':!h.last?'等待首次轮询':Date.now()-h.last>120000?'轮询长时间未更新':'接收中')
  if(status.wechat)row('定时主动推送',status.pushReady?'已就绪'+(status.schedules?'（含 '+status.schedules+' 项内置定时唤醒）':''):'待激活（在微信发任意一条消息即可启用）')
  if(h.last)row('最近成功轮询',new Date(h.last).toLocaleString())
  for(const side of ['dot','grok']){
    const info=status[side]
    const state=info.verified?'已验证':info.configured?'已配置，待回传验证':side==='dot'&&info.linked?'等待有效订阅':'未连接'
    const msg=state+(h[side]?' · '+(states[h[side].state]||'')+' '+new Date(h[side].at).toLocaleTimeString():'')
    $(side+'Info').textContent=msg
    document.querySelector('[data-next="'+side+'"]').disabled=!info.verified
    document.querySelector('[data-probe="'+side+'"]').disabled=!info.configured||(!info.verified&&['waiting','queued'].includes(h[side]?.state)&&Date.now()-h[side].at<60000)
    if(status.names?.[side])row('@'+status.names[side]+' · '+labels[side],msg)
  }
  $('rebind').hidden=!status.dot?.canRebind
  $('toggle').textContent=status.running?'暂停接收':'恢复接收'
  $('toggle').hidden=!status.wechat
  $('edit').disabled=status.running
  $('scan').textContent=status.wechat?'恢复接收':'生成二维码'
}
async function refresh(){status=await api('status');paint()}
on($('signin'),async()=>{
  key=$('admin').value.trim()
  await refresh()
  $('admin').value=''
  show(status.wechat||status.health.poll==='expired'?'manage':'choose')
})
on($('exit'),()=>location.reload())
on($('save'),async()=>{
  const names={}
  if($('useDot').checked)names.dot=$('dotName').value.trim()
  if($('useGrok').checked)names.grok=$('grokName').value.trim()
  if(!Object.keys(names).length)throw Error('请至少选择一位助手。')
  status=await api('configure',{names})
  show(names.dot?'dot':'grok')
})
on($('token'),async()=>{
  await navigator.clipboard.writeText((await api('token')).header)
  $('token').textContent='已复制，请仅粘贴到 Grok 请求头'
})
on($('hook'),async()=>{
  status=await api('hook',{url:$('url').value.trim(),key:$('secret').value})
  $('secret').value='';$('url').value=''
})
for(const b of document.querySelectorAll('[data-back]'))on(b,()=>show(steps[steps.indexOf(page)-1]))
for(const b of document.querySelectorAll('[data-next]'))on(b,()=>show(steps[steps.indexOf(page)+1]))
for(const b of document.querySelectorAll('[data-probe]'))on(b,async()=>{status=await api('probe',{side:page})})
for(const b of document.querySelectorAll('[data-unlink]'))on(b,async()=>{
  if(confirm('解除后旧连接将无法继续使用，需重新连接。')){status=await api('unlink',{side:page});$('token').textContent='复制 Authorization 请求头的值'}
})
on($('rebind'),async()=>{
  if(!confirm('仅当原任务已暂停且订阅已失效时使用。保留原 ChatGPT 授权，清除旧回调关联。要继续吗？'))return
  status=await api('rebind')
  $('dotRepair').textContent='请在 ChatGPT 恢复原任务，等订阅生效后验证回传。'
})
on($('edit'),()=>show('choose'))
on($('rescan'),()=>show('wechat'))
on($('toggle'),async()=>{status=await api(status.running?'pause':'start')})
on($('logout'),async()=>{if(confirm('确认移除本服务保存的微信会话？')){status=await api('logout');show('choose')}})
on($('scan'),async()=>{
  if(status.wechat){status=await api('start');return show('manage')}
  const {qr}=await api('qr')
  const canvas=$('qr'),ctx=canvas.getContext('2d'),w=Math.floor(300/(qr.size+8)),pad=Math.floor((300-w*qr.size)/2)
  ctx.fillStyle='#fff';ctx.fillRect(0,0,300,300);ctx.fillStyle='#000'
  for(let i=0;i<qr.bits.length;i++)if(qr.bits[i]==='1')ctx.fillRect(pad+(i%qr.size)*w,pad+Math.floor(i/qr.size)*w,w,w)
  canvas.hidden=false;scanning=true;$('scanInfo').textContent='用微信扫一扫，并在手机上确认。'
  while(scanning){
    await new Promise(resolve=>setTimeout(resolve,1500))
    if(!scanning)break
    const {scan}=await api('scan')
    if(scan==='confirmed'){await refresh();show('manage');break}
    if(scan==='expired'){canvas.hidden=true;$('scanInfo').textContent='二维码已过期，请重新生成。';break}
  }
})
setInterval(async()=>{
  if(document.hidden||!['dot','grok','manage'].includes(page))return
  try{await refresh()}catch{$('badge').textContent='状态读取失败'}
},6000)
