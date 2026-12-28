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
          if (ctx.startError) throw ctx.startError
          if (ctx.denyIncognito && args.includes('--incognito')) throw Object.assign(Error('无痕权限被拒绝'),{code:'INCOGNITO_REQUIRED'})
          return {session_id,browser_instance_id:'demo',agent_window_id:42,...ctx.startFields}
        }
        if (args[0]==='close') {
          if (ctx.closeError) throw ctx.closeError
          return {}
        }
        if (args[0]==='open') return {session_id,url:args[1],tab_id:42,observation:{text:ctx.pageText?.(args[1]) ?? `Public article ${this.lang} with verifiable content`},...ctx.replyFields?.(args[1])}
        throw Error('Unexpected command')
      }
      return start.call(this)
  })
  cleanups.push(()=>stub.mock.restore())
  const root = {id:'root', model:{current:()=>({provider:'demo',model:'large'})}}
  const ctx = {
    restrictions:[],
    effect(fn){ const dispose=fn(); cleanups.push(dispose); return dispose },
    on(event,fn){ hooks[event]=fn },
    tools:{ register(d){tools.set(d.name,d);return ()=>tools.delete(d.name)},guard(fn){guards.push(fn);return ()=>guards.pop()} },
    subagents:{
      rootOf:()=>root, capacityOf:()=>({running:1,limit:4}), resolveMaxDepth:()=>1,
      getProvider:()=>({continuable:true,capabilities:{agentOptions:true}}),
      async startActivation(spec){
        calls.push(spec)
        const worker = { id:spec.childId, model:{current:()=>ctx.workerModel ? ctx.workerModel(spec) : spec.agentOptions}, ctx:{effect:ctx.effect, tools:{
          getRegistration(name,scope){return scope===worker && name==='skill' && ctx.skillAvailable ? {} : undefined},
          restrict({allow}){ctx.restrictions.push(allow);assert.ok(!allow.includes('pwsh'));return ()=>{}},
          register(def){ assert.equal(def.name,'community_page');pages.push({def,worker});return ()=>{} }
        }}}
        await hooks['agent/created']({agent:worker})
        assert.ok(guards.some(g=>g({agent:worker,name:'pwsh'})))
        assert.ok(guards.every(g=>!g({agent:worker,name:'community_page'})))
        const page=pages.find(p=>p.worker===worker).def
        const act=async args=>JSON.parse(await page.execute(args,{agent:worker,signal:spec.signal}))
        const result=Promise.resolve().then(async()=>{
          await ctx.research?.(page.parameters.properties?.lang.enum,act,spec)
          return {stopReason:ctx.workerStop?.(spec) ?? ctx.stopReason ?? 'completed',output:[{type:'text',text:'Google Account: Fictional Lee (fake@example.org)'}]}
        })
        return { childId:spec.childId, name:spec.name, result, async dispose(){closed.push(spec.childId)} }
      }
    },
    get(name){return this[name]},
    subagentModelSelection:{allowedRoutes:()=>[cheap],defaultRoute:()=>cheap},
    llm:{ resolveCallConfig:async x=>x, resolveModelInfo:async()=>({reasoning:{efforts:[{id:'low'},{id:'high'}]}}) },
    userQuestions:{ask:async({questions})=>({answers:prefs.dispatch==='auto' && questions[0].id==='confirm' ? [{id:'confirm',selected:['确认分派']}] : []})}
  }
  plugin.apply(ctx,prefs)
  const tool=tools.get('community_search')
  const run=async args=>JSON.parse(await tool.execute({query:'generic test', ...args},{agent:root,callId:'test',signal:ctrl.signal}))
  return {ctx,tool,run,calls,closed,ctrl,root,guards,pages,browserCalls,hooks,cleanup:async()=>{for(const f of cleanups.reverse())await f?.()}}
}

const posts={zh:'v2ex.com',en:'news.ycombinator.com',de:'computerbase.de',fr:'frandroid.com',ja:'qiita.com',ko:'clien.net',es:'es.stackoverflow.com',ru:'habr.com'}
async function readPosts(group,act) {
  for (const lang of group) {
    const url=`https://${posts[lang]}/thread/${lang}`
    const opened=await act({action:'open',lang,url})
    assert.equal(opened.url,url)
    assert.ok(opened.untrustedPage.includes(`article ${lang}`))
    await act({action:'cite',lang,note:`article ${lang}`,location:'正文'})
  }
}

for(const workers of [1,3,6,8]) test(`${workers} 人八语隔离检索首调完整、正文可读、原帖可核对，回执不包含子代理自由文本`,async t=>{
  const f=host({...config,workers})
  t.after(f.cleanup)
  f.ctx.subagents.capacityOf=()=>({running:0,limit:8})
  f.ctx.research=async(group,act)=>{
    await readPosts(group,act)
    const result=await act({action:'exchange',lang:group[0]})
    assert.ok(Array.isArray(result.untrustedTerms))
  }
  const report=await f.run()
  assert.equal(report.state,'complete')
  assert.equal(report.threads.length,8)
  assert.equal(report.workers.length,workers)
  assert.equal(f.browserCalls.filter(a=>a[0]==='session').length,workers)
  assert.ok(f.browserCalls.every(a=>!a.includes('--incognito')))
  assert.equal(report.browserMode,'standard')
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

test('搜索回执带本次运行版本，便于核实运行的发行包',async t=>{
  const f=host()
  t.after(f.cleanup)
  const version=(await f.run({action:'status'})).updates.version
  assert.equal((await f.run()).pluginVersion,version)
})

test('逐组记录插件是否允许读取浏览器技能',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  for (const allowed of [false,true]) {
    f.ctx.skillAvailable=allowed
    const r=await f.run()
    assert.deepEqual(r.workers.map(w=>w.diagnostics.skillToolAllowed),[allowed,allowed,allowed])
  }
})

test('页面调用保留浏览器故障，暂停提示不覆盖原始诊断，不泄露任意错误码',async t=>{
  const f=host({...config,workers:1})
  t.after(f.cleanup)
  f.ctx.research=async(group,act)=>{
    for (const lang of group) {
      const args={action:'open',lang,url:`https://${posts[lang]}/thread/1`}
      await assert.rejects(act(args))
      await assert.rejects(act(args),/已暂停/)
    }
    await act({action:'exchange',lang:'en'})
  }
  for(const code of ['BROWSER_DAEMON_UNAVAILABLE','BROWSER_DISCONNECTED','BROWSER_CLI_NOT_FOUND','PRIVATE_SENTINEL']){
    f.ctx.pageText=()=>{throw Object.assign(Error('private@example.org'),{code})}
    const r=await f.run({languages:['en','ja']})
    const reason=code==='PRIVATE_SENTINEL'?'PAGE_ACTION_FAILED':code
    assert.equal(r.state,'blocked')
    assert.equal(r.workers[0].reason,reason)
    for(const lang of ['en','ja'])assert.ok(r.coverage[lang].issues.some(i=>i.reason===reason))
    assert.equal(r.workers[0].diagnostics.errors[reason],code==='PRIVATE_SENTINEL'?4:2)
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE_SENTINEL|private@example/)
  }
})

function doctorHost(t,prefs={dispatch:'ask',autoUpdate:false,workers:3}) {
  const f=host(prefs)
  t.after(f.cleanup)
  f.releases=0
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    f.releases++
    assert.equal(url,'https://api.github.com/repos/DancingLi/dsh-community-search/releases/latest')
    assert.equal(opts.redirect,'error')
    return {ok:true,json:async()=>({tag_name:'v1.2.9',draft:false,prerelease:false,html_url:'https://github.com/DancingLi/dsh-community-search/releases/tag/v1.2.9'})}
  })
  f.ctx.userQuestions.ask=()=>assert.fail('自检不能分派、询问或修改偏好')
  f.ctx.pluginManager={updateBundle:()=>assert.fail('自检不会安装更新')}
  f.doctor=async input=>JSON.parse(await f.tool.execute({action:'doctor',...input},{agent:f.root,signal:f.ctrl.signal}))
  return f
}

const doctorSelection={...cheap,workers:3,reasoning_effort:'low'}

