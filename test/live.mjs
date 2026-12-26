import { Browser, bridge } from '../src/browser.js'
import { Ledger, plan } from '../src/search.js'
import assert from 'node:assert/strict'

if (process.env.COMMUNITY_PUBLIC_SMOKE !== 'yes') {
  console.log('Live browser checks skipped')
} else {
  const ledger = new Ledger(plan({query:'Steam Deck', languages:['en'], sites:['steamcommunity.com','steamdeck.com']}))
  const attachments = { async saveImage({data}) {
    assert.equal(data.subarray(1,4).toString(),'PNG')
    return { width:data.readUInt32BE(16),height:data.readUInt32BE(20) }
  } }
  const b = new Browser({idx:0,ledger,locks:new Map(),cli:bridge(),attachments,signal:AbortSignal.timeout(90000)})
  const act = (action,args) => b.act({lang:'en',action,...args})
  try {
    await b.start()
    await act('open',{url:'https://steamcommunity.com/app/1675200/discussions/1/'})
    const view = await act('view',{text:'Search discussions'})
    const ref = view.untrustedPage.match(/(@e\d+) textbox "Search discussions"/)?.[1]
    assert.ok(ref)
    const result = await act('search',{ref,text:'3.7.15 wake'})
    assert.equal(new URL(result.url).searchParams.get('q'),'3.7.15 wake')
    const found = await act('view',{text:'turning LCD'})
    assert.match(found.untrustedPage,/turning LCD/)
    console.log('Search results and scoped query verified')
    const after = await act('scroll')
    assert.ok(after.untrustedPage?.length)
    const news = await act('open',{url:'https://www.steamdeck.com/en/news/?p=83'})
    const more = news.untrustedPage.match(/heading "Steam Deck Client Update: June 13th"\s+(@e\d+) link/)
    if (more) {
      await act('click',{ref:more[1]})
      const expanded = await act('view',{text:'per-device toggle'})
      assert.ok(expanded.untrustedPage.includes('per-device toggle'))
      console.log('Expanded release note verified')
    }
    const page=await act('view')
    const target=page.untrustedPage?.match(/(@e\d+) (?:heading|image|img|video|figure) "[^"\n]*Steam Deck/i)?.[1]
    if (target) {
      const screenshot=await act('screenshot',{ref:target})
      assert.ok(screenshot.image?.width>0)
      console.log('Cropped content image verified',screenshot.image)
    } else console.log('No eligible Steam Deck element, screenshot skipped')
  } finally { await b.close() }
}
