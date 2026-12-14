import { useCallback, useEffect, useRef, useState } from 'react'
import { CirclePlay, Maximize2, X } from 'lucide-react'

const githubUrl = 'https://github.com/twj0415/vt-vetra'
const relayUrl = 'https://vtcode.online/'

function DemoDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    closeButtonRef.current?.focus()
    const iframe = iframeRef.current
    let frameDocument: Document | null = null
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    // iframe 内的键盘事件不会冒泡到外层 dialog。
    const bindFrameKeyboard = () => {
      frameDocument?.removeEventListener('keydown', handleEscape)
      frameDocument = iframe?.contentDocument ?? null
      frameDocument?.addEventListener('keydown', handleEscape)
    }
    iframe?.addEventListener('load', bindFrameKeyboard)
    bindFrameKeyboard()
    return () => {
      iframe?.removeEventListener('load', bindFrameKeyboard)
      frameDocument?.removeEventListener('keydown', handleEscape)
      if (dialog.open) dialog.close()
    }
  }, [onClose])

  return (
    <dialog
      className="demo-dialog"
      ref={dialogRef}
      aria-label="Vetra 创作页交互演示"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === dialogRef.current) onClose() }}
    >
      <header className="demo-dialog-bar">
        <div className="demo-dialog-title"><span className="demo-status-dot" /><strong>创作页演示</strong><span>示例数据 · 不连接模型服务</span></div>
        <button className="icon-button" ref={closeButtonRef} onClick={onClose} aria-label="关闭演示"><X size={19} /></button>
      </header>
      <iframe ref={iframeRef} title="Vetra 创作工作台本地交互演示" src="/demo/" />
    </dialog>
  )
}

export default function ReactSite() {
  const [demoOpen, setDemoOpen] = useState(false)
  const demoOpenerRef = useRef<HTMLElement | null>(null)
  const openDemo = () => {
    demoOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setDemoOpen(true)
  }
  const closeDemo = useCallback(() => {
    setDemoOpen(false)
    window.requestAnimationFrame(() => demoOpenerRef.current?.focus({ preventScroll: true }))
  }, [])

  return (
    <div className="site-shell">
      <header className="site-header">
        <a className="site-brand" href="/" aria-label="Vetra 首页"><img src="/assets/vetra.svg" alt="" /><span>Vetra</span></a>
        <nav className="site-nav" aria-label="主导航">
          <a href="#preview"><CirclePlay aria-hidden="true" />演示</a>
          <a href={githubUrl} target="_blank" rel="noreferrer"><img src="/assets/github.svg" alt="" />GitHub</a>
          <a href={relayUrl} target="_blank" rel="noreferrer"><img src="/assets/new-api.svg" alt="" />中转</a>
        </nav>
      </header>
      <main>
        <section className="site-intro section-wrap" aria-labelledby="intro-title">
          <h1 id="intro-title">本地优先的通用 AI 创作平台</h1>
          <p>从对话开始，在画布整理参考素材和生成结果，再把成果保存为可继续编辑的作品。</p>
          <p><a href={`${githubUrl}/blob/main/QUICKSTART.md`}>快速开始</a> · <a href={`${githubUrl}/blob/main/README.en.md`} lang="en" hrefLang="en">English</a></p>
        </section>
        <section className="preview-section section-wrap" id="preview" aria-label="Vetra 交互演示">
          <div className="preview-frame">
            <div className="preview-chrome">
              <div className="preview-brand"><img src="/assets/vetra.svg" alt="" /><strong>Vetra</strong><span className="chrome-divider" /><span>交互演示 · 示例数据</span></div>
              <button className="preview-launch" onClick={openDemo} aria-label="打开创作页交互演示"><Maximize2 size={14} aria-hidden="true" />展开演示</button>
            </div>
            <div className="preview-viewport">
              <iframe title="Vetra 创作页预览" src="/demo/" />
            </div>
          </div>
        </section>
      </main>

      {demoOpen && <DemoDialog onClose={closeDemo} />}
    </div>
  )
}
