import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

const mod = new URL('../src/search.js', import.meta.url)
const api = existsSync(mod) ? await import(mod) : {}
const langs = ['zh', 'en', 'de', 'fr', 'ja', 'ko', 'es', 'ru']
const plan = args => {
  assert.equal(typeof api.plan, 'function', '缺少多语言计划生成器')
  return api.plan({ query: '耳机充电后断连', ...args })
}

test('deep 访问八语候选目录且不固化作者或版块', () => {
  const p = plan()
  assert.equal(p.groups.length, 2)
  assert.deepEqual(p.groups.flat().sort(), [...langs].sort())
  const hosts = Object.values(p.sources).flat()
  assert.equal(new Set(hosts).size, 64)
  assert.ok(Object.values(p.sources).every(s=>s.length===8))
  assert.ok(hosts.every(host => /^[a-z0-9.-]+$/.test(host)))
  assert.ok(hosts.includes('bbs.nga.cn') && hosts.includes('x.com') && hosts.includes('xiaohongshu.com'))
  assert.equal(p.mode, 'hybrid')
})

test('西班牙语、俄语可单查或合查，指定原六语时仍保持原分组',()=>{
  for (const lang of ['es','ru']) {
    const p=plan({languages:[lang]})
    assert.deepEqual(p.groups,[[lang]])
    assert.ok(p.sources[lang].includes(`${lang}.stackoverflow.com`))
  }
  const p=plan({languages:['es','ru'],sitesByLanguage:{es:['example.es'],ru:['example.ru']}})
  assert.deepEqual(p.groups,[['es'],['ru']])
  assert.deepEqual(Object.values(p.sources).map(s=>s[0]),['example.es','example.ru'])
  assert.deepEqual(plan({languages:langs.slice(0,6),workers:3}).groups,[['zh','fr'],['en','ja'],['de','ko']])
  assert.deepEqual(plan({workers:8}).groups,langs.map(l=>[l]))
  assert.throws(()=>plan({workers:9}))
})

test('西俄账号控件和搜索结果不作原帖证据',()=>{
  const ledger=new api.Ledger(plan({languages:['es','ru']}))
  for(const [lang,path,account] of [['es','buscar','Mi cuenta'],['ru','поиск','Мой аккаунт']]) {
    assert.ok(api.hasAccountInfo(`@e1 button "${account}"`))
    ledger.visit(lang,`https://example.org/${path}/1`)
    assert.throws(()=>ledger.record(lang,{note:'result'}),/搜索结果/)
  }
})

test('每种语言只分配一次，可动态加入目录外网站，可压缩成一名代理', () => {
  const p = plan({ languages: ['fr','ja','fr'], workers: 6, sites: ['new.forum.net'] })
  assert.deepEqual(p.groups, [['fr'], ['ja']])
  assert.ok(p.sources.fr.includes('new.forum.net'))
  assert.equal(plan({ workers: 1 }).groups[0].length, 8)
  assert.equal(plan({ workers: 4 }).groups.length, 4)
  assert.equal(plan({ depth: 'quick' }).groups.length, 1)
  assert.throws(() => plan({ languages: ['no'] }))
  assert.throws(() => plan({ workers: 12 }))
  assert.throws(() => plan({ query: '   ' }))
  assert.throws(() => plan({ sites: ['file:///test'] }))
})

test('共享域名与分语言补充域名分别校验、去重，只出现在对应的分组',()=>{
  const p=plan({sites:['shared.example.org'],sitesByLanguage:{zh:['zh.example.org','shared.example.org'],fr:['fr.example.org']}})
  assert.deepEqual(p.sources.zh.slice(0,2),['zh.example.org','shared.example.org'])
  assert.equal(p.sources.zh.filter(d=>d==='shared.example.org').length,1)
  assert.ok(!p.sources.zh.includes('fr.example.org') && !p.sources.ko.includes('zh.example.org'))
  assert.ok(p.sources.ko.includes('shared.example.org'))
  for(const bad of [null,[],{it:['example.org']},{en:'example.org'},{zh:['localhost']},{ko:Array(13).fill('example.org')}]) assert.throws(()=>plan({sitesByLanguage:bad}))
})

