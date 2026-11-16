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
const fixture = `http://127.0.0.1:${port}/test-browser/composer/index.html`

const browser = await chromium.launch({ headless: true })

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const pageErrors: string[] = []
  page.on("pageerror", (error) => pageErrors.push(error.message))

  await page.goto(fixture, { waitUntil: "networkidle" })

  await page.getByRole("button", { name: "New session" }).click()
  const newSessions = await page.evaluate(() => window.__composerNewSessions)
  if (newSessions !== 1) throw new Error("The header compose button did not start a new session.")

  const add = page.getByRole("button", { name: "Add attachment" })
  await add.click()
  await page.getByRole("menuitem", { name: "Take photo" }).waitFor()
  await page.getByRole("menuitem", { name: "Choose files" }).waitFor()
  if (process.env.COMPOSER_MENU_SCREENSHOT) await page.screenshot({ path: process.env.COMPOSER_MENU_SCREENSHOT })

  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("test"),
  })

  await page.locator(".chat-attachment-name").waitFor()
  const name = await page.locator(".chat-attachment-name").textContent()
  const size = await page.locator(".chat-attachment-size").textContent()
  if (name !== "notes.txt") throw new Error(`The attachment chip showed the wrong name: ${name}`)
  if (size !== "4 B") throw new Error(`The attachment chip showed the wrong size: ${size}`)

  const remove = await page.locator(".chat-attachment-remove").boundingBox()
  if (!remove || remove.width < 44 || remove.height < 44) {
    throw new Error(`The remove control is not a 44px target: ${remove?.width}x${remove?.height}`)
  }

  if (process.env.COMPOSER_CHIP_SCREENSHOT) {
    await page.screenshot({ path: process.env.COMPOSER_CHIP_SCREENSHOT })
  }

  await page.locator(".chat-attachment-remove").click()
  if ((await page.locator(".chat-attachment").count()) !== 0) throw new Error("Remove left the attachment chip behind.")

  await add.click()
  await page.locator('input[type="file"][capture="environment"]').setInputFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.from([137, 80, 78, 71]),
  })
  await page.locator(".chat-attachment-name").waitFor()

  await page.locator(".chat-composer-input").fill("hello")
  await page.getByRole("button", { name: "Send message" }).click()

  const sent = await page.evaluate(() => window.__composerSent)
  if (sent.length !== 1) throw new Error("The composer did not send exactly one prompt.")
  if (sent[0]?.text !== "hello") throw new Error(`The composer sent the wrong text: ${sent[0]?.text}`)
  if (!sent[0]?.files.includes("photo.png")) throw new Error("The composer did not carry the camera file.")

  if (pageErrors.length > 0) throw new Error(`The page threw: ${pageErrors.join(" | ")}`)

  if (process.env.COMPOSER_SCREENSHOT) await page.screenshot({ path: process.env.COMPOSER_SCREENSHOT })

  console.log(
    JSON.stringify(
      {
        result: "Composer attachment flow passed",
        fixture,
        headerNewSession: newSessions,
        chip: { name, size, remove: `${Math.round(remove.width)}x${Math.round(remove.height)}` },
        sent: sent[0],
      },
      null,
      2,
    ),
  )
} finally {
  await browser.close()
  await server.close()
}