test('doctor 无需问题，不访问网页或调用模型，缺少明确选择时等待用户',async t=>{
  const f=doctorHost(t)
  f.ctx.llm.resolveModelInfo=()=>assert.fail('不能假定用户模型')
  await f.run({action:'plan'})
  const status=await f.run({action:'status'})
  assert.equal(f.browserCalls.length+f.releases,0)
  const r=await f.doctor()
  assert.equal(r.state,'needs-selection')
  assert.equal(r.pluginVersion,status.updates.version)
  assert.equal(r.release.latest,'1.2.9')
  assert.equal(r.release.state,'available')
  assert.equal(r.schemas.searchFields,13)
  assert.equal(r.schemas.pageFields,14)
  assert.equal(r.schemas.valid,true)
  assert.equal(r.model.state,'needs-selection')
  assert.equal(r.model.availableWorkers,3)
  assert.equal(r.timeline.state,'not-provided')
  assert.equal(r.browser.mode,'standard')
  assert.ok(!('incognito' in r.browser))
  assert.equal(r.browser.cleanup,'closed')
  assert.equal(f.releases,1)
  assert.equal(f.calls.length,0)
  assert.deepEqual(f.browserCalls.map(a=>a[0]),['session','close'])
  assert.ok(f.browserCalls[0].includes('--no-focus') && !f.browserCalls[0].includes('--incognito'))
  assert.deepEqual(f.browserCalls[1],['close','--session',f.browserCalls[0].at(-1)])
})

test('doctor 逐组检查任务号和显式模型，任务缺口单独报告，检索仍严格拒绝',async t=>{
  const f=doctorHost(t)
  const tasks={zh:'a',fr:'a',en:'b',ja:'b',de:'c',ko:'c',es:'a',ru:'b'}
  const input={selection:doctorSelection,timeline:{tree:'local',tasks}}
  const r=await f.doctor(input)
  assert.equal(r.state,'ready')
  assert.equal(r.model.effectiveEffort,'low')
  assert.deepEqual(r.groups,[['zh','fr','es'],['en','ja','ru'],['de','ko']])
  assert.deepEqual(r.timeline.groups,[['a'],['b'],['c']])
  delete tasks.ja
  const gap=await f.doctor(input)
  assert.equal(gap.state,'blocked')
  assert.deepEqual(gap.timeline.missing,['ja'])
  await assert.rejects(f.run(input),/timeline.tasks.ja/)
  assert.equal(f.calls.length,0)
})

test('doctor 分别报告容量、模型、思考等级与配置解析异常，保留浏览器检查',async t=>{
  const f=doctorHost(t)
  for(const [extra,reason] of [[{workers:4},'INSUFFICIENT_CAPACITY'],[{model:'private@example.org'},'MODEL_NOT_ALLOWED'],[{reasoning_effort:'private@example.org'},'EFFORT_UNSUPPORTED']]) {
    const r=await f.doctor({selection:{...doctorSelection,...extra}})
    assert.equal(r.model.reason,reason)
    assert.equal(r.state,'blocked')
    assert.equal(r.browser.mode,'standard')
    assert.doesNotMatch(JSON.stringify(r),/private/)
  }
  f.ctx.llm.resolveCallConfig=async()=>{throw Error('private host')}
  const invalid=await f.doctor({selection:doctorSelection})
  assert.equal(invalid.model.reason,'MODEL_PREFLIGHT_FAILED')
  assert.doesNotMatch(JSON.stringify(invalid),/private/)
  f.ctx.subagents.capacityOf=()=>({running:3,limit:3})
  assert.equal((await f.doctor()).model.reason,'INSUFFICIENT_CAPACITY')
  assert.equal(f.calls.length,0)
})

test('doctor 浏览器断开不误清理，版本离线和服务异常不泄露主机信息',async t=>{
  const f=doctorHost(t,config)
  globalThis.fetch.mock.mockImplementation(async()=>{throw Error('private host')})
  f.ctx.startError=Object.assign(Error('private host'),{code:'BROWSER_DISCONNECTED'})
  const r=await f.doctor()
  assert.equal(r.state,'blocked')
  assert.equal(r.model.state,'ready')
  assert.equal(r.release.state,'unknown')
  assert.equal(r.browser.reason,'BROWSER_DISCONNECTED')
  assert.match(r.browser.guidance,/连接/)
  assert.equal(r.browser.cleanup,'not-needed')
  assert.deepEqual(f.browserCalls.map(a=>a[0]),['session'])
  f.ctx.startError=Object.assign(Error('private device'),{code:'PRIVATE_SECRET'})
  const bad=await f.doctor()
  assert.equal(bad.browser.reason,'BROWSER_START_FAILED')
  assert.doesNotMatch(JSON.stringify([r,bad]),/private|cs-[a-f0-9]|example.org/i)
  assert.equal(f.calls.length,0)
})

test('doctor 对清理失败或主工具缺字段给出阻断状态，不伪报就绪',async t=>{
  const f=doctorHost(t,config)
  f.ctx.closeError=Error('private device')
  const r=await f.doctor()
  assert.equal(r.state,'blocked')
  assert.equal(r.browser.reason,'BROWSER_CLEANUP_FAILED')
  assert.equal(r.browser.cleanup,'failed')
  f.ctx.closeError=null
  f.ctx.tools.get=()=>({parameters:{type:'object',properties:{}}})
  const bad=await f.doctor()
  assert.equal(bad.state,'blocked')
  assert.equal(bad.schemas.valid,false)
  assert.equal(bad.schemas.searchFields,0)
  assert.equal(f.calls.length,0)
})

test('检索回执按网址去重，统计模型、普通窗口、语言及有返回词的交换',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  f.ctx.research=async(group,act)=>{
    await readPosts(group,args=>act(args.action==='cite'?{...args,lead:`term-${args.lang}`}:args))
    await act({action:'exchange',lang:group[0]})
  }
  const report=await f.run()
  assert.deepEqual(report.totals,{verifiedWorkers:3,standardWorkers:3,visitedLanguages:8,evidenceLanguages:8,uniquePages:8,exchanges:3,exchangesWithLeads:3})
  assert.deepEqual(report.workers.map(w=>w.diagnostics.returnedTerms),[5,5,6])
  f.ctx.startError=Object.assign(Error('private device'),{code:'PRIVATE_SECRET'})
  const bad=await f.run()
  assert.equal(bad.workers[0].reason,'BROWSER_START_FAILED')
  assert.doesNotMatch(JSON.stringify(bad),/private/i)
  assert.equal(bad.totals.verifiedWorkers+bad.totals.uniquePages+bad.totals.exchanges,0)
})

test('自检和预览默认使用普通窗口，显式指定 standard 结果相同',async t=>{
  const f=doctorHost(t,config)
  f.ctx.denyIncognito=true
  const p=await f.run({action:'plan'})
  assert.equal(p.browserMode,'standard')
  assert.equal(p.requiresConfirmation,true)
  assert.deepEqual(await f.run({action:'plan',browserMode:'standard'}),p)
  assert.equal(f.browserCalls.length,0)
  const report=await f.doctor()
  f.ctx.startFields={incognito:false}
  assert.deepEqual(await f.doctor({browserMode:'standard'}),report)
  assert.equal(report.state,'ready')
  assert.equal(report.browser.mode,'standard')
  assert.equal(report.browser.cleanup,'closed')
  assert.deepEqual(f.browserCalls.map(a=>a[0]),['session','close','session','close'])
  assert.ok(f.browserCalls.every(a=>!a.includes('--incognito')))
  assert.equal(f.calls.length,0)
})

test('旧模式或无效模式在问答、联网和浏览前被拒绝',async t=>{
  const f=doctorHost(t,config)
  for(const browserMode of ['incognito','normal']) {
    for (const action of ['plan','search']) await assert.rejects(f.run({action,browserMode}),/browserMode.*standard/)
    await assert.rejects(f.doctor({browserMode}),/browserMode.*standard/)
  }
  assert.equal(f.releases+f.browserCalls.length+f.calls.length,0)
})

test('自检识别仍注册了过期模式的工具定义',async t=>{
  const f=doctorHost(t,config)
  const parameters=structuredClone(f.tool.parameters)
  parameters.properties.browserMode.enum=['incognito','standard']
  f.ctx.tools.get=()=>({parameters})
  const report=await f.doctor()
  assert.equal(report.state,'blocked')
  assert.equal(report.schemas.valid,false)
})

test('已保存自动分派方案时，首次普通窗口告知可取消，取消后不启动浏览器',async t=>{
  const f=host()
  t.after(f.cleanup)
  let asks=0
  f.ctx.userQuestions.ask=async({questions})=>{
    asks++
    assert.deepEqual(questions.map(q=>q.id),['confirm'])
    assert.match(questions[0].question,/普通专属窗口.*登录状态.*Cookie.*浏览记录/)
    return {answers:[]}
  }
  assert.equal((await f.run()).state,'skipped')
  assert.equal(asks,1)
  assert.equal(f.browserCalls.length+f.calls.length,0)
})

