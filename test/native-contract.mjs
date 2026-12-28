import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { apply } from '../index.js'
import { Browser } from '../src/browser.js'

const { DSH_INSTALL_DIR, DSH_NODE_EXECUTABLE }=process.env
assert.ok(DSH_INSTALL_DIR,'请在 DSH 终端运行 node test/native-contract.mjs，或设置 DSH_INSTALL_DIR 指向 DSH CLI 目录')
if (DSH_INSTALL_DIR.includes('app.asar') && !process.versions.electron) {
  assert.ok(DSH_NODE_EXECUTABLE,'Desktop 需要 DSH_NODE_EXECUTABLE 指向 Electron')
  const child=spawnSync(DSH_NODE_EXECUTABLE,[import.meta.filename],{
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit'
  })
  if(child.error) throw child.error
  process.exit(child.status ?? 1)
}

const host=createRequire(join(DSH_INSTALL_DIR,'package.json'))
const {NativeToolRegistry,ToolStep}=host('@deepseek-ai/dsh-tools/pipeline')
const {projectToolSchema,assertObjectJsonSchema,validateJsonSchemaValue}=host('@deepseek-ai/dsh-tools')
const languages=['zh','en','de','fr','ja','ko','es','ru']
const tools=new NativeToolRegistry()
const route={provider:'fixture',model:'offline'}
const root={id:'root'}
const pages=[]
let created

function project(registry,agent,name,fields) {
  const declaration=ToolStep.capture(registry,agent).declarations.find(d=>d.name===name)
  assert.ok(declaration,name)
  const schema=projectToolSchema(declaration,true).parameters
  assertObjectJsonSchema(schema)
  assert.equal(schema.additionalProperties,false)
  assert.deepEqual(Object.keys(schema.properties).sort(),fields.sort())
  return schema
}

tools.guard=()=>()=>{}
Browser.prototype.start=async function(){this.cli=()=>assert.fail('offline only')}
const ctx={
  tools, effect:fn=>fn(), on(event,fn){if(event==='agent/created') created=fn}, get(key){return this[key]},
  subagentModelSelection:{allowedRoutes:()=>[route]},
  userQuestions:{ask:async({questions})=>{
    assert.deepEqual(questions.map(q=>q.id),['confirm'])
    assert.match(questions[0].question,/普通专属窗口.*登录状态.*Cookie.*浏览记录/)
    return {answers:[{id:'confirm',selected:['确认分派']}]}
  }},
  llm:{resolveModelInfo:async()=>({}),resolveCallConfig:async spec=>spec},
  subagents:{
    rootOf:()=>root,capacityOf:()=>({running:0,limit:8}),resolveMaxDepth:()=>1,
    getProvider:()=>({continuable:true,capabilities:{agentOptions:true}}),
    async startActivation({childId,agentOptions}) {
      const registry=new NativeToolRegistry()
      registry.restrict=()=>()=>{}
      const agent={id:childId,model:{current:()=>agentOptions},ctx:{effect:ctx.effect,tools:registry}}
      await created({agent})
      pages.push(project(registry,agent,'community_page',[
        'action','lang','url','ref','text','up','note','stance','quote','date','relation','originalUrl','location','lead'
      ]))
      return {childId,result:Promise.resolve({stopReason:'completed'}),dispose:async()=>{}}
    }
  }
}
apply(ctx,{...route,autoUpdate:false,workers:8,effort:'default',dispatch:'auto'})
const search=project(tools,root,'community_search',[
  'action','retryId','searchId','query','languages','sites','sitesByLanguage','selection','timeline','depth','mode','attended','browserMode'
])
assert.deepEqual(search.properties.languages.items.enum,languages)
assert.deepEqual(search.properties.selection.properties.workers.enum,[1,2,3,4,5,6,7,8])
assert.deepEqual(validateJsonSchemaValue(search,{action:'continue',searchId:'id',languages:['es','ru']},''),[])
assert.deepEqual(validateJsonSchemaValue(search,{action:'doctor'},''),[])
assert.deepEqual(validateJsonSchemaValue(search,{action:'doctor',browserMode:'standard'},''),[])
assert.deepEqual(search.properties.browserMode.enum,['standard'])
assert.ok(validateJsonSchemaValue(search,{action:'doctor',browserMode:'incognito'},'').length)
assert.match(search.properties.languages.description,/\["zh"/)
assert.deepEqual(search.properties.selection.required,['provider','model','reasoning_effort','workers'])
assert.deepEqual(Object.keys(search.properties.timeline.properties.tasks.properties),languages)
const input={query:'offline',languages}
assert.deepEqual(validateJsonSchemaValue(search,input,''),[])
const result=JSON.parse(await tools.get('community_search',root).execute(input,{agent:root,signal:AbortSignal.timeout(10000)}))
assert.equal(result.browserMode,'standard')
assert.equal(pages.length,8,JSON.stringify(result.workers))
assert.deepEqual(pages.flatMap(p=>p.properties.lang.enum).sort(),[...languages].sort())
for(const schema of pages) {
  assert.deepEqual(schema.required,['action','lang'])
  const [lang]=schema.properties.lang.enum
  const args={action:'open',lang,url:'https://example.com/'}
  assert.deepEqual(validateJsonSchemaValue(schema,args,''),[])
  assert.equal(validateJsonSchemaValue(schema,{},'').length,2)
  assert.ok(validateJsonSchemaValue(schema,{...args,lang:' '},'').length)
  assert.ok(validateJsonSchemaValue(schema,{...args,lang:lang==='zh'?'en':'zh'},'').length)
}
console.log('DSH native contract OK: community_search 13 fields, community_page 14 fields × 8 languages')
