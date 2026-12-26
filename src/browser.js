import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { lookup as resolveHost } from 'node:dns/promises'
import { BlockList } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanLink } from './search.js'

const run = promisify(execFile)
const searchBox = /\bsearchbox\b|(?:textbox|combobox).*?(?:search|搜|查找|検索|검색|찾기|such|recherch|chercher)/i
const dangerous = /(?:password|passwort|passcode|log[ -]?(?:out|in)|sign[ -]?(?:out|in|up)|register|subscribe|follow|unfollow|purchase|delete|checkout|report this|new discussion|unsubscribe|send message|点赞|关注|收藏|支付|购买|登录|注销|发布|举报|发帖|私信|删除|フォロー|신고|구독|anmelden|abmelden|connexion|déconnexion)/i
const controls = /(?:show|load|see|view) (?:\d+ )?(?:more|all|repl|comments)|^(?:more|next|replies|comments|newest|latest|recent|relevance|sort by|search|play|transcript|subtitles|captions|weiter|mehr|suivant|plus|suche|検索|검색|次へ|다음|下一页|更多|最新|搜索)\b|展开|查看更多|更多回复|显示回复|コメント|もっと見る|더보기|답글|afficher (?:les|plus)|mehr anzeigen/i
const challenge = /captcha|verify (?:that )?you are (?:a )?human|verify you.re human|security check|just a moment\.\.\.|人机验证|安全验证|请完成验证|滑块验证|確認のため|ロボットでは|자동입력 방지|sicherheitsüberprüfung|vérification de sécurité/i
const risk = /too many requests|account (?:suspended|locked|restricted)|unusual traffic|access denied|请求过于频繁|访问频繁|账号异常|账号已被限制|操作频繁|访问受限|zugriff verweigert|accès refusé|アクセス制限|접근 제한/i
const login = /\/(?:login|signin|sign-in|accounts\/login)(?:[/?#]|$)|sign in to (?:continue|see|view)|登录后(?:继续|查看|搜索)|请先登录|ログインしてください|로그인이 필요|bitte anmelden|connectez-vous pour/i
const deniedPath = /(?:^|\/)(?:logout|signout|sign-out|delete|remove|edit|share|follow|new|post\/create|subscribe|messages|notifications|settings|admin|checkout|payment|cart|oauth|account|compose|upload|download)(?:[/?#.]|$)|[?&](?:action|do|act)=(?:del|send|follow|buy|logout|like)/i
const privatePath = /(?:^|\/)(?:inbox|mail|dm|direct|chats?|private|billing|password|security|preferences|orders|wallet|redirect|out|go|invite)(?:[/?#.]|$)|[?&](?:redirect(?:_uri)?|url|target|next|return_to|returnurl)=/i
const privateHosts = /(?:^|\.)(?:mail|webmail|accounts?|intranet|localhost|internal|localdomain|corp|router|local|lan)(?:\.|$)/i
const privateNetworks = new BlockList()
for (const [ip,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['224.0.0.0',3],['::',96],['fc00::',7],['fe80::',10],['ff00::',8]]) privateNetworks.addSubnet(ip,prefix,ip.includes(':')?'ipv6':'ipv4')

async function checkHost(host, lookup) {
  const records = await lookup(host,{all:true})
  if (!records.length || records.some(r=>privateNetworks.check(r.address,r.family===6?'ipv6':'ipv4'))) throw Error('不允许访问本机或内网地址')
}

export function bridge(config = {}) {
  const binary = config.browserPath || join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'bsk.exe' : 'bsk')
  if (!isAbsolute(binary)) throw Error('Browser Skill 路径必须是绝对路径')
  return async (args, signal) => {
    let stdout
    try {
      const result = await run(binary, [...args,'--json'], {
        timeout: args[0] === 'request-help' ? 135000 : 40000,
        maxBuffer: 2 * 1024 * 1024, windowsHide:true, signal, cwd:homedir(), encoding:'utf8'
      })
      stdout = result.stdout
    } catch (err) {
      signal?.throwIfAborted()
      if (err.code === 'ENOENT') throw Error('找不到 Browser Skill 的 bsk，请检查安装目录或配置 browserPath')
      const code = /user_aborted|help_disabled|dialog_pending|control_revoked|timed_out|timeout|no_browser|browser_disconnected|not_found/i.exec(String(err.stderr) + String(err.stdout))?.[0]
      throw Error(`Browser Skill ${args[0]}: ${code || 'operation failed'}`)
    }
    return stdout.trim() ? JSON.parse(stdout) : {}
  }
}

export function siteKey(host) {
  const parts = host.split('.')
  return parts.slice(/\.(?:co|com|org|net)\.[a-z]{2}$/.test(host) ? -3 : -2).join('.')
}

function safeUrl(raw) {
  const source = new URL(raw)
  if (privateHosts.test(source.hostname) || privatePath.test(decodeURIComponent(source.pathname+source.search)) || [...source.searchParams.keys()].some(k=>/token|authorization|auth|session|secret|signature|password|cookie|ticket|key$|^code$/i.test(k))) throw Error('拒绝私密页面或跳转链接')
  const u = cleanLink(raw)
  if (deniedPath.test(decodeURIComponent(u.pathname + u.search)) || /%25|%2f|%5c/i.test(u.pathname) || u.href.length > 1800) throw Error('只允许公开阅读页')
  return u
}

function textArg(text) {
  if (typeof text !== 'string' || !text.trim() || /[\r\n\x00]/.test(text) || text.length > 180) throw Error('查询应为单行短语')
  return text
}

export class Browser {
  constructor({ledger, idx, locks, cli, signal, attachments, attended = false, browserId, abort, lookup=resolveHost}) {
    Object.assign(this,{ledger,idx,locks,cli,signal,attachments,attended,browserId,abort,lookup})
    this.langs = ledger.plan.groups[idx]
    this.scope = `cs-${randomUUID()}`
    this.unavailable = new Set()
  }

  async close() {
    try {
      if (this.started) await this.cli(['close',...this.binding()])
    } finally {
      this.started = false
      for (const [site,owner] of this.locks) if (owner === this.scope) this.locks.delete(site)
      this.session = this.current = this.lang = this.snapshot = undefined
    }
  }

  binding() { return this.session ? ['--session',this.session] : ['--scope',this.scope] }

  invoke(args, context = true) {
    const bind = context && this.snapshot?.context_id ? ['--context',this.snapshot.context_id] : []
    return this.cli([...args,...this.binding(),...bind], this.signal)
  }

  inspect(snap) {
    if (!snap?.session_id || !snap.observation || (this.session && this.session !== snap.session_id)) throw Error('无法确认浏览器会话，请重新观察')
    this.session = snap.session_id
    this.snapshot = snap
    const text = snap.observation.text || ''
    const sample = `${snap.title || ''}\n${text}`
    let reason
    try {
      const url = safeUrl(snap.url)
      if (siteKey(url.hostname) !== this.site) reason = 'redirect'
      else this.current = url.href
    } catch { reason = 'redirect' }
    if (risk.test(sample)) reason = 'restricted'
    if (!reason && challenge.test(sample)) reason = 'verification'
    if (!reason && (login.test(`${snap.url}\n${sample}`) || /(?:textbox|input) [^\n]*(?:type="password"|one-time-code|登录密码|验证码)/i.test(text))) reason = 'login'
    this.reason = reason
    if (reason) {
      this.ledger.issue(this.lang,this.current,reason)
      this.ledger.pausedSites.set(this.site,reason)
      return { blocked:reason, helpAvailable:this.canHelp(), hint:'Switch to another public source. Never solve challenges.' }
    }
    this.ledger.visit(this.lang,this.current)
    const row = this.ledger.rows[this.lang]
    return { url:this.current, remaining:this.ledger.plan.limits.steps - row.steps, untrustedPage:text.slice(0,7500), truncated:Boolean(snap.truncated || snap.observation.truncated || text.length>7500) }
  }

  canHelp() {
    return this.attended && ['login','verification'].includes(this.reason) && !this.ledger.helpedSites.has(this.site)
  }

  checkSite(site,lang,url) {
    const reason = this.ledger.pausedSites.get(site)
    if (reason) this.ledger.issue(lang,url,reason)
    if (reason || this.unavailable.has(site)) throw Error('该站点已暂停，换用其他来源')
    const owner = this.locks.get(site)
    if (owner && owner !== this.scope) throw Error('Site busy. Choose a different site.')
  }

  async open(lang, raw, discovered = false) {
    const u = safeUrl(raw)
    const site = siteKey(u.hostname)
    const candidates = [...this.ledger.plan.sources[lang], 'www.google.com','www.bing.com','duckduckgo.com']
    if (!discovered && !candidates.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`))) throw Error('从搜索结果点击目录外来源，或在计划中指定域名')
    this.checkSite(site,lang,u.href)
    await checkHost(u.hostname,this.lookup)
    this.signal?.throwIfAborted()
    this.checkSite(site,lang,u.href)
    this.locks.set(site,this.scope)
    const previous = this.site
    this.site = site
    this.lang = lang
    this.current = u.href
    this.ledger.rows[lang].current = undefined
    this.snapshot = this.reason = undefined
    this.started = true
    const profile = this.browserId && !this.session ? ['--browser',this.browserId] : []
    try {
      const snap = await this.invoke(['open', u.href, '--no-focus', '--wait-until','domcontentloaded', '--timeout-ms','15000', '--full', '--max-tokens','2600', ...profile],false)
      return this.inspect(snap)
    } catch (err) {
      this.ledger.issue(lang,u.href,/timeout|timed_out/i.test(err.message)?'timeout':'unavailable')
      this.reason = 'unavailable'
      this.unavailable.add(site)
      this.locks.delete(site)
      throw err
    } finally {
      if (previous && previous !== site && this.locks.get(previous)===this.scope) this.locks.delete(previous)
    }
  }

  async observe(find) {
    const args = ['sync','--full','--max-tokens','2600']
    if (find) {
      const fresh=await this.observe()
      if (fresh.blocked) return fresh
      args.push(`--find=${textArg(find)}`)
    }
    try {
      return this.inspect(await this.invoke(args,false))
    } catch (err) {
      this.snapshot=undefined
      this.ledger.rows[this.lang].current=undefined
      if (err.message!=='Browser Skill sync: not_found') throw err
      await delay(650,null,{signal:this.signal})
      return this.inspect(await this.invoke(args,false))
    }
  }

  async interact(commands) {
    try {
      for (const command of commands) await this.invoke(command)
    } catch (err) {
      this.signal?.throwIfAborted()
      if (String(err.message).includes('user_aborted')) throw err
      return { warning:'Action uncertain. Inspected state, never replay blindly.', ...await this.observe() }
    }
    return this.observe()
  }

  async act(a,stepSignal) {
    if (this.running) throw Error('A browser step is already running')
    const ownerSignal=this.signal
    if (stepSignal) this.signal=ownerSignal ? AbortSignal.any([ownerSignal,stepSignal]) : stepSignal
    this.running = true
    try {
      this.signal?.throwIfAborted()
      return await this.perform(a)
    } catch (err) {
      if (/user_aborted/.test(err.message)) this.abort?.()
      throw err
    } finally { this.running = false;this.signal=ownerSignal }
  }

  async perform(a) {
    const { action, lang, ref, text } = a
    if (!this.langs.includes(lang)) throw Error('未分配该语言')
    const row = this.ledger.rows[lang]
    const limits = this.ledger.plan.limits
    if (action === 'exchange') {
      if (this.exchanged || this.ledger.plan.depth!=='deep') throw Error('仅限深度检索交换一次线索')
      this.exchanged=true
      return {untrustedTerms:await this.ledger.exchange(this.idx,this.signal)}
    }
    if (action === 'cite') {
      if (this.lang !== lang || !this.snapshot || this.reason) throw Error('只能引用当前已打开的原始页面')
      this.ledger.record(lang,a)
      return { recorded:row.current }
    }
    if (row.steps >= limits.steps) throw Error('Language step budget exhausted')
    row.steps++
    if (action === 'open') return this.open(lang,a.url)
    if (this.lang !== lang || !this.snapshot) throw Error('请先打开这个语言的来源')
    if (action === 'help' && this.canHelp()) {
      this.ledger.helpedSites.add(this.site)
      const result = await this.invoke(['request-help','--tab-id',String(this.snapshot.tab_id),'--timeout','2m','--prompt',`请在 ${this.site} 亲自完成登录或验证，完成后交还控制。`],false)
      if (!['continued','completed'].includes(result.status ?? result.outcome)) throw Error('未确认验证完成，请切换来源')
      const fresh=await this.observe()
      if (!fresh.blocked) this.ledger.pausedSites.delete(this.site)
      return fresh
    }
    if (this.reason) throw Error('页面不可用，已停止该站点的操作')
    if (action === 'view') return this.observe(text)
    if (action === 'back') return this.interact([['back']])
    if (action === 'scroll') return this.interact([['wheel', `--delta-y=${a.up ? -560 : 560}`, '--observation',this.snapshot.observation_id]])
    if (action === 'screenshot') {
      if (!this.attachments || row.screenshots >= limits.screenshots) throw Error('Screenshot budget unavailable')
      const tab=this.snapshot.tab_id
      const before=await this.observe()
      if (before.blocked) return before
      if (!tab || tab!==this.snapshot.tab_id) throw Error('标签页发生变化，请重新观察')
      row.screenshots++
      const dir = await mkdtemp(join(tmpdir(),'community-view-'))
      const path = join(dir,'view.png')
      try {
        await this.invoke(['screenshot','--out',path,'--tab-id',String(tab)],false)
        const after=await this.observe()
        if (after.blocked) return after
        if (tab!==this.snapshot.tab_id || before.url!==after.url) throw Error('页面发生变化，已丢弃截图')
        if ((await stat(path)).size > 8*1024*1024) throw Error('截图过大')
        const image = await this.attachments.saveImage({data:await readFile(path),mediaType:'image/png'})
        return { url:this.current, image }
      } finally { await rm(dir,{recursive:true,force:true}) }
    }
    if (!/^@e\d+$/.test(ref)) throw Error('使用刚刚观察到的 @eN 控件')
    const label = this.snapshot.observation.text.split('\n').map(s=>s.trim()).find(s=>s.startsWith(`${ref} `))?.slice(ref.length+1).split(' [ctx:')[0]
    if (!label || dangerous.test(label)) throw Error('控件不可见或不属于只读操作')
    if (action === 'search' && searchBox.test(label)) {
      const value = textArg(text)
      return this.interact([['fill','--ref',ref,...(value.startsWith('-') ? [`--value=${value}`] : ['--value',value])],['press','Enter',ref]])
    }
    if (action === 'click') {
      if (label.startsWith('link')) {
        const data = await this.invoke(['read','--ref',ref,'--fields-json','[{"key":"href","read":"attribute","attribute":"href"}]'])
        const href = data.items?.[0]?.values?.href
        if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
          const url = safeUrl(new URL(href,this.current))
          if (url.hostname !== new URL(this.current).hostname) return this.open(lang,url.href,true)
          return this.interact([['click',ref]])
        }
      }
      if (/^(button|link|tab) /.test(label) && controls.test(label.replace(/^\w+ "?/,''))) return this.interact([['click',ref]])
    }
    throw Error('仅支持站内搜索、阅读链接和展开内容')
  }
}
