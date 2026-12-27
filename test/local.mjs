import {DatabaseSync} from 'node:sqlite'
import {registerHooks} from 'node:module'
export function storage(){
  const db=new DatabaseSync(':memory:')
  return {
    sql:{exec(q,...args){return db.prepare(q).all(...args)}},
    transactionSync(cb){
      db.exec('BEGIN')
      try{cb();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
    },
    async setAlarm(at){this.at=at},async deleteAlarm(){this.at=undefined}
  }
}
export async function simulate(key,handler,ai=undefined){
  registerHooks({resolve(s,ctx,next){
    if(s==='cloudflare:workers')return {shortCircuit:true,url:'data:text/javascript,export class WorkerEntrypoint {}'}
    return next(s,ctx)
  }})
  const kv=new Map()
  const env={AI:ai,ADMIN_KEY:key,OAUTH_KV:{
    async get(k,o){const v=kv.get(k)??null;return o?.type==='json'||o==='json'?JSON.parse(v):v},
    async put(k,v){kv.set(k,v)},async delete(k){kv.delete(k)},
    async list({prefix}){return {keys:[...kv.keys()].filter(n=>n.startsWith(prefix)).map(name=>({name})),list_complete:true}}
  }}
  const {default:worker,Bridge}=await import('../src/index.mjs')
  const store=storage()
  const bridge=new Bridge({storage:store},env)
  env.BRIDGE={idFromName:n=>n,get:()=>({fetch:(url,init)=>bridge.fetch(new Request(url,init))})}
  globalThis.fetch=async (url,init)=>handler(new Request(url,init))
  return {
    async dispatchFetch(url,init){
      const res=await worker.fetch(new Request(url,init),{...env},{waitUntil(){}})
      if(store.at&&store.at<=Date.now()+30){store.at=null;await bridge.alarm()}
      return res
    },
    dispose(){}
  }
}
