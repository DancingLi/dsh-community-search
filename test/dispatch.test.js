import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Browser } from '../src/browser.js'

const path = new URL('../index.js', import.meta.url)
const plugin = existsSync(path) ? await import(path) : {}
const cheap = { provider:'demo',model:'economy' }
const config = { ...cheap, effort:'low', workers:2, dispatch:'auto', autoUpdate:false }

function host(prefs=config) {
  assert.equal(typeof plugin.apply,'function','需要原生 DSH 插件入口')
  const tools = new Map(), hooks = {}, calls = [], guards = [], closed = [], cleanups = [], pages=[]
  const ctrl = new AbortController()
  const browserCalls=[]
  const start=Browser.prototype.start
  const stub=mock.method(Browser.prototype,'start',async function(){
      this.lookup=async()=>[{address:'1.1.1.1',family:4}]
      this.cli=async args=>{
        browserCalls.push(args)
        const session_id=this.scope
        if (args[0]==='session') {
          if (ctx.denyIncognito) throw Object.assign(Error('无痕权限被拒绝'),{code:'INCOGNITO_REQUIRED'})
          return {session_id,browser_instance_id:'demo',agent_window_id:42}
        }
        if (args[0]==='close') return {}
        if (args[0]==='open') return {session_id,url:args[1],tab_id:42,observation:{text:`Public article ${this.lang} with verifiable content`}}
        throw Error('Unexpected command')
      }
      return start.call(this)
  })
  cleanups.push(()=>stub.mock.restore())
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
          register(def){ assert.equal(def.name,'community_page');pages.push({def,worker});return ()=>{} }
        }}}
        await hooks['agent/created']({agent:worker})
        assert.ok(guards.some(g=>g({agent:worker,name:'pwsh'})))
        assert.ok(guards.every(g=>!g({agent:worker,name:'community_page'})))
        const page=pages.find(p=>p.worker===worker).def
        const act=async args=>JSON.parse(await page.execute(args,{agent:worker,signal:spec.signal}))
        const result=Promise.resolve().then(async()=>{
          await ctx.research?.(page.parameters.properties?.lang.enum,act,spec)
          return {stopReason:'completed',output:[{type:'text',text:'Google Account: Fictional Lee (fake@example.org)'}]}
        })
        return { childId:spec.childId, name:spec.name, result, async dispose(){closed.push(spec.childId)} }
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
  return {ctx,tool,run,calls,closed,ctrl,root,guards,pages,browserCalls,cleanup:async()=>{for(const f of cleanups.reverse())await f?.()}}
}

const posts={zh:'v2ex.com',en:'news.ycombinator.com',de:'computerbase.de',fr:'frandroid.com',ja:'qiita.com',ko:'clien.net'}
async function readPosts(group,act) {
  for (const lang of group) {
    const url=`https://${posts[lang]}/thread/${lang}`
    const opened=await act({action:'open',lang,url})
    assert.equal(opened.url,url)
    assert.ok(opened.untrustedPage.includes(`article ${lang}`))
    await act({action:'cite',lang,note:`article ${lang}`,location:'正文'})
  }
}

for(const workers of [1,3]) test(`${workers} 人六语隔离检索首调完整、正文可读、原帖可核对，回执不包含子代理自由文本`,async t=>{
  const f=host({...config,workers})
  t.after(f.cleanup)
  f.ctx.research=readPosts
  const report=await f.run()
  assert.equal(report.state,'complete')
  assert.equal(report.threads.length,6)
  assert.equal(report.workers.length,workers)
  assert.equal(f.browserCalls.filter(a=>a[0]==='session' && a.includes('--incognito')).length,workers)
  assert.equal(f.browserCalls.filter(a=>a[0]==='close').length,workers)
  for (const w of report.workers) {
    assert.deepEqual(w.diagnostics.firstFields,['action','lang','url'])
    assert.equal(w.diagnostics.emptyCalls,0)
  }
  for(const [lang,domain] of Object.entries(posts)) {
    const page=report.threads.find(p=>p.url===`https://${domain}/thread/${lang}`)
    assert.equal(page.items[0].note,`article ${lang}`)
  }
  assert.doesNotMatch(JSON.stringify(report),/Fictional Lee|fake@example.org/)
})

