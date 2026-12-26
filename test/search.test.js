import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

const mod = new URL('../src/search.js', import.meta.url)
const api = existsSync(mod) ? await import(mod) : {}
const langs = ['zh', 'en', 'de', 'fr', 'ja', 'ko']
const plan = args => {
  assert.equal(typeof api.plan, 'function', '缺少多语言计划生成器')
  return api.plan({ query: '耳机充电后断连', ...args })
}

test('deep 访问六语候选目录且不固化作者或版块', () => {
  const p = plan()
  assert.equal(p.groups.length, 2)
  assert.deepEqual(p.groups.flat().sort(), [...langs].sort())
  const hosts = Object.values(p.sources).flat()
  assert.equal(new Set(hosts).size, 48)
  assert.ok(hosts.every(host => /^[a-z0-9.-]+$/.test(host)))
  assert.ok(hosts.includes('bbs.nga.cn') && hosts.includes('x.com') && hosts.includes('xiaohongshu.com'))
  assert.equal(p.mode, 'hybrid')
})

test('每种语言只分配一次，可动态加入目录外网站，可压缩成一名代理', () => {
  const p = plan({ languages: ['fr','ja','fr'], workers: 6, sites: ['new.forum.net'] })
  assert.deepEqual(p.groups, [['fr'], ['ja']])
  assert.ok(p.sources.fr.includes('new.forum.net'))
  assert.equal(plan({ workers: 1 }).groups[0].length, 6)
  assert.equal(plan({ workers: 4 }).groups.length, 4)
  assert.equal(plan({ depth: 'quick' }).groups.length, 1)
  assert.throws(() => plan({ languages: ['no'] }))
  assert.throws(() => plan({ workers: 12 }))
  assert.throws(() => plan({ query: '   ' }))
  assert.throws(() => plan({ sites: ['file:///test'] }))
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

test('模型不可用或配置缺失时不回退到主模型', async () => {
  assert.ok(api.assertRoute, '缺少委派策略')
  const route = { provider:'test', model:'mini', reasoningEffort:'low' }
  assert.throws(() => api.assertRoute(undefined, [route]))
  assert.throws(() => api.assertRoute(route, [{ provider:'test',model:'large' }]))
  assert.throws(() => api.assertRoute({ model: 'mini' }, [route]))
  assert.deepEqual(api.assertRoute(route,[route]), route)
})
