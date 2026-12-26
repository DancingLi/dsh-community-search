import { test } from 'node:test'
import assert from 'node:assert/strict'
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
    return snap
  }
  const browser = new api.Browser({ ledger, idx:0, locks, cli, lookup:async()=>[{address:'1.1.1.1',family:4}], signal:new AbortController().signal })
  const step = (action, fields) => browser.act({action, lang:'en', ...fields})
  const open = () => step('open',{url:'https://www.reddit.com/'})
  return { browser, ledger, commands, snap, locks, step, open, cli }
}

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

test('截图和聚焦观察前重新检查页面，验证码不能被关键词过滤掉',async()=>{
  for(const action of ['screenshot','view']) {
    const {open,step,snap,browser,commands}=setup()
    browser.attachments={saveImage:async()=>assert.fail('不应保存图片')}
    await open()
    snap.observation.text='请先登录'
    const result=await step(action,{text:'Topic'})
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
