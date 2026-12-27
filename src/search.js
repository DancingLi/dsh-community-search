import { isIP } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

export const catalog = {
  zh: ['bilibili.com', 'douyin.com', 'xiaohongshu.com', 'bbs.nga.cn', 'linux.do', 'v2ex.com', 'tieba.baidu.com', 'zhihu.com'],
  en: ['reddit.com', 'x.com', 'facebook.com', 'tiktok.com', 'youtube.com', 'news.ycombinator.com', 'github.com', 'stackexchange.com'],
  de: ['computerbase.de', 'hardwareluxx.de', 'heise.de', 'golem.de', 'gutefrage.net', 'motor-talk.de', 'mikrocontroller.net', 'mydealz.de'],
  fr: ['jeuxvideo.com', 'forum.hardware.fr', 'dealabs.com', 'commentcamarche.net', 'clubic.com', 'frandroid.com', 'forum.canardpc.com', 'forum-auto.caradisiac.com'],
  ja: ['kakaku.com', 'chiebukuro.yahoo.co.jp', '5ch.net', 'minkara.carview.co.jp', 'qiita.com', 'zenn.dev', 'note.com', 'nicovideo.jp'],
  ko: ['cafe.naver.com', 'blog.naver.com', 'dcinside.com', 'ruliweb.com', 'quasarzone.com', 'clien.net', 'ppomppu.co.kr', 'fmkorea.com'],
  es: ['forosdelweb.com', 'es.stackoverflow.com', 'forocoches.com', 'elotrolado.net', 'htcmania.com', 'meneame.net', 'forosdeelectronica.com', 'comunidad.movistar.es'],
  ru: ['linux.org.ru', 'habr.com', 'ru.stackoverflow.com', '4pda.to', 'forum.ixbt.com', 'pikabu.ru', 'forum.ubuntu.ru', 'cyberforum.ru']
}

export const maxWorkers = Object.keys(catalog).length

export function domain(value) {
  const host = String(value).toLowerCase()
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) || /\.(local|lan|home|localhost|internal|invalid|test|onion|arpa)$/.test(host) || isIP(host)) throw Error('需要公开网站域名')
  return host
}

const email = /@[\p{L}\d._-]{1,190}\.[\p{L}]{2,63}/u
const accountMarkers = /\b(?:google[ -]?(?:account|konto)|compte google|switch accounts?|manage your account|signed in as|sign out|log out|account menu|profile menu)\b|(?:帐号|账号|帳戶|账户|アカウント|계정)\s*:|Google\s*(?:账号|帐号|账户|帳戶|アカウント|계정)|切换[帐账]号|退出登录|我的账户|个人中心|ログアウト|로그아웃|se déconnecter|abmelden/iu
const accountLabel = /(?<!\p{L})(?:my account|mon compte|mein konto|your profile|mi cuenta|mi perfil|мой аккаунт|мой профиль|личный кабинет)(?!\p{L})/iu
const accountControl = new RegExp(`(?:^|\\b(?:button|link|menuitem|img|image)\\s+)[\\s"']*${accountLabel.source}`,'imu')
const sessionMarker = /cerrar sesión|cambiar de cuenta|cuenta de google|sesión iniciada como|выйти из (?:аккаунта|профиля|системы)|сменить аккаунт|аккаунт google|вы вошли как|(?:button|link|menuitem)\s+["']?выйти(?!\p{L})/iu

export function hasAccountInfo(text) {
  const value=String(text).normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'')
    .replace(/%(?:25)*([0-7][\da-f])/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)))
    .replace(/&#(?:0*64|x0*40);|&commat;/gi,'@').replace(/&#(?:0*46|x0*2e);|&period;/gi,'.')
  return email.test(value) || accountMarkers.test(value) || accountControl.test(value) || sessionMarker.test(value)
}

export function cleanLink(input) {
  const u = new URL(input)
  domain(u.hostname)
  if (u.protocol !== 'https:' || u.port || u.password || u.username) throw Error('仅允许公开 HTTPS 链接')
  const decoded=decodeURIComponent(u.href.replace(/\+/g,' '))
  if (hasAccountInfo(decoded) || accountLabel.test(decoded)) throw Error('拒绝含账号信息的链接')
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_|ref$|fbclid|gclid|spm|share_|tracking)|token|authorization|auth|session|secret|signature|password|cookie|ticket|key$|^code$/i.test(key)) u.searchParams.delete(key)
  }
  if (!/^#[\w.:-]{1,96}$/.test(u.hash)) u.hash = ''
  return u
}

function domains(sites) {
  if (!Array.isArray(sites) || sites.length>12 || sites.some(s=>typeof s!=='string')) throw Error('每组最多指定 12 个补充域名')
  return sites.map(domain)
}