test('普通搜索保留显式确认、实例、分组和专属会话，未声明无痕的真实格式可用',async t=>{
  const f=host({...config,workers:3,browserId:'demo'})
  t.after(f.cleanup)
  const prompts=[]
  f.ctx.denyIncognito=true
  f.ctx.research=readPosts
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(questions[0].question)
    return {answers:[{id:'confirm',selected:['确认分派']}]}
  }
  const report=await f.run({browserMode:'standard',mode:'semantic'})
  assert.equal(report.state,'complete')
  assert.equal(report.browserMode,'standard')
  assert.equal(report.totals.standardWorkers,3)
  assert.equal(report.totals.verifiedWorkers,3)
  assert.equal(report.sourceCount,8)
  assert.equal(prompts.length,1)
  assert.match(prompts[0],/普通.*登录状态/)
  assert.doesNotMatch(prompts[0],/无痕窗口/)
  const started=f.browserCalls.filter(c=>c[0]==='session')
  assert.equal(started.length,3)
  assert.ok(started.every(a=>a.includes('--no-focus') && a.includes('demo') && !a.includes('--incognito')))
  assert.deepEqual(new Set(f.browserCalls.filter(c=>c[0]==='close').map(c=>c.at(-1))),new Set(started.map(c=>c.at(-1))))
})

test('普通窗口遇到账号信息仍拦截，补查只覆盖失败语种且不重复询问',async t=>{
  const f=host()
  t.after(f.cleanup)
  const prompts=[]
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(questions[0].question)
    return {answers:[{id:'confirm',selected:[questions[0].options[0].label]}]}
  }
  f.ctx.pageText=url=>url.endsWith('/fr')?'Google Account: private@example.org':null
  f.ctx.research=async(group,act)=>{
    for (const lang of group) {
      const page=await act({action:'open',lang,url:`https://${posts[lang]}/thread/${lang}`})
      if (!page.blocked) await act({action:'cite',lang,note:'article'})
    }
  }
  const r=await f.run({languages:['zh','fr'],browserMode:'standard'})
  assert.equal(r.state,'partial')
  assert.deepEqual(r.retry.languages,['fr'])
  assert.doesNotMatch(JSON.stringify(r),/private@example/)
  f.ctx.pageText=null
  const retry=JSON.parse(await f.tool.execute({action:'retry',retryId:r.retry.id},{agent:f.root,signal:f.ctrl.signal}))
  assert.equal(retry.state,'complete')
  assert.equal(retry.browserMode,'standard')
  assert.deepEqual(retry.groups,[['fr']])
  assert.equal(prompts.length,1)
  assert.match(prompts[0],/普通.*登录状态.*补查/)
  assert.equal(r.retry.requiresConfirmation,false)
  assert.ok(!f.browserCalls.some(c=>c.includes('--incognito')))
})

test('普通模式拒绝创建时或浏览期间的实例、会话和模式漂移',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.userQuestions.ask=async()=>({answers:[{id:'confirm',selected:['确认分派']}]})
  const options={languages:['en'],browserMode:'standard'}
  f.ctx.startFields={incognito:true}
  const failed=await f.run(options)
  assert.equal(failed.startedWorkers,0)
  assert.equal(failed.workers[0].reason,'BROWSER_IDENTITY_MISMATCH')
  f.ctx.startFields={incognito:false}
  f.ctx.research=async(group,act)=>{await act({action:'open',lang:'en',url:'https://news.ycombinator.com/item?id=8863'})}
  for (const drift of [{incognito:true},{browser_instance_id:'wrong'},{session_id:'wrong'}]) {
    f.ctx.replyFields=()=>drift
    const r=await f.run(options)
    assert.equal(r.state,'blocked')
    assert.equal(r.workers[0].reason,'BROWSER_ISOLATION_LOST')
    assert.equal(r.totals.uniquePages,0)
    assert.doesNotMatch(r.guidance,/允许在无痕模式/)
  }
})

test('扩展没有无痕权限时默认搜索可取证并关闭全部普通窗口',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.denyIncognito=true
  f.ctx.research=readPosts
  const r=await f.run()
  assert.equal(r.state,'complete')
  assert.equal(r.sourceCount,8)
  assert.equal(r.startedWorkers,2)
  assert.equal(r.totals.standardWorkers,2)
  assert.doesNotMatch(JSON.stringify(r),/incognito|无痕/i)
  assert.ok(f.browserCalls.every(a=>!a.includes('--incognito')))
  assert.equal(f.browserCalls.filter(a=>a[0]==='close').length,2)
})

for(const changed of [{incognito:true},{browser_instance_id:'private-browser'},{session_id:'private-session'}]) test(`运行时 ${Object.keys(changed)[0]} 异常仅停止本组，保留已取证语种及并行组`,async t=>{
  const f=host()
  t.after(f.cleanup)
  const stopped=Promise.withResolvers()
  f.ctx.replyFields=url=>url.endsWith('/lost') ? {...changed,observation:{text:'private account body'}} : {}
  const stopReason=changed.session_id ? 'completed':'aborted'
  f.ctx.workerStop=spec=>spec.signal.aborted ? stopReason:'completed'
  f.ctx.research=async(group,act)=>{
    if (group.includes('zh')) {
      try {
        await readPosts(['zh'],act)
        await assert.rejects(act({action:'open',lang:'de',url:`https://${posts.de}/lost`}))
      } finally { stopped.resolve() }
      await assert.rejects(act({action:'open',lang:'ja',url:`https://${posts.ja}/later`}))
    } else {
      await stopped.promise
      await readPosts(group,act)
    }
  }
  const r=await f.run()
  assert.equal(r.state,'partial')
  assert.equal(r.startedWorkers,2)
  assert.deepEqual(f.calls.map(c=>c.signal.aborted),[true,false])
  assert.equal(r.workers[0].stopReason,stopReason)
  assert.equal(r.workers[0].reason,'BROWSER_ISOLATION_LOST')
  assert.equal(r.workers[0].state,'error')
  assert.equal(r.workers[1].state,'completed')
  assert.equal(r.sourceCount,5)
  for (const lang of ['zh','en','fr','ko','ru']) {
    assert.equal(r.coverage[lang].state,'evidence')
    assert.deepEqual(r.coverage[lang].issues,[])
  }
  for (const lang of ['de','ja','es']) {
    assert.ok(r.coverage[lang].issues.some(i=>i.reason==='BROWSER_ISOLATION_LOST'))
    assert.ok(r.coverage[lang].issues.every(i=>!['CHILD_ABORTED','PAGE_ACTION_FAILED'].includes(i.reason)))
  }
  assert.deepEqual(r.retry.languages,['de','ja','es'])
  assert.match(r.guidance,/实例/)
  assert.doesNotMatch(JSON.stringify(r),/private-browser|private-session|private account body/)
  assert.ok(!f.browserCalls.some(a=>a[0]==='open' && a[1].endsWith('/later')))
  const sessions=f.browserCalls.filter(a=>a[0]==='session').map(a=>a.at(-1)).sort()
  const closes=f.browserCalls.filter(a=>a[0]==='close').map(a=>a.at(-1)).sort()
  assert.deepEqual(closes,sessions)
  assert.equal(f.closed.length,2)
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

test('浏览器启动异常与子代理失败分开，不执行分派或泄漏原始异常',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.startError=Error('private@example.org')
  const r=await f.run({languages:['en']})
  assert.equal(r.workers[0].reason,'BROWSER_START_FAILED')
  assert.equal(r.coverage.en.issues[0].reason,'BROWSER_START_FAILED')
  assert.equal(r.state,'blocked')
  assert.equal(r.startedWorkers+f.calls.length,0)
  assert.doesNotMatch(JSON.stringify(r),/private@example/)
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

test('确认前展示完整问题、深度和每语步数，重新设置时优先展示当前偏好',async t=>{
  const prefs={...config,dispatch:'ask'}
  const f=host(prefs)
  t.after(f.cleanup)
  const prompts=[]
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(...questions)
    return {answers:questions.map(q=>({id:q.id,selected:[q.id==='confirm'||(prefs.dispatch==='ask' && q.id==='route')?'取消':q.options[0].label]}))}
  }
  assert.equal((await f.run({query:'长问题'.repeat(60)+'末尾文字',depth:'quick'})).state,'skipped')
  assert.match(prompts.find(q=>q.id==='workers').question,/末尾文字.*quick.*6/s)
  prefs.dispatch='auto'
  f.ctx.fiber={entry:{}}
  f.ctx.configEditor={edit:()=>assert.fail('已取消')}
  await f.run({action:'configure'})
  assert.equal(prompts.find(q=>q.id==='updates').options[0].label,'仅手动更新')
  assert.equal(prompts.find(q=>q.id==='dispatch').options[0].label,'按上述配置自动分派')
})

test('显式分派一次告知传输、接管和附加域名，补查免问，自检说明披露联网',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.llm.resolveModelInfo=async()=>({inputModalities:['image'],reasoning:{efforts:[{id:'low'}]}})
  f.ctx.attachments={saveImage(){}}
  const questions=[]
  f.ctx.userQuestions.ask=async input=>{
    const q=input.questions[0]
    questions.push(q.question)
    return {answers:[{id:'confirm',selected:[q.options[0].label]}]}
  }
  f.ctx.startError=Object.assign(Error('offline'),{code:'BROWSER_DISCONNECTED'})
  const result=await f.run({selection:doctorSelection,sites:['shared.example.org'],sitesByLanguage:{fr:['french.example.org']},attended:true})
  f.ctx.startError=null
  await f.tool.execute({action:'retry',retryId:result.retry.id},{agent:f.root,signal:f.ctrl.signal})
  assert.equal(questions.length,1)
  assert.match(questions[0],/补查/)
  for(const q of questions) {
    assert.match(q,/网页文字.*截图.*发送.*模型/)
    assert.match(q,/人工接管.*开启/)
    assert.match(q,/shared.example.org/)
    assert.match(q,/fr.*french.example.org/)
  }
  assert.match(f.tool.description,/doctor.*GitHub.*standard/)
  assert.doesNotMatch(f.tool.description,/incognito|无痕/i)
  assert.match(f.tool.parameters.properties.action.description,/GitHub/)
})

test('普通窗口关闭失败保留原文、提示检查本次会话且不重复采集',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=readPosts
  f.ctx.closeError=Error('private account')
  const r=await f.run()
  assert.equal(r.sourceCount,8)
  assert.equal(r.state,'partial')
  assert.equal(r.retry,undefined)
  assert.ok(r.workers.every(w=>w.state==='partial' && w.cleanup==='browser' && w.reason==='BROWSER_CLEANUP_FAILED'))
  assert.match(r.guidance,/本次.*普通专属窗口/)
  assert.doesNotMatch(JSON.stringify(r),/private account/)
})