test('转述只关联到已核实的原文，同一原帖多条引用和独立反例按两个来源统计',()=>{
  const ledger=new api.Ledger(plan({languages:['en','fr','de']}))
  ledger.visit('fr','https://forum.fr/posts/1')
  ledger.record('fr',{note:'二手转述',relation:'retelling',originalUrl:'https://forum.org/t/1?ref=other#p5'})
  ledger.record('fr',{note:'未查到原文的转述',relation:'retelling'})
  assert.equal(ledger.report().threads.length,0)
  assert.equal(ledger.report().coverage.fr.state,'visited')
  ledger.visit('en','https://forum.org/t/1#p1')
  ledger.record('en',{note:'测试成功',date:'2026-12-21',location:'#1',stance:'support'})
  ledger.visit('en','https://forum.org/t/1?utm_source=abc#p2')
  ledger.record('en',{note:'补充测试条件',location:'#2'})
  ledger.visit('de','https://forum.de/t/2')
  ledger.record('de',{note:'测试失败',stance:'against'})
  const report=ledger.report()
  assert.equal(report.sourceCount,2)
  assert.equal(report.threads[0].items.length,2)
  assert.equal(report.threads[0].retellings[0].url,'https://forum.fr/posts/1')
  assert.equal(report.unverifiedRetellings.length,1)
  assert.equal(report.threads[0].items[0].date,'2026-12-21')
  assert.equal(report.threads[0].items[0].location,'#1')
  assert.equal(report.threads[1].items[0].stance,'against')
  assert.equal(report.threads[1].items[0].lang,'de')
  assert.ok(!Object.hasOwn(report.threads[1].items[0],'region'))
})

test('跨语言交换只分享线索，已引用页面合并且保留每条反例和楼层', async () => {
  assert.ok(api.Ledger, '缺少证据汇总')
  const run = new api.Ledger(plan({ languages: ['de','fr'] }))
  run.visit('de','https://forum.de/p?utm_source=xx&id=5#answer-1')
  run.record('de', { note:'驱动回退后成功', stance:'support', lead:'ABC 1.2' })
  run.visit('de','https://forum.de/p?id=5#answer-2')
  run.record('de', { note:'重启后复现', stance:'against' })
  assert.throws(() => run.record('fr', { note:'虚构' }))
  run.issue('fr','https://test.fr/','verification')
  const [de, fr] = await Promise.all([run.exchange(0),run.exchange(1)])
  assert.deepEqual(fr, ['ABC 1.2'])
  assert.deepEqual(de, [])
  const r = run.report()
  assert.equal(r.threads.length, 1)
  assert.equal(r.threads[0].items.length, 2)
  assert.match(r.threads[0].items[1].url, /answer-2/)
  assert.equal(r.coverage.de.state,'evidence')
  assert.equal(r.coverage.fr.state,'blocked')
})

test('未访问、已查无证据、受阻分开统计，敏感链接不能被引入报告', async () => {
  assert.ok(api.Ledger)
  const run = new api.Ledger(plan())
  run.visit('en','https://example.org/p?token=hide-me&ref=abc')
  run.issue('fr','https://test.fr/?auth=hide-me','unavailable')
  assert.equal(run.report().coverage.en.state,'visited')
  assert.equal(run.report().coverage.ko.state,'unvisited')
  assert.equal(JSON.stringify(run.report()).includes('hide-me'), false)
  run.finish(1)
  assert.deepEqual(await run.exchange(0), [])
})

test('多层编码的邮箱和账号菜单不能通过转述、线索或正文进入报告',async()=>{
  const ledger=new api.Ledger(plan({languages:['en']}))
  ledger.visit('en','https://forum.example.org/topic')
  for (const value of ['fake%2540example%252Eorg','fake&#64;example&#46;org','fake%40%65xample.org','Google%20Account%3A%20Example']) {
    assert.throws(()=>ledger.record('en',{note:'test',lead:value}),/账号/)
    assert.throws(()=>ledger.record('en',{note:value}),/账号/)
    assert.throws(()=>ledger.record('en',{note:'test',relation:'retelling',originalUrl:`https://forum.example.org/${encodeURIComponent(value)}`}),/账号/)
  }
  ledger.record('en',{note:'Battery level 40% after 2 hours',lead:'battery'})
  assert.deepEqual(await ledger.exchange(0),['battery'])
  assert.doesNotMatch(JSON.stringify(ledger.report()),/fake|Example/)
})

test('模型不可用或配置缺失时不回退到主模型', async () => {
  assert.ok(api.assertRoute, '缺少委派策略')
  const route = { provider:'test', model:'mini', reasoningEffort:'low' }
  assert.throws(() => api.assertRoute(undefined, [route]))
  assert.throws(() => api.assertRoute(route, [{ provider:'test',model:'large' }]))
  assert.throws(() => api.assertRoute({ model: 'mini' }, [route]))
  assert.deepEqual(api.assertRoute(route,[route]), route)
})
