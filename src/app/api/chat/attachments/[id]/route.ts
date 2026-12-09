import { NextResponse } from 'next/server'
import { getAttachmentUrl } from '@/app/(dashboard)/dashboard/chat/actions'

/**
 * Open a chat file by its own address: checks the viewer may see it (a member
 * of its chat), then sends the browser on to a short-lived link to the file.
 * Lets a new window open straight at the file, with no blank first page
 * (see lib/open-window).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const res = await getAttachmentUrl(id)
  if (!res.ok) {
    return new NextResponse(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>File</title><p style="font-family:system-ui;padding:24px">${escapeHtml(res.error ?? 'This file could not be opened.')}</p>`,
      { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
  }
  return NextResponse.redirect(res.data.url, { status: 302, headers: { 'cache-control': 'no-store' } })
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
