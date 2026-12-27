// Workers Free includes 13,000 GB-s daily; 24h at 128 MB is about 11,059 GB-s.
// The estimate cannot guarantee future consumption or detect the account's plan.
export function estimate(rows,ownId,today){
  let total=0,others=0,previous=0
  for(const row of rows){
    const {date,namespaceId}=row.dimensions
    const value=row.sum.duration
    if(!namespaceId||!date||!Number.isFinite(value)||value<0)throw Error('Invalid analytics')
    if(date===today)total+=value
    if(namespaceId===ownId)continue
    if(date===today)others+=value
    else previous+=value
  }
  return {date:today,usedGBs:Math.round(total),otherGBs:Math.round(others),previousOtherGBs:Math.round(previous),
    risk:total>=13000?'exhausted':Math.max(previous,others)+86400*0.128>13000?'shared':'no_warning'}
}
export async function usage(account,auth,ownId){
  const date=new Date()
  const today=date.toISOString().slice(0,10)
  const yesterday=new Date(date.getTime()-86400000).toISOString().slice(0,10)
  const query='query($id:String!){viewer{accounts(filter:{accountTag:$id}){durableObjectsPeriodicGroups(filter:{date_geq:"'+yesterday+'",date_leq:"'+today+'"},limit:1000){dimensions{namespaceId date}sum{duration}}}}}'
  const r=await fetch('https://api.cloudflare.com/client/v4/graphql',{method:'POST',redirect:'error',signal:AbortSignal.timeout(18000),
    headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify({query,variables:{id:account}})})
  const d=await r.json(),rows=d.data?.viewer?.accounts?.[0]?.durableObjectsPeriodicGroups
  if(!r.ok||d.errors?.length||!Array.isArray(rows)||rows.length>=1000)throw Error('Incomplete analytics')
  return estimate(rows,ownId,today)
}