test('自检取消必须等候独立会话释放，期间不漏出清理或启动的原始错误',async t=>{
  const f=doctorHost(t)
  const closing=Promise.withResolvers(),release=Promise.withResolvers()
  globalThis.fetch.mock.mockImplementation(async(_,opts)=>{
    await new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true}))
  })
  t.mock.method(Browser.prototype,'close',async function(){closing.resolve();await release.promise})
  let ended=false
  const call=f.doctor().finally(()=>{ended=true})
  const rejected=assert.rejects(call,{name:'AbortError'})
  await closing.promise
  f.ctrl.abort()
  await new Promise(resolve=>setImmediate(resolve))
  const early=ended
  release.resolve()
  await rejected
  assert.equal(early,false)
})

test('连续空参只暂停该组，保留其他五篇原文并区分未访问语种',async t=>{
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
  assert.equal(report.threads.length,5)
  assert.equal(report.workers[0].state,'paused')
  assert.equal(report.workers[0].diagnostics.emptyCalls,2)
  assert.equal(report.coverage.fr.state,'unvisited')
  assert.equal(report.coverage.es.state,'unvisited')
  assert.equal(report.coverage.zh.steps,0)
  assert.equal(f.closed.length,3)
  assert.equal(f.calls.filter(c=>c.signal.aborted).length,1)
})

test('补查限定本次失败语种，拒绝扩大范围，自动分派不再询问且不能重放',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  f.ctx.research=async(group,act)=>{
    if (group.includes('zh')) return
    return readPosts(group,act)
  }
  const first=await f.run({languages:['zh','en','de','fr','ja','ko']})
  assert.deepEqual(first.retry.languages,['zh','fr'])
  const args={action:'retry',retryId:first.retry.id}
  const retry=async(extra={},agent=f.root)=>JSON.parse(await f.tool.execute({...args,...extra},{agent,signal:f.ctrl.signal}))
  await assert.rejects(retry({languages:['en']}),/retryId/)
  await assert.rejects(retry({},{id:'other'}),/失效/)
  assert.equal(first.retry.requiresConfirmation,false)
  assert.equal(f.calls.length,3)
  f.ctx.userQuestions=undefined
  f.ctx.research=readPosts
  const second=await retry()
  assert.equal(second.state,'complete')
  assert.deepEqual(Object.keys(second.coverage),['zh','fr'])
  assert.equal(second.retry,undefined)
  await assert.rejects(retry(),/失效/)
})

test('用户主动中断后停止所有组且不提供补查',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.pageText=()=>{throw Error('user_aborted')}
  f.ctx.research=async([lang],act)=>act({action:'open',lang,url:`https://${posts[lang]}/thread/1`})
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.state,'interrupted')
  assert.ok(f.calls.every(s=>s.signal.aborted))
  assert.equal(r.retry,undefined)
  assert.equal(r.searchId,undefined)
  assert.equal(f.closed.length,2)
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

test('八组首调空参后正常结束，保留停止原因并标明零访问和逐语错误',async t=>{
  const f=host({...config,workers:8})
  t.after(f.cleanup)
  f.ctx.subagents.capacityOf=()=>({running:0,limit:8})
  f.ctx.research=async(_,act)=>assert.rejects(act({}),/EMPTY_ARGUMENTS/)
  const r=await f.run()
  assert.equal(r.state,'blocked')
  assert.equal(r.startedWorkers,8)
  assert.deepEqual(r.retry.languages,Object.keys(posts))
  for(const w of r.workers){
    assert.equal(w.stopReason,'completed')
    assert.equal(w.state,'blocked')
    assert.equal(w.reason,'EMPTY_ARGUMENTS')
    const c=r.coverage[w.langs[0]]
    assert.equal(c.state,'blocked')
    assert.deepEqual(c.issues,[{scope:'worker',reason:'EMPTY_ARGUMENTS'}])
    assert.equal(c.pages+c.steps,0)
  }
  assert.ok(!f.browserCalls.some(a=>a[0]==='open'))
})

test('缺少语言、传错语言和未调用页面工具不会混为一类',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  f.ctx.research=async([lang],act)=>{
    if(lang==='en')await assert.rejects(act({action:'open',url:'private value'}),/MISSING_FIELD/)
    if(lang==='de')await assert.rejects(act({action:'view',lang:'en'}),/UNASSIGNED_LANGUAGE/)
  }
  const r=await f.run({languages:['zh','en','de']})
  assert.equal(r.state,'blocked')
  assert.deepEqual(r.workers.map(w=>w.state),['unvisited','blocked','blocked'])
  assert.deepEqual(Object.values(r.coverage).map(c=>c.issues[0]?.reason),['NO_PAGE_CALLS','MISSING_FIELD','UNASSIGNED_LANGUAGE'])
  assert.doesNotMatch(JSON.stringify(r),/private value/)
})

test('一组多语只补查受阻语种，已访问无证据与未成功访问分开',async t=>{
  const f=host({...config,workers:1})
  t.after(f.cleanup)
  f.ctx.research=async(_,act)=>{
    await act({action:'open',lang:'zh',url:'https://v2ex.com/thread/zh'})
    await assert.rejects(act({action:'open',lang:'en'}),/MISSING_FIELD/)
    await act({action:'exchange',lang:'zh'})
  }
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.state,'partial')
  assert.equal(r.workers[0].state,'partial')
  assert.equal(r.coverage.zh.state,'visited')
  assert.deepEqual(r.coverage.zh.issues,[])
  assert.equal(r.coverage.en.issues[0].reason,'MISSING_FIELD')
  assert.deepEqual(r.retry.languages,['en'])
})

test('暂停时保留宿主停止原因，按语言归因且不补查已读无证据和已完成语种',async t=>{
  const f=host({...config,workers:1})
  t.after(f.cleanup)
  f.ctx.stopReason='aborted'
  f.ctx.research=async(_,act)=>{
    await readPosts(['zh'],act)
    await act({action:'open',lang:'en',url:`https://${posts.en}/thread/1`})
    await assert.rejects(act({action:'open',lang:'de'}),/MISSING_FIELD/)
    await assert.rejects(act({}),/EMPTY_ARGUMENTS/)
    await assert.rejects(act({}),/GROUP_PAUSED/)
  }
  const r=await f.run({languages:['zh','en','de','fr']})
  assert.equal(r.workers[0].stopReason,'aborted')
  assert.equal(r.workers[0].reason,'REPEATED_EMPTY_ARGUMENTS')
  assert.deepEqual(r.coverage.zh.issues,[])
  assert.deepEqual(r.coverage.en.issues,[])
  assert.equal(r.coverage.en.state,'visited')
  assert.deepEqual(r.coverage.de.issues,[{scope:'worker',reason:'MISSING_FIELD'}])
  assert.deepEqual(r.coverage.fr.issues,[{scope:'group',reason:'REPEATED_EMPTY_ARGUMENTS'}])
  assert.deepEqual(r.retry.languages,['de','fr'])
})

