import {randomBytes,createHash,createCipheriv,createDecipheriv} from 'node:crypto'
import {Buffer} from 'node:buffer'

export const random=(n=24)=>randomBytes(n).toString('hex')
export const digest=s=>createHash('sha256').update(s).digest('hex')
export const check=ok=>{if(!ok)throw Error('invalid input')}
export const json=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}})

// Only opaque IDs, scheduling times and expiry are indexed. Bind each sealed value to its key.
export class Store {
  constructor(sql,secret){
    this.sql=sql
    this.key=Buffer.from(digest('wechat-duo/v1/'+secret),'hex')
    sql.exec('CREATE TABLE IF NOT EXISTS vault(k TEXT PRIMARY KEY,v BLOB NOT NULL,expiry INTEGER,due INTEGER)')
    sql.exec('CREATE INDEX IF NOT EXISTS deadline ON vault(due) WHERE due IS NOT NULL')
  }
  put(k,obj,expiry=null,due=null){
    const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',this.key,iv)
    c.setAAD(Buffer.from(k))
    const data=Buffer.concat([iv,c.update(Buffer.from(JSON.stringify(obj),'utf8')),c.final(),c.getAuthTag()])
    this.sql.exec('INSERT OR REPLACE INTO vault VALUES(?,?,?,?)',k,data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),expiry,due)
    return obj
  }
  get(k){
    const [row]=this.sql.exec('SELECT v FROM vault WHERE k=? AND (expiry IS NULL OR expiry>?)',k,Date.now())
    if(!row)return
    const b=Buffer.from(row.v),d=createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12))
    d.setAAD(Buffer.from(k))
    d.setAuthTag(b.subarray(-16))
    return JSON.parse(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString())
  }
  del(k){this.sql.exec('DELETE FROM vault WHERE k=?',k)}
  list(prefix){
    const end=prefix.slice(0,-1)+String.fromCharCode(prefix.charCodeAt(prefix.length-1)+1)
    return [...this.sql.exec('SELECT k FROM vault WHERE k>=? AND k<? AND (expiry IS NULL OR expiry>?) ORDER BY due,k',prefix,end,Date.now())]
      .map(r=>this.get(r.k)).filter(Boolean)
  }
  clean(){this.sql.exec('DELETE FROM vault WHERE expiry<=?',Date.now())}
  clearChat(){this.sql.exec("DELETE FROM vault WHERE k NOT LIKE 'seen:%' AND k NOT LIKE 'sched:%' AND k NOT LIKE 'push:%' AND k NOT IN ('config','sub','grok','dot','session','context','cursor','health')")}
  ready(){return [...this.sql.exec('SELECT k FROM vault WHERE due<=? ORDER BY due LIMIT 8',Date.now())].map(r=>r.k)}
  deadline(){return [...this.sql.exec('SELECT MIN(due) AS at FROM vault WHERE due IS NOT NULL')][0].at}
}
