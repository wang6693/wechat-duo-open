import {check,random} from './store.mjs'

function parseField(raw,min,max,sunday7=false){
  const star=raw==='*'||raw.startsWith('*/')
  const parts=raw.split(',')
  check(parts.length<=24)
  const set=new Set()
  for(const part of parts){
    const m=/^(?:\*(?:\/(\d+))?|(\d+)(?:-(\d+))?(?:\/(\d+))?)$/.exec(part)
    check(m)
    const step=Number(m[1]||m[4]||1)
    check(Number.isInteger(step)&&step>=1&&step<=max)
    let lo=m[2]===undefined?min:Number(m[2])
    let hi=m[2]===undefined?max:m[3]===undefined?lo:Number(m[3])
    if(sunday7&&lo===7&&m[3]===undefined)lo=hi=0
    check(lo>=min&&hi<=(sunday7?7:max)&&lo<=hi)
    for(let v=lo;v<=hi;v+=step)set.add(sunday7&&v===7?0:v)
  }
  check(set.size>0)
  return {set,star}
}

export function parseCron(expr){
  check(typeof expr==='string'&&expr.trim().length<=64)
  const f=expr.trim().split(/\s+/)
  check(f.length===5)
  const mins=parseField(f[0],0,59),hours=parseField(f[1],0,23)
  const dom=parseField(f[2],1,31),mon=parseField(f[3],1,12),dow=parseField(f[4],0,6,true)
  return {mins:mins.set,hours:hours.set,doms:dom.set,months:mon.set,dows:dow.set,domStar:dom.star,dowStar:dow.star}
}

function dayMatch(p,dom,dow){
  if(p.domStar&&p.dowStar)return true
  if(p.domStar)return p.dows.has(dow)
  if(p.dowStar)return p.doms.has(dom)
  return p.doms.has(dom)||p.dows.has(dow)
}

export function nextCron(expr,afterMs=Date.now(),tz=480){
  check(Number.isInteger(tz)&&tz>=-720&&tz<=840)
  const p=typeof expr==='string'?parseCron(expr):expr
  let cur=(Math.floor(afterMs/60000)+1)*60000
  const limit=cur+4*366*86400000
  while(cur<=limit){
    const d=new Date(cur+tz*60000)
    const mon=d.getUTCMonth()+1
    if(!p.months.has(mon)){
      cur=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1,0,0,0)-tz*60000
      continue
    }
    const dom=d.getUTCDate(),dow=d.getUTCDay()
    if(!dayMatch(p,dom,dow)){
      cur=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),dom+1,0,0,0)-tz*60000
      continue
    }
    const hr=d.getUTCHours()
    if(!p.hours.has(hr)){
      cur=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),dom,hr+1,0,0)-tz*60000
      continue
    }
    const mn=d.getUTCMinutes()
    if(!p.mins.has(mn)){cur+=60000;continue}
    return cur
  }
  throw Error('invalid schedule')
}

export function validRecurringCron(expr,now=Date.now(),tz=480){
  const p=parseCron(expr)
  const ms=[...p.mins].sort((a,b)=>a-b)
  for(let i=1;i<ms.length;i++)check(ms[i]-ms[i-1]>=15)
  if(ms.length&&[...p.hours].some(h=>p.hours.has((h+1)%24)))check(60-ms.at(-1)+ms[0]>=15)
  const t1=nextCron(p,now,tz),t2=nextCron(p,t1,tz),t3=nextCron(p,t2,tz)
  check(t2-t1>=900000&&t3-t2>=900000)
  return t1
}

export function formatTime(ms,tz=480){
  const iso=new Date(ms+tz*60000).toISOString().slice(0,16).replace('T',' ')
  const sign=tz>=0?'+':'-',abs=Math.abs(tz)
  const off=sign+String(Math.floor(abs/60)).padStart(2,'0')+':'+String(abs%60).padStart(2,'0')
  return iso+' (UTC'+off+')'
}

export function advanceSchedules(db,now=Date.now()){
  for(const s of db.list('sched:')){
    if(s.due>now)continue
    if(s.kind==='cron'){
      const due=nextCron(s.cron,now,s.tz)
      db.put('sched:'+s.id,{...s,due},null,due)
    }else if(now-s.due>900000)db.del('sched:'+s.id)
  }
}

export function clearSideSchedules(db,side){
  for(const s of db.list('sched:'))if(!side||s.side===side)db.del('sched:'+s.id)
}

export function manageSchedule(db,side,args,now=Date.now()){
  const list=db.list('sched:').filter(s=>s.side===side)
  const view=s=>({schedule_id:s.id,title:s.title,kind:s.kind,spec:s.spec,next_run:formatTime(s.due,s.tz),prompt:s.prompt})
  if(args.action==='list')return {schedules:list.map(view)}
  if(args.action==='delete'){
    check(typeof args.schedule_id==='string'&&args.schedule_id)
    if(args.schedule_id==='all'){
      for(const s of list)db.del('sched:'+s.id)
      return {status:'deleted',deleted:list.length}
    }
    const target=list.find(s=>s.id===args.schedule_id)
    check(target)
    db.del('sched:'+target.id)
    return {status:'deleted',deleted:1,schedule_id:target.id}
  }
  check(args.action==='create'&&list.length<16)
  const title=typeof args.title==='string'?args.title.trim():''
  const prompt=typeof args.prompt==='string'?args.prompt.trim():''
  check(title&&title.length<=80&&prompt&&prompt.length<=4000)
  const tz=args.tz_offset_minutes??480
  check(Number.isInteger(tz)&&tz>=-720&&tz<=840)
  const modes=[args.cron!==undefined,args.run_at!==undefined,args.delay_minutes!==undefined].filter(Boolean).length
  check(modes===1)
  let kind,spec,due,cron
  if(args.cron!==undefined){
    cron=String(args.cron).trim()
    due=validRecurringCron(cron,now,tz)
    kind='cron';spec=cron
  }else if(args.delay_minutes!==undefined){
    check(typeof args.delay_minutes==='number'&&Number.isFinite(args.delay_minutes)&&args.delay_minutes>=0.5&&args.delay_minutes<=43200)
    due=Math.round(now+args.delay_minutes*60000)
    kind='once';spec=formatTime(due,tz)
  }else{
    const raw=String(args.run_at).trim()
    check(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw))
    due=Date.parse(raw)
    check(Number.isFinite(due)&&due>=now+15000&&due<=now+366*86400000)
    kind='once';spec=formatTime(due,tz)
  }
  const id='sch_'+random(8)
  const entry={id,side,title,prompt,kind,spec,cron,tz,due,created:now}
  db.put('sched:'+id,entry,null,due)
  return {status:'scheduled',...view(entry)}
}
