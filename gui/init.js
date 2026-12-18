const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const createCache = require("./cache")
const encode = require("./encode")

module.exports = plugin.defineWindow(ctx => {
  const embeds = ctx.GetService("Embeds")
  const workspace = ctx.GetService("Workspace")
  const server = ctx.GetService("Server")
  const tabs = ctx.GetService("Tabs")
  const composer = ctx.GetService("Composer")
  const toast = ctx.GetService("Toast")
  const theme = ctx.GetService("Theme")
  function appearance() {
    const color = name=>theme.Resolve(name)
    return {preference:theme.IsDark()?"dark":"light",controls:{
      selected:color("surface-selected"),pressed:color("surface-press"),
      icon:color("icon-strong"),focus:color("border-focus")
    },tokens:{
      background:color("bg-base"),canvas:color("bg-base"),
      surface:color("bg-strong"),"surface-raised":color("surface-1"),
      text:color("text-chrome"),"text-muted":color("text-muted"),
      border:color("border-base"),hover:color("surface-hover"),
      accent:color("accent"),tooltip:color("surface-inverse"),
      "tooltip-text":color("bg-base"),font:theme.Font("sans")+", system-ui, sans-serif"
    }}
  }
  const store = ctx.GetService("Store")
  const positions = store.Value("positions",/** @type {{key:string,page:number,fraction:number,viewpoint?:object}[]} */([]))
  const cache = createCache(ctx.GetService("App"),store)
  // Local diagnostics contain no document names, selections or file data.
  const status = store.Value("lastLoad","")
  function record(r,outcome) {
    status.Set(JSON.stringify({outcome,local:r.local,cached:!!r.cached,
      ...r.timings,totalMs:Date.now()-r.started}))
  }
  function redraw() { contribution?.Refresh() }
  function notify(r) {
    if (!r.page || !live(r) || !active(r)) return
    const notice = r.stale ? "文件已更新，刷新后查看" : r.unverified ? "显示缓存，暂时无法核对版本" :
      r.warning || (r.noCache ? "本次未缓存" : "")
    if (notice && notice!==r.lastNotice) toast.Info(notice)
    r.lastNotice=notice
  }
  const readers = new Map()
  let contribution
  theme.Changed.Connect(()=>{
    const value=appearance()
    for (const r of readers.values()) if (r.themed && live(r))
      embeds.PostMessage(r.id,{type:"theme",value})
  })

  // Desktop wraps even a null render in a native column. Only unregistering
  // the viewer lets Files continue to its stock PDF branch.
  function nativePreview() {
    contribution?.Withdraw()
    contribution = undefined
    for (const r of readers.values()) dispose(r)
  }

  function live(r) { return readers.get(r.key) === r && !r.failed }
  function active(r) {
    return tabs.List().some(t => t.active && t.id === r.tab && t.sessionId === r.sessionId &&
      t.server === r.server && t.directory === r.directory)
  }
  function close(r) {
    r.timer?.cancel()
    r.timer = null
    if (r.id) embeds.Close(r.id)
    r.id = null
  }
  function dispose(r) {
    if (readers.get(r.key) === r) readers.delete(r.key)
    close(r)
  }
  function fail(r,reason) {
    if (!live(r)) return
    if (r.page) {
      record(r,"部分页面绘制失败")
      r.warning = reason
      notify(r)
      return
    }
    record(r,"失败："+r.stage)
    r.failed = reason
    nativePreview()
    toast.Info("EmbedPDF 未能打开，已切换到内置 PDF 预览")
  }
  function stage(r,label,seconds=60) {
    r.stage = label
    r.timer?.cancel()
    r.timer = task.delay(seconds,()=>{
      if (!r.page && r.stage===label) fail(r,label+"超时")
    })
  }
  // Workspace.StatAsync reports zero size and mtime on remote workspaces.
  // Only revision metadata crosses this RPC. The host owns all file transfers.
  async function inspect(r) {
    try {
      const res = await server.RpcAsync("pdf-reader","inspect",{path:r.relative},
        {server:r.server,directory:r.directory,timeout:8})
      if (res.ok) return res.json?.output ?? res.json
    } catch {}
    return null
  }
  async function check(r) {
    if (!r.revision || r.checking || r.stale) return
    r.checking = true
    const info = await inspect(r)
    r.checking = false
    r.checked = Date.now()
    if (!live(r)) return
    r.unverified = !info
    r.stale = !!info && info.revision !== r.revision
    notify(r)
  }
  async function read(r,force) {
    const hit = !r.local && !force && await cache.read(r.fileKey)
    if (!live(r)) return
    if (hit) {
      r.revision = hit.revision
      r.cached = true
      check(r)
      return hit.bytes
    }
    if (!active(r)) throw Error("请切回原会话后重试")
    if (!r.local) r.before = inspect(r)
    const bytes = await workspace.ReadBytesAsync(r.relative)
    if (!live(r)) return
    if (!bytes?.length || bytes.length > 33554432)
      throw Error("无法读取 PDF，请检查工作区权限和 32 MiB 文件限制")
    return bytes
  }
  async function persist(r,bytes) {
    const [before,after] = await Promise.all([r.before,inspect(r)])
    if (!live(r)) return
    if (!before?.revision || !after?.revision) {
      r.noCache = true
    } else if (before.revision !== after.revision || bytes.length !== after.size) {
      r.stale = true
    } else {
      r.revision = after.revision
      r.checked = Date.now()
      r.noCache = !await cache.save(r.fileKey,r.revision,bytes)
    }
    notify(r)
  }
  async function mount(r) {
    const id = await embeds.CreateAsync({html:require("./assets"),title:r.path,width:800,height:900,backgroundColor:"bg-base"})
    if (!live(r)) return embeds.Close(id)
    r.id = id
    r.timings.createMs = Date.now()-r.started
    redraw()
    const mounted = Date.now()
    while (live(r)) {
      const state = embeds.State(id)
      if (state.status === "ready") break
      if (state.status !== "loading") throw Error(state.error || "无法启动嵌入式浏览器")
      if (Date.now()-mounted>6000) throw Error("阅读器启动超时")
      await task.wait(.04)
    }
    if (!live(r)) return
    r.timings.readyMs = Date.now()-mounted
    if (!embeds.PostMessage(id,{type:"theme",value:appearance()})) throw Error("无法同步阅读器主题")
    r.themed=true
    const chunks = require("./pdfium-index")
    const start = Date.now()
    for (let index=0;index<chunks.length;index++) {
      if (!live(r)) return
      if (!embeds.PostMessage(id,{type:"engine",index,count:chunks.length,data:chunks[index]}))
        throw Error("无法发送 PDFium 资源")
      if (index+1<chunks.length) await task.wait(.001)
    }
    r.timings.engineSendMs = Date.now()-start
  }
  async function start(r,force) {
    if (!live(r)) return
    r.started = Date.now()
    r.timings = {}
    try {
      stage(r,"打开 PDF")
      // File I/O and browser startup are independent. Only the final document
      // transfer needs both to have finished.
      const [bytes] = await Promise.all([read(r,force).then(data=>{
        r.timings.readMs=Date.now()-r.started
        return data
      }),mount(r)])
      if (!live(r) || !bytes) return
      r.timings.kib = Math.ceil(bytes.length/1024)
      if (!r.local && !r.cached) r.toPersist=bytes
      await transfer(r,bytes,r.resume)
      if (!live(r)) return
      if (!r.page) stage(r,"等待首屏",bytes.length<=1048576 ? 6 : 15)
    } catch (e) { fail(r,(r.stage+" · "+String(e instanceof Error ? e.message : e)).slice(0,140)) }
  }
  async function transfer(r,bytes,resume) {
    const id = r.id
    const start = Date.now()
    stage(r,"准备页面")
    // A normal inline script installs the receiver during document.write.
    // Send directly once Rune reports ready; no reverse bridge handshake.
    const step = typeof bytes.toBase64 === "function" ? 512*1024 : 192*1024
    let encoding = 0
    for (let offset=0;offset<bytes.length;offset+=step) {
      if (!live(r)) return
      const end = Math.min(bytes.length,offset+step)
      const begin = Date.now()
      const data = encode(bytes,offset,end)
      encoding += Date.now()-begin
      if (!embeds.PostMessage(id,{type:"append",offset,size:bytes.length,data,resume:end===bytes.length ? resume : undefined}))
        throw Error("无法发送页面数据")
      if (end<bytes.length) await task.wait(.001)
    }
    r.timings.encodeMs = encoding
    r.timings.transferMs = Date.now()-start
  }
  function receive(r,m) {
    if (!r || !live(r) || !m) return
    if (m.type==="phase" || m.type==="page") {
      r.timings.fallbackFrames=m.fallbackFrames
      r.timings.hidden=m.hidden
      r.timings.width=m.width
      r.timings.height=m.height
      if (m.type==="phase" && ["boot","received","unpacked","engine","wasm","viewer","opened","stage","layout","prepared"].includes(m.name))
        r.timings[m.name+"Ms"]=m.ms
    }
    if (m.type === "page" && Number.isInteger(m.page) && Number.isInteger(m.count) &&
        m.page >= 1 && m.page <= m.count && m.scale > 0) {
      if (!r.page) {
        r.timings.paintMs = m.paintMs
        record(r,"已显示")
        if (r.toPersist) {
          const bytes=r.toPersist
          r.toPersist=null
          persist(r,bytes).catch(()=>{ r.noCache=true; notify(r) })
        }
      }
      r.timer?.cancel()
      r.timer = null
      r.page = m.page
      r.count = m.count
      r.scale = m.scale
      notify(r)
    } else if (m.type === "position" && m.page > 0 && m.page <= r.count &&
        Number.isInteger(m.page) && m.fraction >= 0 && m.fraction <= 1) {
      r.resume = {page:m.page,fraction:m.fraction,viewpoint:m.viewpoint}
      const recent = positions.Get().filter(p=>p.key!==r.fileKey).slice(0,79)
      positions.Set([{key:r.fileKey,...r.resume},...recent])
    } else if (m.type === "quote" && r.page) {
      quote(r,m.selection)
    } else if (m.type === "reload" && r.page && active(r)) {
      reload(r)
    } else if (m.type === "error") fail(r,r.stage+" · "+String(m.reason || "页面绘制失败"))
  }
  embeds.Message.Connect((id,m)=>receive(Array.from(readers.values()).find(r=>r.id===id),m))
  tabs.Changed.Connect(()=>{
    const open = tabs.List()
    for (const r of readers.values()) if (!open.some(t=>t.id===r.tab)) dispose(r)
  })
  function quote(r,s) {
    if (!live(r) || !active(r)) return
    if (r.stale || r.unverified) return toast.Info("请先刷新 PDF 再引用")
    if (r.checking) return toast.Info("正在核对文件版本，请稍后引用")
    if (!Number.isInteger(s?.page) || !Number.isInteger(s.end) ||
        s.page<1 || s.end<s.page || s.end>r.count || typeof s.text!=="string" || !s.text.trim())
      return toast.Info("请先选中 PDF 中的文字")
    if (!composer.Active() || !composer.Quotable()) return toast.Info("当前会话无法引用")
    const source = r.path + (s.end>s.page ? " · pp. "+s.page+"–"+s.end : " · p. "+s.page)
    composer.AttachQuote({text:s.text.slice(0,8000),label:source.split("/").pop(),source,focus:true})
  }
  function reload(r) {
    dispose(r)
    const next = {...r.origin,origin:r.origin,resume:r.resume}
    readers.set(next.key,next)
    redraw()
    task.defer(()=>start(next,true))
  }
  function reader(r) {
    return ui.col({w:"full",grow:1,minH:216,fill:"bg-base"},[
      ...(r.id ? [ui.embed({key:r.id,embed:r.id,w:"full",grow:1,minH:168,label:r.path})] : [])
    ])
  }
  ctx.AddCommand({
    id:"enable-reader",title:"使用 EmbedPDF 预览",group:"PDF Reader",
    run:()=>{
      if (!embeds.Available()) return toast.Info("当前窗口不支持 EmbedPDF")
      if (!contribution) contribution=ctx.AddFileViewer(spec)
    }
  })
  ctx.AddCommand({id:"native-reader",title:"使用内置 PDF 预览",group:"PDF Reader",run:nativePreview})
  ctx.AddCommand({
    id:"clear-cache",title:"清空 PDF 阅读缓存",group:"PDF Reader",
    run:async ()=>toast.Info(await cache.clear() ? "PDF 阅读缓存已清空" : "缓存清理未完成")
  })
  const spec = {
    id:"paper",title:"PDF Reader",extensions:["pdf"],
    render(view,props) {
      const tab = tabs.List().find(t=>t.active && t.sessionId===props.sessionId)
      if (!tab) return ui.text("等待当前会话就绪…")
      const {directory,path} = props
      const relative = workspace.Relative(path,directory)
      if (!relative || relative.split("/").includes("..") || relative.includes("\\") ||
          relative.trim()!==relative || tab.directory!==directory) return ui.text("请在文件所在的工作区打开 PDF")
      const fileKey = JSON.stringify([tab.server,directory,relative])
      const key = JSON.stringify([tab.id,tab.sessionId,fileKey])
      let r = readers.get(key)
      if (!r) {
        if (readers.size >= 3) {
          const oldest = readers.values().next().value
          readers.delete(oldest.key)
          task.defer(()=>close(oldest))
        }
        const origin = {key,fileKey,tab:tab.id,server:tab.server,local:tab.server==="local",sessionId:tab.sessionId,path,directory,relative}
        const saved = positions.Get().find(p=>p.key===fileKey)
        r = {...origin,origin,resume:{page:saved?.page || 1,fraction:saved?.fraction || 0,viewpoint:saved?.viewpoint}}
        readers.set(key,r)
        task.defer(()=>start(r,false))
      } else if (r.page && r.revision && !r.checking && !r.stale && Date.now()-r.checked>30000) {
        task.defer(()=>check(r))
      }
      return reader(r)
    }
  }
  if (embeds.Available()) contribution=ctx.AddFileViewer(spec)
})
