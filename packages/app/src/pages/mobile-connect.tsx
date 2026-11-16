import { useNavigate } from "@solidjs/router"
import { ConnectPhonePanel } from "@/components/connect-phone-panel"
import { useLanguage } from "@/context/language"
import { useTabs } from "@/context/tabs"

export default function MobileConnectPage() {
  const language = useLanguage()
  const tabs = useTabs()
  const navigate = useNavigate()

  const close = () => {
    const index = tabs.store.findIndex((tab) => tab.type === "mobile")
    if (index === -1) {
      navigate("/")
      return
    }
    tabs.closeTab(index)
  }

  return (
    <div class="flex min-h-full items-center justify-center px-6 py-10">
      <div class="flex w-full max-w-[440px] flex-col gap-5">
        <header class="flex flex-col gap-1">
          <h1 class="text-[16px] font-[530] text-v2-text-text-base">{language.t("mobile.connect.title")}</h1>
          <p class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("mobile.connect.description")}</p>
        </header>
        <ConnectPhonePanel closeLabel={language.t("common.close")} onClose={close} />
      </div>
    </div>
  )
}
