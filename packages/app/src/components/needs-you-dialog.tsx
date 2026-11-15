import { createMemo } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { DialogBody, DialogFooter, DialogHeader, DialogTitleGroup, DialogV2 } from "@opencode-ai/ui/v2/dialog-v2"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { NeedsYouInbox } from "./needs-you-inbox"

export function DialogNeedsYou() {
  const dialog = useDialog()
  const language = useLanguage()
  const notification = useNotification()
  const navigate = useNavigate()
  const count = createMemo(() => notification.inbox.count())

  return (
    <DialogV2 size="large" class="needs-you-dialog" containerClass="!h-[min(calc(100vh_-_96px),600px)]">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("ops.attention.inbox.title")}
          description={language.t("ops.attention.inbox.description")}
        />
      </DialogHeader>
      <DialogBody class="min-h-0">
        <NeedsYouInbox variant="dialog" onNavigate={() => dialog.close()} />
      </DialogBody>
      <DialogFooter>
        <div class="flex w-full items-center justify-between gap-4 text-[12px] font-[440] text-v2-text-text-faint">
          <span class="tabular-nums">
            {language.t("ops.attention.inbox.count", {
              count: String(count()),
            })}
          </span>
          <div class="flex items-center gap-2">
            <span class="hidden md:inline">{language.t("ops.attention.inbox.hint")}</span>
            <ButtonV2
              size="small"
              variant="ghost-muted"
              onClick={() => {
                dialog.close()
                navigate("/needs-you")
              }}
            >
              {language.t("ops.attention.inbox.openPage")}
            </ButtonV2>
          </div>
        </div>
      </DialogFooter>
    </DialogV2>
  )
}