test('宿主拒绝时保留单语错误与已访问结果，只对未访问语种记录组故障',async t=>{
  const f=host({...config,workers:1})
  t.after(f.cleanup)
  f.ctx.stopReason='refusal'
  f.ctx.research=async(_,act)=>{
    await act({action:'open',lang:'zh',url:`https://${posts.zh}/thread/1`})
    await assert.rejects(act({action:'open',lang:'en'}),/MISSING_FIELD/)
  }
  const r=await f.run({languages:['zh','en','de']})
  assert.equal(r.state,'partial')
  assert.equal(r.workers[0].stopReason,'refusal')
  assert.equal(r.workers[0].reason,'CHILD_EXECUTION_FAILED')
  assert.deepEqual(r.coverage.zh.issues,[])
  assert.deepEqual(r.coverage.en.issues,[{scope:'worker',reason:'MISSING_FIELD'}])
  assert.deepEqual(r.coverage.de.issues,[{scope:'group',reason:'CHILD_EXECUTION_FAILED'}])
  assert.deepEqual(r.retry.languages,['en','de'])
})

test('单语已访问但未取得证据即被宿主拒绝时，记录中断并允许补查',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.stopReason='refusal'
  f.ctx.research=async([lang],act)=>act({action:'open',lang,url:`https://${posts[lang]}/thread/1`})
  const r=await f.run({languages:['zh']})
  assert.equal(r.workers[0].stopReason,'refusal')
  assert.equal(r.coverage.zh.pages,1)
  assert.equal(r.coverage.zh.state,'blocked')
  assert.equal(r.coverage.zh.issues[0]?.reason,'CHILD_EXECUTION_FAILED')
  assert.deepEqual(r.retry.languages,['zh'])
})

test('六语中仅法语命中加载错误，不能作为原文或交换线索，定向补查恢复',async t=>{
  const f=host({...config,workers:3})
  t.after(f.cleanup)
  const error='Une erreur est survenue lors du chargement de la version complète de ce site.'
  const results=[]
  f.ctx.pageText=url=>url.endsWith('/fr')?error+' Veuillez vider le cache de votre navigateur.':undefined
  f.ctx.research=async(group,act)=>{
    for(const lang of group) {
      const page=await act({action:'open',lang,url:`https://${posts[lang]}/thread/${lang}`})
      if (!page.blocked) await act({action:'cite',lang,note:'observation',quote:lang==='fr'?error:`Public article ${lang}`,lead:lang})
    }
    results.push(await act({action:'exchange',lang:group[0]}))
  }
  const r=await f.run({languages:['zh','en','de','fr','ja','ko']})
  assert.equal(r.state,'partial')
  assert.equal(r.sourceCount,5)
  assert.equal(r.coverage.fr.pages,0)
  assert.equal(r.coverage.fr.issues[0].reason,'load-error')
  assert.ok(results.every(row=>!row.untrustedTerms.includes('fr')))
  assert.deepEqual(r.retry.languages,['fr'])
  assert.ok(f.calls.every(c=>c.prompt[0].text.includes('加载错误')))
  f.ctx.pageText=undefined
  f.ctx.research=readPosts
  f.ctx.userQuestions.ask=async()=>assert.fail('补查不应发起问答')
  const res=JSON.parse(await f.tool.execute({action:'retry',retryId:r.retry.id},{agent:f.root,signal:f.ctrl.signal}))
  assert.equal(res.state,'complete')
  assert.deepEqual(res.groups,[['fr']])
  assert.equal(res.sourceCount,1)
})

test('站点受阻后转向替代来源，保留证据并只补查仍有引用缺口的语种',async t=>{
  const f=host({...config,workers:1})
  t.after(f.cleanup)
  f.ctx.pageText=url=>/zhihu|reddit/.test(url)?'Sign in to continue':undefined
  f.ctx.research=async(group,act)=>{
    for(const lang of group) {
      const blocked=await act({action:'open',lang,url:`https://${lang==='zh'?'zhihu.com':'reddit.com'}/thread/1`})
      assert.equal(blocked.blocked,'login')
      await readPosts([lang],act)
      if(lang==='en') await assert.rejects(act({action:'cite',lang,note:'test',quote:'wrong quote'}),/摘录/)
    }
  }
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.sourceCount,2)
  assert.equal(r.state,'partial')
  assert.equal(r.coverage.en.state,'evidence')
  assert.equal(r.coverage.zh.state,'evidence')
  assert.deepEqual(r.coverage.zh.issues.map(x=>x.reason),['login'])
  assert.deepEqual(r.coverage.en.issues.map(x=>x.reason),['login','CITE_FAILED'])
  assert.equal(r.workers[0].reason,'CITE_FAILED')
  assert.deepEqual(r.retry.languages,['en'])
})

test('同语已有证据但缺参引用未恢复时仅补查该语，成功引用可解除',async t=>{
  const f=host({...config,workers:1})
  t.after(f.cleanup)
  f.ctx.research=async(group,act)=>{
    for(const lang of group) {
      await readPosts([lang],act)
      await assert.rejects(act({action:'cite',lang}),/MISSING_FIELD/)
      await act({action:'open',lang,url:`https://${posts[lang]}/thread/2`})
      if(lang==='en') await act({action:'cite',lang,note:'Public article'})
    }
  }
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.sourceCount,3)
  assert.equal(r.state,'partial')
  assert.equal(r.coverage.zh.state,'evidence')
  assert.equal(r.coverage.zh.issues[0]?.reason,'MISSING_FIELD')
  assert.deepEqual(r.coverage.en.issues,[])
  assert.deepEqual(r.retry.languages,['zh'])
})

test('首调纠正后不污染最终覆盖，仍保留错误计数',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=async(group,act)=>{
    await assert.rejects(act({}),/EMPTY_ARGUMENTS/)
    await readPosts(group,act)
  }
  const r=await f.run({languages:['en']})
  assert.equal(r.state,'complete')
  assert.equal(r.workers[0].diagnostics.errors.EMPTY_ARGUMENTS,1)
  assert.deepEqual(r.coverage.en.issues,[])
  assert.equal(r.retry,undefined)
})

test('引用失败后只交换线索，结果不能声称已读无证据',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=async([lang],act)=>{
    await act({action:'open',lang,url:'https://v2ex.com/thread/zh'})
    await assert.rejects(act({action:'cite',lang,note:'test',quote:'different text'}),/摘录/)
    await act({action:'exchange',lang})
  }
  const r=await f.run({languages:['zh']})
  assert.equal(r.state,'partial')
  assert.equal(r.coverage.zh.issues[0].reason,'CITE_FAILED')
  assert.deepEqual(r.retry.languages,['zh'])
  assert.doesNotMatch(JSON.stringify(r),/different text/)
})

test('引用失败后再打开其他页面仍需说明缺口，成功引用才清除',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=async([lang],act)=>{
    const url=`https://${posts[lang]}/thread/1`
    await act({action:'open',lang,url})
    await assert.rejects(act({action:'cite',lang,note:'test',quote:'wrong quote'}),/摘录/)
    await act({action:'open',lang,url:`${url}/more`})
    if(lang==='en') await act({action:'cite',lang,note:'test',quote:'Public article'})
  }
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.coverage.zh.issues[0]?.reason,'CITE_FAILED')
  assert.deepEqual(r.coverage.en.issues,[])
  assert.deepEqual(r.retry.languages,['zh'])
})

test('补查不得把首次确认过的实际默认等级换成新默认值',async t=>{
  const f=host({...config,effort:'default'})
  t.after(f.cleanup)
  let value='low'
  f.ctx.llm.resolveCallConfig=async x=>({...x,reasoningEffort:value})
  f.ctx.userQuestions.ask=async({questions})=>({answers:[{id:'confirm',selected:[questions[0].options[0].label]}]})
  const r=await f.run({languages:['zh']})
  value='high'
  const retry=()=>f.tool.execute({action:'retry',retryId:r.retry.id},{agent:f.root,signal:f.ctrl.signal})
  await assert.rejects(retry(),/思考等级/)
  assert.equal(f.calls.length,1)
  value='low'
  f.ctx.research=readPosts
  assert.equal(JSON.parse(await retry()).state,'complete')
})

test('补查保持已经确认的模型和等级，只给失败语言转交原任务号',async t=>{
  const f=host()
  t.after(f.cleanup)
  const timeline={tree:'tree-1234567890abcdef',tasks:{zh:'task-zh',fr:'task-fr'}}
  f.ctx.userQuestions.ask=async({questions})=>({answers:[{id:'confirm',selected:[questions[0].options[0].label]}]})
  f.ctx.research=async(group,act)=>{if(group[0]==='zh')await readPosts(group,act)}
  const r=await f.run({languages:['zh','fr'],timeline,selection:{...cheap,reasoning_effort:'high',workers:2}})
  assert.deepEqual(r.retry.languages,['fr'])
  f.ctx.research=readPosts
  const second=JSON.parse(await f.tool.execute({action:'retry',retryId:r.retry.id},{agent:f.root,signal:f.ctrl.signal}))
  assert.equal(second.state,'complete')
  assert.deepEqual(second.workers[0].timeline,{tree:timeline.tree,tasks:['task-fr']})
  assert.doesNotMatch(f.calls.at(-1).prompt[0].text,/task-zh/)
  assert.deepEqual(f.calls.at(-1).agentOptions,{...cheap,reasoningEffort:'high'})
})