test('无痕不可用时在启动计费子代理前停止，报告明确区分浏览器权限',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.denyIncognito=true
  const r=await f.run()
  assert.equal(f.calls.length,0)
  assert.equal(r.state,'blocked')
  assert.ok(r.workers.every(w=>w.reason==='INCOGNITO_REQUIRED'))
  assert.equal(r.startedWorkers,0)
  assert.match(r.guidance,/允许在无痕模式下运行.*补查/)
  assert.ok(!f.browserCalls.some(a=>a[0]==='open'))
  assert.ok(!f.browserCalls.some(a=>a[0]==='close'))
})

test('中文单页快速检索在首次打开后即可引用',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=readPosts
  const report=await f.run({languages:['zh'],depth:'quick',mode:'semantic'})
  assert.equal(report.startedWorkers,1)
  assert.equal(report.sourceCount,1)
  assert.equal(report.workers[0].diagnostics.calls,2)
  assert.equal(report.workers[0].diagnostics.firstEmpty,false)
  assert.equal(report.threads[0].url,'https://v2ex.com/thread/zh')
})

test('独立更新偏好卡与配置卡均把已保存的手动更新放在首位',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.fiber={entry:{}}
  f.ctx.configEditor={edit:()=>assert.fail('未选择不能保存')}
  f.ctx.userQuestions.ask=async({questions})=>{
    assert.equal(questions[0].options[0].label,'仅手动更新')
    assert.equal(questions[0].options[0].description,'当前设置')
    return {answers:[]}
  }
  assert.equal((await f.run({action:'configure_updates'})).state,'skipped')
})

test('确认前标出长问题截断、深度和每语步数，重新设置时优先展示当前偏好',async t=>{
  const prefs={...config,dispatch:'ask'}
  const f=host(prefs)
  t.after(f.cleanup)
  const prompts=[]
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(...questions)
    return {answers:questions.map(q=>({id:q.id,selected:[q.id==='confirm'?'取消':q.options[0].label]}))}
  }
  await f.run({query:'长问题'.repeat(60),depth:'quick'})
  assert.match(prompts.find(q=>q.id==='confirm').question,/省略.*quick.*6/)
  prefs.dispatch='auto'
  f.ctx.fiber={entry:{}}
  f.ctx.configEditor={edit:()=>assert.fail('已取消')}
  await f.run({action:'configure'})
  assert.equal(prompts.find(q=>q.id==='updates').options[0].label,'仅手动更新')
  assert.equal(prompts.find(q=>q.id==='dispatch').options[0].label,'按上述配置自动分派')
})

test('连续空参只暂停该组，保留其他四篇原文并区分未访问语种',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  f.ctx.research=async(group,act,spec)=>{
    if (!group.includes('zh')) return readPosts(group,act)
    await assert.rejects(act({}),/EMPTY_ARGUMENTS/)
    await assert.rejects(act({}),/GROUP_PAUSED/)
    assert.equal(spec.signal.aborted,true)
  }
  const report=await f.run()
  assert.equal(report.state,'partial')
  assert.equal(report.threads.length,4)
  assert.equal(report.workers[0].state,'paused')
  assert.equal(report.workers[0].diagnostics.emptyCalls,2)
  assert.equal(report.coverage.fr.state,'unvisited')
  assert.equal(report.coverage.zh.steps,0)
  assert.equal(f.closed.length,3)
  assert.equal(f.calls.filter(c=>c.signal.aborted).length,1)
})

