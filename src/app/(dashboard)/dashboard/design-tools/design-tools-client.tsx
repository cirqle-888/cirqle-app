'use client'

import { useEffect, useState } from 'react'
import { QrCode, Palette, Crop, Eraser, MessageSquareText } from 'lucide-react'
import Header from '@/components/layout/header'
import QrTool from './qr-tool'
import PaletteTool from './palette-tool'
import ResizeTool from './resize-tool'
import BackgroundTool from './background-tool'
import CaptionTool from './caption-tool'

const TOOLS = [
  { id: 'qr', label: 'QR code', icon: QrCode },
  { id: 'colours', label: 'Colours', icon: Palette },
  { id: 'sizes', label: 'Resize', icon: Crop },
  { id: 'background', label: 'Remove background', icon: Eraser },
  { id: 'caption', label: 'Caption check', icon: MessageSquareText },
] as const
type ToolId = (typeof TOOLS)[number]['id']

const isTool = (v: string): v is ToolId => TOOLS.some(t => t.id === v)

export default function DesignToolsClient() {
  const [tool, setTool] = useState<ToolId>('qr')

  // Open the tool named in the address (#colours), and keep it there, so a
  // link to one tool can be shared and a refresh stays put.
  useEffect(() => {
    const read = () => { const h = window.location.hash.slice(1); if (isTool(h)) setTool(h) }
    read()
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  const pick = (id: ToolId) => { setTool(id); history.replaceState(null, '', `#${id}`) }

  return (
    <>
      <Header title="Design Tools" subtitle="QR codes, colours, sizes, backgrounds and captions, in your browser" />
      <div className="px-4 sm:px-6 pb-24 max-w-[1100px] mx-auto w-full">
        <div className="flex gap-1.5 mb-4 overflow-x-auto -mx-1 px-1 pb-1" role="tablist" aria-label="Tools">
          {TOOLS.map(t => {
            const on = t.id === tool
            const Icon = t.icon
            return (
              <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => pick(t.id)}
                className={`h-9 px-3 shrink-0 rounded-full text-sm border inline-flex items-center gap-1.5 transition-colors ${on ? 'bg-primary text-primary-foreground border-primary' : 'bg-secondary border-border text-foreground hover:bg-secondary/70'}`}>
                <Icon className="w-4 h-4" /> {t.label}
              </button>
            )
          })}
        </div>
        {tool === 'qr' && <QrTool />}
        {tool === 'colours' && <PaletteTool />}
        {tool === 'sizes' && <ResizeTool />}
        {tool === 'background' && <BackgroundTool />}
        {tool === 'caption' && <CaptionTool />}
      </div>
    </>
  )
}
