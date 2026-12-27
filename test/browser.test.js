import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { plan, Ledger } from '../src/search.js'

const target = new URL('../src/browser.js', import.meta.url)
const api = existsSync(target) ? await import(target) : {}
function setup(opts = {}) {
  assert.ok(api.Browser, '缺少受控浏览器工具')
  const ledger = new Ledger(plan({query:'休眠', languages:['en'], ...opts}))
  const commands = []
  const snap = { url:'https://www.reddit.com/', tab_id:42, session_id:'ssid', context_id:'context', observation_id:'obs', observation:{ text: '@e7 textbox "Search posts"\n@e8 button "Buy"\n@e9 textbox "Password"\n@e11 link "Topic"\n@e12 button "Show more"' } }
  const locks = new Map()
  const cli = async argv => {
    commands.push(argv)
    if (argv[0] === 'read') return { items:[{values:{href:'/topic'}}] }
    if (argv[0] === 'request-help') return { status:'continued' }
    if (argv[0] === 'press' && snap.fail) throw Error('unknown')
    return structuredClone(snap)
  }
  const browser = new api.Browser({ ledger, idx:0, locks, cli, lookup:async()=>[{address:'1.1.1.1',family:4}], signal:new AbortController().signal })
  const step = (action, fields) => browser.act({action, lang:'en', ...fields})
  const open = () => step('open',{url:'https://www.reddit.com/'})
  return { browser, ledger, commands, snap, locks, step, open, cli }
}

test('复测中的错误字段分别诊断，缺参不消耗浏览步数且不记录实参值',async()=>{
  const {browser,commands,ledger,open}=setup()
  const url='https://www.reddit.com/'
  for(const [args,expected] of [
    [{},/EMPTY_ARGUMENTS.*action.*lang/],
    [{language:'en',action:'open',url},/language.*lang/],
    [{lang:'en',op:'open',url},/op.*action/],
    [{lang:'en'},/MISSING_FIELD.*action/],
    [{action:'open',url},/MISSING_FIELD.*lang/],
    [{action:'open',lang:'en'},/MISSING_FIELD.*url/],
    [{action:'view',lang:'ja'},/UNASSIGNED_LANGUAGE.*en/],
    [{action:'open',lang:'en',url:5},/INVALID_FIELD.*url/],
    [{action:'search',lang:'en',ref:'@e1'},/MISSING_FIELD.*text/],
    [{action:'unhandled',lang:'en'},/INVALID_FIELD.*action/],
    [{action:'view',lang:'en',private_field:'fake secret'},/UNKNOWN_FIELD/]
  ]) await assert.rejects(browser.act(args),expected)
  assert.equal(ledger.rows.en.steps,0)
  assert.equal(commands.length,0)
  assert.ok((await open()).untrustedPage)
  assert.equal(browser.diagnostics.emptyCalls,1)
  assert.equal(browser.diagnostics.firstEmpty,true)
  assert.doesNotMatch(JSON.stringify(browser.diagnostics),/fake secret|reddit/)
})

test('仅连续空参两次暂停本组，不能再启动浏览器',async()=>{
  const {browser,commands,open}=setup()
  await assert.rejects(browser.act({}),/EMPTY_ARGUMENTS/)
  await assert.rejects(browser.act({action:'view'}),/MISSING_FIELD/)
  await assert.rejects(browser.act({}),/EMPTY_ARGUMENTS/)
  await assert.rejects(browser.act({}),/GROUP_PAUSED/)
  await assert.rejects(open(),/GROUP_PAUSED/)
  assert.equal(browser.diagnostics.emptyCalls,3)
  assert.equal(commands.length,0)
})

test('首次打开必须无痕并绑定指定实例，后续步骤只使用已隔离的会话',async()=>{
  const {browser,commands,open}=setup()
  browser.browserId='isolated'
  await open()
  assert.ok(commands[0].includes('--incognito'))
  assert.ok(commands[0].includes('isolated'))
  await open()
  assert.ok(commands[1].includes('--session') && commands[1].includes('ssid'))
  await browser.close()
})

