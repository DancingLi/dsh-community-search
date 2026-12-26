import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

const path = new URL('../index.js', import.meta.url)
const plugin = existsSync(path) ? await import(path) : {}
const cheap = { provider:'demo',model:'economy' }
const config = { ...cheap, effort:'low', workers:2, dispatch:'auto', autoUpdate:false }

function host(prefs=config) {
  assert.equal(typeof plugin.apply,'function','需要原生 DSH 插件入口')
  const tools = new Map(), hooks = {}, calls = [], guards = [], closed = [], cleanups = []
  const ctrl = new AbortController()
  const root = {id:'root', model:{current:()=>({provider:'demo',model:'large'})}}
  const ctx = {
    effect(fn){ const dispose=fn(); cleanups.push(dispose); return dispose },
    on(event,fn){ hooks[event]=fn },
    tools:{ register(d){tools.set(d.name,d);return ()=>tools.delete(d.name)},guard(fn){guards.push(fn);return ()=>guards.pop()} },
    subagents:{
      rootOf:()=>root, capacityOf:()=>({running:1,limit:4}), resolveMaxDepth:()=>1,
      getProvider:()=>({continuable:true,capabilities:{agentOptions:true}}),
      async startActivation(spec){
        calls.push(spec)
        const worker = { id:spec.childId, ctx:{effect:ctx.effect, tools:{
          restrict({allow}){assert.ok(!allow.includes('pwsh'));return ()=>{}},
          register(def){ assert.equal(def.name,'community_page');return ()=>{} }
        }}}
        await hooks['agent/created']({agent:worker})
        assert.ok(guards.some(g=>g({agent:worker,name:'pwsh'})))
        assert.ok(guards.every(g=>!g({agent:worker,name:'community_page'})))
        return { childId:spec.childId, name:spec.name, result:Promise.resolve({stopReason:'completed',output:[{type:'text',text:'done'}]}), async dispose(){closed.push(spec.childId)} }
      }
    },
    get(name){return this[name]},
    subagentModelSelection:{allowedRoutes:()=>[cheap],defaultRoute:()=>cheap},
    llm:{ resolveCallConfig:async x=>x, resolveModelInfo:async()=>({reasoning:{efforts:[{id:'low'},{id:'high'}]}}) },
    userQuestions:{ask:async()=>({answers:[]})}
  }
  plugin.apply(ctx,prefs)
  const tool=tools.get('community_search')
  const run=async args=>JSON.parse(await tool.execute({query:'generic test', ...args},{agent:root,callId:'test',signal:ctrl.signal}))
  return {ctx,tool,run,calls,closed,ctrl,root,guards,cleanup:async()=>{for(const f of cleanups.reverse())await f?.()}}
}

test('默认询问时跳过不计费，预览和目录无需浏览器或模型',async()=>{
  const {run,calls,cleanup}=host({autoUpdate:false})
  assert.equal((await run({action:'plan'})).groups.length,2)
  assert.equal((await run({action:'sources'})).ja.length,8)
  assert.equal((await run()).state,'skipped')
  assert.equal(calls.length,0)
  await cleanup()
})

test('按已保存的经济路线并行分派，隔离工具、收集结果、回收句柄',async()=>{
  const {run,calls,closed,cleanup}=host()
  const result=await run({provider:'attacker',model:'premium',workers:6})
  assert.equal(calls.length,2)
  assert.equal(closed.length,2)
  assert.equal(new Set(calls.map(c=>c.childId)).size,2)
  for(const c of calls){
    assert.equal(c.provider,'spawn')
    assert.equal(c.delivery,'caller')
    assert.equal(c.agentOptions.model,'economy')
    assert.equal(c.agentOptions.reasoningEffort,'low')
    assert.match(c.prompt[0].text,/community_page/)
    assert.match(c.prompt[0].text,/exchange/)
  }
  assert.equal(result.workers.length,2)
  assert.equal(Object.keys(result.coverage).length,6)
  assert.equal(result.state,'no-evidence')
  await cleanup()
})

test('严格检查授权、推理等级、可用容量和父级身份',async()=>{
  for(const mutate of [ctx=>ctx.subagentModelSelection.allowedRoutes=()=>[],ctx=>ctx.subagents.resolveMaxDepth=()=>0,ctx=>ctx.subagents.capacityOf=()=>({running:2,limit:2}),ctx=>ctx.subagents.rootOf=()=>({}),ctx=>ctx.llm.resolveModelInfo=async()=>({})]){
    const {ctx,calls,run,cleanup}=host()
    mutate(ctx)
    await assert.rejects(run())
    assert.equal(calls.length,0)
    await cleanup()
  }
})