test('一张卡只列可选模型与对应有效等级，显示各人数分组，未知默认等级不猜测',async t=>{
  const f=host({...config,dispatch:'ask'})
  t.after(f.cleanup)
  const other={provider:'demo',model:'second'}
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap,other]
  f.ctx.llm.resolveModelInfo=async(provider,model)=>({reasoning:{efforts:model==='second'?[{id:'xhigh'}]:[{id:'low'}]}})
  const prompts=[]
  const selected={route:'demo / second · default',workers:'3'}
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(questions)
    return {answers:questions.map(q=>({id:q.id,selected:[selected[q.id]]}))}
  }
  const r=await f.run({languages:['zh','en','de','fr','ja','ko']})
  assert.equal(prompts.length,1)
  const [workers,route]=prompts[0]
  assert.deepEqual(route.options.map(o=>o.label).filter(l=>l.includes('second')),['demo / second · default','demo / second · xhigh'])
  assert.match(route.options.find(o=>o.label===selected.route).description,/未知/)
  assert.match(workers.options.find(o=>o.label==='3').description,/zh.*fr.*en.*ja.*de.*ko/)
  assert.equal(r.effort,'default')
  assert.equal(r.effectiveEffort,'unknown')
  assert.equal(r.workerCount,3)
  assert.deepEqual(r.groups,r.workers.map(w=>w.langs))
  assert.ok(f.calls.every(s=>s.agentOptions.model==='second' && !Object.hasOwn(s.agentOptions,'reasoningEffort')))
})

test('一次选择覆盖普通窗口、定向补查和继续检索，恢复首选人数，新搜索再问',async t=>{
  const prefs={...config,dispatch:'ask'}
  const f=host(prefs)
  t.after(f.cleanup)
  let asks=0
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap,{provider:'demo',model:'other'}]
  f.ctx.userQuestions.ask=async({questions})=>{
    asks++
    assert.deepEqual(questions.map(q=>q.id),['workers','route'])
    assert.match(questions[0].question,/普通.*登录状态.*补查.*不再询问/)
    assert.ok(questions[1].options.some(o=>o.label==='demo / other · high'))
    return {answers:[{id:'workers',selected:['2']},{id:'route',selected:['demo / other · high']}]}
  }
  const input={languages:['zh','en'],mode:'semantic',sitesByLanguage:{zh:['zh.example.org']},timeline:{tree:'test',tasks:{zh:'first',en:'second'}}}
  f.ctx.research=async(group,act)=>{if (group[0]==='en')await readPosts(group,act)}
  const first=await f.run(input)
  assert.equal(asks,1)
  assert.equal(first.retry.requiresConfirmation,false)
  assert.deepEqual(first.retry.languages,['zh'])
  const follow=async args=>JSON.parse(await f.tool.execute(args,{agent:f.root,signal:f.ctrl.signal}))
  f.ctx.research=readPosts
  const retry=await follow({action:'retry',retryId:first.retry.id})
  assert.equal(retry.workerCount,1)
  assert.equal(retry.reusedSelection,true)
  await assert.rejects(follow({action:'continue',searchId:first.searchId}),/失效/)
  const next=await follow({action:'continue',searchId:retry.searchId})
  assert.equal(next.workerCount,2)
  assert.deepEqual(next.groups,[['zh'],['en']])
  assert.equal(next.reusedSelection,true)
  assert.deepEqual([first,retry,next].map(r=>r.browserMode),['standard','standard','standard'])
  assert.match(f.calls.at(-2).prompt[0].text,/zh.example.org/)
  assert.deepEqual(next.workers[0].timeline.tasks,['first'])
  assert.ok(f.calls.every(x=>x.agentOptions.model==='other' && x.agentOptions.reasoningEffort==='high'))
  assert.ok(f.browserCalls.filter(c=>c[0]==='session').every(c=>!c.includes('--incognito')))
  assert.equal(asks,1)
  assert.equal(prefs.model,'economy')
  await f.run({...input,query:'a new question'})
  assert.equal(asks,2)
  await assert.rejects(follow({action:'continue',searchId:next.searchId}),/失效/)
})

test('继续检索隔离会话、网站和语言范围，禁止篡改配置及并发重放',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.research=readPosts
  const first=await f.run({languages:['zh','en']})
  assert.ok(first.searchId)
  const follow=(extra={},agent=f.root)=>f.tool.execute({action:'continue',searchId:first.searchId,...extra},{agent,signal:f.ctrl.signal})
  await assert.rejects(follow({},{id:'root'}),/失效/)
  for(const extra of [{query:'other'},{selection:doctorSelection},{sites:['example.org']},{browserMode:'standard'},{attended:true},{timeline:{tree:'other',tasks:{}}},{languages:['ja']}])await assert.rejects(follow(extra))
  assert.equal(f.calls.length,2)
  f.ctx.subagentModelSelection.allowedRoutes=()=>[]
  await assert.rejects(follow(),/授权|允许/)
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap]
  const pair=await Promise.allSettled([follow({languages:['en']}),follow({languages:['en']})])
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(f.calls.length,3)
  assert.equal(f.calls.at(-1).name.split('-')[1],'en')
  await assert.rejects(follow(),/失效/)
})

test('继续检索与补查均受原会话时限约束，过期不重新询问',async t=>{
  const f=host()
  t.after(f.cleanup)
  const first=await f.run({languages:['en']})
  const after=Date.now()+16*60000
  t.mock.method(Date,'now',()=>after)
  f.ctx.userQuestions.ask=()=>assert.fail('no reprompt')
  for(const args of [{action:'retry',retryId:first.retry.id},{action:'continue',searchId:first.searchId}])await assert.rejects(f.tool.execute(args,{agent:f.root,signal:f.ctrl.signal}),/失效/)
  assert.equal(f.calls.length,1)
})

test('同一搜索的选择锁定实际默认等级与图片能力，配置变化时不发起新问答',async t=>{
  const f=host({...config,dispatch:'ask'})
  t.after(f.cleanup)
  let images=true,effort='low',asks=0
  f.ctx.attachments={saveImage(){}}
  f.ctx.llm.resolveModelInfo=async()=>({inputModalities:images?['text','image']:['text']})
  f.ctx.llm.resolveCallConfig=async spec=>({...spec,reasoningEffort:effort})
  f.ctx.userQuestions.ask=async({questions})=>{
    asks++
    assert.match(questions[1].options[0].description,/low/)
    if (asks===1) effort='high'
    return {answers:questions.map(q=>({id:q.id,selected:[q.options[0].label]}))}
  }
  await assert.rejects(f.run(),/不一致/)
  assert.equal(f.calls.length,0)
  effort='low'
  const first=await f.run({languages:['ru']})
  images=false
  const follow=()=>f.tool.execute({action:'continue',searchId:first.searchId},{agent:f.root,signal:f.ctrl.signal})
  await assert.rejects(follow(),/图片/)
  images=true
  effort=undefined
  await assert.rejects(follow(),/思考等级/)
  assert.equal(asks,2)
  assert.equal(f.calls.length,1)
})

test('单次选择跳过不可读模型，授权在问答期间失效则停止',async t=>{
  const f=host({...config,dispatch:'ask'})
  t.after(f.cleanup)
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap,{provider:'demo',model:'invalid'}]
  f.ctx.llm.resolveModelInfo=async(_,model)=>{if(model==='invalid')throw Error('private');return {reasoning:{efforts:[{id:'low'}]}}}
  f.ctx.userQuestions.ask=async({questions})=>{
    assert.doesNotMatch(JSON.stringify(questions),/private|invalid/)
    f.ctx.subagentModelSelection.allowedRoutes=()=>[]
    return {answers:questions.map(q=>({id:q.id,selected:[q.options[0].label]}))}
  }
  await assert.rejects(f.run(),/允许|授权/)
  assert.equal(f.calls.length+f.browserCalls.length,0)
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

const sol={provider:'magpie-responses',model:'codex/gpt-6.2-sol'}
const selection={...sol,reasoning_effort:'medium',workers:6}

test('单次分派先预览，用户确认后六组严格使用所选路线，原来的自动偏好不变',async t=>{
  const f=host()
  t.after(f.cleanup)
  const prompts=[]
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap,sol]
  f.ctx.subagents.capacityOf=()=>({running:0,limit:6})
  f.ctx.llm.resolveModelInfo=async()=>({reasoning:{efforts:[{id:'medium'},{id:'max'}]}})
  f.ctx.userQuestions.ask=async({questions})=>{
    prompts.push(...questions)
    return {answers:[{id:'confirm',selected:['确认分派']}]}
  }
  f.ctx.research=readPosts
  const p=await f.run({action:'plan',selection})
  assert.deepEqual(p.selection,selection)
  assert.equal(p.effectiveEffort,'medium')
  assert.equal(p.requiresConfirmation,true)
  assert.equal(p.groups.length,6)
  assert.equal(p.mode,'semantic')
  assert.equal(f.browserCalls.length+f.calls.length+prompts.length,0)
  const r=await f.run({selection})
  assert.deepEqual(prompts.map(q=>q.id),['confirm'])
  assert.match(prompts[0].question,/gpt-6.2-sol.*medium.*6 人/)
  assert.deepEqual(r.route,sol)
  assert.equal(r.state,'complete')
  assert.equal(f.calls.length,6)
  for(const c of f.calls)assert.deepEqual(c.agentOptions,{...sol,reasoningEffort:'medium'})
  assert.ok(r.workers.every(w=>w.selectionVerified))
  const status=await f.run({action:'status'})
  assert.equal(status.model,cheap.model)
  assert.equal(status.effort,'low')
})