test('无痕权限被拒绝时返回可操作的错误且不携带浏览器回显',async()=>{
  const cli=api.bridge({browserPath:process.execPath})
  await assert.rejects(cli(['-e',`process.stderr.write('Incognito access is disabled. private@example.org');process.exitCode=2`,'--']),
    err=>err.code==='INCOGNITO_REQUIRED' && /无痕/.test(err.message) && !err.message.includes('@'))
})

test('区分后台服务无法自动启动和未连接浏览器，不透传机器信息',async()=>{
  const cli=api.bridge({browserPath:process.execPath})
  for(const [message,code] of [['automatic daemon startup failed: cannot start an independent Windows daemon','BROWSER_DAEMON_UNAVAILABLE'],['no_browser','BROWSER_DISCONNECTED']]) {
    await assert.rejects(cli(['-e',`process.stderr.write('${message} private@example.org');process.exitCode=2`,'--']),
      err=>err.code===code && !err.message.includes('@'))
  }
})

test('权限拒绝时不创建普通会话、不再关闭不存在的会话',async()=>{
  const {browser,open}=setup()
  const commands=[]
  browser.cli=async args=>{
    commands.push(args)
    throw Object.assign(Error('无痕访问被拒绝'),{code:'INCOGNITO_REQUIRED'})
  }
  await assert.rejects(open(),/无痕/)
  await browser.close()
  assert.equal(commands.length,1)
  assert.ok(commands[0].includes('--incognito'))
})

test('模拟账号、邮箱及个人入口不出现在页面、截图、引用或汇总中',async()=>{
  for(const account of ['@e9 button "Google Account: Fictional Lee (fictional@example.org)"','@e40 link "Google 账号：虚构甲"','@e21 button "Switch account"\nFictional Lee','fictional%40example.org','@e30 button "Mon compte : Fictional Lee"']) {
    const {browser,snap,commands,ledger,open,step}=setup()
    browser.attachments={saveImage:async()=>assert.fail('禁止保存带账号截图')}
    snap.observation.text=`Public thread\n${account}`
    const view=await open()
    assert.equal(view.blocked,'account')
    await assert.rejects(step('screenshot'))
    await assert.rejects(step('cite',{note:'invalid'}))
    assert.ok(!commands.some(a=>a[0]==='screenshot'))
    assert.doesNotMatch(JSON.stringify([view,ledger.report(),browser.diagnostics]),/Fictional|虚构甲|example.org/i)
  }
})

test('账号控件在截图期间出现时丢弃图片和旧引用，截断页面不上传图片',async()=>{
  for (const truncated of [false,true]) {
    const {browser,snap,open,step,cli,commands}=setup()
    snap.url='https://www.reddit.com/topic'
    snap.observation.text='@e21 image "Battery usage chart"'
    snap.observation.truncated=truncated
    browser.attachments={saveImage:async()=>assert.fail('图片不可外发')}
    browser.cli=async args=>{
      if (args[0]==='screenshot') {
        await writeFile(args[args.indexOf('--out')+1],'Fictional Lee')
        snap.title='Google Account: Fictional Lee'
      }
      return cli(args)
    }
    await open()
    const result=await step('screenshot',{ref:'@e21'})
    assert.equal(result.blocked,truncated?'incomplete-snapshot':'account')
    if (!truncated) await assert.rejects(step('cite',{note:'bad'}))
    else assert.ok(!commands.some(a=>a[0]==='screenshot'))
    assert.doesNotMatch(JSON.stringify(result),/Fictional/)
  }
})

test('账号网址与含邮箱的证据字段不能进入报告或共享关键词',async()=>{
  const {browser,step,open,snap,ledger}=setup()
  await assert.rejects(step('open',{url:'https://www.reddit.com/t?user=fake%40example.org'}))
  await assert.rejects(step('open',{url:'https://www.reddit.com/t?label=My+Account+Demo'}))
  snap.url='https://www.reddit.com/t/80'
  await open()
  for (const field of ['note','location','lead']) await assert.rejects(step('cite',{note:'test',[field]:'fake@example.org'}))
  assert.doesNotMatch(JSON.stringify(ledger.report()),/fake/)
  await browser.close()
})

test('真实 CLI 启动回执须包含实例与会话，缺少身份或明确报告非无痕时拒绝',async()=>{
  for(const info of [{session_id:'demo'},{session_id:'demo',browser_instance_id:'example',incognito:false}]) {
    const {browser}=setup()
    browser.cli=async()=>info
    await assert.rejects(browser.start(),/无痕/)
    await browser.close()
  }
})

