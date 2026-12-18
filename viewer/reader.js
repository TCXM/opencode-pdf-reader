import { localEngine } from '@embedpdf/engine/portable'
import { DocumentsToken, RenderToken, SelectionToken, StageToken } from '@embedpdf/viewer/portable'

async function quoteSelection(context,send) {
  const selection=context.tryGet(SelectionToken)
  if (!selection?.canCopy() || !selection.hasSelection()) return
  const docs=context.get(DocumentsToken)
  const pages=selection.listSelectedPages().map(ref=>docs.getPageIndex(ref)+1).filter(n=>n>0)
  const text=(await selection.readText()).trim().slice(0,8000)
  if (pages.length && text) send({type:'quote',selection:{page:pages[0],end:pages.at(-1),text}})
}

window.startViewer = ({data,binary,resume,send,fail,boot,phase,theme}) => {
  const element = document.createElement('embedpdf-viewer')
  const openingViewpoint = resume.viewpoint ?? {
    anchor:{pageIndex:resume.page-1,fractionX:0.5,fractionY:resume.fraction},
    zoom:{mode:'fit-width'}
  }
  element.config = {
    src:{kind:'bytes',bytes:data},
    engine:()=>{
      phase('engine')
      return localEngine({
        wasmLoader:()=>{phase('wasm');return binary},encoderWorker:false
      })
    },
    fallback:false,readOnly:true,locale:'zh-CN',theme,
    plugins:{stage:{zoom:{mode:'fit-width'}},actions:{openSequence:'off'}},
    icons:{
      'oc-quote':['M10 5H7a4 4 0 0 0-4 4v9h7v-7H3','M21 5h-3a4 4 0 0 0-4 4v9h7v-7h-7'],
      'oc-refresh':['M21 4v6h-6','M21 10a9 9 0 1 0-1 7']
    },
    strings:{'zh-CN':{'oc.quote':'引用','oc.refresh':'从工作区重新读取'}},
    layout:layout=>layout.remove('menu:document',{from:'main'})
      .add('oc:quote',{to:'selection',before:'selection:copy'})
      .addMenu('view',[...layout.toJSON().menus.view,{items:['oc:refresh']}]),
    commands:[{
      id:'oc:quote',label:'引用',labelKey:'oc.quote',icon:'oc-quote',categories:['text.copy'],
      visible:context=>{
        const selection=context.tryGet(SelectionToken)
        return !!selection?.canCopy() && selection.hasSelection()
      },
      run:context=>quoteSelection(context,send).catch(()=>fail(Error('无法读取所选文字')))
    },{
      id:'oc:refresh',label:'从工作区重新读取',labelKey:'oc.refresh',icon:'oc-refresh',
      run:()=>send({type:'reload'})
    }],
    features:{
      'documents.open':false,'documents.tabs':false,'documents.download':false,
      'documents.print':false,forms:false,signatures:false,pages:false,
      redaction:false,measurement:false,stamps:false,'attachments.adding':false
    }
  }
  element.addEventListener('epdf:ready',()=>{
    phase('viewer')
    const viewer = element.viewer
    viewer.documents.onOpened(()=>phase('opened'))
    viewer.documents.onOpenFailed(()=>fail(Error('PDFium 无法打开文件')))
    // In an isolated embed the browser's Select All targets the shell DOM.
    // Keep normal text editing shortcuts in the search and page fields.
    window.addEventListener('keydown',event=>{
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=='a' || event.altKey || event.shiftKey) return
      if (event.composedPath().some(node=>node.isContentEditable || node.matches?.('input,textarea,[role="textbox"]'))) return
      const selection=viewer.tryGet(SelectionToken)
      if (!selection?.canCopy()) return
      event.preventDefault()
      event.stopPropagation()
      selection.selectAll()
    },true)
    viewer.watch(()=>viewer.tryGet(RenderToken) && viewer.tryGet(StageToken),stage=>{
      const render=viewer.tryGet(RenderToken)
      if (!stage || !render) return
      phase('stage')
      let previous, timer, placed=false, waitingForSize=false
      function restore() {
        const {width,height}=stage.getViewportSize()
        if (placed || !width || !height || !stage.getPageCount()) return
        placed=true
        phase('layout')
        const index=openingViewpoint.anchor.pageIndex
        if (index>=0 && index<stage.getPageCount() && (resume.viewpoint || index || resume.fraction))
          stage.goToPage(index,{viewpoint:openingViewpoint,behavior:'instant'})
      }
      function report() {
        restore()
        if (!placed) return
        const ref=stage.getCurrentPage()
        if (!ref) return
        const {status}=render.getPictureState(ref,'stage')
        if (status==='error' || status==='forbidden') return fail(Error('PDFium 页面绘制失败'))
        if (status!=='ready') return
        // The page may be prepared before Rune assigns the native surface its
        // actual size. Do not report it as visible or cache it until then.
        if (!innerWidth || !innerHeight) {
          if (!waitingForSize) phase('prepared')
          waitingForSize=true
          return
        }
        const page=stage.getCurrentPageIndex()+1
        const scale=stage.getZoomLevel()
        if (previous===`${page}:${scale}`) return
        previous=`${page}:${scale}`
        send({type:'page',page,count:stage.getPageCount(),scale,paintMs:Math.round(performance.now()-boot)})
      }
      function save() {
        clearTimeout(timer)
        report()
        if (!stage.getCurrentPage()) return
        const viewpoint=stage.getViewpoint()
        send({type:'position',page:stage.getCurrentPageIndex()+1,
          fraction:Math.max(0,Math.min(1,viewpoint.anchor.fractionY)),viewpoint})
      }
      render.onPictureStateChanged(event=>{if(event.view==='stage') report()})
      stage.onViewportChanged(report)
      window.addEventListener('resize',report)
      stage.onCameraChanged(()=>{clearTimeout(timer);timer=setTimeout(save,200)})
      stage.onMotionEnded(save)
      report()
    },{immediate:true})
  },{once:true})
  document.body.append(element)
}
