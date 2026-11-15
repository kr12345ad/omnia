import { createMemo } from "solid-js"
import { NeedsYouInbox } from "@/components/needs-you-inbox"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { inboxCounts } from "@/utils/attention-inbox"

export function NeedsYouPage() {
  const language = useLanguage()
  const notification = useNotification()
  const counts = createMemo(() => inboxCounts(notification.inbox.list()))
  const waiting = createMemo(() => counts().permission + counts().question)

  return (
    <div class="flex min-h-full flex-col bg-v2-background-bg-deep text-v2-text-text-base">
      <header class="sticky top-0 z-10 flex min-h-14 shrink-0 items-center justify-between gap-4 border-b border-v2-border-border-muted bg-v2-background-bg-deep px-6 py-2">
        <div class="flex min-w-0 flex-col gap-0.5">
          <h1 class="text-[15px] font-[530] leading-5 text-v2-text-text-base">
            {language.t("ops.attention.inbox.title")}
          </h1>
          <p class="truncate text-[12px] leading-4 text-v2-text-text-faint">
            {language.t("ops.attention.inbox.description")}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-2 text-[12px] tabular-nums text-v2-text-text-faint" aria-live="polite">
          <span>
            {language.t("ops.attention.inbox.countActionable", {
              count: String(waiting()),
            })}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {language.t("ops.attention.inbox.count", {
              count: String(counts().all),
            })}
          </span>
        </div>
      </header>
      <div class="mx-auto flex w-full max-w-[880px] flex-1 flex-col px-2 py-4 sm:px-4">
        <NeedsYouInbox variant="page" />
      </div>
    </div>
  )
}
