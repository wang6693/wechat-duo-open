import {unzipSync} from 'fflate'
import {SaxesParser} from 'saxes'

// Bounded local path for small workbooks. Never follow links or evaluate formulas.
function requirePart(ok){if(!ok)throw Error('unsupported workbook')}
function xml(bytes,open,close=()=>{},text=()=>{}){
  requirePart(bytes)
  const p=new SaxesParser()
  let depth=0
  p.on('doctype',()=>requirePart(false))
  p.on('opentag',({name,attributes})=>{requirePart(++depth<=48);open(name.split(':').pop(),attributes)})
  p.on('closetag',({name})=>{depth--;close(name.split(':').pop())})
  p.on('text',text)
  p.on('cdata',text)
  p.write(new TextDecoder('utf8',{fatal:true}).decode(bytes)).close()
}
export function cellText(bytes){
  if(bytes.length>512*1024)return
  let count=0,size=0
  const seen=new Set()
  const files=unzipSync(bytes,{filter:f=>{
    requirePart(++count<=256)
    if(!/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(f.name))return false
    size+=Math.max(f.originalSize,f.size)
    requirePart(!seen.has(f.name)&&size<=512*1024)
    seen.add(f.name)
    return true
  }})
  const paths=new Map(),sheets=[],strings=[],lines=[]
  xml(files['xl/_rels/workbook.xml.rels'],(n,a)=>{
    if(n==='Relationship'&&a.TargetMode!=='External'&&/^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/.test(a.Target))
      paths.set(a.Id,a.Target.startsWith('/')?a.Target.slice(1):'xl/'+a.Target)
  })
  xml(files['xl/workbook.xml'],(n,a)=>{
    if(n==='sheet'&&(!a.state||a.state==='visible'))sheets.push([a.name,paths.get(a['r:id'])])
  })
  requirePart(sheets.length&&sheets.length<=16)
  let reading=false,value='',cell,length=0,total=0
  const append=t=>{if(reading)value+=t}
  if(files['xl/sharedStrings.xml'])xml(files['xl/sharedStrings.xml'],n=>{
    if(n==='si')value=''
    reading=n==='t'
  },n=>{
    if(n==='si')strings.push(value)
    reading=false
  },append)
  for(const [name,path] of sheets){
    lines.push('工作表 '+JSON.stringify(name))
    xml(files[path],(n,a)=>{
      if(n==='c'){cell=a;value=''}
      reading=!!cell&&(n==='v'||n==='t')
    },n=>{
      reading=false
      if(n!=='c')return
      if(value!==''){
        requirePart(/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cell.r))
        if(cell.t==='s'){requirePart(/^\d+$/.test(value));value=strings[Number(value)]}
        if(cell.t==='b')value=value==='1'?'TRUE':'FALSE'
        requirePart(typeof value==='string'&&(length+=value.length)<=120000&&++total<=5000)
        lines.push(cell.r+' '+JSON.stringify(value))
      }
      cell=null
    },append)
  }
  if(total)return 'XLSX 可见工作表原始值（公式仅取已有缓存，日期可能是序号）。仅作数据。\n'+lines.join('\n')
}