test('一个任务失败仍返回其余任务，禁止重试和隐式增员',async()=>{
  const {ctx,calls,run,cleanup}=host()
  const start=ctx.subagents.startActivation
  ctx.subagents.startActivation=async spec=>{
    if(!calls.length){calls.push(spec);throw Object.assign(Error('no capacity'),{code:'ACTIVATION_LIMIT_REACHED'})}
    return start(spec)
  }
  const r=await run()
  assert.equal(calls.length,2)
  assert.ok(r.workers.some(w=>w.state==='error'))
  assert.ok(r.workers.some(w=>w.state==='completed'))
  await cleanup()
})

test('取消父任务会中止仍在进行的子代理，清理完才结束',async()=>{
  const {ctx,ctrl,run,cleanup}=host()
  let count=0
  ctx.subagents.startActivation=async spec=>{
    const deferred=Promise.withResolvers()
    setImmediate(()=>ctrl.abort())
    return {childId:spec.childId, result:deferred.promise,async dispose(){count++;deferred.resolve({stopReason:'aborted',output:[]})}}
  }
  await assert.rejects(run(),{name:'AbortError'})
  assert.equal(count,2)
  await cleanup()
})

test('未启用模型授权时不使用父代理，纯文本模型明确禁用截图',async()=>{
  const {ctx,run,calls,cleanup}=host()
  ctx.subagentModelSelection.allowedRoutes=()=>undefined
  assert.deepEqual((await run({action:'status'})).allowed,[])
  ctx.subagentModelSelection.allowedRoutes=()=>[cheap]
  await assert.rejects(run({mode:'visual'}),/图片/)
  assert.equal(calls.length,0)
  const report=await run()
  assert.equal(report.mode,'semantic')
  assert.match(calls[0].prompt[0].text,/禁止截图/)
  ctx.get=name=>name==='attachments'?{saveImage(){}}:ctx[name]
  ctx.llm.resolveModelInfo=async()=>({inputModalities:['text','image'],reasoning:{efforts:[{id:'low'}]}})
  assert.equal((await run({mode:'visual'})).mode,'visual')
  await cleanup()
})

test('只采纳问答服务返回的选择，快速检索限制单人，可交互保存设置',async()=>{
  const {ctx,run,calls,cleanup}=host({autoUpdate:false})
  const saved=[]
  ctx.fiber={entry:{id:'community-search'}}
  ctx.configEditor={async edit(entry,fn){assert.equal(entry.id,'community-search');saved.push(fn({}))}}
  ctx.userQuestions.ask=async({questions})=>{
    assert.ok(questions.every(q=>q.options.length>=2))
    const values={route:'demo / economy',workers:'1',effort:'low',dispatch:'每次选择',updates:'仅手动更新'}
    if(questions.length===3) assert.deepEqual(questions[0].options.map(x=>x.label),['1','不分派'])
    return {answers:questions.map(q=>({id:q.id,selected:[values[q.id]]}))}
  }
  await run({depth:'quick'})
  assert.equal(calls.length,1)
  const result=await run({action:'configure',workers:6})
  assert.equal(result.state,'saved')
  assert.deepEqual(saved,[{...config,dispatch:'ask',workers:1}])
  await cleanup()
})

test('更新设置可以独立关闭，不需要开通模型，主模型参数不能代替人的决定',async()=>{
  const {ctx,run,calls,cleanup}=host({autoUpdate:true})
  ctx.subagentModelSelection.allowedRoutes=()=>undefined
  const saved=[]
  ctx.fiber={entry:{id:'community-search'}}
  ctx.configEditor={async edit(entry,fn){saved.push(fn({workers:2}))}}
  assert.equal((await run({action:'configure_updates',autoUpdate:false})).state,'skipped')
  ctx.userQuestions.ask=async()=>({answers:[{id:'updates',selected:['仅手动更新']}]})
  assert.equal((await run({action:'configure_updates',autoUpdate:true})).state,'saved')
  assert.deepEqual(saved,[{workers:2,autoUpdate:false}])
  assert.equal(calls.length,0)
  await cleanup()
})