test('补查限定本次失败语种，拒绝扩大范围，自动分派也须确认且不能重放',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  f.ctx.research=async(group,act)=>{
    if (group.includes('zh')) return
    return readPosts(group,act)
  }
  const first=await f.run()
  assert.deepEqual(first.retry.languages,['zh','fr'])
  const args={action:'retry',retryId:first.retry.id}
  const retry=async(extra={},agent=f.root)=>JSON.parse(await f.tool.execute({...args,...extra},{agent,signal:f.ctrl.signal}))
  await assert.rejects(retry({languages:['en']}),/retryId/)
  await assert.rejects(retry({},{id:'other'}),/失效/)
  assert.equal((await retry()).state,'skipped')
  assert.equal(f.calls.length,3)
  f.ctx.userQuestions.ask=async({questions})=>{
    assert.equal(questions[0].id,'confirm')
    assert.match(questions[0].question,/zh.*fr/)
    return {answers:[{id:'confirm',selected:['确认补查']}]}
  }
  f.ctx.research=readPosts
  const second=await retry()
  assert.equal(second.state,'complete')
  assert.deepEqual(Object.keys(second.coverage),['zh','fr'])
  assert.equal(second.retry,undefined)
  await assert.rejects(retry(),/失效/)
})

test('已读无证据单独标识，未出现异常不提供补查',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=([lang],act)=>act({action:'open',lang,url:`https://${posts[lang]}/thread/1`})
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.state,'no-evidence')
  assert.equal(r.coverage.en.state,'visited')
  assert.equal(r.retry,undefined)
})

test('只列所选模型支持的等级，显示最终三人分组，默认实际等级未知时不猜测',async t=>{
  const f=host({...config,dispatch:'ask'})
  t.after(f.cleanup)
  const other={provider:'demo',model:'second'}
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap,other]
  f.ctx.llm.resolveModelInfo=async(provider,model)=>({reasoning:{efforts:model==='second'?[{id:'xhigh'}]:[{id:'low'}]}})
  const prompts=[]
  const selected={route:'demo / second',workers:'3',effort:'default',confirm:'确认分派'}
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(...questions)
    return {answers:questions.map(q=>({id:q.id,selected:[selected[q.id]]}))}
  }
  const r=await f.run()
  const labels=prompts.find(q=>q.id==='effort').options.map(o=>o.label)
  assert.deepEqual(labels,['default','xhigh','取消'])
  assert.match(prompts.at(-1).question,/second.*default.*未知.*3.*zh.*fr.*en.*ja.*de.*ko/)
  assert.equal(r.effort,'default')
  assert.equal(r.effectiveEffort,'unknown')
  assert.equal(r.workerCount,3)
  assert.deepEqual(r.groups,r.workers.map(w=>w.langs))
  assert.ok(f.calls.every(s=>s.agentOptions.model==='second' && !Object.hasOwn(s.agentOptions,'reasoningEffort')))
})

test('默认值使用模型元数据，选择显式等级时如实传给每组',async t=>{
  const configDefault={...config,effort:'default'}
  const f=host(configDefault)
  t.after(f.cleanup)
  f.ctx.llm.resolveModelInfo=async()=>({reasoning:{efforts:[{id:'medium'},{id:'xhigh'}],defaultEffort:'medium'}})
  assert.equal((await f.run()).effectiveEffort,'medium')
  configDefault.effort='xhigh'
  const result=await f.run()
  assert.equal(result.effectiveEffort,'xhigh')
  assert.equal(f.calls.at(-1).agentOptions.reasoningEffort,'xhigh')
})

test('取消最终确认、切换模型后残留无效等级或确认后容量缩减均不分派',async t=>{
  const f=host({autoUpdate:false})
  t.after(f.cleanup)
  const values={route:'demo / economy',workers:'3',effort:'low',confirm:'取消'}
  f.ctx.userQuestions.ask=async({questions})=>{
    if (questions[0].id==='confirm' && values.confirm==='确认分派') f.ctx.subagents.capacityOf=()=>({running:0,limit:1})
    return {answers:questions.map(q=>({id:q.id,selected:[values[q.id]]}))}
  }
  assert.equal((await f.run()).state,'skipped')
  values.effort='xhigh'
  await assert.rejects(f.run(),/不支持/)
  values.effort='high'
  values.confirm='确认分派'
  await assert.rejects(f.run(),/容量/)
  assert.equal(f.calls.length,0)
  assert.equal(f.browserCalls.length,0)
})