test('启动结果未知时按本组作用域关闭，不误关其他会话',async()=>{
  const {browser}=setup()
  const calls=[]
  browser.cli=async args=>{
    calls.push(args)
    if (args[0]==='session') throw Error('timeout')
  }
  await assert.rejects(browser.start(),/timeout/)
  await browser.close()
  assert.deepEqual(calls.at(-1),['close','--scope',browser.scope])
})

test('区分法语公开正文中的普通叙述与账号控件',async()=>{
  const {snap,open,step}=setup()
  snap.observation.text='J’ai essayé ce réglage sur mon compte et le problème persiste.'
  assert.equal((await open()).untrustedPage,snap.observation.text)
  snap.observation.text='@e2 button "Mon compte"\nFictional Lee'
  assert.equal((await step('view')).blocked,'account')
})

test('截图仅允许已核对的内容元素，不截整屏、头像或变化后的区域',async()=>{
  const {browser,open,step,cli,commands,snap}=setup({mode:'visual'})
  const images=[]
  browser.attachments={saveImage:async({data})=>{images.push(data.toString());return {attachmentId:'demo'}}}
  snap.observation.text='@e1 image "Profile avatar"\n@e2 image "Power draw graph"\n@e3 button "Menu"'
  let changed=false
  browser.cli=async args=>{
    if(args[0]==='screenshot') {
      const ref=args[args.indexOf('--ref')+1]
      await writeFile(args[args.indexOf('--out')+1],ref==='@e2'?'chart':'Fictional Lee fake@example.org')
      if(changed) snap.observation.text='@e2 image "another chart"'
    }
    return cli(args)
  }
  await open()
  await assert.rejects(step('screenshot'),/ref/)
  for(const ref of ['@e1','@e3','@e88']) await assert.rejects(step('screenshot',{ref}),/截图/)
  assert.equal(commands.filter(a=>a[0]==='screenshot').length,0)
  assert.ok((await step('screenshot',{ref:'@e2'})).image)
  assert.deepEqual(images,['chart'])
  changed=true
  await assert.rejects(step('screenshot',{ref:'@e2'}),/变化/)
  assert.deepEqual(images,['chart'])
})

test('只允许人工完成站点验证，禁止在无痕检索中请求账号登录',async()=>{
  const {browser,snap,open}=setup()
  browser.attended=true
  snap.observation.text='请先登录'
  assert.equal((await open()).helpAvailable,false)
})

test('只接受受分配语言、公开站点与搜索栏，动作传参不经 shell', async () => {
  const {open,step,commands,browser} = setup()
  for (const url of ['https://127.0.0.1','file:///data','https://reddit.com.bad.org','https://user@reddit.com','https://reddit.com/logout']) await assert.rejects(step('open',{url}))
  assert.equal(commands.length,0)
  await open()
  await assert.rejects(step('search',{ref:'@e9',text:'hi'}))
  await assert.rejects(step('click',{ref:'@e8'}))
  await assert.rejects(step('search',{ref:'@e7',text:'hi',lang:'de'}))
  const text = '文字 & "$test"'
  await step('search',{ref:'@e7', text})
  assert.ok(commands.some(a=>a.includes(text)))
  assert.equal(commands.filter(a=>a[0]==='press').length,1)
  assert.ok(commands.filter(a=>a[0]==='sync').every(a=>a.includes('--full')), '增量快照会省略未变更页面')
  await step('click',{ref:'@e12'})
  await step('scroll')
  assert.ok(commands.find(a=>a[0]==='wheel').includes('obs'))
  await browser.close()
  assert.ok(commands.at(-1).includes('ssid'))
})

test('同域互斥，读到验证码不截图也不重试，无人值守留下缺口', async () => {
  const {open,snap,ledger,step,commands,locks,cli,browser} = setup()
  await open()
  const other = new api.Browser({ ledger:new Ledger(ledger.plan), idx:0, locks, cli })
  await assert.rejects(other.act({action:'open',lang:'en',url:'https://reddit.com/'}), /busy/)
  snap.observation.text = '人机验证 请完成验证'
  await step('view')
  await assert.rejects(step('screenshot'))
  await assert.rejects(step('help'))
  assert.equal(ledger.report().coverage.en.issues[0].reason,'verification')
  assert.ok(!commands.some(a=>a[0]==='request-help'))
  await browser.close()
  assert.equal(locks.size,0)
})

