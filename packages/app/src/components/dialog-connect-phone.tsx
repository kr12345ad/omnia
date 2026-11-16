import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { ConnectPhonePanel } from "@/components/connect-phone-panel"

export function DialogConnectPhone() {
  const language = useLanguage()
  const dialog = useDialog()

  return (
    <Dialog
      title={language.t("mobile.connect.title")}
      description={language.t("mobile.connect.description")}
      fit
      class="[font-family:var(--v2-font-family-sans)]"
    >
      <div class="w-[440px] max-w-full pl-6 pr-2.5 pb-3">
        <ConnectPhonePanel closeLabel={language.t("mobile.pair.cancel")} onClose={() => dialog.close()} />
      </div>
    </Dialog>
  )
}
