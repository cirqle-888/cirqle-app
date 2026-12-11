// Shown the moment the app opens, while the chat list is being read: the
// shape of the chat screen (a list of rows; beside it, on a wide screen, an
// empty conversation) rather than the dashboard's KPI skeleton, which is what
// the app used to flash on every launch because chat had no loading state.

const ROWS = [72, 54, 64, 46, 78, 58, 68, 50, 60]

export default function ChatLoading() {
  return (
    <div className="flex h-full flex-col" aria-busy="true" aria-label="Loading chats">
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-full shrink-0 flex-col border-r border-border md:w-80">
          <div className="flex items-center gap-2 px-3 py-3">
            <div className="h-6 w-24 rounded-md bg-secondary/60 animate-pulse" />
            <div className="ml-auto h-8 w-8 rounded-lg bg-secondary/40 animate-pulse" />
          </div>
          <div className="px-3 pb-2">
            <div className="h-9 rounded-xl bg-secondary/40 animate-pulse" />
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {ROWS.map((w, i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                <div className="h-11 w-11 shrink-0 rounded-full bg-secondary/60 animate-pulse" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="h-3.5 rounded bg-secondary/60 animate-pulse" style={{ width: `${w - 20}%` }} />
                  <div className="h-3 rounded bg-secondary/40 animate-pulse" style={{ width: `${w}%` }} />
                </div>
              </div>
            ))}
          </div>
        </aside>
        <div className="hidden min-w-0 flex-1 md:block" />
      </div>
    </div>
  )
}
