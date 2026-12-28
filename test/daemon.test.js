import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { bridge, Browser } from '../src/browser.js'
import { Ledger, plan } from '../src/search.js'
import * as api from '../src/browser.js'

const instance={instance_id:'private-id',label:'private-label',extension_version:'0.7.1',extension_protocol_version:'2.1',version_skew:false,unresponsive:false}
const online={daemon_version:'0.7.1',protocol_version:'2.1',browsers:[instance]}
const missing=()=>Object.assign(Error('private machine'),{code:'BROWSER_DAEMON_UNAVAILABLE',missing:true})
let number=0
function fixture(...results) {
  const binary=join(homedir(),'bsk-test-'+ ++number)
  const f={calls:[],launches:[],waits:0,binary}
  f.service={spawn(spec){
    f.launches.push(spec)
    const done=new Promise((resolve,reject)=>Object.assign(f,{exit:resolve,fail:reject}))
    return {done,terminate(){assert.fail('共享服务不可停止')}}
  }}
  f.cli=async args=>{
    f.calls.push(args[0])
    if (args[0]==='--version') return '0.7.1'
    assert.deepEqual(args,['status'])
    const item=results.length>1?results.shift():results[0]
    if (item instanceof Error) throw item
    return item
  }
  f.ready=(id,signal)=>api.readyBrowser({cli:f.cli,binary,subprocess:f.service,wait:async()=>{f.waits++}},id,signal)
  return f
}

test('并发冷启动只交给宿主一次，复用时重新探测，退出后可按需恢复',async()=>{
  const f=fixture(missing(),missing(),{...online,browsers:[]},online,online,missing(),online)
  const ready=await Promise.all([f.ready(),f.ready('private-label'),f.ready('private-id')])
  assert.equal(f.launches.length,1)
  assert.deepEqual(f.launches[0].argv,[f.binary,'daemon','start','--foreground'])
  assert.equal(f.launches[0].env.BSK_AUTO_START,'0')
  assert.equal(f.launches[0].stdio.stdin,'ignore')
  assert.equal(f.launches[0].signal,undefined)
  assert.ok(f.waits>=2 && f.waits<=5)
  for (const r of ready) {
    assert.equal(r.id,instance.instance_id)
    assert.equal(r.info.daemon,'started')
    assert.equal(r.info.connected,true)
    assert.equal(r.info.cliVersion,'0.7.1')
    assert.doesNotMatch(JSON.stringify(r.info),/private/)
  }
  assert.equal((await f.ready()).info.daemon,'reused')
  f.exit()
  await Promise.resolve()
  assert.equal((await f.ready()).info.daemon,'started')
  assert.equal(f.launches.length,2)
  f.exit()
})

test('单一等待者退出不影响其他组，已取消的请求无副作用',async()=>{
  const f=fixture(missing(),online)
  const abort=new AbortController()
  const dropped=f.ready(undefined,abort.signal)
  const other=f.ready()
  abort.abort()
  await assert.rejects(dropped,{name:'AbortError'})
  assert.equal((await other).info.connected,true)
  const before=f.calls.length
  await assert.rejects(f.ready(undefined,abort.signal),{name:'AbortError'})
  assert.equal(f.calls.length,before)
  f.exit()
})

test('仅在已启动服务的就绪窗口内允许短暂超时，不再发起启动',async()=>{
  const timeout=Object.assign(Error('private timeout'),{code:'timeout'})
  const warmup=fixture(missing(),timeout,online)
  assert.equal((await warmup.ready()).info.connected,true)
  assert.equal(warmup.launches.length,1)
  warmup.exit()
  const first=fixture(timeout,online)
  await assert.rejects(first.ready(),{code:'BROWSER_STATUS_FAILED'})
  assert.equal(first.launches.length,0)
})

test('空列表、权限错误、超时和畸形状态都不启动第二个服务',async()=>{
  for(const [result,code] of [[{...online,browsers:[]},'BROWSER_DISCONNECTED'],[Error('private timeout'),'BROWSER_STATUS_FAILED'],[Object.assign(Error('private'),{code:'EACCES'}),'BROWSER_STATUS_FAILED'],[{},'BROWSER_STATUS_FAILED'],[Object.assign(Error('private'),{code:'BROWSER_DAEMON_UNAVAILABLE'}),'BROWSER_DAEMON_UNAVAILABLE']]) {
    const f=fixture(result)
    await assert.rejects(f.ready(),e=>e.code===code && !e.message.includes('private'))
    assert.equal(f.launches.length,0)
    assert.ok(f.waits<=5)
  }
})

