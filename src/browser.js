import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { lookup as resolveHost } from 'node:dns/promises'
import { BlockList } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanLink, hasAccountInfo } from './search.js'
import { pageParameters, validatePage } from './parameters.js'
import { readyBrowser } from './daemon.js'

export { readyBrowser }

const run = promisify(execFile)
const searchBox = /\bsearchbox\b|(?:textbox|combobox).*?(?:search|搜|查找|検索|검색|찾기|such|recherch|chercher|buscar|b[uú]squeda|поиск|искать|найти)/iu
const unsafeAction = /iniciar sesión|cerrar sesión|registrar|contraseña|suscri[bp]|seguir|comprar|pagar|publicar|enviar mensaje|eliminar|denunciar|me gusta|войти|выйти|регистраци|пароль|подписа|отписа|купить|оплатить|опубликовать|(?:отправить|написать) сообщение|удалить|пожаловаться|нравится/iu
const readingControl = /^(?:(?:mostrar|ver|cargar) (?:m[aá]s|todas?|\d+ |respuestas|comentarios)|siguiente|m[aá]s|respuestas|comentarios|buscar|показать (?:ещ[её]|все|ответ|комментар|\d+)|загрузить ещ[её]|развернуть|следующая|далее|ответы|комментарии|поиск|искать|найти)(?!\p{L})/iu
const dangerous = /(?:password|passwort|passcode|log[ -]?(?:out|in)|sign[ -]?(?:out|in|up)|register|subscribe|follow|unfollow|purchase|delete|checkout|report this|new discussion|unsubscribe|send message|点赞|关注|收藏|支付|购买|登录|注销|发布|举报|发帖|私信|删除|フォロー|신고|구독|anmelden|abmelden|connexion|déconnexion)/i
const controls = /(?:show|load|see|view) (?:\d+ )?(?:more|all|repl|comments)|^(?:more|next|replies|comments|newest|latest|recent|relevance|sort by|search|play|transcript|subtitles|captions|weiter|mehr|suivant|plus|suche|検索|검색|次へ|다음|下一页|更多|最新|搜索)\b|展开|查看更多|更多回复|显示回复|コメント|もっと見る|더보기|답글|afficher (?:les|plus)|mehr anzeigen/i
const challenge = /captcha|verify (?:that )?you are (?:a )?human|verify you.re human|security check|just a moment\.\.\.|人机验证|安全验证|请完成验证|滑块验证|確認のため|ロボットでは|자동입력 방지|sicherheitsüberprüfung|vérification de sécurité/i
const risk = /too many requests|account (?:suspended|locked|restricted)|unusual traffic|access denied|请求过于频繁|访问频繁|账号异常|账号已被限制|操作频繁|访问受限|zugriff verweigert|accès refusé|アクセス制限|접근 제한/i
const login = /\/(?:login|signin|sign-in|accounts\/login)(?:[/?#]|$)|sign in to (?:continue|see|view)|登录后(?:继续|查看|搜索)|请先登录|ログインしてください|로그인이 필요|bitte anmelden|connectez-vous pour/i
const loadMessage = /(?:页面|网页|内容)加载失败|无法加载此页面|something went wrong while trying to load the full version|(?:page|content) failed to load|failed to load (?:this |the )?page|this site can[’']t be reached|beim laden der vollständigen version|diese seite konnte nicht geladen werden|une erreur est survenue lors du chargement de la version complète|impossible de charger (?:cette|la) page|ページの読み込みに失敗|ページを読み込めません|페이지를 불러오지 못했|페이지를 로드할 수 없|\b(?:404 not found|502 bad gateway|503 service unavailable)\b/i
const localizedLoadError = /no (?:se pudo|se puede|hemos podido) cargar (?:esta |la )?(?:página|contenido)|error al cargar (?:la versión completa|la página)|página no encontrada|не удалось загрузить (?:страницу|сайт|содержимое)|ошибка (?:при )?загрузки страницы|страница не найдена/iu
const placeholder = /^(?:loading|chargement|wird geladen|加载中|読み込み中|로딩 중|something went wrong|page not found|cargando|загрузка|загружается)[.!…\s]*$/iu
function errorText(text) {
  const normalized=text.replace(/\s+/g,' ').trim()
  return loadMessage.test(normalized) || localizedLoadError.test(normalized) || placeholder.test(normalized)
}
const deniedPath = /(?:^|\/)(?:logout|signout|sign-out|delete|remove|edit|share|follow|new|post\/create|subscribe|messages|notifications|settings|admin|checkout|payment|cart|oauth|account|compose|upload|download)(?:[/?#.]|$)|[?&](?:action|do|act)=(?:del|send|follow|buy|logout|like)/i
const privatePath = /(?:^|\/)(?:inbox|mail|dm|direct|chats?|private|billing|password|security|preferences|orders|wallet|redirect|out|go|invite|mensajes|mi-cuenta|ajustes|notificaciones|cerrar-sesion|contraseña|сообщения|настройки|уведомления|выйти|пароль)(?:[/?#.]|$)|[?&](?:redirect(?:_uri)?|url|target|next|return_to|returnurl)=/iu
const privateHosts = /(?:^|\.)(?:mail|webmail|accounts?|intranet|localhost|internal|localdomain|corp|router|local|lan)(?:\.|$)/i
const privateNetworks = new BlockList()
for (const [ip,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['224.0.0.0',3],['::',96],['fc00::',7],['fe80::',10],['ff00::',8]]) privateNetworks.addSubnet(ip,prefix,ip.includes(':')?'ipv6':'ipv4')

async function checkHost(host, lookup) {
  const records = await lookup(host,{all:true})
  if (!records.length || records.some(r=>privateNetworks.check(r.address,r.family===6?'ipv6':'ipv4'))) throw Error('不允许访问本机或内网地址')
}

export function bridge(config = {},subprocess) {
  const binary = config.browserPath || join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'bsk.exe' : 'bsk')
  if (!isAbsolute(binary)) throw Error('Browser Skill 路径必须是绝对路径')
  const cli=async (args, signal) => {
    let stdout
    try {
      const result = await run(binary, [...args,'--json'], {
        timeout: args[0] === 'request-help' ? 135000 : ['status','--version'].includes(args[0]) ? 4000 : 40000,
        env:{...process.env,BSK_AUTO_START:'0'},
        maxBuffer: 2 * 1024 * 1024, windowsHide:true, signal, cwd:homedir(), encoding:'utf8'
      })
      stdout = result.stdout
    } catch (err) {
      signal?.throwIfAborted()
      if (err.code === 'ENOENT') throw Object.assign(Error('找不到 Browser Skill 的 bsk，请检查安装目录或配置 browserPath'),{code:'BROWSER_CLI_NOT_FOUND'})
      const message=String(err.stderr)+String(err.stdout)
      if (/incognito access is disabled|allow in incognito|incognito_(?:disabled|not_allowed|required)|incognito (?:is )?not supported/i.test(message)) {
        throw Object.assign(Error('Browser Skill 需要扩展的无痕访问权限。未使用普通窗口，请在扩展详情检查“允许在无痕模式下运行”。'),{code:'INCOGNITO_REQUIRED'})
      }
      if (/automatic daemon startup (?:failed|is disabled)|cannot start an independent Windows daemon/i.test(message)) {
        const missing=args[0]==='status' && /ensure daemon is running: automatic daemon startup is disabled \(BSK_AUTO_START=0\)/i.test(message)
        throw Object.assign(Error('Browser Skill 后台服务不可用，请检查 bsk status'),{code:'BROWSER_DAEMON_UNAVAILABLE',missing})
      }
      if (/no_browser|browser_disconnected/i.test(message)) {
        throw Object.assign(Error('Browser Skill 未连接浏览器，请检查 bsk browsers'),{code:'BROWSER_DISCONNECTED'})
      }
      const code = err.killed && args[0]==='status' ? 'timeout' : /user_aborted|help_disabled|dialog_pending|control_revoked|timed_out|timeout|not_found/i.exec(message)?.[0].toLowerCase()
      throw Object.assign(Error(`Browser Skill ${args[0]}: ${code || 'operation failed'}`),{code})
    }
    if (args[0]==='--version') return /^bsk (\d+\.\d+\.\d+)$/.exec(stdout.trim())?.[1]
    try { return stdout.trim() ? JSON.parse(stdout) : {} }
    catch { throw Error(`Browser Skill ${args[0]}: invalid response`) }
  }
  cli.ready=(id,signal)=>readyBrowser({binary,cli,subprocess},id,signal)
  return cli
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
  if (hasAccountInfo(text)) throw Error('请移除账号信息')
  return text
}

function controlLabel(snap,ref) {
  if (!/^@e\d+$/.test(ref)) throw Error('使用刚刚观察到的 @eN 控件')
  return snap.observation.text.split('\n').map(s=>s.trim()).find(s=>s.startsWith(`${ref} `))?.slice(ref.length+1).split(' [ctx:')[0]
}

function contentLabel(snap,ref) {
  const label=controlLabel(snap,ref)
  if (!label || !/^(?:image|img|figure|video|canvas|heading)\s+\S/i.test(label) || dangerous.test(label) || unsafeAction.test(label) || /profile|account|avatar|userpic|portrait|头像|用户|個人|アイコン|프로필|계정|profil|compte|konto|perfil|cuenta|usuario|профиль|аккаунт|аватар/iu.test(label)) throw Error('截图只支持可核对的内容图片、视频、画布或标题 ref')
  return label
}

const connectionErrors = new Set(['BROWSER_CLI_NOT_FOUND','BROWSER_DAEMON_UNAVAILABLE','BROWSER_DISCONNECTED'])
const noSession = new Set(['INCOGNITO_REQUIRED',...connectionErrors])

function validId(value) {
  return typeof value==='string' && /^[^-\s\p{C}][^\s\p{C}]*$/u.test(value)
}

export class Browser {
  constructor({ledger, idx, locks, cli, signal, attachments, attended = false, browserId, browserMode='incognito', abort, lookup=resolveHost}) {
    if (!['incognito','standard'].includes(browserMode)) throw Error('无效的浏览器模式')
    this.incognito=browserMode==='incognito'
    Object.assign(this,{ledger,idx,locks,cli,signal,attachments,attended,browserId,abort,lookup})
    this.langs = ledger.plan.groups[idx]
    this.parameters = pageParameters(this.langs)
    this.diagnostics = {calls:0,emptyCalls:0,errors:{},paused:false}
    this.failures = new Map()
    this.pendingCitations = new Set()
    this.isolationLost = false
    this.consecutiveEmpty = 0
    this.scope = `cs-${randomUUID()}`
    this.unavailable = new Set()
  }

  isolationError() {
    return this.incognito ? Object.assign(Error('无法确认无痕会话'),{code:'INCOGNITO_REQUIRED'}) :
      Object.assign(Error('无法确认普通专属窗口的会话或实例'),{code:'BROWSER_IDENTITY_MISMATCH'})
  }

  profile() {
    if (this.isolationFailed || this.isolationLost) throw this.isolationError()
    if (this.session) return []
    const selector=this.browserId ?? ''
    if (typeof selector!=='string' || selector.trim()!==selector || /^-|\p{C}/u.test(selector)) throw this.isolationError()
    return [...(this.incognito ? ['--incognito'] : []),...(selector ? ['--browser',selector] : [])]
  }

  async bindSession(info) {
    const instance=info?.browser_instance_id
    if (!validId(info?.session_id) || !validId(instance) || (info.incognito!==undefined && info.incognito!==this.incognito)) throw this.isolationError()
    if (this.browserId && this.browserId!==instance) {
      if (this.diagnostics.browser?.connected) throw this.isolationError()
      const browsers=await this.cli(['browsers'],this.signal)
      if (!Array.isArray(browsers)) throw this.isolationError()
      const matches=browsers.filter(b=>b?.label===this.browserId || b?.instance_id===this.browserId)
      if (matches.length!==1 || matches[0].instance_id!==instance) throw this.isolationError()
    }
    this.session=info.session_id
    this.instance=instance
  }

  async start() {
    this.signal?.throwIfAborted()
    if (this.started) throw Error('请先关闭当前浏览器会话')
    if (this.cli.ready) {
      this.profile()
      try {
        const {id,info}=await this.cli.ready(this.browserId,this.signal)
        this.diagnostics.browser=info
        this.browserId=id
      } catch (err) {
        this.diagnostics.browser=err.info
        throw err
      }
      this.signal?.throwIfAborted()
    }
    const profile=this.profile()
    this.isolationFailed=true
    let info
    try {
      info=await this.invoke(['session','start','--no-focus',...profile],false)
    } catch (err) {
      this.started=!noSession.has(err.code)
      if (/user_aborted/i.test(err.message)) this.abort?.()
      throw err
    }
    this.started=true
    await this.bindSession(info)
    this.signal?.throwIfAborted()
    this.isolationFailed=false
    this.diagnostics.incognito=this.incognito
  }

  async close() {
    try {
      if (this.started) await this.cli(['close',...this.binding()])
    } finally {
      this.started = false
      this.isolationFailed = false
      for (const [site,owner] of this.locks) if (owner === this.scope) this.locks.delete(site)
      this.session = this.instance = this.current = this.lang = this.snapshot = undefined
    }
  }

  binding() { return this.session ? ['--session',this.session] : ['--scope',this.scope] }

  async invoke(args, context = true) {
    if (this.isolationLost) throw this.isolationError()
    const bind = context && this.snapshot?.context_id ? ['--context',this.snapshot.context_id] : []
    const receipt=await this.cli([...args,...this.binding(),...bind], this.signal)
    if (this.session && ((receipt?.session_id!==undefined && receipt.session_id!==this.session) ||
        (receipt?.browser_instance_id!==undefined && receipt.browser_instance_id!==this.instance) ||
        (receipt?.incognito!==undefined && receipt.incognito!==this.incognito))) throw this.isolationError()
    return receipt
  }

  inspect(snap) {
    if (!validId(snap?.session_id) || (!this.session && snap.incognito!==undefined && snap.incognito!==this.incognito)) throw this.isolationError()
    if (!snap.observation) throw Error('无法确认浏览器会话，请重新观察')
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
    if (risk.test(sample) || /acceso denegado|demasiadas solicitudes|cuenta (?:bloqueada|suspendida)|доступ (?:запрещ[ёе]н|ограничен|закрыт)|слишком много запросов|аккаунт заблокирован/iu.test(sample)) reason = 'restricted'
    if (!reason && hasAccountInfo(sample)) reason = 'account'
    if (!reason && (challenge.test(sample) || /(?:verifica|confirma) que (?:eres humano|no eres un robot)|проверка безопасности|(?:подтвердите|докажите),? что вы не робот|я не робот/iu.test(sample))) reason = 'verification'
    if (!reason && (login.test(`${snap.url}\n${sample}`) || /inicia(?:r)? sesión para (?:continuar|ver|leer)|debes iniciar sesión|(?:войдите|авторизуйтесь),? чтобы|необходимо (?:войти|авторизоваться)|требуется авторизация/iu.test(sample) || /(?:textbox|input) [^\n]*(?:type="password"|one-time-code|登录密码|验证码|contraseña|пароль)/iu.test(text))) reason = 'login'
    const row = this.ledger.rows[this.lang]
    if (!reason && (!text.trim() || (text.length<1500 && (errorText(text) || errorText(snap.title || ''))))) reason='load-error'
    this.reason = reason
    if (reason) {
      this.snapshot={tab_id:snap.tab_id,session_id:snap.session_id}
      const prior=row.issues.length
      this.ledger.issue(this.lang,this.current,reason)
      if (reason==='load-error') {
        if (row.issues.length>prior) this.loading={row,url:this.current,issue:row.issues.at(-1)}
        return {blocked:reason,helpAvailable:false,hint:'No readable post. Use view once to check for content or try another public source. Never cite the error.'}
      }
      this.ledger.pausedSites.set(this.site,reason)
      return { blocked:reason, helpAvailable:this.canHelp(), hint:'Switch to another public source. Never solve challenges.' }
    }
    if (this.loading?.row===row && this.loading.url===this.current) row.issues=row.issues.filter(i=>i!==this.loading.issue)
    this.loading=undefined
    this.ledger.visit(this.lang,this.current)
    return { url:this.current, remaining:this.ledger.plan.limits.steps - row.steps, untrustedPage:text.slice(0,7500), truncated:Boolean(snap.truncated || snap.observation.truncated || text.length>7500) }
  }

  canHelp() {
    return this.attended && this.reason==='verification' && !this.ledger.helpedSites.has(this.site)
  }

  checkSite(site,lang,url) {
    const reason = this.ledger.pausedSites.get(site)
    if (reason) this.ledger.issue(lang,url,reason)
    if (reason || this.unavailable.has(site)) throw Error('该站点已暂停，换用其他来源')
    const owner = this.locks.get(site)
    if (owner && owner !== this.scope) throw Error('Site busy. Choose a different site.')
  }

  async navigate(url,profile) {
    try {
      return await this.invoke(['open',url,'--no-focus','--wait-until','domcontentloaded','--timeout-ms','15000','--full','--max-tokens','2600',...profile],false)
    } catch (err) {
      this.signal?.throwIfAborted()
      if (!this.session || !['timeout','timed_out'].includes(err.code)) throw err
      let fresh
      try { fresh=await this.invoke(['sync','--full','--max-tokens','2600'],false) }
      catch (syncError) {
        this.signal?.throwIfAborted()
        if (syncError.code || /user_aborted/i.test(syncError.message)) throw syncError
        throw err
      }
      if (fresh?.session_id!==this.session || fresh.url!==url || typeof fresh.observation?.text!=='string' || !fresh.observation.text.trim()) throw err
      this.diagnostics.recoveredTimeouts=(this.diagnostics.recoveredTimeouts ?? 0)+1
      return fresh
    }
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
    const profile = this.profile()
    this.locks.set(site,this.scope)
    const previous = this.site
    this.site = site
    this.lang = lang
    this.current = u.href
    this.ledger.rows[lang].current = undefined
    this.snapshot = this.reason = this.loading = undefined
    this.started = true
    let snap
    try {
      snap = await this.navigate(u.href,profile)
      if (!this.session && (this.browserId || snap?.browser_instance_id!==undefined)) await this.bindSession(snap)
      this.signal?.throwIfAborted()
      return this.inspect(snap)
    } catch (err) {
      if (!snap && !this.session && noSession.has(err.code)) this.started=false
      this.ledger.issue(lang,u.href,err.code==='INCOGNITO_REQUIRED'?'incognito-required':/timeout|timed_out/i.test(err.message)?'timeout':'unavailable')
      this.reason = 'unavailable'
      this.unavailable.add(site)
      this.locks.delete(site)
      throw err
    } finally {
      if (previous && previous !== site && this.locks.get(previous)===this.scope) this.locks.delete(previous)
    }
  }

  async observe(find,full=false) {
    const args = ['sync','--full','--max-tokens',full?'0':'2600']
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
      if (['INCOGNITO_REQUIRED','BROWSER_IDENTITY_MISMATCH'].includes(err.code) || String(err.message).includes('user_aborted')) throw err
      return { warning:'Action uncertain. Inspected state, never replay blindly.', ...await this.observe() }
    }
    return this.observe()
  }

  async act(a,stepSignal) {
    if (this.isolationLost) throw this.isolationError()
    if (this.running) throw Error('A browser step is already running')
    const ownerSignal=this.signal
    if (stepSignal) this.signal=ownerSignal ? AbortSignal.any([ownerSignal,stepSignal]) : stepSignal
    this.running = true
    const lang=this.langs.includes(a?.lang) ? a.lang : undefined
    let validated=false
    try {
      this.signal?.throwIfAborted()
      this.validate(a)
      validated=true
      const result=await this.perform(a)
      if (a.action!=='exchange') {
        if (a.action==='cite') this.pendingCitations.delete(lang)
        if (!this.pendingCitations.has(lang)) this.failures.delete(lang)
        if (this.langs.every(l=>this.ledger.rows[l].pages.size)) this.failures.delete(undefined)
      }
      return result
    } catch (err) {
      if (['INCOGNITO_REQUIRED','BROWSER_IDENTITY_MISMATCH'].includes(err.code)) {
        this.isolationLost=true
        this.snapshot=this.current=this.lang=this.reason=undefined
        for (const assigned of this.langs) this.ledger.rows[assigned].current=undefined
        this.failures.set(lang,'BROWSER_ISOLATION_LOST')
        const errors=this.diagnostics.errors
        errors.BROWSER_ISOLATION_LOST=(errors.BROWSER_ISOLATION_LOST ?? 0)+1
        this.onIsolationLost?.()
      } else if (!this.diagnostics.paused && !this.signal?.aborted) {
        const code=!validated || connectionErrors.has(err.code) ? err.code : (a.action==='cite'?'CITE_FAILED':'PAGE_ACTION_FAILED')
        const errors=this.diagnostics.errors
        errors[code]=(errors[code] ?? 0)+1
        const keepConnection=code==='PAGE_ACTION_FAILED' && connectionErrors.has(this.failures.get(lang))
        if (!keepConnection && (!this.pendingCitations.has(lang) || code==='CITE_FAILED')) this.failures.set(lang,code)
        if (lang && a.action==='cite') this.pendingCitations.add(lang)
      }
      if (/user_aborted/.test(err.message)) this.abort?.()
      throw err
    } finally { this.running = false;this.signal=ownerSignal }
  }

  validate(a) {
    const stats=this.diagnostics
    if (stats.paused) throw Error('GROUP_PAUSED 本组已暂停，请停止调用')
    stats.calls++
    if (stats.calls===1) {
      stats.firstFields=Object.keys(this.parameters.properties).filter(k=>Object.hasOwn(a ?? {},k))
      stats.firstEmpty=false
    }
    try {
      validatePage(a,this.parameters)
      this.consecutiveEmpty=0
    } catch (error) {
      const code=error.code
      if (code!=='EMPTY_ARGUMENTS') this.consecutiveEmpty=0
      else {
        if (stats.calls===1) stats.firstEmpty=true
        stats.emptyCalls++
        if (++this.consecutiveEmpty===2) {
          stats.errors.EMPTY_ARGUMENTS=stats.emptyCalls
          stats.paused=true
          this.onPause?.()
          throw Error('GROUP_PAUSED 连续两次空参数，缺少 action 和 lang，本组已暂停')
        }
      }
      throw error
    }
  }

  async perform(a) {
    const { action, lang, ref, text } = a
    const row = this.ledger.rows[lang]
    const limits = this.ledger.plan.limits
    if (action === 'exchange') {
      if (this.exchanged || this.ledger.plan.depth!=='deep') throw Error('仅限深度检索交换一次线索')
      this.exchanged=true
      const untrustedTerms=await this.ledger.exchange(this.idx,this.signal)
      this.diagnostics.returnedTerms=untrustedTerms.length
      return {untrustedTerms}
    }
    if (action === 'cite') {
      if (this.lang !== lang || !this.snapshot || this.reason) throw Error('只能引用当前已打开的原始页面')
      if (a.url && safeUrl(a.url).href!==row.current) throw Error('引用网址必须与当前页面相同')
      if (a.originalUrl) safeUrl(a.originalUrl)
      const normalize=s=>s.trim().replace(/\s+/g,' ')
      const visible=this.snapshot.observation.text?.slice(0,7500)
      if (!visible?.trim()) throw Error('当前页面未读到原文')
      if (errorText(a.quote ?? '') || errorText(a.note)) throw Error('加载错误提示不能作为原文证据，请引用帖子或回复正文')
      if (a.quote!==undefined && (!a.quote.trim() || a.quote.length>240 || !normalize(visible).includes(normalize(a.quote)))) throw Error('摘录必须是当前可见原文中的短句，最多 240 字符')
      this.ledger.record(lang,a)
      return { recorded:row.current }
    }
    if (row.steps >= limits.steps) throw Error('Language step budget exhausted')
    row.steps++
    if (action === 'open') return this.open(lang,a.url)
    if (this.lang !== lang || !this.snapshot) throw Error('请先打开这个语言的来源')
    if (action === 'help' && this.canHelp()) {
      this.ledger.helpedSites.add(this.site)
      const result = await this.invoke(['request-help','--tab-id',String(this.snapshot.tab_id),'--timeout','2m','--prompt',`请在 ${this.site} 亲自完成访客验证并交还控制，保持未登录。`],false)
      if (!['continued','completed'].includes(result.status ?? result.outcome)) throw Error('未确认验证完成，请切换来源')
      const fresh=await this.observe()
      if (!fresh.blocked) this.ledger.pausedSites.delete(this.site)
      return fresh
    }
    if (this.reason==='load-error' && action==='view') return this.observe()
    if (this.reason) throw Error('页面不可用，已停止该站点的操作')
    if (action === 'view') return this.observe(text)
    if (action === 'back') return this.interact([['back']])
    if (action === 'scroll') return this.interact([['wheel', `--delta-y=${a.up ? -560 : 560}`, '--observation',this.snapshot.observation_id]])
    if (action === 'screenshot') {
      if (!this.attachments || row.screenshots >= limits.screenshots) throw Error('Screenshot budget unavailable')
      const tab=this.snapshot.tab_id
      const target=contentLabel(this.snapshot,ref)
      const before=await this.observe(undefined,true)
      if (before.blocked) return before
      if (this.snapshot.truncated || this.snapshot.observation.truncated) return {blocked:'incomplete-snapshot'}
      if (this.ledger.helpedSites.has(this.site) || ['google.com','bing.com','duckduckgo.com'].includes(this.site)) return {blocked:'privacy'}
      if (!tab || tab!==this.snapshot.tab_id) throw Error('标签页发生变化，请重新观察')
      if (contentLabel(this.snapshot,ref)!==target) throw Error('截图目标发生变化，请重新观察')
      row.screenshots++
      const dir = await mkdtemp(join(tmpdir(),'community-view-'))
      const path = join(dir,'view.png')
      try {
        await this.invoke(['screenshot','--out',path,'--tab-id',String(tab),'--ref',ref],false)
        const after=await this.observe(undefined,true)
        if (after.blocked) return after
        if (this.snapshot.truncated || this.snapshot.observation.truncated) return {blocked:'incomplete-snapshot'}
        if (tab!==this.snapshot.tab_id || before.url!==after.url || contentLabel(this.snapshot,ref)!==target) throw Error('页面发生变化，已丢弃截图')
        if ((await stat(path)).size > 8*1024*1024) throw Error('截图过大')
        const image = await this.attachments.saveImage({data:await readFile(path),mediaType:'image/png'})
        return { url:this.current, image }
      } finally { await rm(dir,{recursive:true,force:true}) }
    }
    const label = controlLabel(this.snapshot,ref)
    if (!label || dangerous.test(label) || unsafeAction.test(label)) throw Error('控件不可见或不属于只读操作')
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
      const title=label.replace(/^\w+ "?/,'')
      if (/^(button|link|tab) /.test(label) && (controls.test(title) || readingControl.test(title))) return this.interact([['click',ref]])
    }
    throw Error('仅支持站内搜索、阅读链接和展开内容')
  }
}
