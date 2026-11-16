import { render } from "solid-js/web"
import { App } from "./app"
import { installBackButton } from "./back"
import { installDeepLinks } from "./platform/deep-links"
import { installLifecycle } from "./platform/lifecycle"
import { installSystemBars } from "./platform/system-bars"
import "./theme.css"

installBackButton()
installDeepLinks()
installLifecycle()
installSystemBars()

const root = document.getElementById("root")
if (root) render(() => <App />, root)
