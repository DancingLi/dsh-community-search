import assert from 'node:assert/strict'
import test from 'node:test'
import { pageParameters, searchParameters, validatePage, validateSearch } from '../src/parameters.js'
import { plan } from '../src/search.js'

const languages=['zh','en','de','fr','ja','ko','es','ru']
const page=pageParameters(['de','ko'])
const check=args=>validatePage(args,page)
const selection={provider:'fixture',model:'offline',reasoning_effort:'default',workers:1}
const query='workers=6 timeline={"tree":"x"} 不解析为设置'

function rejects(call,code,pattern) {
  assert.throws(call,error=>{
    assert.equal(error.code,code)
    assert.doesNotMatch(error.message,/secret|example\.org|xyzzy/)
    assert.match(error.message,pattern)
    return true
  })
}

test('浏览器参数只兼容普通专属窗口，省略即可，旧值在调用前被拒绝',()=>{
  const field=searchParameters.properties.browserMode
  assert.deepEqual(field.enum,['standard'])
  assert.equal(field.default,'standard')
  assert.doesNotMatch(JSON.stringify(searchParameters),/incognito|无痕/i)
  for (const args of [{query},{action:'plan',query},{action:'doctor'}]) {
    validateSearch(args)
    validateSearch({...args,browserMode:'standard'})
    rejects(()=>validateSearch({...args,browserMode:'incognito'}),'INVALID_FIELD',/browserMode.*standard/)
  }
})

