import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, symlink, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { chromium } from 'playwright-core'
import { inspectPdf } from '../server/read.js'

test('only reads workspace PDFs, with a consistent revision', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pdf-test-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  const root = join(dir,'project')
  await mkdir(root)
  const path = 'doc.pdf'
  const doc = Buffer.concat([Buffer.from('%PDF-'),Buffer.alloc(198000)])
  await writeFile(join(root,path),doc)
  await writeFile(join(dir,path),doc)
  await symlink(join(dir,path),join(root,'link.pdf'))
  await writeFile(join(root,'fake.pdf'),'wrong')
  await writeFile(join(root,'wrong.txt'),doc)
  for (const name of ['../doc.pdf','link.pdf','wrong.txt','fake.pdf'])
    await assert.rejects(inspectPdf(root,{path:name}))
  const first = await inspectPdf(root,{path})
  assert.equal(first.size,doc.length)
  await writeFile(join(root,path),Buffer.concat([doc,Buffer.from('x')]))
  assert.notEqual((await inspectPdf(root,{path})).revision,first.revision)
})

async function load(name, modules = {}) {
  const module = {}
  vm.runInNewContext(await readFile(`gui/${name}.js`,'utf8'), {
    module,require:key=>modules[key],task:{defer:queueMicrotask,delay:(_,fn)=>{
      const timer=setTimeout(fn,12000).unref()
      return {cancel:()=>clearTimeout(timer)}
    },wait:s=>new Promise(resolve=>setTimeout(resolve,Math.min(20,s*1000)))}
  })
  return module.exports
}

test('renders two pages offline, changes scale and quotes the selection into the originating tab', t => exercise(t))
test('local PDFs open without cache I/O or revision RPCs',t=>exercise(t,{local:true}))
test('restores page two without browser animation frames',t=>exercise(t,{paused:true}))
test('yields to the built-in viewer on startup failure',t=>exercise(t,{failed:true}))
test('lays out page two while the host is still assigning the viewport height',t=>exercise(t,{collapsed:true}))
test('local bridge encoding preserves partial blocks',async ()=>{
  const encode=await load('encode')
  const data=Uint8Array.from({length:4096},(_,i)=>i%256)
  for (const end of [2,3,4,4094,4095,4096])
    assert.equal(encode(data,1,end),Buffer.from(data.slice(1,end)).toString('base64'))
})
test('reopens from cache at the last page and detects stale documents', {skip:!process.env.TEST_PDF}, t => exercise(t,{large:process.env.TEST_PDF}))

test('cache limits, LRU, missing files and quota errors',async ()=>{
  const files = new Map()
  let entries=[]
  const c=(await load('cache'))({
    WriteDataFileAsync:async (file,data)=>{files.set(file,data);return {ok:true}},
    ReadDataBytesAsync:async file=>files.get(file),
    DeleteDataFileAsync:async file=>files.delete(file)
  },{Value:()=>({Get:()=>entries,Set:v=>{entries=v}})})
  const bytes={length:24*1024*1024}
  await Promise.all(['a','b'].map(key=>c.save(key,'one',bytes)))
  assert.ok(await c.read('a'))
  await c.save('c','two',bytes)
  assert.equal(await c.read('b'),undefined)
  assert.equal(files.size,2)
  files.clear()
  assert.equal(await c.read('a'),undefined)
  await c.clear()
  assert.equal(entries.length,0)
  assert.equal(await c.save('huge','one',{length:65*1024*1024}),false)
})