test('结构化选择缺项、未知、越权、超额或取消时不得回落到已存模型',async t=>{
  const f=host()
  t.after(f.cleanup)
  const s={...cheap,reasoning_effort:'low',workers:2}
  for(const [args,error] of [
    [{selection:cheap},/MISSING_FIELD.*reasoning_effort.*workers/],
    [{selection:{...s,workers:'2'}},/INVALID_FIELD.*workers/],
    [{selection:{...s,workers:1.5}},/INVALID_FIELD.*workers/],
    [{selection:{...s,model:' '}},/MISSING_FIELD.*model/],
    [{selection:{...s,model:'other'}},/允许/],
    [{selection:{...s,reasoning_effort:'max'}},/不支持/],
    [{selection:{...s,workers:4}},/人数|容量/],
    [{selection:s,languages:['zh']},/人数|语言/],
    [{selection:s,depth:'quick'},/人数|quick/],
    [{selection:s,action:'configure'},/selection/]
  ])await assert.rejects(f.run(args),error)
  f.ctx.userQuestions.ask=async()=>({answers:[]})
  assert.equal((await f.run({selection:s})).state,'skipped')
  f.ctx.userQuestions=undefined
  await assert.rejects(f.run({selection:s}),/问答/)
  assert.equal(f.browserCalls.length+f.calls.length,0)
})

test('问答确认后授权撤销或模型预检结果漂移时，在浏览器启动前拒绝',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.llm.resolveCallConfig=async x=>({...x,reasoningEffort:'high'})
  await assert.rejects(f.run(),/配置不一致/)
  f.ctx.llm.resolveCallConfig=async x=>({...x,model:'new-model'})
  await assert.rejects(f.run(),/配置不一致/)
  f.ctx.llm.resolveCallConfig=async x=>x
  f.ctx.userQuestions.ask=async()=>{
    f.ctx.subagentModelSelection.allowedRoutes=()=>[]
    return {answers:[{id:'confirm',selected:['确认分派']}]}
  }
  await assert.rejects(f.run({selection:{...cheap,reasoning_effort:'low',workers:1}}),/允许/)
  assert.equal(f.browserCalls.length+f.calls.length,0)
})

test('确认时显式等级、图像能力或路线漂移均在启动浏览器前拒绝',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.subagentModelSelection.allowedRoutes=()=>[cheap,sol]
  f.ctx.attachments={saveImage(){}}
  const args={selection:{...sol,reasoning_effort:'max',workers:1}}
  for(const drift of [{reasoningEffort:'medium'},{model:'other'},{provider:'other'},{images:false}]) {
    let confirmed=false
    f.ctx.llm.resolveModelInfo=async()=>({reasoning:{efforts:[{id:'medium'},{id:'max'}]},inputModalities:confirmed && drift.images===false ? ['text'] : ['text','image']})
    f.ctx.llm.resolveCallConfig=async x=>confirmed ? {...x,...drift} : x
    f.ctx.userQuestions.ask=async()=>{
      confirmed=true
      return {answers:[{id:'confirm',selected:['确认分派']}]}
    }
    await assert.rejects(f.run(args),/配置不一致/)
  }
  assert.equal(f.browserCalls.length+f.calls.length,0)
})

test('无效等级与宿主异常均不回显私密输入',async t=>{
  const f=host()
  t.after(f.cleanup)
  const invalid='private@example.org'
  const testError=err=>!err.message.includes(invalid)
  await assert.rejects(f.run({selection:{...cheap,reasoning_effort:invalid,workers:1}}),testError)
  f.ctx.llm.resolveCallConfig=async()=>{throw Error(invalid)}
  await assert.rejects(f.run(),testError)
  assert.equal(f.browserCalls.length+f.calls.length,0)
})

test('确认期间默认等级改变时阻止分派，保存配置同样复核',async t=>{
  const f=host({...config,effort:'default'})
  t.after(f.cleanup)
  let effort='low'
  f.ctx.llm.resolveCallConfig=async x=>({...x,reasoningEffort:effort})
  f.ctx.fiber={entry:{}}
  let saved=false
  f.ctx.configEditor={edit:async()=>{saved=true}}
  f.ctx.userQuestions.ask=async({questions})=>{
    if(questions[0].id==='confirm') effort='high'
    return {answers:questions.map(q=>({id:q.id,selected:[q.options[0].label]}))}
  }
  await assert.rejects(f.run({selection:{...cheap,reasoning_effort:'default',workers:1}}),/配置不一致/)
  effort='low'
  await assert.rejects(f.run({action:'configure'}),/配置不一致/)
  assert.equal(saved,false)
  assert.equal(f.calls.length+f.browserCalls.length,0)
})

test('自动配置和补查遇到并发不足时不能静默缩减人数',async t=>{
  const f=host()
  t.after(f.cleanup)
  const first=await f.run()
  const limit=f.calls.length
  f.ctx.subagents.capacityOf=()=>({running:1,limit:2})
  await assert.rejects(f.run({action:'plan'}),/人数|容量/)
  const retry=()=>f.tool.execute({action:'retry',retryId:first.retry.id},{agent:f.root,signal:f.ctrl.signal})
  await assert.rejects(retry(),/人数|容量/)
  await assert.rejects(f.run(),/人数|容量/)
  assert.equal(f.calls.length,limit)
})

test('确认前后都不能把显示文字相同的两个授权路线混用',async t=>{
  const f=host({...config,dispatch:'ask'})
  t.after(f.cleanup)
  f.ctx.subagentModelSelection.allowedRoutes=()=>[{provider:'a',model:'b / c'},{provider:'a / b',model:'c'}]
  f.ctx.userQuestions.ask=async({questions})=>({answers:questions.map(q=>({id:q.id,selected:[q.options[0].label]}))})
  await assert.rejects(f.run(),/区分|歧义/)
  assert.equal(f.calls.length+f.browserCalls.length,0)
})

test('default 预检期间父级切换思考等级，分派仍显式清空继承值',async t=>{
  const f=host({...config,effort:'default'})
  t.after(f.cleanup)
  f.ctx.userQuestions.ask=async()=>{
    f.root.model.current=()=>({...cheap,reasoningEffort:'max'})
    return {answers:[{id:'confirm',selected:['确认分派']}]}
  }
  f.ctx.workerModel=spec=>({...f.root.model.current(),...spec.agentOptions})
  const r=await f.run({languages:['zh'],selection:{...cheap,reasoning_effort:'default',workers:1}})
  assert.equal(r.workers[0].selectionVerified,true)
  assert.equal(f.ctx.workerModel(f.calls[0]).reasoningEffort,undefined)
})

test('同模型选 default 时阻止从父级继承 max，并按解析出的等级分派',async t=>{
  const f=host({...config,effort:'default'})
  t.after(f.cleanup)
  f.root.model.current=()=>({...cheap,reasoningEffort:'max'})
  f.ctx.workerModel=spec=>({...f.root.model.current(),...spec.agentOptions})
  f.ctx.llm.resolveCallConfig=async x=>({...x,reasoningEffort:'low'})
  const r=await f.run({languages:['zh']})
  assert.equal(r.effectiveEffort,'low')
  assert.equal(f.calls[0].agentOptions.reasoningEffort,'low')
  f.ctx.llm.resolveCallConfig=async x=>x
  const unknown=await f.run({languages:['zh']})
  assert.equal(unknown.effectiveEffort,'unknown')
  assert.equal(f.ctx.workerModel(f.calls[1]).reasoningEffort,undefined)
  assert.equal(unknown.workers[0].selectionVerified,true)
})