test('空参错误提供可执行的首调示例，页面只列本组语言',()=>{
  rejects(()=>validateSearch({}),'MISSING_FIELD',/query.*\{"action":"plan","query":"[^"]+"\}/)
  const example=/action.*lang.*de.*ko.*\{"action":"open","lang":"de","url":"https:\/\/[^"]+"\}/
  rejects(()=>check({}),'EMPTY_ARGUMENTS',example)
  rejects(()=>check({lang:'de'}),'MISSING_FIELD',example)
  rejects(()=>check(null),'INVALID_FIELD',example)
  rejects(()=>check({action:'open',lang:'ko'}),'MISSING_FIELD',/url.*https/i)
})

test('缺失、空白、拼错与组外语种的诊断指向可用语言',()=>{
  for (const lang of [undefined,'',' \n\t']) {
    rejects(()=>check({action:'view',lang}),'MISSING_FIELD',/lang.*de.*ko/)
  }
  for (const lang of ['DE','xyzzy',' de ',null,3]) {
    rejects(()=>check({action:'view',lang}),'INVALID_FIELD',/lang.*de.*ko/)
  }
  for (const lang of languages) {
    if (['de','ko'].includes(lang)) check({action:'view',lang})
    else rejects(()=>check({action:'view',lang}),'UNASSIGNED_LANGUAGE',/lang.*de.*ko/)
  }
})

test('首调拼错字段时给出受支持的字段名、枚举和动作所需参数',()=>{
  rejects(()=>check({language:'secret',op:'open'}),'UNKNOWN_FIELD',/language.*lang.*de.*ko/)
  rejects(()=>check({lang:'de',op:'open'}),'UNKNOWN_FIELD',/op 改为 action/)
  rejects(()=>check({lang:'de',action:'open',uri:'secret'}),'UNKNOWN_FIELD',/uri 改为 url/)
  rejects(()=>check({action:'xyzzy',lang:'de'}),'INVALID_FIELD',/action.*open.*cite/)
  rejects(()=>check({action:'search',lang:'de'}),'MISSING_FIELD',/ref.*text.*@eN/)
  rejects(()=>validateSearch({query,lang:'xyzzy'}),'UNKNOWN_FIELD',/lang.*languages.*\["zh"/)
  rejects(()=>validateSearch({query,languages:'de'}),'INVALID_FIELD',/languages.*\["zh"/)
  rejects(()=>validateSearch({query,languages:[]}),'INVALID_FIELD',/languages.*zh.*ko/)
})

test('主工具按 plan 的查询边界检查，问题原文只作数据',()=>{
  for(const action of [undefined,'plan','search']) {
    const args=action ? {action} : {}
    rejects(()=>validateSearch({...args,query:' \t '}),'MISSING_FIELD',/query/)
    rejects(()=>validateSearch({...args,query:'x'.repeat(1001)}),'INVALID_FIELD',/query.*1000/)
    validateSearch({...args,query:'字'.repeat(1000)})
  }
  const args={query}
  validateSearch(args)
  assert.deepEqual(args,{query})
  assert.equal(plan(args).query,query)
  assert.match(searchParameters.properties.languages.description,/\["zh"/)
  rejects(()=>validateSearch({query,sites:Array(13).fill('example.org')}),'INVALID_FIELD',/sites.*12/)
  rejects(()=>validateSearch({query,sitesByLanguage:{en:Array(13).fill('example.org')}}),'INVALID_FIELD',/sitesByLanguage.en.*12/)
  for(const action of ['status','sources','configure','configure_updates','check_update']) validateSearch({action})
  validateSearch({action:'retry',retryId:'id'})
})

test('继续检索只能带编号与可选语言，不能与补查或新搜索混用',()=>{
  validateSearch({action:'continue',searchId:'id'})
  validateSearch({action:'continue',searchId:'id',languages:['es','ru']})
  for(const extra of [{query},{retryId:'id'},{selection},{sites:[]},{attended:false},{browserMode:'standard'},{languages:[]}]) assert.throws(()=>validateSearch({action:'continue',searchId:'id',...extra}))
  for(const args of [{action:'continue'},{action:'continue',searchId:' '},{action:'retry',retryId:'id',searchId:'x'},{action:'plan',query,searchId:'id'},{query,searchId:'id'}])assert.throws(()=>validateSearch(args))
})

test('嵌套字段错误准确定位结构路径，不回显未知键或值',()=>{
  const timeline={tree:'tree-1',tasks:{de:'task-1',ko:'task-2'}}
  const input={query,languages:['de','ko'],timeline,selection}
  validateSearch(input)
  for(const [args,code,path] of [
    [{timeline:{}},'MISSING_FIELD',/timeline\.tree.*timeline\.tasks/],
    [{timeline:{...timeline,tree:'secret\nxyzzy'}},'INVALID_FIELD',/timeline\.tree/],
    [{timeline:{...timeline,tasks:{de:'task'}}},'MISSING_FIELD',/timeline\.tasks\.ko/],
    [{timeline:{...timeline,tasks:{de:'secret\nxyzzy',ko:'a'}}},'INVALID_FIELD',/timeline\.tasks\.de/],
    [{timeline:{...timeline,tasks:{...timeline.tasks,language:'secret'}}},'UNKNOWN_FIELD',/timeline\.tasks.*zh.*ko/],
    [{selection:{...selection,workers:0}},'INVALID_FIELD',/selection\.workers.*1.*8/],
    [{selection:{...selection,model:' '}},'MISSING_FIELD',/selection\.model/],
    [{selection:{...selection,model:3}},'INVALID_FIELD',/selection\.model/],
    [{selection:{...selection,'secret@example.org':'xyzzy'}},'UNKNOWN_FIELD',/selection.*provider.*model/],
    [{selection:{...selection,reasoningEffort:'secret'}},'UNKNOWN_FIELD',/selection\.reasoning_effort/]
  ]) rejects(()=>validateSearch({...input,...args}),code,path)
})

test('未指定语言的 Timeline 需要八语任务，任务边界和结构可独立修正',()=>{
  const tasks=Object.fromEntries(languages.map(lang=>[lang,'x'.repeat(80)]))
  const timeline={tree:'tree-1',tasks}
  validateSearch({query,timeline})
  rejects(()=>validateSearch({query,timeline:{...timeline,tasks:{zh:'task'}}}),'MISSING_FIELD',/timeline\.tasks\.en.*timeline\.tasks\.ko.*timeline\.tasks\.es.*timeline\.tasks\.ru/)
  rejects(()=>validateSearch({query,timeline:{...timeline,tasks:{...tasks,ko:'x'.repeat(81)}}}),'INVALID_FIELD',/timeline\.tasks\.ko.*80/)
  rejects(()=>validateSearch({query,timeline:{...timeline,tasks:[]}}),'INVALID_FIELD',/timeline\.tasks.*object/)
  rejects(()=>validateSearch({query,selection:{}}),'MISSING_FIELD',/selection\.provider.*selection\.workers/)
})

test('八语页面工具保留必填语言和动作，拒绝常见别名的静默转换',()=>{
  for (const lang of languages) {
    const schema=pageParameters([lang])
    assert.deepEqual(schema.required,['action','lang'])
    assert.deepEqual(schema.properties.lang.enum,[lang])
    assert.throws(()=>validatePage({},schema),error=>{
      const example=JSON.parse(error.message.slice(error.message.indexOf('{')))
      assert.equal(example.lang,lang)
      assert.equal(example.action,'open')
      assert.match(example.url,/^https:\/\//)
      validatePage(example,schema)
      return error.code==='EMPTY_ARGUMENTS'
    })
    rejects(()=>validatePage({action:'open',lang,uri:'secret'},schema),'UNKNOWN_FIELD',/url/)
  }
})
