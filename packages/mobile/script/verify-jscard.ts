import { chromium } from "@playwright/test"
import { join } from "node:path"
import { createServer } from "vite"
import solid from "vite-plugin-solid"

const mobileRoot = join(import.meta.dir, "..")
const repoRoot = join(mobileRoot, "..", "..")

const server = await createServer({
  root: mobileRoot,
  configFile: false,
  logLevel: "error",
  plugins: [solid()],
  resolve: {
    alias: {
      "@": join(mobileRoot, "src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 0,
    strictPort: false,
    fs: { allow: [repoRoot] },
  },
})

await server.listen()

const address = server.httpServer?.address()
const port = typeof address === "object" && address ? address.port : undefined
if (!port) throw new Error("The fixture server did not expose a port.")
const fixture = `http://127.0.0.1:${port}/test-browser/jscard/index.html`

const browser = await chromium.launch({ headless: true })

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const pageErrors: string[] = []
  page.on("pageerror", (error) => pageErrors.push(error.message))

  await page.goto(fixture, { waitUntil: "networkidle" })
  await page.locator('[data-component="openui"]').first().waitFor({ timeout: 20_000 })
  await page.locator('[data-slot="openui-js-card-frame"]').waitFor({ timeout: 20_000 })

  const frame = page.frameLocator('[data-slot="openui-js-card-frame"]')
  await frame.locator("#openui-js-root").waitFor({ timeout: 20_000 })

  let text = ""
  for (let attempt = 0; attempt < 100; attempt++) {
    text = (await frame.locator("#openui-js-root").textContent()) ?? ""
    if (text.includes("JsCard alive")) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (!text.includes("JsCard alive")) throw new Error(`The JsCard script did not run. Frame text: ${text}`)

  const prose = (await page.locator(".chat-markdown").first().textContent()) ?? ""
  if (!prose.includes("Here is a live card:") || !prose.includes("Done.")) {
    throw new Error("The markdown around the OpenUI block did not render.")
  }

  const scripts = await page.locator(".chat-markdown script").count()
  if (scripts !== 0) throw new Error("The transcript injected a raw script into the main document.")

  const userFiles = await page.locator(".m-row-user .chat-file").count()
  if (userFiles !== 2) throw new Error(`The user message did not render both attachments: ${userFiles}`)
  const thumbnails = await page.locator(".m-row-user .chat-file-thumb").count()
  if (thumbnails !== 1) throw new Error(`The image attachment did not get exactly one thumbnail: ${thumbnails}`)
  const imageLoaded = await page.locator(".m-row-user .chat-file-thumb").evaluate((image) => {
    const element = image as HTMLImageElement
    return element.complete && element.naturalWidth > 0
  })
  if (!imageLoaded) throw new Error("The image thumbnail did not load.")

  const card = await page.locator('[data-component="openui-js-card"]').boundingBox()
  const frameBox = await page.locator('[data-slot="openui-js-card-frame"]').boundingBox()
  if (!card || card.width <= 0 || card.width > 390) throw new Error(`The card escaped the mobile column: ${card?.width}`)
  if (!frameBox || Math.abs(frameBox.height - 160) > 2) {
    throw new Error(`The card did not keep its height: ${frameBox?.height}`)
  }

  const actionsBefore = await page.evaluate(() => window.__openuiActions.length)
  if (actionsBefore !== 0) throw new Error("The fixture unexpectedly fired an action before the click.")

  await page.getByRole("button", { name: "Ping" }).click()
  const actions = await page.evaluate(() => window.__openuiActions)
  if (!actions.includes("ping from card")) throw new Error(`The OpenUI action did not reach app.send: ${actions}`)

  const fallback = page.locator('[data-component="openui-fallback"]')
  if ((await fallback.count()) !== 1) throw new Error("An unparseable OpenUI block did not fall back to source.")
  if (!((await fallback.textContent()) ?? "").includes("this is not openui")) {
    throw new Error("The OpenUI source fallback did not contain the original program.")
  }

  const reasoningToggle = page.getByRole("button", { name: /Thought process/ }).first()
  await reasoningToggle.waitFor({ timeout: 20_000 })
  if ((await reasoningToggle.getAttribute("aria-expanded")) === "true") {
    throw new Error("The reasoning trace did not start collapsed.")
  }
  if ((await page.locator(".chat-reasoning-body").count()) !== 0) {
    throw new Error("The reasoning body was visible before expansion.")
  }
  await reasoningToggle.click()
  await page.locator(".chat-reasoning-body").first().waitFor({ timeout: 20_000 })
  const reasoningText = (await page.locator(".chat-reasoning-body").first().textContent()) ?? ""
  if (!reasoningText.includes("Bold step")) {
    throw new Error(`The expanded reasoning did not show the trace: ${reasoningText.slice(0, 120)}`)
  }
  if ((await reasoningToggle.getAttribute("aria-expanded")) !== "true") {
    throw new Error("The reasoning toggle did not report its expanded state.")
  }

  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    const body = document.body
    const wide = [...document.querySelectorAll<HTMLElement>("*")].filter((element) => {
      const box = element.getBoundingClientRect()
      return box.width > 391 || box.right > 391.5
    }).map((element) => element.className?.toString?.().slice(0, 80) ?? "")
    return {
      viewport: 390,
      scrollWidth: Math.max(root.scrollWidth, body.scrollWidth),
      clientWidth: root.clientWidth,
      wide: wide.slice(0, 8),
    }
  })
  if (overflow.scrollWidth > 391) {
    throw new Error(`Long text escaped the 390px transcript: scrollWidth=${overflow.scrollWidth} wide=${overflow.wide.join(",")}`)
  }
  const tableWrap = page.locator(".chat-table-wrap").first()
  await tableWrap.waitFor({ timeout: 20_000 })
  const tableScroll = await tableWrap.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }))
  if (!(tableScroll.scrollWidth >= tableScroll.clientWidth)) {
    throw new Error("The markdown table did not keep its scroll container.")
  }

  if (pageErrors.length > 0) throw new Error(`The page threw: ${pageErrors.join(" | ")}`)

  if (process.env.JSCARD_SCREENSHOT) await page.screenshot({ path: process.env.JSCARD_SCREENSHOT, fullPage: true })

  console.log(
    JSON.stringify(
      {
        result: "JsCard rendered inside a mobile-width transcript",
        fixture,
        card: { width: Math.round(card.width), height: Math.round(frameBox.height) },
        frameText: text.trim(),
        rawScriptsInTranscript: scripts,
        userAttachments: userFiles,
        imageThumbnails: thumbnails,
        action: actions[0],
        reasoning: reasoningText.trim().slice(0, 120),
        overflow,
        table: tableScroll,
      },
      null,
      2,
    ),
  )
} finally {
  await browser.close()
  await server.close()
}