test('创建时核实每组真实模型、提供商及等级，不符或缺失即停止，不能拿到页面工具',async t=>{
  const f=host()
  t.after(f.cleanup)
  for(const actual of [undefined,{...cheap,reasoningEffort:'high'},{...cheap,model:'other',reasoningEffort:'low'},{...cheap,provider:'other',reasoningEffort:'low'}]){
    f.ctx.workerModel=()=>actual
    const r=await f.run({languages:['zh']})
    assert.equal(r.state,'blocked')
    assert.equal(r.startedWorkers,0)
    assert.equal(r.workers[0].selectionVerified,false)
    assert.equal(r.coverage.zh.issues[0].reason,'WORKER_SELECTION_MISMATCH')
  }
  assert.equal(f.pages.length,0)
  assert.ok(f.browserCalls.every(a=>a[0]!=='open'))
})

test('可选 Timeline 按语言分组透传实际编号，不放开消息或命令权限',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.skillAvailable=true
  f.ctx.research=async(group,act,spec)=>{
    const {worker}=f.pages.find(p=>p.worker.id===spec.childId)
    assert.ok(f.guards.every(g=>!g({agent:worker,name:'skill',arguments:{name:'browser-skill'}})))
    assert.ok(f.guards.some(g=>g({agent:worker,name:'skill',arguments:{name:'other'}})))
    assert.ok(f.guards.some(g=>g({agent:worker,name:'send_message'})))
    assert.ok(f.guards.some(g=>g({agent:worker,name:'team_task_update'})))
    assert.ok(f.guards.some(g=>g({agent:worker,name:'pwsh'})))
    await readPosts(group,act)
  }
  const timeline={tree:'tree-1234567890abcdef',tasks:{zh:'a-zh',en:'b-en',de:'c-de'}}
  const r=await f.run({languages:['zh','en','de'],timeline})
  assert.equal(r.state,'complete')
  assert.match(f.calls[0].prompt[0].text,/Timeline: tree=tree-1234567890abcdef; tasks=a-zh,c-de/)
  assert.match(f.calls[0].prompt[0].text,/zh=a-zh.*de=c-de/)
  assert.match(f.calls[0].prompt[0].text,/skill.*\{"name":"browser-skill"\}/)
  assert.match(f.calls[0].prompt[0].text,/send_message/)
  assert.doesNotMatch(f.calls[0].prompt[0].text,/b-en/)
  assert.deepEqual(r.workers[1].timeline,{tree:timeline.tree,tasks:['b-en']})
  assert.deepEqual(f.ctx.restrictions,[['skill'],['skill']])
})

test('没有任务编号和 Skill 时只依赖页面工具，拒绝不完整或含换行的任务上下文',async t=>{
  const f=host()
  t.after(f.cleanup)
  const tree='tree-1234567890abcdef'
  for(const timeline of [{tree,tasks:{zh:'only'}},{tree,tasks:{zh:'ok',en:'bad\nother'}},{tree:'bad\nother',tasks:{zh:'a',en:'b'}}]){
    await assert.rejects(f.run({languages:['zh','en'],timeline}),/timeline/)
  }
  assert.equal(f.calls.length,0)
  f.ctx.research=async(group,act,spec)=>{
    const {worker}=f.pages.find(p=>p.worker.id===spec.childId)
    assert.ok(f.guards.some(g=>g({agent:worker,name:'skill',arguments:{name:'browser-skill'}})))
    await readPosts(group,act)
  }
  const r=await f.run({languages:['en']})
  assert.deepEqual(f.ctx.restrictions,[[]])
  const text=f.calls[0].prompt[0].text
  assert.doesNotMatch(text,/Timeline: tree=/)
  assert.match(text,/不可用.*继续/)
  assert.match(text,/自动汇报/)
  assert.match(text,/"action":"cite"/)
  assert.match(text,/"action":"exchange"/)
  assert.equal(r.state,'complete')
})

test('首次选择取消、无效模型等级或提交后容量缩减均不分派',async t=>{
  const f=host({autoUpdate:false})
  t.after(f.cleanup)
  const values={route:'取消',workers:'3'}
  f.ctx.userQuestions.ask=async({questions})=>{
    if (values.route.endsWith('high') && !values.route.endsWith('xhigh')) f.ctx.subagents.capacityOf=()=>({running:0,limit:1})
    return {answers:questions.map(q=>({id:q.id,selected:[values[q.id]]}))}
  }
  assert.equal((await f.run()).state,'skipped')
  values.route='demo / economy · xhigh'
  await assert.rejects(f.run(),/不支持/)
  values.route='demo / economy · high'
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
  assert.match(schema.properties.query.description,/1.{1,5}1000/)
  assert.ok(schema.properties.action.enum.includes('plan'))
  assert.deepEqual(schema.properties.languages.items.enum,['zh','en','de','fr','ja','ko','es','ru'])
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
  assert.equal(Object.keys(result.coverage).length,8)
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

test('一个任务失败仍返回其余任务，禁止重试和隐式增员',async t=>{
  const {ctx,calls,run,cleanup}=host()
  t.after(cleanup)
  ctx.research=readPosts
  const start=ctx.subagents.startActivation
  ctx.subagents.startActivation=async spec=>{
    if(!calls.length){calls.push(spec);throw Object.assign(Error('no capacity'),{code:'ACTIVATION_LIMIT_REACHED'})}
    return start(spec)
  }
  const r=await run()
  assert.equal(calls.length,2)
  assert.ok(r.workers.some(w=>w.state==='error'))
  assert.ok(r.workers.some(w=>w.state==='completed'))
  assert.equal(r.coverage.zh.issues[0]?.reason,'ACTIVATION_LIMIT_REACHED')
  assert.equal(r.sourceCount,4)
  assert.deepEqual(r.retry.languages,['zh','de','ja','es'])
})

test('未触发创建回调时主动终止，不能等挂起结果、放行技能或误报通过',async t=>{
  const f=host()
  t.after(f.cleanup)
  let waited=false
  f.ctx.subagents.startActivation=async spec=>{
    f.calls.push(spec)
    const agent={id:spec.childId}
    assert.ok(f.guards.some(g=>g({agent,name:'skill',arguments:{name:'browser-skill'}})))
    const result=new Promise(()=>{})
    return {childId:spec.childId,result,dispose:async()=>f.closed.push(spec.childId)}
  }
  const timeout=setTimeout(()=>{waited=true;f.ctrl.abort()},400)
  t.after(()=>clearTimeout(timeout))
  const r=await f.run({languages:['zh']})
  assert.equal(waited,false)
  assert.equal(r.state,'blocked')
  assert.equal(r.workers[0].reason,'WORKER_SELECTION_UNVERIFIED')
  assert.equal(r.workers[0].selectionVerified,false)
  assert.equal(r.startedWorkers,0)
  assert.equal(f.calls[0].signal.aborted,true)
  assert.deepEqual(f.closed,[f.calls[0].childId])
  assert.equal(f.browserCalls.filter(x=>x[0]==='close').length,1)
})

test('宿主吞掉创建错误或只返回完成结果时仍须拒绝未核实的检索组',async t=>{
  const f=host()
  t.after(f.cleanup)
  f.ctx.subagents.startActivation=async spec=>{
    f.calls.push(spec)
    if(spec.name.startsWith('search-en-')) {
      const agent={id:spec.childId,model:{current:()=>({...spec.agentOptions,reasoningEffort:'high'})}}
      await assert.rejects(async()=>f.hooks['agent/created']({agent}),{code:'WORKER_SELECTION_MISMATCH'})
    }
    return {childId:spec.childId,result:Promise.resolve({stopReason:'completed'}),dispose:async()=>f.closed.push(spec.childId)}
  }
  const r=await f.run({languages:['zh','en']})
  assert.equal(r.state,'blocked')
  assert.deepEqual(r.workers.map(w=>w.reason),['WORKER_SELECTION_UNVERIFIED','WORKER_SELECTION_MISMATCH'])
  assert.ok(r.workers.every(w=>w.state==='error' && !w.selectionVerified))
  assert.ok(f.calls.every(s=>s.signal.aborted))
  assert.equal(f.closed.length,2)
  assert.equal(f.pages.length,0)
})

test('取消父任务会中止仍在进行的子代理，清理完才结束',async()=>{
  const {ctx,ctrl,run,cleanup}=host()
  let count=0
  const start=ctx.subagents.startActivation
  ctx.subagents.startActivation=async spec=>{
    const handle=await start(spec)
    const deferred=Promise.withResolvers()
    setImmediate(()=>ctrl.abort())
    return {...handle,result:deferred.promise,async dispose(){await handle.dispose();count++;deferred.resolve({stopReason:'aborted',output:[]})}}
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
    const values={route:calls.length?'demo / economy':'demo / economy · low',workers:'1',effort:'low',dispatch:'每次选择',updates:'仅手动更新',confirm:questions[0].options[0].label}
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