test('发现歧义、指定实例缺失、连接无响应或协议不符时不打开会话',async()=>{
  const second={...instance,instance_id:'private-id2'}
  for(const [browsers,id,code] of [[[instance,second],undefined,'BROWSER_SELECTION_REQUIRED'],[[instance,second],instance.label,'BROWSER_SELECTION_REQUIRED'],[[instance],'private-missing','BROWSER_SELECTION_REQUIRED'],[[{...instance,unresponsive:true}],undefined,'BROWSER_DISCONNECTED'],[[{...instance,version_skew:true}],undefined,'BROWSER_PROTOCOL_MISMATCH'],[[{...instance,extension_protocol_version:'2.0'}],undefined,'BROWSER_PROTOCOL_MISMATCH']]) {
    const f=fixture({...online,browsers})
    await assert.rejects(f.ready(id),e=>e.code===code && !JSON.stringify(e).includes('private'))
    assert.equal(f.launches.length,0)
  }
  const f=fixture({...online,browsers:[instance,second]})
  assert.equal((await f.ready(second.instance_id)).id,second.instance_id)
})

test('托管启动等待有上限，仍在启动的进程不重复拉起，失败后可再探测',async()=>{
  const f=fixture(missing())
  await assert.rejects(f.ready(),{code:'BROWSER_DAEMON_UNAVAILABLE'})
  assert.ok(f.calls.filter(x=>x==='status').length<=6)
  await assert.rejects(f.ready(),{code:'BROWSER_DAEMON_UNAVAILABLE'})
  assert.equal(f.launches.length,1)
  f.fail(Error('private spawn'))
  await Promise.resolve()
  f.service.spawn=()=>{throw Error('private launch')}
  await assert.rejects(f.ready(),e=>e.code==='BROWSER_DAEMON_UNAVAILABLE' && !e.message.includes('private'))
  f.service=undefined
  await assert.rejects(f.ready(),{code:'BROWSER_DAEMON_UNAVAILABLE'})
})

test('后台和扩展协议一致但低于支持版本时停止',async()=>{
  const legacy=fixture({...online,protocol_version:'1.9',browsers:[{...instance,extension_protocol_version:'1.9'}]})
  await assert.rejects(legacy.ready(),{code:'BROWSER_PROTOCOL_MISMATCH'})
})

test('探测后的实例编号不能重新解释为标签',async()=>{
  const calls=[]
  const cli=async args=>{
    calls.push(args)
    if (args[0]==='session') return {session_id:'private-session',browser_instance_id:'other',incognito:false}
    if (args[0]==='browsers') return [{instance_id:'other',label:instance.instance_id}]
  }
  cli.ready=fixture(online).ready
  const b=new Browser({ledger:new Ledger(plan({query:'test'})),idx:0,locks:new Map(),cli,browserId:instance.label})
  try {await assert.rejects(b.start(),{code:'BROWSER_IDENTITY_MISMATCH'})} finally {await b.close()}
  assert.deepEqual(calls.map(args=>args[0]),['session','close'])
  assert.ok(calls[0].includes(instance.instance_id))
  assert.deepEqual(calls[1],['close','--scope',b.scope])
})

test('CLI 每次只在子进程禁用隐式启动，状态探测失败不创建或关闭会话',async()=>{
  const current=process.env.BSK_AUTO_START
  const cli=bridge({browserPath:process.execPath})
  assert.equal(await cli(['-e','process.stdout.write(JSON.stringify(process.env.BSK_AUTO_START??null))','--']),'0')
  assert.equal(process.env.BSK_AUTO_START,current)
  const calls=[]
  const fake=async args=>{calls.push(args)}
  fake.ready=async()=>{throw Object.assign(Error('failed'),{code:'BROWSER_STATUS_FAILED'})}
  const b=new Browser({ledger:new Ledger(plan({query:'test'})),idx:0,locks:new Map(),cli:fake})
  await assert.rejects(b.start(),{code:'BROWSER_STATUS_FAILED'})
  await b.close()
  assert.deepEqual(calls,[])
})