async function exercise(t,{large,local,paused,failed,collapsed}={}) {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.on('worker',()=>assert.fail('PDFium must run without a browser worker'))
  page.setDefaultTimeout(5500)
  await page.setContent('<p style="break-after:page">First page</p><p>Second page</p>')
  const bytes = large ? new Uint8Array(await readFile(large)) : new Uint8Array(await page.pdf())
  const files = new Map(), saved = {}
  if (paused || collapsed) saved.positions=[{key:JSON.stringify(['remote','/papers','paper.pdf']),page:2,fraction:0}]
  let reads=0,checks=0,cacheIO=0,revision='one'
  async function bundle(entry) {
    const modules = {}
    for (const [,name] of (await readFile(`gui/${entry}.js`,'utf8')).matchAll(/require\("(.+?)"\)/g))
      modules[name]=await load(name.slice(2))
    return load(entry,modules)
  }
  const html = await bundle('assets')
  const wasm = await bundle('pdfium-index')
  const ui = new Proxy({}, {get: (_,kind) => (props,children) => ({kind,props,children})})
  const setup = await load('init',{
    '@opencode/plugin':{defineWindow:f=>f},'@opencode/ui':ui,'./assets':html,'./cache':await load('cache'),'./encode':await load('encode'),'./pdfium-index':wasm
  })
  let viewer, message, quote, active = true
  let dark=true, changeTheme
  const tab = {id:'tab1',server:local?'local':'remote',sessionId:'s',directory:'/papers'}
  const notices=[]
  const services = {
    Theme:{
      Changed:{Connect:f=>{changeTheme=f}},IsDark:()=>dark,Font:()=> 'Inter',
      Resolve:name=>({
        'bg-base':dark?'#161616ff':'#fafafaff','bg-strong':dark?'#242424ff':'#efefefff',
        accent:'#435effff','surface-selected':dark?'#444444ff':'#ddddddff',
        'surface-hover':'#383838ff','icon-strong':dark?'#eeeeeeff':'#222222ff','border-focus':'#435effff',
        'text-chrome':dark?'#f0f0f0ff':'#111111ff'
      })[name]??'#777777ff'
    },
    Toast:{Info:text=>notices.push(text)},
    Store:{Value:(k,d)=>({Get:()=>saved[k]??d,Set:value=>{saved[k]=value}})},
    App:{
      WriteDataFileAsync:async (f,b)=>{cacheIO++;if(!large)throw Error('quota'); files.set(f,b);return {ok:true}},
      ReadDataBytesAsync:async f=>{cacheIO++;return files.get(f)},
      DeleteDataFileAsync:async f=>files.delete(f)
    },
    Workspace:{Relative:(path,d)=>path.slice(d.length+1),ReadBytesAsync:async path=>{
      assert.equal(path,'paper.pdf')
      reads++
      return bytes
    }},
    Tabs:{Changed:{Connect(){}},List:()=>[{...tab,active}]},
    Composer:{Active:()=>true,Quotable:()=>true,AttachQuote:q=>{quote=q}},
    Server:{RpcAsync:async (id,method,input,opts)=>{
      checks++
      assert.equal(opts.server,'remote')
      assert.equal(opts.directory,tab.directory)
      assert.equal(input.path,'paper.pdf')
      assert.equal(method,'inspect')
      return {ok:true,json:{output:{size:bytes.length,revision}}}
    }},
    Embeds:{
      Available:()=>true, CreateAsync:async ({html})=>{
        if (failed) throw Error('embed unavailable')
        if (collapsed) {
          await page.evaluate(doc=>{
            const f=document.createElement('iframe')
            f.style.cssText='height:0;width:640px;border:0'
            document.body.appendChild(f)
            f.contentWindow.opencode=window.opencode
            f.contentDocument.open()
            f.contentDocument.write(doc)
            f.contentDocument.close()
          },html)
          return 'embed1'
        }
        if (paused) await page.evaluate(()=>{let id=0;window.requestAnimationFrame=()=>++id})
        await page.evaluate(doc=>{document.open();document.write(doc);document.close()},html)
        if (local) {
          const box=await page.locator('#loading-track').boundingBox()
          const size=page.viewportSize()
          assert.equal(box.x+box.width/2,size.width/2)
          assert.ok(Math.abs(box.y-size.height/2)<24)
        }
        return 'embed1'
      },Close(){},
      Message:{Connect:f=>{message=f}},Changed:{Connect(){}},
      State:()=>({status:"ready"}),
      PostMessage:(_,m)=>{
        void page.evaluate(detail=>(frames[0]??window).dispatchEvent(new CustomEvent('opencode:message',{detail})),m)
        return true
      }
    }
  }
  const commands={}
  const init=()=>{
    viewer=undefined
    setup({GetService:k=>services[k],AddCommand:c=>{commands[c.id]=c.run},
      AddFileViewer:v=>{
        assert.equal(viewer,undefined)
        viewer=v
        return {Withdraw:()=>{viewer=undefined},Refresh(){}}
      }})
    assert.ok(viewer,'EmbedPDF should register without a command')
    assert.deepEqual([...viewer.extensions],['pdf'])
  }
  init()
  const render = () => viewer.render({Memo:(_,v,f)=>f()},{...tab,path:'/papers/paper.pdf'})
  const notice = () => notices.at(-1)
  await page.context().setOffline(true)
  await page.goto('about:blank')
  page.on('pageerror',e=>console.error(e.message.slice(0,180)))
  page.on('console',m=>{ if (m.type()==='error') console.error(m.text().slice(0,180)) })
  let prepared=false
  await page.exposeFunction('wake',m=>{
    if (m.type==='phase' && m.name==='prepared') prepared=true
    if (m.type==='error') console.error(m.reason)
    message('embed1',m)
  })
  async function waitUntil(predicate) {
    for(let i=0;i<180;i++) {
      if (await predicate()) return
      await page.waitForTimeout(50)
    }
    assert.fail('viewer timeout: '+saved.lastLoad)
  }
  const control=name=>page.locator(`button[aria-label="${name}"]:visible`).first()
  await page.evaluate(()=>{window.opencode={postMessage:window.wake}})
  render()
  if (failed) {
    await waitUntil(()=>saved.lastLoad)
    assert.equal(viewer,undefined,'returning null still masks the native PDF surface')
    commands['enable-reader']()
    commands['enable-reader']()
    assert.ok(viewer)
    commands['native-reader']()
    assert.equal(viewer,undefined)
    assert.equal(reads,1)
    return
  }
  if (large) {
    await waitUntil(()=>saved.lastLoad)
    await page.mouse.move(600,420)
    await page.mouse.wheel(0,1800)
    await waitUntil(()=>saved.positions?.[0]?.page===2)
    await waitUntil(()=>files.size===1)
    assert.equal(files.size,1)
    assert.equal(reads,1)
    await page.goto('about:blank')
    revision='two'
    delete saved.lastLoad
    init()
    render()
    // Even with the return channel unavailable the document must paint.
    await page.waitForFunction(()=>pending.has('page'),null,{timeout:5000})
    // The host hasn't received the first paint yet. No loading row may
    // reserve space or cover the page while the bridge catches up.
    assert.equal(await page.locator('#loading').count(),0)
    assert.deepEqual(Array.from(render().children,c=>c.kind),['embed'])
    const before=await page.locator('embedpdf-viewer').boundingBox()
    assert.equal(before.y,0)
    assert.equal(await page.evaluate(()=>pending.get('page').page),2)
    await page.evaluate(()=>{window.opencode={postMessage:window.wake}})
    await waitUntil(()=>saved.lastLoad)
    assert.equal(reads,1)
    assert.match(notice(),/文件已更新/)
    assert.deepEqual(await page.locator('embedpdf-viewer').boundingBox(),before)
    assert.deepEqual(Array.from(render().children,c=>c.kind),['embed'])
    message('embed1',{type:'quote',selection:{page:1,end:1,text:'stale'}})
    assert.equal(quote,undefined)
    assert.ok(JSON.parse(saved.lastLoad).cached)
    return
  }
  if (collapsed) {
    await waitUntil(()=>prepared)
    assert.equal(await page.frames()[1].locator('#loading').count(),1)
    assert.equal(saved.lastLoad,undefined)
    await page.evaluate(()=>document.querySelector('iframe').style.height='600px')
  }
  await waitUntil(()=>saved.lastLoad)
  assert.equal(JSON.parse(saved.lastLoad).outcome,'已显示')
  assert.equal(await page.locator('#loading').count(),0)
  assert.ok(JSON.parse(saved.lastLoad).wasmMs>=0)
  assert.ok(JSON.parse(saved.lastLoad).stageMs>=0)
  if (collapsed) {
    assert.equal(JSON.parse(saved.lastLoad).height,600)
    await page.waitForFunction(()=>{
      const stage=frames[0].document.querySelector('embedpdf-viewer').viewer.get('stage')
      return stage.getCurrentPageIndex()===1 && stage.getViewportSize().height>400
    })
    return
  }
  if (paused) {
    assert.ok(JSON.parse(saved.lastLoad).fallbackFrames>0)
    assert.equal(await page.evaluate(()=>document.querySelector('embedpdf-viewer').viewer.get('stage').getCurrentPageIndex()),1)
    return
  }
  if (local) {
    assert.deepEqual(Array.from(render().children,c=>c.kind),['embed'])
    await page.waitForFunction(()=>document.body.style.backgroundColor==='rgb(22, 22, 22)')
    const toolStyle=el=>{
      const css=getComputedStyle(el)
      return [css.backgroundColor,css.color,css.boxShadow]
    }
    await control('平移').hover()
    await page.waitForFunction(()=>{
      const root=document.querySelector('embedpdf-viewer').shadowRoot
      const hand=root.querySelector('button[aria-label="平移"]:hover')
      return hand && getComputedStyle(hand).backgroundColor==='rgb(56, 56, 56)'
    })
    assert.equal((await control('平移').evaluate(toolStyle))[2],'none')
    assert.deepEqual(await control('选择').evaluate(toolStyle),['rgb(68, 68, 68)','rgb(238, 238, 238)','none'])
    const checkMenu=async (fill,text,icon)=>{
      await control('视图控件').click()
      for (const label of ['单页','垂直']) {
        const row=page.locator('[part~="menu-item-active"]:visible').filter({hasText:label}).first()
        assert.deepEqual(await row.evaluate(toolStyle),[fill,text,'none'])
        assert.equal(await row.locator('svg').first().evaluate(el=>getComputedStyle(el).color),icon)
        assert.equal(await row.evaluate(el=>getComputedStyle(el,'::after').content),'""')
      }
    }
    await checkMenu('rgb(68, 68, 68)','rgb(240, 240, 240)','rgb(238, 238, 238)')
    await page.keyboard.press('Escape')
    dark=false
    changeTheme()
    await page.waitForFunction(()=>document.body.style.backgroundColor==='rgb(250, 250, 250)')
    assert.equal(await page.evaluate(()=>document.querySelector('embedpdf-viewer').theme.preference),'light')
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('embedpdf-viewer').shadowRoot.querySelector('button[aria-label="选择"]')).backgroundColor==='rgb(221, 221, 221)')
    await checkMenu('rgb(221, 221, 221)','rgb(17, 17, 17)','rgb(34, 34, 34)')
    await page.getByText('从工作区重新读取',{exact:true}).first().waitFor()
    assert.equal(reads,1)
    assert.equal(checks,0)
    assert.equal(cacheIO,0)
    assert.equal(JSON.parse(saved.lastLoad).outcome,'已显示')
    return
  }
  const zoom=()=>document.querySelector('embedpdf-viewer').viewer.get('stage').getZoomLevel()
  const initial=await page.evaluate(zoom)
  // Exercise two contacts without modifiers, independently of native host forwarding.
  const cdp=await page.context().newCDPSession(page)
  const fingers=(type,radius)=>cdp.send('Input.dispatchTouchEvent',{
    type,touchPoints:radius?[-1,1].map((side,id)=>({id,x:620+side*radius,y:390})):[]
  })
  await fingers('touchStart',80)
  await fingers('touchMove',120)
  await waitUntil(async()=>await page.evaluate(zoom)>initial*1.1)
  await fingers('touchMove',80)
  await waitUntil(async()=>Math.abs(await page.evaluate(zoom)-initial)<0.01)
  await fingers('touchEnd')
  await cdp.detach()
  await control('放大').click()
  await waitUntil(()=>saved.positions?.[0]?.viewpoint?.zoom?.level>0)
  await control('下一页').click()
  await waitUntil(()=>saved.positions?.[0]?.page===2)
  await page.mouse.click(620,390)
  await page.keyboard.press('Control+a')
  await page.waitForFunction(()=>document.querySelector('embedpdf-viewer').viewer.get('selection').hasSelection())
  active = false
  message('embed1',{type:'quote',selection:{page:1,end:1,text:'inactive'}})
  assert.equal(quote,undefined)
  active = true
  await control('引用').click()
  await waitUntil(()=>quote)
  assert.equal(quote.source,'/papers/paper.pdf · pp. 1–2')
  assert.match(quote.text,/Second page/)
  assert.match(notice(),/未缓存/)
  message('embed1',{type:'error',reason:'bad document'})
  assert.match(notice(),/bad document/)
  assert.equal(render().children.at(-1).kind,'embed')
}