export function plan({ query, languages, sites = [], sitesByLanguage = {}, workers, depth = 'deep', mode = 'hybrid' }) {
  if (typeof query !== 'string' || !query.trim() || query.length > 1000) throw Error('搜索问题需要 1 到 1000 字符')
  if (!['quick','deep'].includes(depth) || !['semantic','visual','hybrid'].includes(mode)) throw Error('无效的搜索模式')
  languages ??= Object.keys(catalog)
  if (!Array.isArray(languages) || !languages.length || languages.some(l => !Object.hasOwn(catalog,l))) throw Error(`语言仅支持 ${Object.keys(catalog).join(' ')}`)
  if (!sitesByLanguage || typeof sitesByLanguage!=='object' || Array.isArray(sitesByLanguage) || Object.keys(sitesByLanguage).some(l=>!Object.hasOwn(catalog,l))) throw Error('请按语言代码设置补充站点')
  const ids = [...new Set(languages)]
  const extra = domains(sites)
  const local = Object.fromEntries(Object.entries(sitesByLanguage).map(([l,list])=>[l,domains(list)]))
  const sources = Object.fromEntries(ids.map(l => [l,[...new Set([...(local[l] ?? []),...extra,...catalog[l]])]]))
  workers ??= depth === 'quick' ? 1 : 2
  if (!Number.isInteger(workers) || workers < 1 || workers > maxWorkers) throw Error(`子代理数应为 1 到 ${maxWorkers}`)
  const groups = Array.from({ length: Math.min(workers,ids.length) }, () => [])
  ids.forEach((l,i) => groups[i % groups.length].push(l))
  const quick = depth === 'quick'
  return { query: query.trim(), depth, mode, sources, groups, limits: {
    steps: quick ? 6 : 14, screenshots: mode === 'semantic' ? 0 : mode === 'visual' ? (quick ? 4 : 9) : (quick ? 1 : 3),
    minutes: quick ? 6 : 18, notes: quick ? 2 : 5
  } }
}

export function assertRoute(route, allowed) {
  if (!route?.provider || !route.model || !allowed?.some(r => r.provider === route.provider && r.model === route.model)) throw Error('请在 DSH 的子代理设置中选择允许的提供商和模型。没有切换模型。')
  return route
}

function threadKey(link) {
  const url=cleanLink(link)
  url.hash=''
  url.searchParams.sort()
  return url.href
}

export class Ledger {
  constructor(p) {
    this.plan = p
    this.rows = Object.fromEntries(Object.keys(p.sources).map(l => [l, { pages: new Set(), issues: [], notes: [], steps: 0, screenshots: 0 }]))
    this.pausedSites = new Map()
    this.helpedSites = new Set()
    this.done = new Set()
    this.ready = Promise.withResolvers()
  }

  visit(lang, url) {
    const row = this.rows[lang]
    row.current = cleanLink(url).href
    row.pages.add(row.current)
  }

  issue(lang, url, reason) {
    const row = this.rows[lang]
    row.current = undefined
    const site = cleanLink(url).hostname
    if (!row.issues.some(i => i.site === site && i.reason === reason)) row.issues.push({ site, reason })
  }

  record(lang, { note, stance = 'context', lead = '', location = '', date = '', quote = '', relation = 'original', originalUrl }) {
    const row = this.rows[lang]
    if (!row?.current || !note?.trim() || !['support','against','context'].includes(stance)) throw Error('请先访问来源并提供可核对的证据')
    if ([note,lead,location,date,quote].some(hasAccountInfo)) throw Error('证据中不能包含账号信息')
    const url=new URL(row.current)
    if ((url.pathname==='/' && !/[?&](?:p|id|tid|post|thread)=/i.test(url.search)) ||
        /(?:^|\.)(?:google\.com|bing\.com|duckduckgo\.com)$/.test(url.hostname) ||
        /\/(?:search|search_results|results|buscar|b[uú]squeda|resultados|поиск|poisk)(?:[/.]|$)/iu.test(decodeURIComponent(url.pathname)) || url.searchParams.has('q')) throw Error('请打开原文，首页和搜索结果不能作为证据')
    if (!['original','retelling'].includes(relation) || (originalUrl && relation!=='retelling')) throw Error('只有转述可以附上指向原文的链接')
    if (row.notes.length >= this.plan.limits.notes) throw Error('该语言的证据条数已达上限')
    row.notes.push({ lang, url:row.current, note:note.trim().slice(0,480), stance, lead:lead.trim().slice(0,96), location:location.trim().slice(0,100),
      date:date.trim().slice(0,64),quote:quote.trim().slice(0,240),relation,...(originalUrl ? {originalUrl:threadKey(originalUrl)} : {}) })
  }

  finish(idx) {
    this.done.add(idx)
    if (this.done.size === this.plan.groups.length) this.ready.resolve()
  }

  async exchange(idx, signal) {
    this.finish(idx)
    const timeout = new AbortController()
    try {
      await Promise.race([this.ready.promise, delay(45000, null, { signal: signal ? AbortSignal.any([timeout.signal,signal]) : timeout.signal })])
    } finally { timeout.abort() }
    const leads = Object.entries(this.rows).filter(([l]) => this.plan.groups.length === 1 || !this.plan.groups[idx].includes(l)).flatMap(([,r]) => r.notes.map(n => n.lead))
    return [...new Set(leads.filter(Boolean))].slice(0,12)
  }

  report() {
    const pages = new Map()
    const coverage = {}
    const retellings=[]
    for (const [lang,row] of Object.entries(this.rows)) {
      const state = row.notes.some(n=>n.relation==='original') ? 'evidence' : row.issues.length ? 'blocked' : row.pages.size ? 'visited' : 'unvisited'
      coverage[lang] = { state, sites:[...new Set([...row.pages].map(p => new URL(p).hostname))], pages:row.pages.size, issues:row.issues, steps:row.steps, screenshots:row.screenshots }
      for (const item of row.notes) {
        if (item.relation==='retelling') {
          retellings.push(item)
          continue
        }
        const url=threadKey(item.url)
        if (!pages.has(url)) pages.set(url, { url, items: [], retellings:[] })
        pages.get(url).items.push(item)
      }
    }
    const unverifiedRetellings=[]
    for (const item of retellings) {
      const original=pages.get(item.originalUrl)
      if (original) original.retellings.push(item)
      else unverifiedRetellings.push(item)
    }
    return { coverage, sourceCount:pages.size, threads:[...pages.values()], unverifiedRetellings }
  }
}