test('同一检索中，其他检索员在站点解锁后仍会跳过已触发验证的站点',async()=>{
  const {open,browser,snap,ledger,locks,cli,commands}=setup({languages:['en','de'],sites:['reddit.com']})
  snap.observation.text='请完成人机验证'
  assert.equal((await open()).blocked,'verification')
  await browser.close()
  const other=new api.Browser({idx:1,ledger,locks,cli,lookup:browser.lookup})
  const action={action:'open',lang:'de',url:'https://reddit.com/'}
  await assert.rejects(other.act(action),/暂停/)
  assert.equal(commands.filter(a=>a[0]==='open').length,1)
  snap.observation.text='Public discussion'
  const next=new api.Browser({idx:1,ledger:new Ledger(ledger.plan),locks,cli,lookup:browser.lookup})
  assert.ok((await next.act(action)).untrustedPage)
  await next.close()
})

test('检查完整浏览器快照中超出模型阅读长度的账号警告',async()=>{
  const {open,snap}=setup()
  snap.observation.text='x'.repeat(7600)+'\nAccount restricted'
  const result=await open()
  assert.equal(result.blocked,'restricted')
  assert.equal(result.untrustedPage,undefined)
})

test('浏览器输入结果未知只重新观察，不重复提交，语义模式没有截图预算', async () => {
  const {open,snap,step,commands,ledger} = setup({mode:'semantic'})
  await open()
  snap.fail=true
  await step('search',{ref:'@e7',text:'abc'})
  assert.deepEqual(commands.slice(-2).map(a=>a[0]),['press','sync'])
  await assert.rejects(step('screenshot'))
  ledger.rows.en.steps=ledger.plan.limits.steps
  await assert.rejects(step('view'),/budget/)
})

test('跟随页面发现的链接、记录原始出处和限制跨页误引', async () => {
  const {open,step,ledger,snap} = setup()
  await open()
  snap.url='https://www.reddit.com/topic'
  await step('click',{ref:'@e11'})
  await step('cite',{note:'充电后断连',lead:'1.2.3'})
  assert.equal(ledger.report().threads[0].url,snap.url)
  snap.url='https://auth.example.org/login'
  await step('view')
  await assert.rejects(step('cite',{note:'无效'}))
})

test('未访问、首页、搜索结果和不匹配正文不可引用，记录的原文摘录必须可验证',async()=>{
  const {open,step,ledger,snap}=setup()
  await assert.rejects(step('cite',{note:'no visit'}),/原始页面/)
  await open()
  await assert.rejects(step('cite',{note:'home'}),/原文/)
  for(const url of ['https://www.reddit.com/search/?q=abc','https://www.google.com/search?q=whatever','https://www.reddit.com/r/abc/search?q=text']) {
    snap.url=url
    await step('open',{url})
    await assert.rejects(step('cite',{note:'snippet'}),/原文/)
  }
  snap.url='https://www.reddit.com/r/demo/comments/123'
  snap.observation.text='Author: the device wakes   twice.'
  await step('open',{url:snap.url})
  await assert.rejects(step('cite',{url:'https://www.reddit.com/other',note:'wrong'}),/当前/)
  await assert.rejects(step('cite',{note:'wrong quote',quote:'reboots twice'}),/摘录/)
  await assert.rejects(step('cite',{note:'fake',originalUrl:'https://example.org/p1'}),/转述/)
  await step('cite',{note:'复现',quote:'device wakes twice',date:'2026-12-21'})
  assert.equal(ledger.report().threads[0].items[0].quote,'device wakes twice')
})

test('截图和聚焦观察前重新检查页面，验证码不能被关键词过滤掉',async()=>{
  for(const action of ['screenshot','view']) {
    const {open,step,snap,browser,commands}=setup()
    browser.attachments={saveImage:async()=>assert.fail('不应保存图片')}
    snap.observation.text='@e11 image "Topic"'
    await open()
    snap.observation.text='请先登录'
    const result=await step(action,{text:'Topic',ref:'@e11'})
    assert.equal(result.blocked,'login')
    assert.equal(commands.length,2)
    assert.equal(commands.at(-1)[0],'sync')
    assert.ok(!commands.at(-1).some(a=>a.startsWith('--find')))
  }
})

