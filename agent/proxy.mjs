import {spawnSync} from 'node:child_process'

export function ensureSystemProxy(){
  if(process.env.DUO_PROXY_CHECKED==='1')return
  let http=process.env.HTTP_PROXY||process.env.http_proxy||''
  let https=process.env.HTTPS_PROXY||process.env.https_proxy||''
  if(!http&&!https&&process.platform==='win32'){
    const r=spawnSync('reg.exe',['query','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],{encoding:'utf8',windowsHide:true})
    if(r.status===0&&/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(r.stdout)){
      const raw=r.stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)?.[1]?.trim()||''
      const pick=raw.includes('=')?(raw.match(/https=([^;]+)/i)?.[1]||raw.match(/http=([^;]+)/i)?.[1]||''):raw
      if(/^[A-Za-z0-9._-]+:\d{2,5}$/.test(pick))http=https='http://'+pick
      else if(/^https?:\/\/[A-Za-z0-9._-]+:\d{2,5}\/?$/i.test(pick))http=https=pick
    }
  }
  if((http||https)&&(!process.env.NODE_USE_ENV_PROXY||!process.env.HTTPS_PROXY)){
    const env={...process.env,DUO_PROXY_CHECKED:'1',NODE_USE_ENV_PROXY:'1',
      HTTP_PROXY:http||https,HTTPS_PROXY:https||http,NO_PROXY:process.env.NO_PROXY||'127.0.0.1,localhost'}
    const child=spawnSync(process.execPath,process.argv.slice(1),{stdio:'inherit',env})
    process.exit(child.status??1)
  }
}