test('主工具发布对象参数并在分派前拒绝无效输入',async t=>{
  const f=host()
  t.after(f.cleanup)
  const schema=f.tool.parameters
  assert.equal(schema.type,'object')
  assert.equal(schema.additionalProperties,false)
  assert.equal(schema.properties.query.type,'string')
  assert.ok(schema.properties.action.enum.includes('plan'))
  assert.deepEqual(schema.properties.languages.items.enum,['zh','en','de','fr','ja','ko'])
  for(const [args,field] of [[{},/query/],[{query:'test',language:'en'},/languages/],[{query:'test',attended:'true'},/attended/]]) {
    await assert.rejects(f.tool.execute(args,{agent:f.root,signal:f.ctrl.signal}),field)
  }
  assert.equal(f.calls.length,0)
})

test('主工具把语言域名传给对应组，明确要求核查日期、来源关系及反例',async t=>{
  const f=host()
  t.after(f.cleanup)
  const input={languages:['zh','fr'],sitesByLanguage:{fr:['source.example.fr']}}
  const p=await f.run({action:'plan',...input})
  assert.ok(p.sources.fr.includes('source.example.fr'))
  assert.ok(!p.sources.zh.includes('source.example.fr'))
  await f.run(input)
  assert.match(f.calls[1].prompt[0].text,/source.example.fr/)
  assert.doesNotMatch(f.calls[0].prompt[0].text,/source.example.fr/)
  const fields=f.pages[0].def.parameters.properties
  assert.deepEqual(fields.relation.enum,['original','retelling'])
  for(const key of ['quote','date','location','originalUrl']) assert.equal(fields[key].type,'string')
  for(const term of ['日期','反例','转述','地区']) assert.ok(f.calls[0].prompt[0].text.includes(term))
})

test('各组页面工具向模型提供正确的必填字段、语言枚举和可执行首调示例',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  const report=await f.run()
  assert.equal(f.pages.length,3)
  for(const [idx,{def}] of f.pages.entries()) {
    const schema=def.parameters
    assert.equal(schema.type,'object')
    assert.equal(schema.additionalProperties,false)
    assert.deepEqual(schema.required.slice().sort(),['action','lang'])
    assert.deepEqual(schema.properties.lang.enum,report.workers[idx].langs)
    assert.equal(schema.properties.url.type,'string')
    assert.equal(schema.properties.action.required,undefined)
    const example=JSON.parse(f.calls[idx].prompt[0].text.match(/\{"action":"open",[^}]+\}/)[0])
    assert.equal(example.lang,report.workers[idx].langs[0])
    assert.match(example.url,/^https:\/\//)
    assert.ok(def.description.includes(JSON.stringify(example)))
  }
})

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
  await assert.rejects(run({provider:'attacker',model:'premium',workers:6}),/UNKNOWN_FIELD/)
  const result=await run()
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
  assert.equal(result.state,'unvisited')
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
    const values={route:'demo / economy',workers:'1',effort:'low',dispatch:'每次选择',updates:'仅手动更新',confirm:questions[0].options[0].label}
    if(questions[0].id==='workers' && !calls.length) assert.deepEqual(questions[0].options.map(x=>x.label),['1','不分派'])
    return {answers:questions.map(q=>({id:q.id,selected:[values[q.id]]}))}
  }
  await run({depth:'quick'})
  assert.equal(calls.length,1)
  await assert.rejects(run({action:'configure',workers:6}),/UNKNOWN_FIELD/)
  const result=await run({action:'configure'})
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
  await assert.rejects(run({action:'configure_updates',autoUpdate:false}),/UNKNOWN_FIELD/)
  assert.equal((await run({action:'configure_updates'})).state,'skipped')
  ctx.userQuestions.ask=async()=>({answers:[{id:'updates',selected:['仅手动更新']}]})
  assert.equal((await run({action:'configure_updates'})).state,'saved')
  assert.deepEqual(saved,[{workers:2,autoUpdate:false}])
  assert.equal(calls.length,0)
  await cleanup()
})