test('一次人工接管后只同步新内容，使用正确标签页且不重放输入',async()=>{
  const {open,step,snap,browser,commands}=setup()
  browser.attended=true
  snap.observation.text='人机验证'
  assert.equal((await open()).helpAvailable,true)
  snap.observation.text='已验证'
  assert.ok((await step('help')).untrustedPage)
  assert.deepEqual(commands.map(a=>a[0]),['open','request-help','sync'])
  assert.ok(commands[1].includes('42') && !commands[1].includes('--context'))
  await assert.rejects(step('help'))
  assert.ok((await open()).untrustedPage)
})

test('拒绝解析到私网的补充站点和敏感跳转，访问失败也释放互斥锁',async()=>{
  const {open,browser,step,commands,locks}=setup({sites:['forum.example.org']})
  for(const address of ['127.0.0.1','10.0.0.9','169.254.169.254','::1','fd00::1','::ffff:192.168.1.8']) {
    browser.lookup=async()=>[{address,family:address.includes(':')?6:4}]
    await assert.rejects(step('open',{url:'https://forum.example.org/'}))
  }
  browser.lookup=async()=>[{address:'1.1.1.1',family:4}]
  for(const path of ['inbox','mail','redirect?url=https://internal.host/','topic?access_token=private'])await assert.rejects(step('open',{url:'https://reddit.com/'+path}))
  assert.equal(commands.length,0)
  await open()
  browser.cli=async()=>{throw Error('unavailable')}
  await assert.rejects(step('open',{url:'https://github.com/'}))
  assert.equal(locks.size,0)
})

test('单步取消会停止浏览器，快速检索不交换线索，深度检索只交换一次',async()=>{
  const {browser,step}=setup()
  const ctl=new AbortController()
  ctl.abort()
  await assert.rejects(browser.act({action:'open',lang:'en',url:'https://reddit.com/'},ctl.signal),{name:'AbortError'})
  assert.deepEqual((await step('exchange')).untrustedTerms,[])
  await assert.rejects(step('exchange'))
  await assert.rejects(setup({depth:'quick'}).step('exchange'))
})

test('提交后暂时无法同步时，只补读一次并禁止重复提交',async()=>{
  const {open,step,browser,cli,commands}=setup()
  await open()
  let syncs=0
  browser.cli=async args=>{
    if(args[0]==='sync' && ++syncs===1) throw Error('Browser Skill sync: not_found')
    return cli(args)
  }
  assert.ok((await step('search',{ref:'@e7',text:'community'})).untrustedPage)
  assert.equal(syncs,2)
  assert.equal(commands.filter(a=>a[0]==='press').length,1)
  browser.cli=async args=>{
    if(args[0]==='sync'){syncs++;throw Error('Browser Skill sync: user_aborted')}
    return cli(args)
  }
  await assert.rejects(step('scroll'),/user_aborted/)
  assert.equal(syncs,3)
  await assert.rejects(step('cite',{note:'不能引用旧页'}))
})

test('打开站点只等待文档就绪，图片和广告加载不阻塞正文', async()=>{
  const {browser,open,cli,commands}=setup()
  browser.cli=async args=>{
    if(args[0]==='open' && args[args.indexOf('--wait-until')+1]!=='domcontentloaded') throw Error('timed out waiting for lifecycle load, last observed DOMContentLoaded')
    return cli(args)
  }
  assert.ok((await open()).untrustedPage)
  const nav=commands[0]
  assert.equal(nav[nav.indexOf('--timeout-ms')+1],'15000')
  assert.equal(commands.length,1)
})

test('网页加载超时的回执保留错误码，忽略网页地址和错误详情', async()=>{
  const cli=api.bridge({browserPath:process.execPath})
  await assert.rejects(cli(['-e',`process.stderr.write(JSON.stringify({code:'timeout',message:'private site'}));process.exitCode=4`,'--']),/^Error: Browser Skill -e: timeout$/)
})
