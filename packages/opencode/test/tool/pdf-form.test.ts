import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Cause, Effect, Exit } from "effect"
import path from "path"
import { PDFDocument } from "pdf-lib"
import { PdfFormTool } from "../../src/tool/pdf"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { Agent } from "../../src/agent/agent"
import { SessionID, MessageID } from "../../src/session/schema"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const ctx = {
  sessionID: SessionID.make("ses_test-pdf-form-session"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(LayerNode.compile(LayerNode.group([FSUtil.node, Truncate.node, Agent.node])))

const init = Effect.fn("PdfFormToolTest.init")(function* () {
  const info = yield* PdfFormTool
  return yield* info.init()
})

const run = Effect.fn("PdfFormToolTest.run")(function* (
  args: Tool.InferParameters<typeof PdfFormTool>,
  next: Tool.Context = ctx,
) {
  const tool = yield* init()
  return yield* tool.execute(args, next)
})

async function createFormPdf(filepath: string) {
  const doc = await PDFDocument.create()
  const page = doc.addPage([400, 500])
  const form = doc.getForm()

  const name = form.createTextField("name")
  name.addToPage(page, { x: 50, y: 420, width: 250, height: 24 })
  name.enableRequired()

  const agree = form.createCheckBox("agree")
  agree.addToPage(page, { x: 50, y: 380, width: 20, height: 20 })

  const color = form.createRadioGroup("color")
  color.addOptionToPage("Red", page, { x: 50, y: 340, width: 20, height: 20 })
  color.addOptionToPage("Blue", page, { x: 100, y: 340, width: 20, height: 20 })

  const country = form.createDropdown("country")
  country.addOptions(["US", "CA", "MX"])
  country.addToPage(page, { x: 50, y: 290, width: 150, height: 24 })

  const tags = form.createOptionList("tags")
  tags.addOptions(["alpha", "beta", "gamma"])
  tags.enableMultiselect()
  tags.addToPage(page, { x: 50, y: 180, width: 150, height: 80 })

  await Bun.write(filepath, await doc.save())
}

async function readForm(filepath: string) {
  const doc = await PDFDocument.load(await Bun.file(filepath).arrayBuffer())
  const form = doc.getForm()
  return {
    name: form.getTextField("name").getText(),
    agree: form.getCheckBox("agree").isChecked(),
    color: form.getRadioGroup("color").getSelected(),
    country: form.getDropdown("country").getSelected(),
    tags: form.getOptionList("tags").getSelected(),
  }
}

describe("tool.pdf_form", () => {
  it.instance("inspect lists field names, types, values, and options", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filepath = path.join(test.directory, "form.pdf")
      yield* Effect.promise(() => createFormPdf(filepath))

      const result = yield* run({ action: "inspect", filePath: filepath })
      const summary = JSON.parse(result.output)
      const byName = Object.fromEntries(
        summary.fields.map((field: { name: string }) => [field.name, field]),
      ) as Record<string, Record<string, unknown>>

      expect(summary.pages).toBe(1)
      expect(summary.fieldCount).toBe(5)
      expect(summary.xfa).toBe(false)
      expect(byName.name).toMatchObject({ type: "text", value: "", required: true, readOnly: false })
      expect(byName.agree).toMatchObject({ type: "checkbox", value: false })
      expect(byName.color).toMatchObject({ type: "radio", value: null, options: ["Red", "Blue"] })
      expect(byName.country).toMatchObject({ type: "dropdown", value: [], options: ["US", "CA", "MX"] })
      expect(byName.tags).toMatchObject({ type: "optionlist", value: [], options: ["alpha", "beta", "gamma"] })
    }),
  )

  it.instance("fill writes values to <input>-filled.pdf and read-back verifies them", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filepath = path.join(test.directory, "form.pdf")
      yield* Effect.promise(() => createFormPdf(filepath))

      const result = yield* run({
        action: "fill",
        filePath: filepath,
        fields: {
          name: "Jane Doe",
          agree: true,
          color: "Blue",
          country: "CA",
          tags: ["alpha", "gamma"],
        },
      })
      const summary = JSON.parse(result.output)
      const outputPath = path.join(test.directory, "form-filled.pdf")

      expect(summary.outputPath).toBe(outputPath)
      expect(summary.filled).toBe(5)
      expect(summary.skipped).toEqual([])
      expect(yield* Effect.promise(() => readForm(outputPath))).toEqual({
        name: "Jane Doe",
        agree: true,
        color: "Blue",
        country: ["CA"],
        tags: ["alpha", "gamma"],
      })
      expect(yield* Effect.promise(() => readForm(filepath))).toMatchObject({ name: undefined, agree: false })
    }),
  )

  it.instance("refuses unknown field names and lists the valid fields", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filepath = path.join(test.directory, "form.pdf")
      yield* Effect.promise(() => createFormPdf(filepath))

      const exit = yield* run({ action: "fill", filePath: filepath, fields: { nope: "x" } }).pipe(Effect.exit)
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ""

      expect(Exit.isFailure(exit)).toBe(true)
      expect(message).toContain("Unknown PDF form field: nope")
      expect(message).toContain("name (text)")
      expect(message).toContain("color (radio: Red, Blue)")
    }),
  )

  it.instance("refuses type mismatches and lists the valid fields", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filepath = path.join(test.directory, "form.pdf")
      yield* Effect.promise(() => createFormPdf(filepath))

      const exit = yield* run({ action: "fill", filePath: filepath, fields: { name: true } }).pipe(Effect.exit)
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ""

      expect(Exit.isFailure(exit)).toBe(true)
      expect(message).toContain('Field "name" is a text field and requires a string')
      expect(message).toContain("Valid fields:")
    }),
  )

  it.instance("flatten removes the form fields", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filepath = path.join(test.directory, "form.pdf")
      yield* Effect.promise(() => createFormPdf(filepath))

      yield* run({
        action: "fill",
        filePath: filepath,
        fields: { name: "Jane Doe", agree: true },
        flatten: true,
      })

      const count = yield* Effect.promise(async () => {
        const doc = await PDFDocument.load(await Bun.file(path.join(test.directory, "form-filled.pdf")).arrayBuffer())
        return doc.getForm().getFields().length
      })
      expect(count).toBe(0)
    }),
  )

  it.instance("asks for edit permission on the output path", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filepath = path.join(test.directory, "form.pdf")
      yield* Effect.promise(() => createFormPdf(filepath))
      const asks: Array<{
        permission: string
        patterns: string[]
        always: string[]
        metadata: { filepath: string; diff: string }
      }> = []

      yield* run(
        { action: "fill", filePath: filepath, fields: { name: "Jane Doe" } },
        {
          ...ctx,
          ask: (input) =>
            Effect.sync(() => {
              asks.push(input as (typeof asks)[number])
            }),
        },
      )

      expect(asks).toHaveLength(1)
      expect(asks[0]).toMatchObject({
        permission: "edit",
        always: ["*"],
        metadata: { filepath: path.join(test.directory, "form-filled.pdf") },
      })
      expect(asks[0].metadata.diff).toContain("name")
    }),
  )
})
